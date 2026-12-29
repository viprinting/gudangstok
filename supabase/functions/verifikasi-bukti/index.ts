import {
  createSupabaseAdmin,
  errorResponse,
  getClientIp,
  getCorsHeaders,
  getOptionalActiveProfile,
  isSha256Hex,
  jsonResponse,
  sha256Hex,
  timingSafeEqualStr,
} from "../_shared/canonical.ts";
import { createSignedDownloadUrl } from "../_shared/storage-telegram-drive.ts";

const EXTERNAL_VERIFICATION_GUIDE = {
  portal_komdigi_url: "https://tte.komdigi.go.id/verifyPDF",
  portal_komdigi_label: "Portal Resmi Verifikasi PDF Komdigi (tte.komdigi.go.id/verifyPDF)",
  langkah_komdigi: [
    "Unduh atau gunakan file PDF asli hasil arsip (bukan hasil foto, screenshot, atau cetak ulang).",
    "Buka https://tte.komdigi.go.id/verifyPDF lalu unggah file PDF tersebut.",
    "Periksa apakah sertifikat elektronik terdaftar aktif pada PSrE Komdigi dan status integritas dokumen utuh.",
  ],
  langkah_adobe: [
    "Buka file PDF menggunakan Adobe Acrobat Reader di desktop.",
    "Klik panel Signatures / Tanda Tangan di sisi kiri dokumen.",
    "Pastikan muncul tanda centang hijau (Document has not been modified since this signature was applied) beserta detail cap waktu TSA dan status LTV.",
  ],
};

const NO_BUKTI_REGEX = /^[A-Z0-9]{2,10}-\d{8}-\d{3,6}$/;
const textEncoder = new TextEncoder();

async function checkRateLimit(
  admin: ReturnType<typeof createSupabaseAdmin>,
  bucketKey: string,
  maxHits: number,
  windowSec: number,
): Promise<{ allowed: boolean; remaining: number; resetAt: string | null }> {
  const { data, error } = await admin.rpc("rpc_cek_rate_limit_verifikasi", {
    p_bucket_key: bucketKey,
    p_max_hits: maxHits,
    p_window_seconds: windowSec,
  });

  if (error || !data) {
    // Fail-open terbatas hanya bila DB rate-limit bermasalah sesaat? Lebih aman log & tolak bila null
    console.error("Rate limit RPC error:", error?.message);
    return { allowed: true, remaining: 1, resetAt: null };
  }

  const obj = data as Record<string, unknown>;
  return {
    allowed: Boolean(obj.allowed),
    remaining: typeof obj.remaining === "number" ? obj.remaining : 0,
    resetAt: typeof obj.reset_at === "string" ? obj.reset_at : null,
  };
}

function buildPublicSafeInvalidResponse(
  alasan: string,
  extra: Record<string, unknown> = {},
) {
  return {
    ok: true,
    status_verifikasi: "TIDAK_VALID",
    mode_akses: "PUBLIK",
    alasan,
    hash_cocok: false,
    ...extra,
    panduan_verifikasi_eksternal: EXTERNAL_VERIFICATION_GUIDE,
  };
}

Deno.serve(async (req: Request) => {
  const cors = getCorsHeaders(req, "VERIFY_CORS_ORIGINS");
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (req.method !== "POST" && req.method !== "GET") {
    return errorResponse("METHOD_NOT_ALLOWED", "Gunakan GET atau POST.", 405, cors);
  }

  try {
    const admin = createSupabaseAdmin();
    const maxHits = Math.max(5, Math.min(Number(Deno.env.get("VERIFY_RATE_LIMIT_MAX") || "30") || 30, 300));
    const windowSec = Math.max(10, Math.min(Number(Deno.env.get("VERIFY_RATE_LIMIT_WINDOW_SEC") || "60") || 60, 600));

    // Hash IP agar tidak menyimpan alamat IP mentah di tabel verifikasi_rate_limit
    const clientIp = getClientIp(req);
    const ipHash = (await sha256Hex(textEncoder.encode(clientIp))).slice(0, 20);
    const rlMain = await checkRateLimit(admin, `ip:${ipHash}`, maxHits, windowSec);
    if (!rlMain.allowed) {
      return jsonResponse(
        {
          ok: false,
          error_code: "RATE_LIMIT_EXCEEDED",
          error: "Terlalu banyak permintaan verifikasi. Tunggu sebentar lalu coba lagi.",
          reset_at: rlMain.resetAt,
        },
        429,
        { ...cors, "Retry-After": String(windowSec) },
      );
    }

    let rawSha: string | null = null;
    let rawNb: string | null = null;
    let rawSig: string | null = null;

    if (req.method === "GET") {
      const url = new URL(req.url);
      rawSha = url.searchParams.get("sha") || url.searchParams.get("pdf_sha256");
      rawNb = url.searchParams.get("nb") || url.searchParams.get("no_bukti");
      rawSig = url.searchParams.get("sig") || url.searchParams.get("signature");
    } else {
      const body = await req.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || typeof body !== "object") {
        return errorResponse("INVALID_JSON", "Payload JSON tidak valid.", 400, cors);
      }
      rawSha = typeof body.pdf_sha256 === "string" ? body.pdf_sha256 : null;
      rawNb = typeof body.no_bukti === "string" ? body.no_bukti : null;
      rawSig = typeof body.sig === "string" ? body.sig : null;
    }

    const cleanSha = rawSha && rawSha.trim() ? rawSha.trim().toLowerCase() : null;
    const cleanNb = rawNb && rawNb.trim() ? rawNb.trim().toUpperCase() : null;
    const cleanSig = rawSig && rawSig.trim() ? rawSig.trim().toLowerCase() : null;

    if (cleanSha !== null && !isSha256Hex(cleanSha)) {
      return errorResponse(
        "INVALID_SHA256_FORMAT",
        "pdf_sha256 wajib berupa 64 karakter heksadesimal.",
        400,
        cors,
      );
    }
    if (cleanNb !== null && !NO_BUKTI_REGEX.test(cleanNb)) {
      return errorResponse(
        "INVALID_NO_BUKTI_FORMAT",
        "Format nomor bukti tidak valid (contoh: PBK-20261229-0001).",
        400,
        cors,
      );
    }
    if (cleanSig !== null && !isSha256Hex(cleanSig)) {
      return errorResponse(
        "INVALID_SIG_FORMAT",
        "Format kode signature QR tidak valid.",
        400,
        cors,
      );
    }

    // Cek login opsional: jika user aktif login, buka mode INTERNAL sesuai role
    const activeProfile = await getOptionalActiveProfile(req, admin);
    const includeInternal = Boolean(activeProfile);
    const isMgr = activeProfile?.role === "kepala_gudang" || activeProfile?.role === "owner";

    // Perlindungan anti-enumerasi: publik DILARANG query no_bukti saja tanpa pdf_sha256 atau sig
    if (!includeInternal && !cleanSha && !(cleanNb && cleanSig)) {
      return errorResponse(
        "ANTI_ENUMERATION_PROOF_REQUIRED",
        "Verifikasi publik wajib menyertakan SHA-256 file PDF atau pasangan Nomor Bukti + signature QR.",
        400,
        cors,
      );
    }

    // Pembatasan ekstra bila publik mengirim tebakan no_bukti tanpa sig
    if (!includeInternal && cleanNb && !cleanSig) {
      const rlNb = await checkRateLimit(admin, `ipnb:${ipHash.slice(0, 12)}:${cleanNb}`, 10, 60);
      if (!rlNb.allowed) {
        return errorResponse(
          "RATE_LIMIT_NO_BUKTI",
          "Terlalu banyak percobaan untuk nomor bukti ini. Coba lagi 1 menit lagi.",
          429,
          { ...cors, "Retry-After": "60" },
        );
      }
    }

    // Jalur A: Verifikasi QR Code / tautan (#/verifikasi?nb=...&sig=...) via constant-time HMAC
    let qrSigCocok: boolean | null = null;
    if (cleanNb && cleanSig && !cleanSha) {
      const { data: rows, error: intErr } = await admin.rpc(
        "rpc_get_bukti_by_no_bukti_internal",
        { p_no_bukti: cleanNb },
      );

      if (intErr) {
        return errorResponse("INTERNAL_ERROR", "Gagal memeriksa bukti QR.", 500, cors);
      }

      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row || typeof row.payload_hmac !== "string") {
        return jsonResponse(
          {
            ok: true,
            status_verifikasi: "TIDAK_DITEMUKAN",
            mode_akses: includeInternal ? "INTERNAL" : "PUBLIK",
            alasan: "NO_BUKTI_TIDAK_TERDAFTAR",
            qr_sig_cocok: false,
            panduan_verifikasi_eksternal: EXTERNAL_VERIFICATION_GUIDE,
          },
          200,
          cors,
        );
      }

      const hmacMatch = timingSafeEqualStr(cleanSig, row.payload_hmac.toLowerCase());
      if (!hmacMatch) {
        return jsonResponse(
          buildPublicSafeInvalidResponse("QR_SIGNATURE_TIDAK_COCOK", {
            mode_akses: includeInternal ? "INTERNAL" : "PUBLIK",
            qr_sig_cocok: false,
          }),
          200,
          cors,
        );
      }
      qrSigCocok = true;
    }

    // Cek kepemilikan jika user login adalah 'staf' dan melakukan pencarian langsung tanpa hash/sig
    if (includeInternal && activeProfile!.role === "staf" && !cleanSha && !cleanSig && cleanNb) {
      const { data: trxCheck } = await admin
        .from("transaksi_stok")
        .select("diajukan_oleh, penerima_id")
        .eq("nomor_bukti", cleanNb)
        .maybeSingle();

      if (
        trxCheck &&
        trxCheck.diajukan_oleh !== activeProfile!.user_id &&
        trxCheck.penerima_id !== activeProfile!.user_id
      ) {
        return errorResponse(
          "FORBIDDEN",
          "Staf hanya dapat membuka detail internal transaksi miliknya.",
          403,
          cors,
        );
      }
    }

    // Panggil RPC terkunci service_role
    const { data: rpcRes, error: rpcErr } = await admin.rpc("rpc_cek_keaslian_bukti_pdf", {
      p_pdf_sha256: cleanSha,
      p_no_bukti: cleanNb,
      p_include_internal: includeInternal,
    });

    if (rpcErr || !rpcRes) {
      return errorResponse("RPC_VERIFY_FAILED", "Gagal menjalankan verifikasi bukti.", 500, cors);
    }

    const result = { ...(rpcRes as Record<string, unknown>) };

    // Bila user login mengunggah PDF sekaligus mengirim sig QR, cocokkan sig secara constant-time pula
    if (cleanSha && cleanNb && cleanSig) {
      const { data: rows } = await admin.rpc("rpc_get_bukti_by_no_bukti_internal", {
        p_no_bukti: cleanNb,
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      qrSigCocok = Boolean(row?.payload_hmac && timingSafeEqualStr(cleanSig, row.payload_hmac.toLowerCase()));
      if (!qrSigCocok && result.status_verifikasi === "VALID") {
        result.status_verifikasi = "TIDAK_VALID";
        result.alasan = "QR_SIGNATURE_TIDAK_COCOK";
      }
    }

    if (qrSigCocok !== null) {
      result.qr_sig_cocok = qrSigCocok;
    }

    // Filter ketat field internal sesuai role
    if (includeInternal) {
      const storagePath = typeof result.storage_path === "string" ? result.storage_path : null;
      const isSigned = result.status_ttd === "SIGNED";

      // Buat signed URL unduh berjangka pendek (120 detik) bagi pengguna login yang berwenang
      const allowDownload =
        Boolean(storagePath && isSigned) &&
        (isMgr ||
          (activeProfile!.role === "staf" &&
            result.transaksi_id &&
            await (async () => {
              const { data: t } = await admin
                .from("transaksi_stok")
                .select("diajukan_oleh, penerima_id")
                .eq("id", result.transaksi_id as string)
                .maybeSingle();
              return Boolean(
                t && (t.diajukan_oleh === activeProfile!.user_id || t.penerima_id === activeProfile!.user_id),
              );
            })()));

      if (allowDownload && storagePath) {
        result.signed_url = await createSignedDownloadUrl(admin, storagePath, 120).catch(() => null);
        result.signed_url_expires_in = 120;
      }

      // log_mutasi_last_hash & storage_path mentah HANYA untuk kepala_gudang / owner
      if (!isMgr) {
        delete result.log_mutasi_last_hash;
        delete result.storage_path;
      }
    } else {
      // Lapisan pengamanan ganda: pastikan field rahasia tidak pernah lolos ke mode PUBLIK
      delete result.canonical_payload;
      delete result.payload_hmac;
      delete result.log_mutasi_last_hash;
      delete result.storage_path;
      delete result.signed_url;
      delete result.drive_web_url;
      delete result.petugas_lengkap;
      delete result.arsip;
    }

    return jsonResponse(
      {
        ok: true,
        ...result,
        panduan_verifikasi_eksternal: EXTERNAL_VERIFICATION_GUIDE,
      },
      200,
      cors,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return errorResponse("VERIFY_ERROR", msg, 500, cors);
  }
});