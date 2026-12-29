import {
  base64ToBytes,
  createSupabaseAdmin,
  detectPdfSignatureMarkers,
  errorResponse,
  getCorsHeaders,
  getOptionalActiveProfile,
  hasPdfMagicBytes,
  jsonResponse,
  toNumber,
  type SignatureMode,
} from "../_shared/canonical.ts";
import {
  pollPsreSigningStatus,
  verifyPsreWebhookSignature,
  type SignPdfResult,
} from "../_shared/signer-adapter.ts";
import { insertArsipLog } from "../_shared/storage-telegram-drive.ts";
import {
  finalizeSignedPdfPipeline,
  isUuid,
  loadProfileNamesMap,
  markBuktiFailed,
} from "../_shared/finalize-pipeline.ts";

function pickStr(obj: Record<string, unknown>, paths: string[]): string | null {
  for (const p of paths) {
    const segs = p.split(".");
    let cur: unknown = obj;
    for (const seg of segs) {
      if (cur && typeof cur === "object" && seg in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[seg];
      } else {
        cur = undefined;
        break;
      }
    }
    if (typeof cur === "string" && cur.trim() !== "") return cur.trim();
  }
  return null;
}

function pickBool(obj: Record<string, unknown>, paths: string[], fallback: boolean): boolean {
  for (const p of paths) {
    const segs = p.split(".");
    let cur: unknown = obj;
    for (const seg of segs) {
      if (cur && typeof cur === "object" && seg in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[seg];
      } else {
        cur = undefined;
        break;
      }
    }
    if (typeof cur === "boolean") return cur;
  }
  return fallback;
}

async function fetchTransactionContext(
  admin: ReturnType<typeof createSupabaseAdmin>,
  transaksiId: string,
) {
  const { data: trx } = await admin
    .from("transaksi_stok")
    .select(
      "id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, diajukan_oleh, penyerah_id, penerima_id, penerima_scan_at, created_at",
    )
    .eq("id", transaksiId)
    .maybeSingle();

  if (!trx) return null;

  const { data: details } = await admin
    .from("transaksi_stok_detail")
    .select("qty_fisik, qty_diterima")
    .eq("transaksi_id", transaksiId);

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

  return {
    trx,
    jumlahItem: items.length,
    totalQty,
    pengajuNama: (trx.diajukan_oleh && namesMap.get(trx.diajukan_oleh)) || "-",
    penyiapNama: (trx.penyerah_id && namesMap.get(trx.penyerah_id)) || "-",
    penerimaNama: (trx.penerima_id && namesMap.get(trx.penerima_id)) || "-",
    waktuTerimaIso: trx.penerima_scan_at || trx.created_at || new Date().toISOString(),
  };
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
    const rawBody = await req.text();
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody || "{}") as Record<string, unknown>;
    } catch {
      return errorResponse("INVALID_JSON", "Body request bukan JSON valid.", 400, cors);
    }

    // 1. Verifikasi apakah request berasal dari callback PSrE ber-signature valid
    const isValidWebhook = await verifyPsreWebhookSignature(req, rawBody);

    // 2. Jika bukan webhook signature, izinkan mode polling manual hanya bagi kepala_gudang / owner login
    if (!isValidWebhook) {
      const action = String(payload.action || "").toLowerCase().trim();
      if (action !== "poll") {
        return errorResponse("UNAUTHORIZED", "Signature webhook PSrE tidak valid.", 401, cors);
      }

      const profile = await getOptionalActiveProfile(req, admin);
      if (!profile || !["kepala_gudang", "owner"].includes(profile.role)) {
        return errorResponse(
          "UNAUTHORIZED",
          "Polling status PSrE hanya untuk Kepala Gudang atau Owner aktif.",
          401,
          cors,
        );
      }

      let q = admin
        .from("bukti_verifikasi_stok")
        .select(
          "id, transaksi_id, no_bukti, status_ttd, signature_mode, psre_provider, psre_ref_id, waktu_terbit, pdf_sha256, storage_path",
        );

      if (isUuid(payload.bukti_id)) {
        q = q.eq("id", payload.bukti_id);
      } else if (isUuid(payload.transaksi_id)) {
        q = q.eq("transaksi_id", payload.transaksi_id);
      } else if (typeof payload.no_bukti === "string" && payload.no_bukti.trim()) {
        q = q.eq("no_bukti", payload.no_bukti.trim().toUpperCase());
      } else {
        return errorResponse(
          "MISSING_TARGET",
          "Sertakan bukti_id, transaksi_id, atau no_bukti untuk polling.",
          400,
          cors,
        );
      }

      const { data: bukti, error: bErr } = await q.maybeSingle();
      if (bErr || !bukti) {
        return errorResponse("NOT_FOUND", "Data bukti tidak ditemukan.", 404, cors);
      }
      if (bukti.status_ttd === "SIGNED") {
        return jsonResponse(
          {
            ok: true,
            already_signed: true,
            bukti_id: bukti.id,
            no_bukti: bukti.no_bukti,
            status_ttd: "SIGNED",
            pdf_sha256: bukti.pdf_sha256,
          },
          200,
          cors,
        );
      }
      if (!bukti.psre_ref_id) {
        return errorResponse(
          "NO_PSRE_REF_ID",
          "Bukti belum memiliki psre_ref_id untuk di-polling. Jalankan finalisasi ulang.",
          409,
          cors,
        );
      }

      const pollRes = await pollPsreSigningStatus(bukti.psre_ref_id);
      await insertArsipLog(admin, {
        buktiId: bukti.id,
        transaksiId: bukti.transaksi_id,
        channel: "PSRE_SIGN",
        status: pollRes.status === "SIGNED"
          ? "SUKSES"
          : pollRes.status === "MENUNGGU_TTD_PSRE"
            ? "PENDING"
            : "GAGAL",
        psreRefId: pollRes.refId ?? bukti.psre_ref_id,
        httpStatus: pollRes.httpStatus ?? null,
        errorMessage: pollRes.errorMessage ?? null,
        metadata: { via: "manual_poll", provider: pollRes.provider },
        triggeredBy: profile.user_id,
      });

      if (pollRes.status === "MENUNGGU_TTD_PSRE") {
        return jsonResponse(
          {
            ok: true,
            bukti_id: bukti.id,
            no_bukti: bukti.no_bukti,
            status_ttd: "MENUNGGU_TTD_PSRE",
            psre_ref_id: bukti.psre_ref_id,
            message: "PSrE masih memproses tanda tangan digital.",
          },
          202,
          cors,
        );
      }

      if (pollRes.status === "GAGAL_TTD") {
        await markBuktiFailed(
          admin,
          bukti.id,
          bukti.transaksi_id,
          pollRes.errorMessage || "Polling PSrE melaporkan kegagalan TTD.",
          {
            provider: pollRes.provider,
            refId: bukti.psre_ref_id,
            httpStatus: pollRes.httpStatus ?? 502,
            triggeredBy: profile.user_id,
          },
        );
        return jsonResponse(
          {
            ok: false,
            bukti_id: bukti.id,
            no_bukti: bukti.no_bukti,
            status_ttd: "GAGAL_TTD",
            error: pollRes.errorMessage || "Polling PSrE gagal.",
          },
          502,
          cors,
        );
      }

      const ctx = await fetchTransactionContext(admin, bukti.transaksi_id);
      if (!ctx) {
        return errorResponse("TRX_NOT_FOUND", "Transaksi induk tidak ditemukan.", 404, cors);
      }

      const pipeOut = await finalizeSignedPdfPipeline({
        admin,
        buktiId: bukti.id,
        transaksiId: bukti.transaksi_id,
        noBukti: bukti.no_bukti,
        jenis: ctx.trx.jenis,
        cabangAsal: ctx.trx.cabang_asal,
        tujuanCabang: ctx.trx.tujuan_cabang,
        waktuTerimaIso: ctx.waktuTerimaIso,
        waktuTerbitIso: bukti.waktu_terbit,
        pengajuNama: ctx.pengajuNama,
        penyiapNama: ctx.penyiapNama,
        penerimaNama: ctx.penerimaNama,
        jumlahItem: ctx.jumlahItem,
        totalQty: ctx.totalQty,
        signResult: {
          ...pollRes,
          signatureMode: bukti.signature_mode as SignatureMode,
          refId: pollRes.refId ?? bukti.psre_ref_id,
        },
        triggeredBy: profile.user_id,
      });

      return jsonResponse(
        {
          ok: pipeOut.ok,
          bukti_id: bukti.id,
          no_bukti: bukti.no_bukti,
          status_ttd: pipeOut.statusTtd,
          pdf_sha256: pipeOut.pdfSha256,
          telegram: pipeOut.telegram,
          drive: pipeOut.drive,
          error: pipeOut.errorMessage,
        },
        pipeOut.httpStatus,
        cors,
      );
    }

    // 3. Cabang Webhook Resmi PSrE (asinkron callback)
    const refId = pickStr(payload, [
      "psre_ref_id",
      "ref_id",
      "request_id",
      "document_id",
      "transaction_id",
      "data.ref_id",
      "data.document_id",
    ]);
    const noBukti = pickStr(payload, ["no_bukti", "data.no_bukti"]);
    const rawStatus = (pickStr(payload, ["status", "state", "data.status"]) || "").toUpperCase();

    if (!refId && !noBukti) {
      return errorResponse(
        "MISSING_REF",
        "Payload webhook harus memuat ref_id/psre_ref_id atau no_bukti.",
        400,
        cors,
      );
    }

    let q = admin
      .from("bukti_verifikasi_stok")
      .select(
        "id, transaksi_id, no_bukti, status_ttd, signature_mode, psre_provider, psre_ref_id, waktu_terbit",
      );
    if (refId) {
      q = q.eq("psre_ref_id", refId);
    } else if (noBukti) {
      q = q.eq("no_bukti", noBukti.toUpperCase());
    }

    const { data: bukti } = await q.maybeSingle();
    if (!bukti) {
      return errorResponse("NOT_FOUND", "Referensi bukti tidak ditemukan.", 404, cors);
    }

    if (bukti.status_ttd === "SIGNED") {
      return jsonResponse(
        { ok: true, already_signed: true, no_bukti: bukti.no_bukti, status_ttd: "SIGNED" },
        200,
        cors,
      );
    }

    if (["FAILED", "REJECTED", "ERROR", "GAGAL", "GAGAL_TTD", "EXPIRED", "CANCELLED"].includes(rawStatus)) {
      const errMsg =
        pickStr(payload, ["error", "message", "error_message", "data.message"]) ||
        `Webhook PSrE melaporkan status ${rawStatus}`;
      await markBuktiFailed(admin, bukti.id, bukti.transaksi_id, errMsg, {
        provider: bukti.psre_provider || Deno.env.get("PSRE_PROVIDER") || "PSRE_RESMI",
        refId: refId ?? bukti.psre_ref_id,
      });
      return jsonResponse({ ok: true, status_ttd: "GAGAL_TTD", no_bukti: bukti.no_bukti }, 200, cors);
    }

    const pdfB64 = pickStr(payload, [
      "signed_pdf_base64",
      "pdf_base64",
      "document_base64",
      "data.signed_pdf_base64",
      "data.pdf_base64",
    ]);
    const pdfUrl = pickStr(payload, [
      "signed_pdf_url",
      "download_url",
      "data.signed_pdf_url",
      "data.download_url",
    ]);

    let signedPdfBytes: Uint8Array | null = null;
    if (pdfB64) {
      signedPdfBytes = base64ToBytes(pdfB64);
    } else if (pdfUrl) {
      // Hanya izinkan URL HTTPS untuk keamanan
      if (!pdfUrl.toLowerCase().startsWith("https://")) {
        return errorResponse("INVALID_URL_SCHEME", "signed_pdf_url wajib memakai HTTPS.", 400, cors);
      }
      const dlHeaders: Record<string, string> = {};
      const apiKey = (Deno.env.get("PSRE_API_KEY") || "").trim();
      const authHeader = (Deno.env.get("PSRE_AUTH_HEADER") || "Authorization").trim();
      const authScheme = (Deno.env.get("PSRE_AUTH_SCHEME") || "Bearer").trim();
      if (apiKey) {
        dlHeaders[authHeader] = authScheme ? `${authScheme} ${apiKey}` : apiKey;
      }
      const dlResp = await fetch(pdfUrl, { headers: dlHeaders });
      if (!dlResp.ok) {
        return errorResponse(
          "PDF_DOWNLOAD_FAILED",
          `Gagal mengunduh PDF dari webhook URL (HTTP ${dlResp.status}).`,
          502,
          cors,
        );
      }
      signedPdfBytes = new Uint8Array(await dlResp.arrayBuffer());
    } else if (["SIGNED", "COMPLETED", "SUCCESS", "DONE"].includes(rawStatus) && (refId || bukti.psre_ref_id)) {
      const polled = await pollPsreSigningStatus(refId || bukti.psre_ref_id);
      if (polled.status === "SIGNED" && polled.signedPdfBytes) {
        signedPdfBytes = polled.signedPdfBytes;
      }
    }

    if (!signedPdfBytes) {
      // Webhook masih melaporkan status antara/pending
      await insertArsipLog(admin, {
        buktiId: bukti.id,
        transaksiId: bukti.transaksi_id,
        channel: "PSRE_SIGN",
        status: "PENDING",
        psreRefId: refId ?? bukti.psre_ref_id,
        metadata: { via: "webhook", raw_status: rawStatus || "PENDING" },
      });
      return jsonResponse(
        { ok: true, status_ttd: "MENUNGGU_TTD_PSRE", no_bukti: bukti.no_bukti },
        202,
        cors,
      );
    }

    if (!hasPdfMagicBytes(signedPdfBytes)) {
      const msg = "File PDF dari webhook PSrE tidak memiliki header %PDF- valid.";
      await markBuktiFailed(admin, bukti.id, bukti.transaksi_id, msg, {
        provider: bukti.psre_provider,
        refId: refId ?? bukti.psre_ref_id,
      });
      return errorResponse("INVALID_PDF", msg, 422, cors);
    }

    const markers = detectPdfSignatureMarkers(signedPdfBytes);
    const signResult: SignPdfResult = {
      status: "SIGNED",
      signatureMode: bukti.signature_mode as SignatureMode,
      provider:
        pickStr(payload, ["provider", "psre_provider", "data.provider"]) ||
        bukti.psre_provider ||
        Deno.env.get("PSRE_PROVIDER") ||
        "PSRE_RESMI",
      signedPdfBytes,
      refId: refId ?? bukti.psre_ref_id,
      certSerial: pickStr(payload, [
        "sertifikat_serial",
        "certificate_serial",
        "cert_serial",
        "data.certificate_serial",
      ]),
      tsaTimestampIso: pickStr(payload, ["tsa_timestamp", "timestamp", "signed_at", "data.tsa_timestamp"]),
      ltvEmbedded: pickBool(payload, ["ltv_embedded", "ltv", "data.ltv_embedded"], markers.hasSubFilterPades),
      byteRangeDetected: markers.hasByteRange,
      httpStatus: 200,
    };

    await insertArsipLog(admin, {
      buktiId: bukti.id,
      transaksiId: bukti.transaksi_id,
      channel: "PSRE_SIGN",
      status: "SUKSES",
      psreRefId: signResult.refId ?? null,
      httpStatus: 200,
      metadata: {
        via: "webhook",
        provider: signResult.provider,
        byte_range_detected: markers.hasByteRange,
        ltv_embedded: signResult.ltvEmbedded,
      },
    });

    const ctx = await fetchTransactionContext(admin, bukti.transaksi_id);
    if (!ctx) {
      return errorResponse("TRX_NOT_FOUND", "Transaksi induk tidak ditemukan.", 404, cors);
    }

    const pipeOut = await finalizeSignedPdfPipeline({
      admin,
      buktiId: bukti.id,
      transaksiId: bukti.transaksi_id,
      noBukti: bukti.no_bukti,
      jenis: ctx.trx.jenis,
      cabangAsal: ctx.trx.cabang_asal,
      tujuanCabang: ctx.trx.tujuan_cabang,
      waktuTerimaIso: ctx.waktuTerimaIso,
      waktuTerbitIso: bukti.waktu_terbit,
      pengajuNama: ctx.pengajuNama,
      penyiapNama: ctx.penyiapNama,
      penerimaNama: ctx.penerimaNama,
      jumlahItem: ctx.jumlahItem,
      totalQty: ctx.totalQty,
      signResult,
      triggeredBy: null,
    });

    return jsonResponse(
      {
        ok: pipeOut.ok,
        no_bukti: bukti.no_bukti,
        status_ttd: pipeOut.statusTtd,
        pdf_sha256: pipeOut.pdfSha256,
        telegram: pipeOut.telegram,
        drive: pipeOut.drive,
        error: pipeOut.errorMessage,
      },
      pipeOut.httpStatus,
      cors,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return errorResponse("WEBHOOK_ERROR", msg, 500, cors);
  }
});