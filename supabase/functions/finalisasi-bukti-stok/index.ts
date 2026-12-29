import {
  buildCanonicalPayload,
  createSupabaseAdmin,
  errorResponse,
  getCorsHeaders,
  hmacSha256Hex,
  jsonResponse,
  requireActiveUserProfile,
  stableJsonStringify,
  toNumber,
  type CanonicalItemInput,
  type SignatureMode,
} from "../_shared/canonical.ts";
import { buildStockProofPdf } from "../_shared/pdf-builder.ts";
import {
  getConfiguredSignatureMode,
  signPdfWithAdapter,
} from "../_shared/signer-adapter.ts";
import {
  createSignedDownloadUrl,
  insertArsipLog,
} from "../_shared/storage-telegram-drive.ts";
import {
  finalizeSignedPdfPipeline,
  isUuid,
  loadProfileNamesMap,
  markBuktiFailed,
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
    if (!isUuid(transaksiId)) {
      return errorResponse("INVALID_TRANSAKSI_ID", "transaksi_id wajib berupa UUID valid.", 400, cors);
    }

    const skipTelegram = body?.skip_telegram === true;
    const skipDrive = body?.skip_drive === true;
    const nilaiDokumenIdr = toNumber(body?.nilai_dokumen_idr as number | string | undefined);

    const { data: trx, error: trxErr } = await admin
      .from("transaksi_stok")
      .select(
        "id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, sumber_transaksi, status, diajukan_oleh, diajukan_at, penyerah_id, penyerah_scan_at, penerima_id, penerima_scan_at, catatan, created_at",
      )
      .eq("id", transaksiId)
      .maybeSingle();

    if (trxErr || !trx) {
      return errorResponse("NOT_FOUND", "Transaksi tidak ditemukan.", 404, cors);
    }

    // Staf hanya boleh memfinalisasi transaksi miliknya (penerima atau pengaju)
    if (
      profile.role === "staf" &&
      trx.penerima_id !== profile.user_id &&
      trx.diajukan_oleh !== profile.user_id
    ) {
      return errorResponse("FORBIDDEN", "Anda tidak berhak memfinalisasi transaksi ini.", 403, cors);
    }

    if (trx.status !== "SELESAI") {
      return errorResponse(
        "TRX_NOT_COMPLETED",
        `Bukti final hanya dapat diterbitkan untuk transaksi berstatus SELESAI (status saat ini: ${trx.status}).`,
        409,
        cors,
      );
    }

    const { data: details, error: detErr } = await admin
      .from("transaksi_stok_detail")
      .select(
        "id, barang_id, qty_diminta, qty_fisik, qty_diterima, satuan, catatan_selisih, master_barang(id, sku, nama_barang, satuan)",
      )
      .eq("transaksi_id", trx.id);

    if (detErr || !details || details.length === 0) {
      return errorResponse("NO_ITEMS", "Rincian barang transaksi kosong.", 422, cors);
    }

    const items: CanonicalItemInput[] = details.map((d) => {
      const mb = unwrapJoinedObject<MasterBarangRef>(
        d.master_barang as MasterBarangRef | MasterBarangRef[] | null,
      );
      const qtyDiterima = d.qty_diterima !== null && d.qty_diterima !== undefined
        ? d.qty_diterima
        : d.qty_fisik;
      return {
        barang_id: d.barang_id,
        sku: mb?.sku || "-",
        nama_barang: mb?.nama_barang || "Barang Gudang",
        qty_diminta: d.qty_diminta,
        qty_fisik: d.qty_fisik,
        qty_diterima: qtyDiterima,
        satuan: d.satuan || mb?.satuan || "pcs",
        catatan_selisih: d.catatan_selisih,
      };
    });

    items.sort((a, b) => (a.nama_barang < b.nama_barang ? -1 : a.nama_barang > b.nama_barang ? 1 : 0));

    const namesMap = await loadProfileNamesMap(admin, [
      trx.diajukan_oleh,
      trx.penyerah_id,
      trx.penerima_id,
    ]);
    const pengajuNama = (trx.diajukan_oleh && namesMap.get(trx.diajukan_oleh)) || "-";
    const penyiapNama = (trx.penyerah_id && namesMap.get(trx.penyerah_id)) || "-";
    const penerimaNama = (trx.penerima_id && namesMap.get(trx.penerima_id)) || "-";
    const totalQty = items.reduce((acc, it) => acc + toNumber(it.qty_diterima), 0);
    const waktuTerimaIso = trx.penerima_scan_at || trx.created_at || new Date().toISOString();

    // Cek record bukti yang sudah ada (idempotensi & pencegahan double-sign PSrE)
    const { data: existingBukti } = await admin
      .from("bukti_verifikasi_stok")
      .select(
        "id, no_bukti, payload_hmac, pdf_sha256, ukuran_byte, status_ttd, signature_mode, psre_provider, psre_ref_id, sertifikat_serial, tsa_timestamp, ltv_embedded, emeterai_serial, storage_path, signed_at, waktu_terbit, error_terakhir",
      )
      .eq("transaksi_id", trx.id)
      .maybeSingle();

    const isMgr = profile.role === "kepala_gudang" || profile.role === "owner";

    if (existingBukti && existingBukti.status_ttd === "SIGNED") {
      let signedUrl: string | null = null;
      if (existingBukti.storage_path) {
        signedUrl = await createSignedDownloadUrl(admin, existingBukti.storage_path, 120).catch(
          () => null,
        );
      }
      return jsonResponse(
        {
          ok: true,
          already_signed: true,
          bukti_id: existingBukti.id,
          no_bukti: existingBukti.no_bukti,
          status_ttd: existingBukti.status_ttd,
          signature_mode: existingBukti.signature_mode,
          psre_provider: existingBukti.psre_provider,
          pdf_sha256: existingBukti.pdf_sha256,
          ukuran_byte: existingBukti.ukuran_byte,
          signed_at: existingBukti.signed_at,
          signed_url: signedUrl,
          storage_path: isMgr ? existingBukti.storage_path : undefined,
        },
        200,
        cors,
      );
    }

    if (existingBukti && existingBukti.status_ttd === "MENUNGGU_TTD_PSRE") {
      return jsonResponse(
        {
          ok: true,
          already_pending: true,
          bukti_id: existingBukti.id,
          no_bukti: existingBukti.no_bukti,
          status_ttd: "MENUNGGU_TTD_PSRE",
          signature_mode: existingBukti.signature_mode,
          psre_provider: existingBukti.psre_provider,
          psre_ref_id: isMgr ? existingBukti.psre_ref_id : undefined,
          message:
            "Proses tanda tangan digital sedang berjalan (MENUNGGU_TTD_PSRE). Tunggu webhook atau jalankan polling status.",
        },
        202,
        cors,
      );
    }

    const configuredMode: SignatureMode = getConfiguredSignatureMode();
    let buktiRow = existingBukti;

    if (!buktiRow) {
      const hmacSecret = (Deno.env.get("VERIFICATION_HMAC_SECRET") || "").trim();
      if (hmacSecret.length < 16) {
        return errorResponse(
          "MISSING_HMAC_SECRET",
          "VERIFICATION_HMAC_SECRET belum dikonfigurasi (minimal 16 karakter) di Supabase Secrets.",
          500,
          cors,
        );
      }

      const { data: lastMutasi } = await admin
        .from("log_mutasi_stok")
        .select("current_hash")
        .eq("transaksi_id", trx.id)
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();

      const waktuTerbitIso = new Date().toISOString();
      const canonicalPayload = buildCanonicalPayload({
        no_bukti: trx.nomor_bukti,
        transaksi_id: trx.id,
        waktu_terima_iso: waktuTerimaIso,
        pengaju_id: trx.diajukan_oleh,
        kepala_gudang_id: trx.penyerah_id,
        penerima_id: trx.penerima_id,
        items,
      });
      const payloadHmac = await hmacSha256Hex(
        stableJsonStringify(canonicalPayload),
        hmacSecret,
      );

      const { data: inserted, error: insErr } = await admin
        .from("bukti_verifikasi_stok")
        .insert({
          transaksi_id: trx.id,
          no_bukti: trx.nomor_bukti,
          canonical_payload: canonicalPayload,
          payload_hmac: payloadHmac,
          status_ttd: "MENUNGGU_TTD_PSRE",
          signature_mode: configuredMode,
          log_mutasi_last_hash: lastMutasi?.current_hash ?? null,
          waktu_terbit: waktuTerbitIso,
        })
        .select(
          "id, no_bukti, payload_hmac, pdf_sha256, ukuran_byte, status_ttd, signature_mode, psre_provider, psre_ref_id, sertifikat_serial, tsa_timestamp, ltv_embedded, emeterai_serial, storage_path, signed_at, waktu_terbit, error_terakhir",
        )
        .single();

      if (insErr) {
        // Race condition: request paralel lain baru saja membuat record yang sama
        if (insErr.code === "23505") {
          const { data: raceRow } = await admin
            .from("bukti_verifikasi_stok")
            .select("id, no_bukti, status_ttd, signature_mode, psre_ref_id")
            .eq("transaksi_id", trx.id)
            .maybeSingle();
          return jsonResponse(
            {
              ok: true,
              concurrent_request: true,
              bukti_id: raceRow?.id,
              no_bukti: raceRow?.no_bukti ?? trx.nomor_bukti,
              status_ttd: raceRow?.status_ttd ?? "MENUNGGU_TTD_PSRE",
              signature_mode: raceRow?.signature_mode ?? configuredMode,
            },
            202,
            cors,
          );
        }
        return errorResponse("DB_INSERT_BUKTI_FAILED", insErr.message, 500, cors);
      }

      buktiRow = inserted;
    } else {
      // Retry dari status GAGAL_TTD: kunci atomik ke MENUNGGU_TTD_PSRE agar tidak dobel eksekusi
      if (buktiRow.signature_mode !== configuredMode) {
        return errorResponse(
          "SIGNATURE_MODE_LOCKED",
          `Bukti ini sudah dikunci pada mode '${buktiRow.signature_mode}' (saat ini aktif: '${configuredMode}'). Kembalikan SIGNATURE_MODE atau periksa kebijakan dokumen.`,
          409,
          cors,
        );
      }

      const { data: claimed } = await admin
        .from("bukti_verifikasi_stok")
        .update({ status_ttd: "MENUNGGU_TTD_PSRE", error_terakhir: null })
        .eq("id", buktiRow.id)
        .eq("status_ttd", "GAGAL_TTD")
        .select("id")
        .maybeSingle();

      if (!claimed) {
        return errorResponse(
          "SIGNING_IN_PROGRESS",
          "Percobaan ulang tanda tangan sedang diproses oleh permintaan lain.",
          409,
          cors,
        );
      }
    }

    const activeSigMode = buktiRow.signature_mode as SignatureMode;

    // Lapisan 1: Render PDF A4 dengan HMAC canonical & QR verifikasi (tanpa pdf_sha256 di isi PDF)
    const built = await buildStockProofPdf({
      isDraft: false,
      noBukti: trx.nomor_bukti,
      jenis: trx.jenis,
      sumberTransaksi: trx.sumber_transaksi,
      statusTransaksi: trx.status,
      cabangAsal: trx.cabang_asal,
      tujuanCabang: trx.tujuan_cabang,
      catatan: trx.catatan,
      waktuPengajuanIso: trx.diajukan_at || trx.created_at,
      waktuPenyiapanIso: trx.penyerah_scan_at,
      waktuTerimaIso,
      waktuCetakIso: buktiRow.waktu_terbit,
      pengaju: {
        nama: pengajuNama,
        roleLabel: "Staf Pengaju",
        waktuIso: trx.diajukan_at || trx.created_at,
      },
      penyiap: {
        nama: penyiapNama,
        roleLabel: "Kepala Gudang (Penyiap)",
        waktuIso: trx.penyerah_scan_at,
      },
      penerima: {
        nama: penerimaNama,
        roleLabel: "Staf Penerima",
        waktuIso: waktuTerimaIso,
      },
      items,
      signatureMode: activeSigMode,
      psreProviderLabel: Deno.env.get("PSRE_PROVIDER") || null,
      payloadHmac: buktiRow.payload_hmac,
      verifyBaseUrl: Deno.env.get("PUBLIC_VERIFY_BASE_URL") || null,
    });

    // Lapisan 2: Tandatangani secara kriptografis (PAdES) via Adapter Pattern
    const fileName = `${trx.nomor_bukti.replace(/[^A-Za-z0-9._-]+/g, "_")}_FINAL.pdf`;
    const signResult = await signPdfWithAdapter({
      pdfBytes: built.pdfBytes,
      fileName,
      noBukti: trx.nomor_bukti,
      transaksiId: trx.id,
      signaturePlacement: built.signaturePlacement,
      idempotencyKey: `${buktiRow.id}-${trx.nomor_bukti}`,
    });

    await insertArsipLog(admin, {
      buktiId: buktiRow.id,
      transaksiId: trx.id,
      channel: "PSRE_SIGN",
      status: signResult.status === "SIGNED"
        ? "SUKSES"
        : signResult.status === "MENUNGGU_TTD_PSRE"
          ? "PENDING"
          : "GAGAL",
      psreRefId: signResult.refId ?? null,
      httpStatus: signResult.httpStatus ?? null,
      errorMessage: signResult.errorMessage ?? null,
      metadata: {
        signature_mode: signResult.signatureMode,
        provider: signResult.provider,
        byte_range_detected: signResult.byteRangeDetected,
        ltv_embedded: signResult.ltvEmbedded,
      },
      triggeredBy: profile.user_id,
    });

    if (signResult.status === "GAGAL_TTD") {
      await markBuktiFailed(
        admin,
        buktiRow.id,
        trx.id,
        signResult.errorMessage || "Penandatanganan digital gagal.",
        {
          provider: signResult.provider,
          refId: signResult.refId ?? null,
          httpStatus: signResult.httpStatus ?? 502,
          triggeredBy: profile.user_id,
        },
      );
      return jsonResponse(
        {
          ok: false,
          bukti_id: buktiRow.id,
          no_bukti: trx.nomor_bukti,
          status_ttd: "GAGAL_TTD",
          signature_mode: signResult.signatureMode,
          provider: signResult.provider,
          error: signResult.errorMessage || "Penandatanganan digital gagal.",
        },
        502,
        cors,
      );
    }

    if (signResult.status === "MENUNGGU_TTD_PSRE") {
      await admin
        .from("bukti_verifikasi_stok")
        .update({
          status_ttd: "MENUNGGU_TTD_PSRE",
          psre_provider: signResult.provider,
          psre_ref_id: signResult.refId ?? null,
          error_terakhir: null,
        })
        .eq("id", buktiRow.id)
        .neq("status_ttd", "SIGNED");

      return jsonResponse(
        {
          ok: true,
          bukti_id: buktiRow.id,
          no_bukti: trx.nomor_bukti,
          status_ttd: "MENUNGGU_TTD_PSRE",
          signature_mode: signResult.signatureMode,
          psre_provider: signResult.provider,
          psre_ref_id: isMgr ? (signResult.refId ?? null) : undefined,
          message:
            "Dokumen telah dikirim ke PSrE dan sedang menunggu tanda tangan selesai (asinkron).",
        },
        202,
        cors,
      );
    }

    // Lapisan 3 + Storage privat + Telegram sendDocument + Arsip Google Drive
    const pipeOut = await finalizeSignedPdfPipeline({
      admin,
      buktiId: buktiRow.id,
      transaksiId: trx.id,
      noBukti: trx.nomor_bukti,
      jenis: trx.jenis,
      cabangAsal: trx.cabang_asal,
      tujuanCabang: trx.tujuan_cabang,
      waktuTerimaIso,
      waktuTerbitIso: buktiRow.waktu_terbit,
      pengajuNama,
      penyiapNama,
      penerimaNama,
      jumlahItem: items.length,
      totalQty,
      signResult,
      triggeredBy: profile.user_id,
      nilaiDokumenIdr,
      skipTelegram,
      skipDrive,
    });

    if (!pipeOut.ok) {
      return jsonResponse(
        {
          ok: false,
          bukti_id: buktiRow.id,
          no_bukti: trx.nomor_bukti,
          status_ttd: pipeOut.statusTtd,
          error_code: pipeOut.errorCode,
          error: pipeOut.errorMessage,
        },
        pipeOut.httpStatus,
        cors,
      );
    }

    const signedUrl = pipeOut.storagePath
      ? await createSignedDownloadUrl(admin, pipeOut.storagePath, 120).catch(() => null)
      : null;

    return jsonResponse(
      {
        ok: true,
        bukti_id: buktiRow.id,
        no_bukti: trx.nomor_bukti,
        status_ttd: "SIGNED",
        signature_mode: signResult.signatureMode,
        psre_provider: signResult.provider,
        pdf_sha256: pipeOut.pdfSha256,
        ukuran_byte: pipeOut.ukuranByte,
        emeterai_serial: pipeOut.emeteraiSerial,
        signed_url: signedUrl,
        storage_path: isMgr ? pipeOut.storagePath : undefined,
        telegram: pipeOut.telegram,
        drive: isMgr ? pipeOut.drive : { ok: Boolean(pipeOut.drive?.ok) },
      },
      200,
      cors,
    );
  } catch (err) {
    const status = (err as { status?: number })?.status || 500;
    const msg = err instanceof Error ? err.message : String(err);
    return errorResponse("FINALISASI_ERROR", msg, status, cors);
  }
});