import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  bytesToBase64,
  escapeHtml,
  formatWitaDateTime,
  formatWitaPeriodeYm,
  sanitizeFileNamePart,
  shortenHex,
  type SignatureMode,
} from "./canonical.ts";

export const ARSIP_BUCKET = "arsip-bukti-stok";

export type ArsipChannel =
  | "STORAGE"
  | "TELEGRAM"
  | "TELEGRAM_DRAFT"
  | "GOOGLE_DRIVE"
  | "PSRE_SIGN";

export type ArsipStatus = "PENDING" | "SUKSES" | "GAGAL";

export interface StorageUploadResult {
  ok: boolean;
  storagePath: string;
  httpStatus?: number;
  errorMessage?: string | null;
}

export interface TelegramSendResult {
  ok: boolean;
  messageId?: string | null;
  httpStatus?: number;
  errorMessage?: string | null;
}

export interface DriveArchiveResult {
  ok: boolean;
  alreadyExisted?: boolean;
  driveFileId?: string | null;
  driveWebUrl?: string | null;
  folderPath?: string | null;
  storedSha256?: string | null;
  httpStatus?: number;
  errorMessage?: string | null;
}

export function buildStoragePath(
  noBukti: string,
  refDate: string | Date = new Date(),
  suffix = "FINAL",
): string {
  const ym = formatWitaPeriodeYm(refDate);
  const safeNb = sanitizeFileNamePart(noBukti, 40).toUpperCase();
  const safeSuf = sanitizeFileNamePart(suffix, 16).toUpperCase();
  return `${ym}/${safeNb}_${safeSuf}.pdf`;
}

export async function uploadPdfToStorage(
  admin: SupabaseClient,
  storagePath: string,
  pdfBytes: Uint8Array,
  upsert = false,
): Promise<StorageUploadResult> {
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy.buffer as ArrayBuffer], { type: "application/pdf" });

  const { error } = await admin.storage.from(ARSIP_BUCKET).upload(storagePath, blob, {
    contentType: "application/pdf",
    cacheControl: "31536000",
    upsert,
  });

  if (error) {
    // Jika file sudah ada saat retry/idempotensi (upsert=false), anggap gagal eksplisit agar tidak menimpa
    return {
      ok: false,
      storagePath,
      errorMessage: error.message || "Gagal mengunggah PDF ke Storage privat.",
    };
  }

  return { ok: true, storagePath, httpStatus: 200 };
}

export async function downloadPdfFromStorage(
  admin: SupabaseClient,
  storagePath: string,
): Promise<Uint8Array> {
  const { data, error } = await admin.storage.from(ARSIP_BUCKET).download(storagePath);
  if (error || !data) {
    throw new Error(error?.message || `Gagal mengunduh file arsip '${storagePath}' dari Storage.`);
  }
  return new Uint8Array(await data.arrayBuffer());
}

export async function createSignedDownloadUrl(
  admin: SupabaseClient,
  storagePath: string,
  expiresInSeconds = 120,
): Promise<string> {
  const ttl = Math.max(30, Math.min(expiresInSeconds, 600));
  const { data, error } = await admin.storage
    .from(ARSIP_BUCKET)
    .createSignedUrl(storagePath, ttl, { download: true });

  if (error || !data?.signedUrl) {
    throw new Error(error?.message || "Gagal membuat signed URL unduhan PDF.");
  }
  return data.signedUrl;
}

export function buildTelegramProofCaption(params: {
  noBukti: string;
  jenis: string;
  cabangAsal: string;
  tujuanCabang: string;
  waktuTerimaIso: string;
  pengajuNama: string;
  penyiapNama: string;
  penerimaNama: string;
  jumlahItem: number;
  totalQty: number;
  signatureMode: SignatureMode;
  psreProvider?: string | null;
  pdfSha256: string;
  isDraft?: boolean;
}): string {
  const header = params.isDraft
    ? `<b>[DRAFT - BELUM DITANDATANGANI]</b>`
    : `<b>[BUKTI SERAH-TERIMA TERVERIFIKASI]</b>`;
  const modeLine = params.isDraft
    ? "DRAFT (tanpa tanda tangan digital)"
    : params.signatureMode === "PSRE_RESMI"
      ? `PSrE Resmi (${escapeHtml(params.psreProvider || "Komdigi")})`
      : "INTERNAL / BELUM TERSERTIFIKASI PSrE";

  const lines = [
    header,
    `No. Bukti: <code>${escapeHtml(params.noBukti)}</code>`,
    `Jenis: ${escapeHtml(params.jenis)}`,
    `Rute: ${escapeHtml(params.cabangAsal)} -> ${escapeHtml(params.tujuanCabang)}`,
    `Waktu: ${escapeHtml(formatWitaDateTime(params.waktuTerimaIso))}`,
    `Pengaju: ${escapeHtml(params.pengajuNama)}`,
    `Kepala Gudang: ${escapeHtml(params.penyiapNama)}`,
    `Penerima: ${escapeHtml(params.penerimaNama)}`,
    `Ringkasan: ${params.jumlahItem} jenis / ${params.totalQty} total qty`,
    `Status TTD: ${modeLine}`,
  ];

  if (!params.isDraft && params.pdfSha256) {
    lines.push(`SHA-256: <code>${escapeHtml(shortenHex(params.pdfSha256, 12, 10))}</code>`);
  }

  return lines.join("\n").slice(0, 1020);
}

export async function sendPdfToTelegram(params: {
  pdfBytes: Uint8Array;
  fileName: string;
  captionHtml: string;
  chatId?: string;
}): Promise<TelegramSendResult> {
  const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
  const chatId = (params.chatId || Deno.env.get("TELEGRAM_CHAT_ID") || "").trim();

  if (!botToken || !chatId) {
    return {
      ok: false,
      errorMessage: "TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum diset di Supabase Secrets.",
    };
  }

  const copy = new Uint8Array(params.pdfBytes.byteLength);
  copy.set(params.pdfBytes);
  const pdfBlob = new Blob([copy.buffer as ArrayBuffer], { type: "application/pdf" });

  // WAJIB sendDocument (bukan sendPhoto) agar byte file & signature PAdES tidak terkompresi/rusak
  const fd = new FormData();
  fd.append("chat_id", chatId);
  fd.append("caption", params.captionHtml.slice(0, 1020));
  fd.append("parse_mode", "HTML");
  fd.append("document", pdfBlob, params.fileName);

  const url = `https://api.telegram.org/bot${botToken}/sendDocument`;
  const resp = await fetch(url, { method: "POST", body: fd });
  const rawJson = (await resp.json().catch(() => null)) as Record<string, unknown> | null;

  if (!resp.ok || !rawJson || rawJson.ok !== true) {
    const desc =
      (rawJson && typeof rawJson.description === "string" && rawJson.description) ||
      `HTTP ${resp.status}`;
    return {
      ok: false,
      httpStatus: resp.status,
      errorMessage: `Telegram sendDocument gagal: ${desc}`,
    };
  }

  const resultObj = rawJson.result as Record<string, unknown> | undefined;
  const msgId = resultObj?.message_id !== undefined ? String(resultObj.message_id) : null;
  return {
    ok: true,
    messageId: msgId,
    httpStatus: resp.status,
  };
}

export async function sendTextToTelegram(
  textHtml: string,
  chatIdOverride?: string,
): Promise<TelegramSendResult> {
  const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
  const chatId = (chatIdOverride || Deno.env.get("TELEGRAM_CHAT_ID") || "").trim();
  if (!botToken || !chatId) {
    return {
      ok: false,
      errorMessage: "TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum diset di Supabase Secrets.",
    };
  }

  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: textHtml.slice(0, 4000),
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  const rawJson = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
  if (!resp.ok || !rawJson || rawJson.ok !== true) {
    const desc =
      (rawJson && typeof rawJson.description === "string" && rawJson.description) ||
      `HTTP ${resp.status}`;
    return { ok: false, httpStatus: resp.status, errorMessage: `Telegram sendMessage gagal: ${desc}` };
  }

  const resultObj = rawJson.result as Record<string, unknown> | undefined;
  return {
    ok: true,
    messageId: resultObj?.message_id !== undefined ? String(resultObj.message_id) : null,
    httpStatus: resp.status,
  };
}

export async function archivePdfToGoogleDrive(params: {
  pdfBytes: Uint8Array;
  fileName: string;
  noBukti: string;
  expectedSha256: string;
  signatureMode: SignatureMode;
  periodeYm?: string;
}): Promise<DriveArchiveResult> {
  const endpoint = (Deno.env.get("GOOGLE_DRIVE_ENDPOINT") || "").trim();
  const secret = (Deno.env.get("GOOGLE_DRIVE_SECRET") || "").trim();

  if (!endpoint || !secret) {
    return {
      ok: false,
      errorMessage: "GOOGLE_DRIVE_ENDPOINT atau GOOGLE_DRIVE_SECRET belum diset di Supabase Secrets.",
    };
  }

  const payload = {
    action: "upload_pdf",
    secret,
    no_bukti: params.noBukti,
    file_name: params.fileName,
    periode_ym: params.periodeYm || formatWitaPeriodeYm(new Date()),
    signature_mode: params.signatureMode,
    expected_sha256: params.expectedSha256.toLowerCase(),
    deduplicate: true,
    file_base64: bytesToBase64(params.pdfBytes),
  };

  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    redirect: "follow",
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    return {
      ok: false,
      httpStatus: resp.status,
      errorMessage: `Endpoint Google Drive HTTP ${resp.status}: ${errText.slice(0, 300)}`,
    };
  }

  let body: Record<string, unknown>;
  try {
    body = (await resp.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      httpStatus: resp.status,
      errorMessage: "Respons Google Apps Script bukan JSON valid (cek URL /exec & izin Web App).",
    };
  }

  if (body.ok !== true) {
    const errCode = typeof body.error_code === "string" ? body.error_code : "DRIVE_ERROR";
    const errMsg = typeof body.error === "string" ? body.error : "Upload Google Drive ditolak.";
    return {
      ok: false,
      httpStatus: typeof body.http_hint === "number" ? body.http_hint : resp.status,
      errorMessage: `${errCode}: ${errMsg}`,
    };
  }

  const storedSha =
    typeof body.stored_sha256 === "string" ? body.stored_sha256.toLowerCase() : null;
  const mime = typeof body.mime_type === "string" ? body.mime_type : "";
  if (mime !== "application/pdf" || body.integrity_verified !== true || storedSha !== params.expectedSha256.toLowerCase()) {
    return {
      ok: false,
      httpStatus: 500,
      storedSha256: storedSha,
      errorMessage:
        `Verifikasi integritas Drive gagal (mime=${mime}, stored_sha=${storedSha || "kosong"}).`,
    };
  }

  return {
    ok: true,
    alreadyExisted: Boolean(body.already_existed),
    driveFileId: typeof body.drive_file_id === "string" ? body.drive_file_id : null,
    driveWebUrl: typeof body.drive_web_url === "string" ? body.drive_web_url : null,
    folderPath: typeof body.folder_path === "string" ? body.folder_path : null,
    storedSha256: storedSha,
    httpStatus: resp.status,
  };
}

export async function insertArsipLog(
  admin: SupabaseClient,
  entry: {
    buktiId?: string | null;
    transaksiId: string;
    channel: ArsipChannel;
    status: ArsipStatus;
    telegramMessageId?: string | null;
    driveFileId?: string | null;
    driveWebUrl?: string | null;
    storagePath?: string | null;
    psreRefId?: string | null;
    httpStatus?: number | null;
    errorMessage?: string | null;
    metadata?: Record<string, unknown>;
    triggeredBy?: string | null;
  },
): Promise<void> {
  const { count } = await admin
    .from("arsip_dokumen_stok_log")
    .select("id", { count: "exact", head: true })
    .eq("transaksi_id", entry.transaksiId)
    .eq("channel", entry.channel);

  const attemptNo = (count ?? 0) + 1;

  const { error } = await admin.from("arsip_dokumen_stok_log").insert({
    bukti_id: entry.buktiId ?? null,
    transaksi_id: entry.transaksiId,
    channel: entry.channel,
    status: entry.status,
    attempt_no: attemptNo,
    telegram_message_id: entry.telegramMessageId ?? null,
    drive_file_id: entry.driveFileId ?? null,
    drive_web_url: entry.driveWebUrl ?? null,
    storage_path: entry.storagePath ?? null,
    psre_ref_id: entry.psreRefId ?? null,
    http_status: entry.httpStatus ?? null,
    error_message: entry.errorMessage ? entry.errorMessage.slice(0, 1000) : null,
    metadata: entry.metadata ?? {},
    triggered_by: entry.triggeredBy ?? null,
  });

  if (error) {
    console.error("Gagal menulis arsip_dokumen_stok_log:", error.message);
  }
}