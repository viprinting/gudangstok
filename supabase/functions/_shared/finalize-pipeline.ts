import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  detectPdfSignatureMarkers,
  formatWitaPeriodeYm,
  hasPdfMagicBytes,
  sanitizeFileNamePart,
  sha256Hex,
  toNumber,
} from "./canonical.ts";
import {
  applyEMeteraiHookIfEnabled,
  type SignPdfResult,
} from "./signer-adapter.ts";
import {
  archivePdfToGoogleDrive,
  buildStoragePath,
  buildTelegramProofCaption,
  downloadPdfFromStorage,
  insertArsipLog,
  sendPdfToTelegram,
  uploadPdfToStorage,
} from "./storage-telegram-drive.ts";

export interface FinalizeSignedInput {
  admin: SupabaseClient;
  buktiId: string;
  transaksiId: string;
  noBukti: string;
  jenis: string;
  cabangAsal: string;
  tujuanCabang: string;
  waktuTerimaIso: string;
  waktuTerbitIso: string;
  pengajuNama: string;
  penyiapNama: string;
  penerimaNama: string;
  jumlahItem: number;
  totalQty: number;
  signResult: SignPdfResult;
  triggeredBy: string | null;
  nilaiDokumenIdr?: number;
  skipTelegram?: boolean;
  skipDrive?: boolean;
}

export interface FinalizeSignedOutput {
  ok: boolean;
  httpStatus: number;
  statusTtd: "SIGNED" | "GAGAL_TTD";
  errorCode?: string;
  errorMessage?: string;
  pdfSha256?: string;
  ukuranByte?: number;
  storagePath?: string;
  emeteraiSerial?: string | null;
  telegram?: { ok: boolean; skipped?: boolean; messageId?: string | null; error?: string | null };
  drive?: {
    ok: boolean;
    skipped?: boolean;
    alreadyExisted?: boolean;
    driveFileId?: string | null;
    driveWebUrl?: string | null;
    folderPath?: string | null;
    error?: string | null;
  };
}

export function safeIsoOrNull(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function isUuid(val: unknown): val is string {
  return typeof val === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
}

export function unwrapJoinedObject<T>(val: T | T[] | null | undefined): T | null {
  if (!val) return null;
  return Array.isArray(val) ? (val[0] ?? null) : val;
}

export interface ProfileNamesMap {
  get(userId: string): string | undefined;
}

export async function loadProfileNamesMap(
  admin: SupabaseClient,
  userIds: (string | null | undefined)[],
): Promise<ProfileNamesMap> {
  const uniqueIds = Array.from(new Set(userIds.filter((x): x is string => Boolean(x))));
  const dict: Record<string, string> = {};
  if (uniqueIds.length === 0) {
    return {
      get: (id: string) =>
        Object.prototype.hasOwnProperty.call(dict, id) ? dict[id] : undefined,
    };
  }

  const { data } = await admin
    .from("gudang_profil")
    .select("user_id, nama_lengkap")
    .in("user_id", uniqueIds);

  if (data) {
    for (const row of data) {
      dict[String(row.user_id)] = String(row.nama_lengkap ?? "");
    }
  }
  return {
    get: (id: string) =>
      Object.prototype.hasOwnProperty.call(dict, id) ? dict[id] : undefined,
  };
}

export async function markBuktiFailed(
  admin: SupabaseClient,
  buktiId: string,
  transaksiId: string,
  errorMessage: string,
  opts: {
    provider?: string | null;
    refId?: string | null;
    httpStatus?: number | null;
    triggeredBy?: string | null;
  } = {},
): Promise<void> {
  await admin
    .from("bukti_verifikasi_stok")
    .update({
      status_ttd: "GAGAL_TTD",
      psre_provider: opts.provider ?? null,
      psre_ref_id: opts.refId ?? null,
      error_terakhir: errorMessage.slice(0, 1000),
    })
    .eq("id", buktiId)
    .neq("status_ttd", "SIGNED");

  await insertArsipLog(admin, {
    buktiId,
    transaksiId,
    channel: "PSRE_SIGN",
    status: "GAGAL",
    psreRefId: opts.refId ?? null,
    httpStatus: opts.httpStatus ?? null,
    errorMessage,
    metadata: { provider: opts.provider ?? null },
    triggeredBy: opts.triggeredBy ?? null,
  });
}

export async function finalizeSignedPdfPipeline(
  input: FinalizeSignedInput,
): Promise<FinalizeSignedOutput> {
  const { admin, signResult } = input;
  const rawSignedBytes = signResult.signedPdfBytes;

  if (!rawSignedBytes || !hasPdfMagicBytes(rawSignedBytes)) {
    const msg = "Byte PDF bertanda tangan tidak tersedia atau bukan file %PDF- valid.";
    await markBuktiFailed(admin, input.buktiId, input.transaksiId, msg, {
      provider: signResult.provider,
      refId: signResult.refId ?? null,
      httpStatus: signResult.httpStatus ?? 502,
      triggeredBy: input.triggeredBy,
    });
    return {
      ok: false,
      httpStatus: 502,
      statusTtd: "GAGAL_TTD",
      errorCode: "INVALID_SIGNED_PDF",
      errorMessage: msg,
    };
  }

  const markers = detectPdfSignatureMarkers(rawSignedBytes);
  if (signResult.signatureMode === "PSRE_RESMI" && !markers.hasByteRange) {
    const msg =
      "Mode PSRE_RESMI menolak PDF tanpa dictionary PAdES /ByteRange (bukan tanda tangan kriptografis sah).";
    await markBuktiFailed(admin, input.buktiId, input.transaksiId, msg, {
      provider: signResult.provider,
      refId: signResult.refId ?? null,
      httpStatus: 502,
      triggeredBy: input.triggeredBy,
    });
    return {
      ok: false,
      httpStatus: 502,
      statusTtd: "GAGAL_TTD",
      errorCode: "MISSING_PADES_BYTERANGE",
      errorMessage: msg,
    };
  }

  // Hook modular e-Meterai (jika aktif, dijalankan SEBELUM menghitung pdf_sha256 final)
  let finalPdfBytes = rawSignedBytes;
  let emeteraiSerial: string | null = null;
  try {
    const em = await applyEMeteraiHookIfEnabled(rawSignedBytes, {
      noBukti: input.noBukti,
      transaksiId: input.transaksiId,
      nilaiDokumenIdr: toNumber(input.nilaiDokumenIdr),
    });
    finalPdfBytes = em.pdfBytes;
    emeteraiSerial = em.serial ?? null;
  } catch (emErr) {
    const msg = emErr instanceof Error ? emErr.message : String(emErr);
    await markBuktiFailed(admin, input.buktiId, input.transaksiId, msg, {
      provider: signResult.provider,
      refId: signResult.refId ?? null,
      httpStatus: 502,
      triggeredBy: input.triggeredBy,
    });
    return {
      ok: false,
      httpStatus: 502,
      statusTtd: "GAGAL_TTD",
      errorCode: "EMETERAI_FAILED",
      errorMessage: msg,
    };
  }

  // Lapisan 3: Hitung SHA-256 final PASCA-SIGNING (file tidak boleh dimodifikasi lagi setelah baris ini)
  const pdfSha256 = await sha256Hex(finalPdfBytes);
  const ukuranByte = finalPdfBytes.byteLength;
  const storagePath = buildStoragePath(input.noBukti, input.waktuTerbitIso, "FINAL");
  const fileName = `${sanitizeFileNamePart(input.noBukti, 40).toUpperCase()}_FINAL.pdf`;

  // Simpan byte PDF final ke Supabase Storage privat arsip-bukti-stok
  let uploadOk = false;
  let uploadError: string | null = null;
  const uploadRes = await uploadPdfToStorage(admin, storagePath, finalPdfBytes, false);
  if (uploadRes.ok) {
    uploadOk = true;
    await insertArsipLog(admin, {
      buktiId: input.buktiId,
      transaksiId: input.transaksiId,
      channel: "STORAGE",
      status: "SUKSES",
      storagePath,
      httpStatus: 200,
      metadata: { ukuran_byte: ukuranByte, pdf_sha256: pdfSha256 },
      triggeredBy: input.triggeredBy,
    });
  } else {
    // Jika file sudah terunggah dari percobaan parsial sebelumnya, cek kesamaan hash
    try {
      const existingBytes = await downloadPdfFromStorage(admin, storagePath);
      const existingSha = await sha256Hex(existingBytes);
      if (existingSha === pdfSha256) {
        uploadOk = true;
        await insertArsipLog(admin, {
          buktiId: input.buktiId,
          transaksiId: input.transaksiId,
          channel: "STORAGE",
          status: "SUKSES",
          storagePath,
          httpStatus: 200,
          metadata: { reused_identical: true, ukuran_byte: ukuranByte, pdf_sha256: pdfSha256 },
          triggeredBy: input.triggeredBy,
        });
      } else {
        uploadError =
          `Storage sudah memuat file '${storagePath}' dengan SHA-256 berbeda (penimpaan ditolak).`;
      }
    } catch {
      uploadError = uploadRes.errorMessage || "Gagal mengunggah PDF final ke Storage privat.";
    }
  }

  if (!uploadOk) {
    await insertArsipLog(admin, {
      buktiId: input.buktiId,
      transaksiId: input.transaksiId,
      channel: "STORAGE",
      status: "GAGAL",
      storagePath,
      errorMessage: uploadError,
      triggeredBy: input.triggeredBy,
    });
    await markBuktiFailed(
      admin,
      input.buktiId,
      input.transaksiId,
      uploadError || "Upload Storage gagal.",
      {
        provider: signResult.provider,
        refId: signResult.refId ?? null,
        httpStatus: 500,
        triggeredBy: input.triggeredBy,
      },
    );
    return {
      ok: false,
      httpStatus: 500,
      statusTtd: "GAGAL_TTD",
      errorCode: "STORAGE_UPLOAD_FAILED",
      errorMessage: uploadError || "Upload Storage gagal.",
    };
  }

  // Kunci baris bukti_verifikasi_stok menjadi SIGNED (hanya kolom non-immutable yang di-update)
  const signedAtIso = new Date().toISOString();
  const tsaIso = safeIsoOrNull(signResult.tsaTimestampIso);
  const { error: lockErr } = await admin
    .from("bukti_verifikasi_stok")
    .update({
      pdf_sha256: pdfSha256,
      ukuran_byte: ukuranByte,
      status_ttd: "SIGNED",
      psre_provider: signResult.provider,
      psre_ref_id: signResult.refId ?? null,
      sertifikat_serial: signResult.certSerial ?? null,
      tsa_timestamp: tsaIso,
      ltv_embedded: Boolean(signResult.ltvEmbedded),
      emeterai_serial: emeteraiSerial,
      storage_path: storagePath,
      signed_at: signedAtIso,
      error_terakhir: null,
    })
    .eq("id", input.buktiId)
    .neq("status_ttd", "SIGNED");

  if (lockErr) {
    await insertArsipLog(admin, {
      buktiId: input.buktiId,
      transaksiId: input.transaksiId,
      channel: "PSRE_SIGN",
      status: "GAGAL",
      errorMessage: `Gagal mengunci status SIGNED: ${lockErr.message}`,
      triggeredBy: input.triggeredBy,
    });
    return {
      ok: false,
      httpStatus: 500,
      statusTtd: "GAGAL_TTD",
      errorCode: "DB_LOCK_SIGNED_FAILED",
      errorMessage: lockErr.message,
    };
  }

  // Kirim Telegram sendDocument (raw binary, tidak terkompresi)
  let telegramOut: FinalizeSignedOutput["telegram"] = { ok: false, skipped: true };
  if (!input.skipTelegram) {
    const captionHtml = buildTelegramProofCaption({
      noBukti: input.noBukti,
      jenis: input.jenis,
      cabangAsal: input.cabangAsal,
      tujuanCabang: input.tujuanCabang,
      waktuTerimaIso: input.waktuTerimaIso,
      pengajuNama: input.pengajuNama,
      penyiapNama: input.penyiapNama,
      penerimaNama: input.penerimaNama,
      jumlahItem: input.jumlahItem,
      totalQty: input.totalQty,
      signatureMode: signResult.signatureMode,
      psreProvider: signResult.provider,
      pdfSha256,
      isDraft: false,
    });

    const tgRes = await sendPdfToTelegram({
      pdfBytes: finalPdfBytes,
      fileName,
      captionHtml,
    });

    if (tgRes.ok) {
      // Hanya kolom telegram_sent_at yang diubah agar lolos trigger fn_lock_completed_trx()
      await admin
        .from("transaksi_stok")
        .update({ telegram_sent_at: new Date().toISOString() })
        .eq("id", input.transaksiId);
    }

    await insertArsipLog(admin, {
      buktiId: input.buktiId,
      transaksiId: input.transaksiId,
      channel: "TELEGRAM",
      status: tgRes.ok ? "SUKSES" : "GAGAL",
      telegramMessageId: tgRes.messageId ?? null,
      storagePath,
      httpStatus: tgRes.httpStatus ?? null,
      errorMessage: tgRes.errorMessage ?? null,
      metadata: { pdf_sha256: pdfSha256, file_name: fileName },
      triggeredBy: input.triggeredBy,
    });

    telegramOut = {
      ok: tgRes.ok,
      messageId: tgRes.messageId ?? null,
      error: tgRes.errorMessage ?? null,
    };
  }

  // Arsipkan raw binary PDF ke Google Drive (Arsip_Stok/YYYY-MM/)
  let driveOut: FinalizeSignedOutput["drive"] = { ok: false, skipped: true };
  if (!input.skipDrive) {
    const drvRes = await archivePdfToGoogleDrive({
      pdfBytes: finalPdfBytes,
      fileName,
      noBukti: input.noBukti,
      expectedSha256: pdfSha256,
      signatureMode: signResult.signatureMode,
      periodeYm: formatWitaPeriodeYm(input.waktuTerbitIso),
    });

    await insertArsipLog(admin, {
      buktiId: input.buktiId,
      transaksiId: input.transaksiId,
      channel: "GOOGLE_DRIVE",
      status: drvRes.ok ? "SUKSES" : "GAGAL",
      driveFileId: drvRes.driveFileId ?? null,
      driveWebUrl: drvRes.driveWebUrl ?? null,
      storagePath,
      httpStatus: drvRes.httpStatus ?? null,
      errorMessage: drvRes.errorMessage ?? null,
      metadata: {
        folder_path: drvRes.folderPath ?? null,
        already_existed: Boolean(drvRes.alreadyExisted),
        stored_sha256: drvRes.storedSha256 ?? null,
        pdf_sha256: pdfSha256,
      },
      triggeredBy: input.triggeredBy,
    });

    driveOut = {
      ok: drvRes.ok,
      alreadyExisted: Boolean(drvRes.alreadyExisted),
      driveFileId: drvRes.driveFileId ?? null,
      driveWebUrl: drvRes.driveWebUrl ?? null,
      folderPath: drvRes.folderPath ?? null,
      error: drvRes.errorMessage ?? null,
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    statusTtd: "SIGNED",
    pdfSha256,
    ukuranByte,
    storagePath,
    emeteraiSerial,
    telegram: telegramOut,
    drive: driveOut,
  };
}