import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export const WITA_TIMEZONE = "Asia/Makassar";

export type GudangRole = "staf" | "kepala_gudang" | "owner";
export type SignatureMode = "PSRE_RESMI" | "SELF_SIGNED_DEMO";

export interface CanonicalItemInput {
  barang_id: string;
  sku: string;
  nama_barang: string;
  qty_diminta: number | string;
  qty_fisik: number | string;
  qty_diterima: number | string;
  satuan: string;
  catatan_selisih?: string | null;
}

export interface CanonicalItemSorted {
  barang_id: string;
  sku: string;
  qty_diminta: number;
  qty_fisik: number;
  qty_diterima: number;
  satuan: string;
}

export interface CanonicalProofPayload {
  no_bukti: string;
  transaksi_id: string;
  waktu_terima_iso: string;
  pengaju_id: string | null;
  kepala_gudang_id: string | null;
  penerima_id: string | null;
  items_sorted: CanonicalItemSorted[];
}

export interface ActiveGudangProfile {
  user_id: string;
  nama_lengkap: string;
  role: GudangRole;
  cabang: string;
  aktif: boolean;
  email: string | null;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("latin1");

export function toNumber(val: number | string | null | undefined): number {
  const n = typeof val === "number" ? val : Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function formatWitaDateTime(input: string | Date | null | undefined): string {
  if (!input) return "-";
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "-";

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: WITA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const hh = map.hour === "24" ? "00" : map.hour;
  return `${map.year}-${map.month}-${map.day} ${hh}:${map.minute}:${map.second} WITA`;
}

export function formatWitaPeriodeYm(input: string | Date = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: WITA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return `${map.year}-${map.month}`;
}

export function formatWitaDateCompact(input: string | Date = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: WITA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return `${map.year}${map.month}${map.day}`;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error("Format string hex tidak valid.");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function isSha256Hex(val: string | null | undefined): boolean {
  return typeof val === "string" && /^[0-9a-f]{64}$/i.test(val.trim());
}

export function shortenHex(hex: string | null | undefined, head = 12, tail = 8): string {
  if (!hex) return "-";
  const clean = hex.trim().toLowerCase();
  if (clean.length <= head + tail + 3) return clean;
  return `${clean.slice(0, head)}...${clean.slice(-tail)}`;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer as ArrayBuffer);
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(message: string, secret: string): Promise<string> {
  if (!secret || secret.length < 16) {
    throw new Error("VERIFICATION_HMAC_SECRET belum diatur atau terlalu pendek (< 16 karakter).");
  }
  const keyBytes = textEncoder.encode(secret);
  const keyCopy = new Uint8Array(keyBytes.byteLength);
  keyCopy.set(keyBytes);

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyCopy.buffer as ArrayBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const msgBytes = textEncoder.encode(message);
  const msgCopy = new Uint8Array(msgBytes.byteLength);
  msgCopy.set(msgBytes);

  const sig = await crypto.subtle.sign("HMAC", cryptoKey, msgCopy.buffer as ArrayBuffer);
  return bytesToHex(new Uint8Array(sig));
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ba = textEncoder.encode(a ?? "");
  const bb = textEncoder.encode(b ?? "");
  const maxLen = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    const va = i < ba.length ? ba[i] : 0;
    const vb = i < bb.length ? bb[i] : 0;
    diff |= va ^ vb;
  }
  return diff === 0 && ba.length > 0;
}

export function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => stableJsonStringify(item)).join(",") + "]";
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const pairs = keys.map((k) => JSON.stringify(k) + ":" + stableJsonStringify(record[k]));
  return "{" + pairs.join(",") + "}";
}

export function buildCanonicalPayload(params: {
  no_bukti: string;
  transaksi_id: string;
  waktu_terima_iso: string;
  pengaju_id: string | null;
  kepala_gudang_id: string | null;
  penerima_id: string | null;
  items: CanonicalItemInput[];
}): CanonicalProofPayload {
  const itemsSorted: CanonicalItemSorted[] = params.items
    .map((it) => ({
      barang_id: String(it.barang_id).trim().toLowerCase(),
      sku: String(it.sku ?? "").trim().toUpperCase(),
      qty_diminta: toNumber(it.qty_diminta),
      qty_fisik: toNumber(it.qty_fisik),
      qty_diterima: toNumber(it.qty_diterima),
      satuan: String(it.satuan ?? "pcs").trim().toLowerCase(),
    }))
    .sort((a, b) => {
      if (a.sku !== b.sku) return a.sku < b.sku ? -1 : 1;
      return a.barang_id < b.barang_id ? -1 : a.barang_id > b.barang_id ? 1 : 0;
    });

  return {
    no_bukti: String(params.no_bukti).trim().toUpperCase(),
    transaksi_id: String(params.transaksi_id).trim().toLowerCase(),
    waktu_terima_iso: new Date(params.waktu_terima_iso).toISOString(),
    pengaju_id: params.pengaju_id ? String(params.pengaju_id).trim().toLowerCase() : null,
    kepala_gudang_id: params.kepala_gudang_id
      ? String(params.kepala_gudang_id).trim().toLowerCase()
      : null,
    penerima_id: params.penerima_id ? String(params.penerima_id).trim().toLowerCase() : null,
    items_sorted: itemsSorted,
  };
}

export function buildVerificationUrl(
  baseUrl: string | null | undefined,
  noBukti: string,
  payloadHmac: string,
): string {
  const cleanBase = (baseUrl || "https://example.invalid").trim().replace(/\/+$/, "");
  const nb = encodeURIComponent(noBukti.trim().toUpperCase());
  const sig = encodeURIComponent(payloadHmac.trim().toLowerCase());
  return `${cleanBase}/#/verifikasi?nb=${nb}&sig=${sig}`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let bin = "";
    for (let j = 0; j < slice.length; j++) {
      bin += String.fromCharCode(slice[j]);
    }
    parts.push(bin);
  }
  return btoa(parts.join(""));
}

export function base64ToBytes(rawBase64: string): Uint8Array {
  const cleaned = rawBase64
    .replace(/^data:application\/pdf;base64,/i, "")
    .replace(/\s+/g, "");
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i) & 0xff;
  }
  return out;
}

export function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 5) return false;
  return bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d; // -
}

export function detectPdfSignatureMarkers(bytes: Uint8Array): {
  hasByteRange: boolean;
  hasTypeSig: boolean;
  hasSubFilterPades: boolean;
} {
  const ascii = textDecoder.decode(bytes);
  return {
    hasByteRange: ascii.includes("/ByteRange"),
    hasTypeSig: /\/Type\s*\/Sig\b/.test(ascii),
    hasSubFilterPades:
      ascii.includes("/ETSI.CAdES.detached") || ascii.includes("/adbe.pkcs7.detached"),
  };
}

export function sanitizeFileNamePart(raw: string, maxLen = 48): string {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "DOC").slice(0, maxLen);
}

export function maskNama(nama: string | null | undefined): string {
  const s = String(nama || "").trim();
  if (!s) return "***";
  return s[0].toUpperCase() + "***";
}

export function escapeHtml(raw: string | null | undefined): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function getClientIp(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip");
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const realIp = req.headers.get("x-real-ip");
  if (realIp && realIp.trim()) return realIp.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff && xff.trim()) return xff.split(",")[0].trim();
  return "unknown";
}

export function getCorsHeaders(
  req: Request,
  envVarName = "VERIFY_CORS_ORIGINS",
): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const rawList = Deno.env.get(envVarName) || Deno.env.get("APP_CORS_ORIGINS") || "";
  const allowed = rawList
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  let allowOrigin = "";
  if (allowed.length === 0) {
    // Jika whitelist belum diset, izinkan origin pemanggil hanya bila origin hadir (jangan * untuk kredensial)
    allowOrigin = origin || "null";
  } else if (allowed.includes("*")) {
    allowOrigin = origin || "*";
  } else if (origin && allowed.includes(origin)) {
    allowOrigin = origin;
  } else {
    allowOrigin = allowed[0];
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-psre-signature",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
}

export function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      ...extraHeaders,
    },
  });
}

export function errorResponse(
  errorCode: string,
  message: string,
  status = 400,
  extraHeaders: Record<string, string> = {},
): Response {
  return jsonResponse({ ok: false, error_code: errorCode, error: message }, status, extraHeaders);
}

export function createSupabaseAdmin(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    throw new Error("SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum tersedia di environment.");
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createSupabaseUserClient(authHeader: string): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) {
    throw new Error("SUPABASE_URL atau SUPABASE_ANON_KEY belum tersedia di environment.");
  }
  return createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function getOptionalActiveProfile(
  req: Request,
  admin: SupabaseClient,
): Promise<ActiveGudangProfile | null> {
  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) return null;

  const { data: profil, error: profErr } = await admin
    .from("gudang_profil")
    .select("user_id, nama_lengkap, role, cabang, aktif")
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (profErr || !profil || profil.aktif !== true) return null;
  if (!["staf", "kepala_gudang", "owner"].includes(profil.role)) return null;

  return {
    user_id: profil.user_id,
    nama_lengkap: profil.nama_lengkap,
    role: profil.role as GudangRole,
    cabang: profil.cabang,
    aktif: profil.aktif,
    email: userData.user.email ?? null,
  };
}

export async function requireActiveUserProfile(
  req: Request,
  admin: SupabaseClient,
  allowedRoles: GudangRole[],
): Promise<ActiveGudangProfile> {
  const profile = await getOptionalActiveProfile(req, admin);
  if (!profile) {
    throw Object.assign(new Error("Wajib login dengan akun gudang aktif."), { status: 401 });
  }
  if (!allowedRoles.includes(profile.role)) {
    throw Object.assign(
      new Error(`Akses ditolak. Peran '${profile.role}' tidak diizinkan untuk aksi ini.`),
      { status: 403 },
    );
  }
  return profile;
}