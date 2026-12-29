import {
  createSupabaseAdmin,
  errorResponse,
  escapeHtml,
  formatWitaDateTime,
  getCorsHeaders,
  jsonResponse,
  requireActiveUserProfile,
  sanitizeFileNamePart,
  toNumber,
  type CanonicalItemInput,
} from "../_shared/canonical.ts";
import { buildStockProofPdf } from "../_shared/pdf-builder.ts";
import { getConfiguredSignatureMode } from "../_shared/signer-adapter.ts";
import {
  buildTelegramProofCaption,
  insertArsipLog,
  sendPdfToTelegram,
  sendTextToTelegram,
} from "../_shared/storage-telegram-drive.ts";
import {
  isUuid,
  loadProfileNamesMap,
  unwrapJoinedObject,
} from "../_shared/finalize-pipeline.ts";

interface MasterBarangRef {
  id: string;
  sku: string;
  nama_barang: string;
  satuan: string;
}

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
    const transaksiId = body?.transaksi_id;
    const format = String(body?.format || "pdf").toLowerCase().trim() === "text" ? "text" : "pdf";

    if (!isUuid(transaksiId)) {
      return errorResponse("INVALID_TRANSAKSI_ID", "transaksi_id wajib UUID valid.", 400, cors);
    }

    const { data: trx, error: trxErr } = await admin
      .from("transaksi_stok")
      .select(
        "id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, sumber_transaksi, status, diajukan_oleh, diajukan_at, penyerah_id, penyerah_scan_at, catatan, created_at",
      )
      .eq("id", transaksiId)
      .maybeSingle();

    if (trxErr || !trx) {
      return errorResponse("NOT_FOUND", "Transaksi tidak ditemukan.", 404, cors);
    }

    if (profile.role === "staf" && trx.diajukan_oleh !== profile.user_id) {
      return errorResponse("FORBIDDEN", "Staf hanya dapat mengirim draft pengajuannya sendiri.", 403, cors);
    }

    if (!["DIAJUKAN", "SIAP_DIAMBIL", "MENUNGGU_TERIMA"].includes(trx.status)) {
      return errorResponse(
        "INVALID_STATUS_FOR_DRAFT",
        `Draft Telegram hanya untuk transaksi belum selesai (status saat ini: ${trx.status}).`,
        409,
        cors,
      );
    }

    const { data: details, error: detErr } = await admin
      .from("transaksi_stok_detail")
      .select(
        "barang_id, qty_diminta, qty_fisik, qty_diterima, satuan, catatan_selisih, master_barang(id, sku, nama_barang, satuan)",
      )
      .eq("transaksi_id", trx.id);

    if (detErr || !details || details.length === 0) {
      return errorResponse("NO_ITEMS", "Daftar barang pengajuan kosong.", 422, cors);
    }

    const items: CanonicalItemInput[] = details.map((d) => {
      const mb = unwrapJoinedObject<MasterBarangRef>(
        d.master_barang as MasterBarangRef | MasterBarangRef[] | null,
      );
      return {
        barang_id: d.barang_id,
        sku: mb?.sku || "-",
        nama_barang: mb?.nama_barang || "Barang Gudang",
        qty_diminta: d.qty_diminta,
        qty_fisik: d.qty_fisik,
        qty_diterima: d.qty_diterima ?? 0,
        satuan: d.satuan || mb?.satuan || "pcs",
        catatan_selisih: d.catatan_selisih,
      };
    });

    const namesMap = await loadProfileNamesMap(admin, [trx.diajukan_oleh, trx.penyerah_id]);
    const pengajuNama = (trx.diajukan_oleh && namesMap.get(trx.diajukan_oleh)) || "-";
    const penyiapNama = (trx.penyerah_id && namesMap.get(trx.penyerah_id)) || "-";
    const totalDiminta = items.reduce((acc, it) => acc + toNumber(it.qty_diminta), 0);

    let tgRes;
    if (format === "text") {
      const listLines = items.slice(0, 25).map(
        (it, i) => `${i + 1}. ${escapeHtml(it.nama_barang)} - ${toNumber(it.qty_diminta)} ${escapeHtml(it.satuan)}`,
      );
      if (items.length > 25) {
        listLines.push(`... dan ${items.length - 25} barang lainnya.`);
      }
      const msgHtml = [
        `<b>[DRAFT - BELUM DITANDATANGANI]</b>`,
        `No. Bukti: <code>${escapeHtml(trx.nomor_bukti)}</code>`,
        `Status: ${escapeHtml(trx.status)}`,
        `Rute: ${escapeHtml(trx.cabang_asal)} -> ${escapeHtml(trx.tujuan_cabang)}`,
        `Pengaju: ${escapeHtml(pengajuNama)}`,
        `Waktu: ${escapeHtml(formatWitaDateTime(trx.diajukan_at || trx.created_at))}`,
        trx.catatan ? `Catatan: ${escapeHtml(trx.catatan)}` : null,
        ``,
        `<b>Daftar Diminta (${items.length} jenis / ${totalDiminta} qty):</b>`,
        ...listLines,
        ``,
        `<i>Pemberitahuan internal. Bukan bukti sah serah-terima dan tidak memanggil API PSrE.</i>`,
      ].filter((line): line is string => line !== null).join("\n");

      tgRes = await sendTextToTelegram(msgHtml);
    } else {
      // DRAFT PDF ber-watermark tegas, TANPA memanggil API PSrE dan TANPA menulis bukti_verifikasi_stok
      const built = await buildStockProofPdf({
        isDraft: true,
        noBukti: trx.nomor_bukti,
        jenis: trx.jenis,
        sumberTransaksi: trx.sumber_transaksi,
        statusTransaksi: trx.status,
        cabangAsal: trx.cabang_asal,
        tujuanCabang: trx.tujuan_cabang,
        catatan: trx.catatan,
        waktuPengajuanIso: trx.diajukan_at || trx.created_at,
        waktuPenyiapanIso: trx.penyerah_scan_at,
        waktuTerimaIso: null,
        waktuCetakIso: new Date().toISOString(),
        pengaju: {
          nama: pengajuNama,
          roleLabel: "Staf Pengaju",
          waktuIso: trx.diajukan_at || trx.created_at,
        },
        penyiap: trx.penyerah_id
          ? { nama: penyiapNama, roleLabel: "Kepala Gudang", waktuIso: trx.penyerah_scan_at }
          : null,
        penerima: null,
        items,
        signatureMode: getConfiguredSignatureMode(),
        payloadHmac: null,
        verifyBaseUrl: null,
      });

      const captionHtml = buildTelegramProofCaption({
        noBukti: trx.nomor_bukti,
        jenis: trx.jenis,
        cabangAsal: trx.cabang_asal,
        tujuanCabang: trx.tujuan_cabang,
        waktuTerimaIso: trx.diajukan_at || trx.created_at,
        pengajuNama,
        penyiapNama,
        penerimaNama: "-",
        jumlahItem: items.length,
        totalQty: totalDiminta,
        signatureMode: getConfiguredSignatureMode(),
        pdfSha256: "",
        isDraft: true,
      });

      const draftFileName = `DRAFT_${sanitizeFileNamePart(trx.nomor_bukti, 40).toUpperCase()}.pdf`;
      tgRes = await sendPdfToTelegram({
        pdfBytes: built.pdfBytes,
        fileName: draftFileName,
        captionHtml,
      });
    }

    await insertArsipLog(admin, {
      transaksiId: trx.id,
      channel: "TELEGRAM_DRAFT",
      status: tgRes.ok ? "SUKSES" : "GAGAL",
      telegramMessageId: tgRes.messageId ?? null,
      httpStatus: tgRes.httpStatus ?? null,
      errorMessage: tgRes.errorMessage ?? null,
      metadata: { format, watermark: "DRAFT - BELUM DITANDATANGANI", psre_called: false },
      triggeredBy: profile.user_id,
    });

    if (!tgRes.ok) {
      return jsonResponse(
        { ok: false, error: tgRes.errorMessage || "Gagal mengirim draft ke Telegram." },
        502,
        cors,
      );
    }

    return jsonResponse(
      {
        ok: true,
        no_bukti: trx.nomor_bukti,
        format,
        psre_called: false,
        telegram_message_id: tgRes.messageId ?? null,
      },
      200,
      cors,
    );
  } catch (err) {
    const status = (err as { status?: number })?.status || 500;
    const msg = err instanceof Error ? err.message : String(err);
    return errorResponse("DRAFT_TELEGRAM_ERROR", msg, status, cors);
  }
});