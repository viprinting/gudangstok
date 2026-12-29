import {
  createSupabaseAdmin,
  errorResponse,
  formatWitaPeriodeYm,
  getCorsHeaders,
  jsonResponse,
  requireActiveUserProfile,
  sanitizeFileNamePart,
  sha256Hex,
  toNumber,
  type SignatureMode,
} from "../_shared/canonical.ts";
import {
  archivePdfToGoogleDrive,
  buildTelegramProofCaption,
  createSignedDownloadUrl,
  downloadPdfFromStorage,
  insertArsipLog,
  sendPdfToTelegram,
} from "../_shared/storage-telegram-drive.ts";
import { isUuid, loadProfileNamesMap } from "../_shared/finalize-pipeline.ts";

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders(req, "APP_CORS_ORIGINS");
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (req.method !== "POST") {
    return errorResponse("METHOD_NOT_ALLOWED", "Gunakan metode POST.", 405, cors);
  }

  try {
    const admin = createSupabaseAdmin();
    const profile = await requireActiveUserProfile(req, admin, [
      "staf",
      "kepala_gudang",
      "owner",
    ]);

    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    const action = String(body?.action || "retry").toLowerCase().trim();

    let q = admin
      .from("bukti_verifikasi_stok")
      .select(
        "id, transaksi_id, no_bukti, pdf_sha256, ukuran_byte, status_ttd, signature_mode, psre_provider, storage_path, waktu_terbit",
      );

    if (isUuid(body?.bukti_id)) {
      q = q.eq("id", body!.bukti_id);
    } else if (isUuid(body?.transaksi_id)) {
      q = q.eq("transaksi_id", body!.transaksi_id);
    } else if (typeof body?.no_bukti === "string" && body.no_bukti.trim()) {
      q = q.eq("no_bukti", body.no_bukti.trim().toUpperCase());
    } else {
      return errorResponse(
        "MISSING_TARGET",
        "Sertakan bukti_id, transaksi_id, atau no_bukti.",
        400,
        cors,
      );
    }

    const { data: bukti, error: bErr } = await q.maybeSingle();
    if (bErr || !bukti) {
      return errorResponse("NOT_FOUND", "Data bukti verifikasi tidak ditemukan.", 404, cors);
    }

    const { data: trx, error: trxErr } = await admin
      .from("transaksi_stok")
      .select(
        "id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, diajukan_oleh, penyerah_id, penerima_id, penerima_scan_at, created_at",
      )
      .eq("id", bukti.transaksi_id)
      .maybeSingle();

    if (trxErr || !trx) {
      return errorResponse("TRX_NOT_FOUND", "Transaksi induk tidak ditemukan.", 404, cors);
    }

    // Mode 1: Minta signed URL unduh berjangka pendek (staf hanya untuk transaksi miliknya)
    if (action === "download_url") {
      if (
        profile.role === "staf" &&
        trx.diajukan_oleh !== profile.user_id &&
        trx.penerima_id !== profile.user_id
      ) {
        return errorResponse("FORBIDDEN", "Anda tidak berhak mengunduh bukti transaksi ini.", 403, cors);
      }

      if (bukti.status_ttd !== "SIGNED" || !bukti.storage_path) {
        return errorResponse(
          "PDF_NOT_READY",
          `File PDF final belum tersedia (status TTD: ${bukti.status_ttd}).`,
          409,
          cors,
        );
      }

      const ttl = Math.max(30, Math.min(Number(body?.expires_in_seconds || 120) || 120, 600));
      const signedUrl = await createSignedDownloadUrl(admin, bukti.storage_path, ttl);

      return jsonResponse(
        {
          ok: true,
          no_bukti: bukti.no_bukti,
          status_ttd: bukti.status_ttd,
          signature_mode: bukti.signature_mode,
          expires_in_seconds: ttl,
          signed_url: signedUrl,
        },
        200,
        cors,
      );
    }

    // Mode 2: Retry distribusi Telegram / Google Drive (khusus kepala_gudang & owner)
    if (action !== "retry") {
      return errorResponse("UNKNOWN_ACTION", `Action '${action}' tidak dikenali.`, 400, cors);
    }
    if (!["kepala_gudang", "owner"].includes(profile.role)) {
      return errorResponse(
        "FORBIDDEN",
        "Hanya Kepala Gudang atau Owner yang boleh menjalankan kirim ulang (retry).",
        403,
        cors,
      );
    }

    if (bukti.status_ttd !== "SIGNED" || !bukti.storage_path || !bukti.pdf_sha256) {
      return errorResponse(
        "PDF_NOT_SIGNED",
        `Retry distribusi hanya diizinkan untuk bukti berstatus SIGNED dengan file tersimpan di Storage (status: ${bukti.status_ttd}).`,
        409,
        cors,
      );
    }

    const rawChannels = Array.isArray(body?.channels)
      ? body!.channels.map((c) => String(c).toUpperCase().trim())
      : ["TELEGRAM", "GOOGLE_DRIVE"];
    const doTelegram = rawChannels.includes("TELEGRAM");
    const doDrive = rawChannels.includes("GOOGLE_DRIVE") || rawChannels.includes("DRIVE");

    if (!doTelegram && !doDrive) {
      return errorResponse(
        "NO_CHANNELS",
        "Pilih minimal satu kanal: TELEGRAM atau GOOGLE_DRIVE.",
        400,
        cors,
      );
    }

    // Ambil byte ASLI dari Storage privat tanpa render ulang atau tanda tangan ulang
    const pdfBytes = await downloadPdfFromStorage(admin, bukti.storage_path);
    const actualSha256 = await sha256Hex(pdfBytes);

    if (actualSha256 !== bukti.pdf_sha256.toLowerCase()) {
      await insertArsipLog(admin, {
        buktiId: bukti.id,
        transaksiId: bukti.transaksi_id,
        channel: "STORAGE",
        status: "GAGAL",
        storagePath: bukti.storage_path,
        errorMessage:
          `INTEGRITY MISMATCH saat retry! Expected=${bukti.pdf_sha256}, Actual=${actualSha256}`,
        triggeredBy: profile.user_id,
      });
      return errorResponse(
        "STORAGE_INTEGRITY_MISMATCH",
        "Hash SHA-256 file di Storage tidak cocok dengan catatan bukti! Pengiriman dibatalkan demi keamanan.",
        500,
        cors,
      );
    }

    const fileName = `${sanitizeFileNamePart(bukti.no_bukti, 40).toUpperCase()}_FINAL.pdf`;
    const result: Record<string, unknown> = {
      ok: true,
      no_bukti: bukti.no_bukti,
      pdf_sha256_verified: actualSha256,
      ukuran_byte: pdfBytes.byteLength,
    };

    if (doTelegram) {
      const { data: details } = await admin
        .from("transaksi_stok_detail")
        .select("qty_fisik, qty_diterima")
        .eq("transaksi_id", trx.id);
      const items = details ?? [];
      const totalQty = items.reduce(
        (acc, d) => acc + toNumber(d.qty_diterima !== null && d.qty_diterima !== undefined ? d.qty_diterima : d.qty_fisik),
        0,
      );
      const namesMap = await loadProfileNamesMap(admin, [
        trx.diajukan_oleh,
        trx.penyerah_id,
        trx.penerima_id,
      ]);

      const captionHtml = buildTelegramProofCaption({
        noBukti: bukti.no_bukti,
        jenis: trx.jenis,
        cabangAsal: trx.cabang_asal,
        tujuanCabang: trx.tujuan_cabang,
        waktuTerimaIso: trx.penerima_scan_at || trx.created_at,
        pengajuNama: (trx.diajukan_oleh && namesMap.get(trx.diajukan_oleh)) || "-",
        penyiapNama: (trx.penyerah_id && namesMap.get(trx.penyerah_id)) || "-",
        penerimaNama: (trx.penerima_id && namesMap.get(trx.penerima_id)) || "-",
        jumlahItem: items.length,
        totalQty,
        signatureMode: bukti.signature_mode as SignatureMode,
        psreProvider: bukti.psre_provider,
        pdfSha256: actualSha256,
        isDraft: false,
      });

      const tgRes = await sendPdfToTelegram({
        pdfBytes,
        fileName,
        captionHtml,
      });

      if (tgRes.ok) {
        await admin
          .from("transaksi_stok")
          .update({ telegram_sent_at: new Date().toISOString() })
          .eq("id", trx.id);
      }

      await insertArsipLog(admin, {
        buktiId: bukti.id,
        transaksiId: bukti.transaksi_id,
        channel: "TELEGRAM",
        status: tgRes.ok ? "SUKSES" : "GAGAL",
        telegramMessageId: tgRes.messageId ?? null,
        storagePath: bukti.storage_path,
        httpStatus: tgRes.httpStatus ?? null,
        errorMessage: tgRes.errorMessage ?? null,
        metadata: { retry: true, pdf_sha256: actualSha256 },
        triggeredBy: profile.user_id,
      });

      result.telegram = {
        ok: tgRes.ok,
        message_id: tgRes.messageId ?? null,
        error: tgRes.errorMessage ?? null,
      };
    }

    if (doDrive) {
      const drvRes = await archivePdfToGoogleDrive({
        pdfBytes,
        fileName,
        noBukti: bukti.no_bukti,
        expectedSha256: actualSha256,
        signatureMode: bukti.signature_mode as SignatureMode,
        periodeYm: formatWitaPeriodeYm(bukti.waktu_terbit),
      });

      await insertArsipLog(admin, {
        buktiId: bukti.id,
        transaksiId: bukti.transaksi_id,
        channel: "GOOGLE_DRIVE",
        status: drvRes.ok ? "SUKSES" : "GAGAL",
        driveFileId: drvRes.driveFileId ?? null,
        driveWebUrl: drvRes.driveWebUrl ?? null,
        storagePath: bukti.storage_path,
        httpStatus: drvRes.httpStatus ?? null,
        errorMessage: drvRes.errorMessage ?? null,
        metadata: {
          retry: true,
          already_existed: Boolean(drvRes.alreadyExisted),
          folder_path: drvRes.folderPath ?? null,
          stored_sha256: drvRes.storedSha256 ?? null,
          pdf_sha256: actualSha256,
        },
        triggeredBy: profile.user_id,
      });

      result.drive = {
        ok: drvRes.ok,
        already_existed: Boolean(drvRes.alreadyExisted),
        drive_file_id: drvRes.driveFileId ?? null,
        drive_web_url: drvRes.driveWebUrl ?? null,
        folder_path: drvRes.folderPath ?? null,
        error: drvRes.errorMessage ?? null,
      };
    }

    return jsonResponse(result, 200, cors);
  } catch (err) {
    const status = (err as { status?: number })?.status || 500;
    const msg = err instanceof Error ? err.message : String(err);
    return errorResponse("RETRY_ERROR", msg, status, cors);
  }
});