import {
  base64ToBytes,
  bytesToBase64,
  detectPdfSignatureMarkers,
  hasPdfMagicBytes,
  hmacSha256Hex,
  timingSafeEqualStr,
  type SignatureMode,
} from "./canonical.ts";
import type { SignaturePlacement } from "./pdf-builder.ts";

export interface SignPdfRequest {
  pdfBytes: Uint8Array;
  fileName: string;
  noBukti: string;
  transaksiId: string;
  signaturePlacement: SignaturePlacement;
  idempotencyKey: string;
}

export interface SignPdfResult {
  status: "SIGNED" | "MENUNGGU_TTD_PSRE" | "GAGAL_TTD";
  signatureMode: SignatureMode;
  provider: string;
  signedPdfBytes?: Uint8Array;
  refId?: string | null;
  certSerial?: string | null;
  tsaTimestampIso?: string | null;
  ltvEmbedded: boolean;
  emeteraiSerial?: string | null;
  byteRangeDetected: boolean;
  httpStatus?: number;
  errorMessage?: string | null;
  rawMeta?: Record<string, unknown>;
}

export interface EMeteraiRequest {
  noBukti: string;
  transaksiId: string;
  nilaiDokumenIdr?: number;
}

export interface EMeteraiResult {
  applied: boolean;
  pdfBytes: Uint8Array;
  serial?: string | null;
  note?: string;
}

export function getConfiguredSignatureMode(): SignatureMode {
  const raw = (Deno.env.get("SIGNATURE_MODE") || "SELF_SIGNED_DEMO").trim().toUpperCase();
  if (raw === "PSRE_RESMI") return "PSRE_RESMI";
  return "SELF_SIGNED_DEMO";
}

export function getSignatureModeLabel(mode: SignatureMode): string {
  return mode === "PSRE_RESMI"
    ? "PSrE RESMI (TERTANDATANGANI SECARA ELEKTRONIK)"
    : "INTERNAL / BELUM TERSERTIFIKASI PSrE";
}

function buildAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const apiKey = (Deno.env.get("PSRE_API_KEY") || "").trim();
  const authHeader = (Deno.env.get("PSRE_AUTH_HEADER") || "Authorization").trim();
  const authScheme = (Deno.env.get("PSRE_AUTH_SCHEME") || "Bearer").trim();
  const clientId = (Deno.env.get("PSRE_CLIENT_ID") || "").trim();
  const clientSecret = (Deno.env.get("PSRE_CLIENT_SECRET") || "").trim();

  if (apiKey) {
    headers[authHeader] = authScheme ? `${authScheme} ${apiKey}` : apiKey;
  }
  if (clientId) {
    headers["X-Client-Id"] = clientId;
  }
  if (clientSecret) {
    headers["X-Client-Secret"] = clientSecret;
  }
  return headers;
}

function joinUrl(baseUrl: string, path: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const cleanPath = path.trim().startsWith("/") ? path.trim() : "/" + path.trim();
  return cleanBase + cleanPath;
}

function pickString(obj: Record<string, unknown>, paths: string[]): string | null {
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

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function parsePsreApiResponse(
  resp: Response,
  provider: string,
  mode: SignatureMode,
): Promise<SignPdfResult> {
  const contentType = (resp.headers.get("content-type") || "").toLowerCase();
  const timeoutMs = Number(Deno.env.get("PSRE_TIMEOUT_MS") || "45000") || 45000;

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    return {
      status: "GAGAL_TTD",
      signatureMode: mode,
      provider,
      ltvEmbedded: false,
      byteRangeDetected: false,
      httpStatus: resp.status,
      errorMessage: `HTTP ${resp.status} dari penyedia TTD: ${errText.slice(0, 400)}`,
    };
  }

  // Respons langsung biner PDF
  if (contentType.includes("application/pdf")) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (!hasPdfMagicBytes(buf)) {
      return {
        status: "GAGAL_TTD",
        signatureMode: mode,
        provider,
        ltvEmbedded: false,
        byteRangeDetected: false,
        httpStatus: resp.status,
        errorMessage: "Respons biner dari penyedia TTD tidak memiliki header %PDF- valid.",
      };
    }
    const markers = detectPdfSignatureMarkers(buf);
    return {
      status: "SIGNED",
      signatureMode: mode,
      provider,
      signedPdfBytes: buf,
      refId: resp.headers.get("x-psre-ref-id") || resp.headers.get("x-request-id"),
      certSerial: resp.headers.get("x-cert-serial"),
      tsaTimestampIso: resp.headers.get("x-tsa-timestamp"),
      ltvEmbedded: resp.headers.get("x-ltv-embedded") === "true" || markers.hasSubFilterPades,
      byteRangeDetected: markers.hasByteRange,
      httpStatus: resp.status,
      rawMeta: { content_type: contentType, markers },
    };
  }

  // Respons JSON (sinkron base64 / URL unduh / asinkron MENUNGGU_TTD_PSRE)
  let body: Record<string, unknown>;
  try {
    body = (await resp.json()) as Record<string, unknown>;
  } catch {
    return {
      status: "GAGAL_TTD",
      signatureMode: mode,
      provider,
      ltvEmbedded: false,
      byteRangeDetected: false,
      httpStatus: resp.status,
      errorMessage: "Respons penyedia TTD bukan application/pdf maupun JSON valid.",
    };
  }

  const refId = pickString(body, [
    "ref_id",
    "psre_ref_id",
    "request_id",
    "transaction_id",
    "document_id",
    "data.ref_id",
    "data.document_id",
    "data.request_id",
  ]);
  const certSerial = pickString(body, [
    "sertifikat_serial",
    "certificate_serial",
    "cert_serial",
    "data.certificate_serial",
    "data.cert_serial",
  ]);
  const tsaTimestamp = pickString(body, [
    "tsa_timestamp",
    "timestamp",
    "signed_at",
    "data.tsa_timestamp",
    "data.signed_at",
  ]);
  const ltvEmbedded = pickBool(body, ["ltv_embedded", "ltv", "data.ltv_embedded"], false);
  const rawStatus = (pickString(body, ["status", "state", "data.status"]) || "").toUpperCase();

  // Cek apakah PDF sudah tersedia langsung sebagai base64
  const pdfB64 = pickString(body, [
    "signed_pdf_base64",
    "pdf_base64",
    "document_base64",
    "file_base64",
    "data.signed_pdf_base64",
    "data.pdf_base64",
    "data.document_base64",
  ]);

  if (pdfB64) {
    const pdfBytes = base64ToBytes(pdfB64);
    if (!hasPdfMagicBytes(pdfBytes)) {
      return {
        status: "GAGAL_TTD",
        signatureMode: mode,
        provider,
        refId,
        ltvEmbedded: false,
        byteRangeDetected: false,
        httpStatus: resp.status,
        errorMessage: "Field signed_pdf_base64 bukan file PDF valid.",
      };
    }
    const markers = detectPdfSignatureMarkers(pdfBytes);
    return {
      status: "SIGNED",
      signatureMode: mode,
      provider,
      signedPdfBytes: pdfBytes,
      refId,
      certSerial,
      tsaTimestampIso: tsaTimestamp,
      ltvEmbedded: ltvEmbedded || markers.hasSubFilterPades,
      byteRangeDetected: markers.hasByteRange,
      httpStatus: resp.status,
      rawMeta: { markers, raw_status: rawStatus || "SIGNED" },
    };
  }

  // Cek apakah PDF tersedia lewat URL unduhan sementara
  const signedPdfUrl = pickString(body, [
    "signed_pdf_url",
    "download_url",
    "data.signed_pdf_url",
    "data.download_url",
  ]);
  if (signedPdfUrl) {
    const dlResp = await fetchWithTimeout(signedPdfUrl, { headers: buildAuthHeaders() }, timeoutMs);
    if (!dlResp.ok) {
      return {
        status: "GAGAL_TTD",
        signatureMode: mode,
        provider,
        refId,
        ltvEmbedded: false,
        byteRangeDetected: false,
        httpStatus: dlResp.status,
        errorMessage: `Gagal mengunduh PDF bertanda tangan dari provider (HTTP ${dlResp.status}).`,
      };
    }
    const pdfBytes = new Uint8Array(await dlResp.arrayBuffer());
    if (!hasPdfMagicBytes(pdfBytes)) {
      return {
        status: "GAGAL_TTD",
        signatureMode: mode,
        provider,
        refId,
        ltvEmbedded: false,
        byteRangeDetected: false,
        httpStatus: dlResp.status,
        errorMessage: "File dari signed_pdf_url bukan PDF valid (%PDF- tidak ditemukan).",
      };
    }
    const markers = detectPdfSignatureMarkers(pdfBytes);
    return {
      status: "SIGNED",
      signatureMode: mode,
      provider,
      signedPdfBytes: pdfBytes,
      refId,
      certSerial,
      tsaTimestampIso: tsaTimestamp,
      ltvEmbedded: ltvEmbedded || markers.hasSubFilterPades,
      byteRangeDetected: markers.hasByteRange,
      httpStatus: resp.status,
      rawMeta: { markers, fetched_from_url: true, raw_status: rawStatus || "SIGNED" },
    };
  }

  // Alur asinkron (HTTP 202 atau status antrian/pending)
  if (
    resp.status === 202 ||
    ["PENDING", "PROCESSING", "QUEUED", "WAITING", "MENUNGGU", "MENUNGGU_TTD_PSRE", "IN_PROGRESS"].includes(
      rawStatus,
    )
  ) {
    return {
      status: "MENUNGGU_TTD_PSRE",
      signatureMode: mode,
      provider,
      refId,
      ltvEmbedded: false,
      byteRangeDetected: false,
      httpStatus: resp.status,
      rawMeta: { raw_status: rawStatus || "PENDING" },
    };
  }

  const errMsg =
    pickString(body, ["error", "message", "error_message", "data.message"]) ||
    "Respons PSrE tidak berisi PDF bertanda tangan maupun status asinkron yang dikenali.";

  return {
    status: "GAGAL_TTD",
    signatureMode: mode,
    provider,
    refId,
    ltvEmbedded: false,
    byteRangeDetected: false,
    httpStatus: resp.status,
    errorMessage: errMsg,
    rawMeta: { raw_status: rawStatus },
  };
}

async function signWithPsreResmi(req: SignPdfRequest): Promise<SignPdfResult> {
  const provider = (Deno.env.get("PSRE_PROVIDER") || "PSRE_RESMI_CONFIGURED").trim();
  const baseUrl = (Deno.env.get("PSRE_API_BASE_URL") || "").trim();
  const signPath = (Deno.env.get("PSRE_SIGN_PATH") || "/sign").trim();
  const format = (Deno.env.get("PSRE_REQUEST_FORMAT") || "json_base64").trim().toLowerCase();
  const timeoutMs = Number(Deno.env.get("PSRE_TIMEOUT_MS") || "45000") || 45000;

  if (!baseUrl) {
    return {
      status: "GAGAL_TTD",
      signatureMode: "PSRE_RESMI",
      provider,
      ltvEmbedded: false,
      byteRangeDetected: false,
      errorMessage:
        "SIGNATURE_MODE=PSRE_RESMI tetapi PSRE_API_BASE_URL belum dikonfigurasi di Supabase Secrets.",
    };
  }

  const url = joinUrl(baseUrl, signPath);
  const authHeaders = buildAuthHeaders();
  const enableLtv = (Deno.env.get("PSRE_REQUIRE_LTV") || "true").toLowerCase() !== "false";
  const enableAppearance =
    (Deno.env.get("PSRE_SIGNATURE_APPEARANCE") || "true").toLowerCase() !== "false";
  const tsaUrl = (Deno.env.get("TSA_URL") || "").trim() || null;
  const sealId = (Deno.env.get("PSRE_SEAL_ID") || "").trim() || null;
  const signerEmail = (Deno.env.get("PSRE_SIGNER_EMAIL") || "").trim() || null;
  const location = (Deno.env.get("PSRE_SIGN_LOCATION") || "Makassar, Sulawesi Selatan").trim();
  const reason = `Pengesahan Segel Elektronik Bukti Stok ${req.noBukti}`;

  let resp: Response;
  if (format === "multipart") {
    const fd = new FormData();
    const copy = new Uint8Array(req.pdfBytes.byteLength);
    copy.set(req.pdfBytes);
    fd.append("file", new Blob([copy.buffer as ArrayBuffer], { type: "application/pdf" }), req.fileName);
    fd.append("no_bukti", req.noBukti);
    fd.append("transaksi_id", req.transaksiId);
    fd.append("reason", reason);
    fd.append("location", location);
    fd.append("enable_ltv", String(enableLtv));
    fd.append("enable_tsa", String(Boolean(tsaUrl || true)));
    fd.append("pades_level", enableLtv ? "B-LT" : "B-T");
    fd.append("signature_box", JSON.stringify(req.signaturePlacement));
    if (tsaUrl) fd.append("tsa_url", tsaUrl);
    if (sealId) fd.append("seal_id", sealId);
    if (signerEmail) fd.append("signer_email", signerEmail);

    resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          ...authHeaders,
          "Idempotency-Key": req.idempotencyKey,
        },
        body: fd,
      },
      timeoutMs,
    );
  } else {
    const payload = {
      file_name: req.fileName,
      no_bukti: req.noBukti,
      transaksi_id: req.transaksiId,
      idempotency_key: req.idempotencyKey,
      seal_type: "ELECTRONIC_SEAL",
      seal_id: sealId,
      signer_email: signerEmail,
      reason,
      location,
      signature_standard: "PAdES",
      pades_level: enableLtv ? "B-LT" : "B-T",
      enable_ltv: enableLtv,
      enable_tsa: true,
      tsa_url: tsaUrl,
      visible_signature: enableAppearance,
      signature_box: req.signaturePlacement,
      pdf_base64: bytesToBase64(req.pdfBytes),
    };

    resp = await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders,
          "Idempotency-Key": req.idempotencyKey,
        },
        body: JSON.stringify(payload),
      },
      timeoutMs,
    );
  }

  return await parsePsreApiResponse(resp, provider, "PSRE_RESMI");
}

async function signWithSelfSignedDemo(req: SignPdfRequest): Promise<SignPdfResult> {
  const signerUrl = (Deno.env.get("SELF_SIGNED_SIGNER_URL") || "").trim();
  const signerSecret = (Deno.env.get("SELF_SIGNED_SIGNER_SECRET") || "").trim();
  const allowUnsignedDev =
    (Deno.env.get("ALLOW_UNSIGNED_DEMO_PDF") || "false").trim().toLowerCase() === "true";
  const timeoutMs = Number(Deno.env.get("PSRE_TIMEOUT_MS") || "30000") || 30000;

  // Opsi 1: Microservice Node.js PKCS#12/PAdES lokal untuk dev/internal
  if (signerUrl) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (signerSecret) headers["X-Signer-Secret"] = signerSecret;

    const resp = await fetchWithTimeout(
      signerUrl,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          file_name: req.fileName,
          no_bukti: req.noBukti,
          reason: `Segel Internal Demo ${req.noBukti} (BELUM TERSERTIFIKASI PSrE)`,
          location: "Makassar - Internal Demo",
          signature_box: req.signaturePlacement,
          tsa_url: (Deno.env.get("TSA_URL") || "").trim() || null,
          pdf_base64: bytesToBase64(req.pdfBytes),
        }),
      },
      timeoutMs,
    );

    const parsed = await parsePsreApiResponse(resp, "SELF_SIGNED_NODE_DEMO", "SELF_SIGNED_DEMO");
    if (parsed.status === "SIGNED" && !parsed.byteRangeDetected) {
      return {
        ...parsed,
        status: "GAGAL_TTD",
        errorMessage:
          "Microservice SELF_SIGNED_SIGNER_URL mengembalikan PDF tanpa dictionary PAdES /ByteRange.",
      };
    }
    return parsed;
  }

  // Opsi 2: Preview PDF berlabel tegas INTERNAL / BELUM TERSERTIFIKASI PSrE (hanya jika diaktifkan eksplisit)
  if (allowUnsignedDev) {
    return {
      status: "SIGNED",
      signatureMode: "SELF_SIGNED_DEMO",
      provider: "INTERNAL_DEMO_NO_PKI",
      signedPdfBytes: req.pdfBytes,
      refId: `DEMO-${req.noBukti}`,
      certSerial: null,
      tsaTimestampIso: null,
      ltvEmbedded: false,
      byteRangeDetected: false,
      rawMeta: {
        warning:
          "ALLOW_UNSIGNED_DEMO_PDF=true aktif. Tidak ada tanda tangan PKCS#7/ByteRange karena runtime Deno Edge Function tidak menjalankan OpenSSL/PKCS#12 tanpa microservice eksternal.",
      },
    };
  }

  return {
    status: "GAGAL_TTD",
    signatureMode: "SELF_SIGNED_DEMO",
    provider: "SELF_SIGNED_DEMO",
    ltvEmbedded: false,
    byteRangeDetected: false,
    errorMessage:
      "SELF_SIGNED_SIGNER_URL belum diatur. Runtime Deno Edge Functions tidak menyusun CMS/PKCS#7 PAdES (.p12) + LTV penuh secara native. Atur SELF_SIGNED_SIGNER_URL ke microservice Node.js penandatangan, atau set ALLOW_UNSIGNED_DEMO_PDF=true khusus pengujian alur UI, atau beralih ke SIGNATURE_MODE=PSRE_RESMI.",
  };
}

export async function signPdfWithAdapter(req: SignPdfRequest): Promise<SignPdfResult> {
  const mode = getConfiguredSignatureMode();
  if (mode === "PSRE_RESMI") {
    return await signWithPsreResmi(req);
  }
  return await signWithSelfSignedDemo(req);
}

export async function pollPsreSigningStatus(refId: string): Promise<SignPdfResult> {
  const mode = getConfiguredSignatureMode();
  const provider = (Deno.env.get("PSRE_PROVIDER") || "PSRE_RESMI_CONFIGURED").trim();
  const baseUrl = (Deno.env.get("PSRE_API_BASE_URL") || "").trim();
  const statusTpl = (Deno.env.get("PSRE_STATUS_PATH") || "/status/{ref_id}").trim();
  const timeoutMs = Number(Deno.env.get("PSRE_TIMEOUT_MS") || "30000") || 30000;

  if (!baseUrl) {
    return {
      status: "GAGAL_TTD",
      signatureMode: mode,
      provider,
      refId,
      ltvEmbedded: false,
      byteRangeDetected: false,
      errorMessage: "PSRE_API_BASE_URL belum dikonfigurasi untuk polling status.",
    };
  }

  const path = statusTpl.replace("{ref_id}", encodeURIComponent(refId));
  const url = joinUrl(baseUrl, path);
  const resp = await fetchWithTimeout(url, { method: "GET", headers: buildAuthHeaders() }, timeoutMs);
  return await parsePsreApiResponse(resp, provider, mode);
}

export async function applyEMeteraiHookIfEnabled(
  pdfBytes: Uint8Array,
  meta: EMeteraiRequest,
): Promise<EMeteraiResult> {
  const enabled = (Deno.env.get("EMETERAI_ENABLED") || "false").trim().toLowerCase() === "true";
  if (!enabled) {
    return { applied: false, pdfBytes, serial: null, note: "EMETERAI_ENABLED=false" };
  }

  const endpoint = (Deno.env.get("EMETERAI_API_URL") || "").trim();
  const apiKey = (Deno.env.get("EMETERAI_API_KEY") || "").trim();
  if (!endpoint || !apiKey) {
    throw new Error("EMETERAI_ENABLED=true tetapi EMETERAI_API_URL atau EMETERAI_API_KEY kosong.");
  }

  const resp = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        no_bukti: meta.noBukti,
        transaksi_id: meta.transaksiId,
        nilai_dokumen_idr: meta.nilaiDokumenIdr ?? 0,
        pdf_base64: bytesToBase64(pdfBytes),
      }),
    },
    45000,
  );

  if (!resp.ok) {
    const t = await resp.text().catch(() => "");
    throw new Error(`Pembubuhan e-Meterai gagal (HTTP ${resp.status}): ${t.slice(0, 300)}`);
  }

  const body = (await resp.json()) as Record<string, unknown>;
  const stampedB64 = pickString(body, ["stamped_pdf_base64", "pdf_base64", "data.pdf_base64"]);
  if (!stampedB64) {
    throw new Error("Respons API e-Meterai tidak mengembalikan PDF ter-meterai.");
  }

  const stampedBytes = base64ToBytes(stampedB64);
  if (!hasPdfMagicBytes(stampedBytes)) {
    throw new Error("Hasil e-Meterai bukan PDF valid.");
  }

  return {
    applied: true,
    pdfBytes: stampedBytes,
    serial: pickString(body, ["serial_number", "emeterai_serial", "data.serial_number"]),
  };
}

export async function verifyPsreWebhookSignature(
  req: Request,
  rawBody: string,
): Promise<boolean> {
  const secret = (Deno.env.get("PSRE_WEBHOOK_SECRET") || "").trim();
  if (!secret || secret.length < 16) return false;

  // Dukung header HMAC (x-psre-signature) maupun Bearer secret header
  const sigHeader = (
    req.headers.get("x-psre-signature") ||
    req.headers.get("x-webhook-signature") ||
    ""
  ).trim();

  if (sigHeader) {
    const cleanSig = sigHeader.replace(/^sha256=/i, "").toLowerCase();
    const expected = await hmacSha256Hex(rawBody, secret);
    return timingSafeEqualStr(cleanSig, expected);
  }

  const authHeader = (req.headers.get("authorization") || "").trim();
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const providedToken = authHeader.slice(7).trim();
    return timingSafeEqualStr(providedToken, secret);
  }

  return false;
}