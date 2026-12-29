/**
 * Google Apps Script Web App — Arsip Raw Binary PDF Bukti Stok Gudang
 * Target Folder: Arsip_Stok/YYYY-MM/ (zona waktu Asia/Makassar / WITA)
 *
 * ATURAN PENTING:
 * - TIDAK mengonversi PDF ke Google Docs (byte PAdES & SHA-256 wajib identik).
 * - File tetap PRIVAT (tidak setSharing publik).
 * - Secret token disimpan di Project Settings > Script Properties:
 *     DRIVE_ARCHIVE_SECRET  (wajib, minimal 24 karakter acak)
 *     ROOT_FOLDER_NAME      (opsional, default: Arsip_Stok)
 *     ROOT_FOLDER_ID        (opsional, jika ingin mengunci ke 1 ID folder Drive tertentu)
 *     TIMEZONE              (opsional, default: Asia/Makassar)
 *
 * Deploy sebagai Web App:
 * - Execute as: Me
 * - Who has access: Anyone (akses tetap dikunci DRIVE_ARCHIVE_SECRET di body JSON POST)
 */

var MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB (selaras bucket arsip-bukti-stok)
var DEFAULT_ROOT_FOLDER_NAME = 'Arsip_Stok';
var DEFAULT_TIMEZONE = 'Asia/Makassar';

function doGet(e) {
  return jsonResponse_({
    ok: true,
    service: 'gudang-arsip-stok-drive',
    message: 'Web App aktif. Kirim HTTP POST JSON dengan secret token untuk ping atau upload PDF.',
    time_wita: formatWita_(new Date(), getConfig_().timezone)
  });
}

function doPost(e) {
  var lock = null;
  try {
    var cfg = getConfig_();
    if (!cfg.secret || cfg.secret.length < 24) {
      return errorResponse_(
        'CONFIG_ERROR',
        'Script Property DRIVE_ARCHIVE_SECRET belum diatur atau kurang dari 24 karakter.',
        500
      );
    }

    if (!e || !e.postData || !e.postData.contents) {
      return errorResponse_('EMPTY_BODY', 'Body POST JSON tidak boleh kosong.', 400);
    }

    var body;
    try {
      body = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return errorResponse_('INVALID_JSON', 'Body POST bukan JSON valid.', 400);
    }

    if (!body || typeof body !== 'object') {
      return errorResponse_('INVALID_PAYLOAD', 'Payload JSON harus berupa objek.', 400);
    }

    // Autentikasi constant-time token dari body JSON (HTTPS) — bukan query string URL
    var providedSecret = typeof body.secret === 'string' ? body.secret : '';
    if (!timingSafeEqual_(providedSecret, cfg.secret)) {
      return errorResponse_('UNAUTHORIZED', 'Secret token tidak valid.', 401);
    }

    var action = String(body.action || 'upload_pdf').toLowerCase().trim();

    if (action === 'ping' || action === 'health') {
      lock = LockService.getScriptLock();
      lock.waitLock(10000);
      var pingRoot = getOrCreateRootFolder_(cfg);
      return jsonResponse_({
        ok: true,
        action: 'ping',
        root_folder_id: pingRoot.getId(),
        root_folder_name: pingRoot.getName(),
        timezone: cfg.timezone,
        server_time_wita: formatWita_(new Date(), cfg.timezone)
      });
    }

    if (action === 'upload_pdf') {
      return handleUploadPdf_(body, cfg);
    }

    return errorResponse_('UNKNOWN_ACTION', 'Action tidak dikenali: ' + action, 400);
  } catch (err) {
    return errorResponse_(
      'SERVER_ERROR',
      err && err.message ? String(err.message) : String(err),
      500
    );
  } finally {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (releaseErr) {
        // abaikan jika lock sudah dilepas
      }
    }
  }
}

function handleUploadPdf_(body, cfg) {
  var rawB64 = typeof body.file_base64 === 'string' ? body.file_base64 : '';
  if (!rawB64) {
    return errorResponse_('MISSING_FILE', 'Field file_base64 wajib diisi.', 400);
  }

  // Izinkan input base64 mentah maupun data URI lalu bersihkan spasi/newline
  var cleanedB64 = rawB64.replace(/^data:application\/pdf;base64,/i, '').replace(/\s+/g, '');
  if (!cleanedB64) {
    return errorResponse_('EMPTY_BASE64', 'Isi file_base64 kosong setelah pembersihan.', 400);
  }

  var bytes;
  try {
    bytes = Utilities.base64Decode(cleanedB64);
  } catch (b64Err) {
    return errorResponse_('INVALID_BASE64', 'Gagal decode file_base64.', 400);
  }

  if (!bytes || bytes.length === 0) {
    return errorResponse_('EMPTY_BYTES', 'Hasil decode PDF berukuran 0 byte.', 400);
  }
  if (bytes.length > MAX_PDF_BYTES) {
    return errorResponse_(
      'FILE_TOO_LARGE',
      'Ukuran file (' + bytes.length + ' byte) melebihi batas 15 MB.',
      413
    );
  }
  if (!hasPdfMagicBytes_(bytes)) {
    return errorResponse_(
      'INVALID_PDF_HEADER',
      'File bukan PDF valid (header magic bytes %PDF- tidak ditemukan).',
      400
    );
  }

  var actualSha256 = bytesToHexSha256_(bytes);
  var expectedSha256 = typeof body.expected_sha256 === 'string'
    ? body.expected_sha256.trim().toLowerCase()
    : '';

  if (expectedSha256) {
    if (!/^[0-9a-f]{64}$/.test(expectedSha256)) {
      return errorResponse_('INVALID_EXPECTED_SHA256', 'expected_sha256 harus 64 karakter hex.', 400);
    }
    if (actualSha256 !== expectedSha256) {
      return jsonResponse_({
        ok: false,
        http_hint: 422,
        error_code: 'SHA256_MISMATCH',
        error: 'SHA-256 byte yang diterima tidak cocok dengan expected_sha256.',
        expected_sha256: expectedSha256,
        actual_sha256: actualSha256
      });
    }
  }

  var periodeYm = resolvePeriodeYm_(body.periode_ym, cfg.timezone);
  var noBukti = sanitizeToken_(body.no_bukti || 'BUKTI', 40);
  var safeFileName = sanitizePdfFileName_(body.file_name, noBukti);
  var deduplicate = body.deduplicate !== false;
  var now = new Date();
  var nowWita = formatWita_(now, cfg.timezone);

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var rootFolder = getOrCreateRootFolder_(cfg);
    var monthFolder = getOrCreateChildFolder_(rootFolder, periodeYm);
    var folderPath = rootFolder.getName() + '/' + periodeYm;

    // Cek file bernama sama di folder bulan agar retry bersifat idempotent & anti-timpa
    var existingIter = monthFolder.getFilesByName(safeFileName);
    if (existingIter.hasNext()) {
      var existingFile = existingIter.next();
      if (!existingFile.isTrashed()) {
        var existingBytes = existingFile.getBlob().getBytes();
        var existingSha256 = bytesToHexSha256_(existingBytes);

        if (deduplicate && existingSha256 === actualSha256) {
          return jsonResponse_({
            ok: true,
            action: 'upload_pdf',
            already_existed: true,
            drive_file_id: existingFile.getId(),
            drive_web_url: existingFile.getUrl(),
            file_name: existingFile.getName(),
            folder_path: folderPath,
            folder_id: monthFolder.getId(),
            mime_type: existingFile.getMimeType(),
            size_bytes: existingBytes.length,
            actual_sha256: actualSha256,
            stored_sha256: existingSha256,
            integrity_verified: true,
            archived_at_wita: nowWita
          });
        }

        return jsonResponse_({
          ok: false,
          http_hint: 409,
          error_code: 'FILE_CONFLICT',
          error: 'File dengan nama sama sudah ada di arsip dengan hash SHA-256 berbeda (penimpaan ditolak).',
          existing_file_id: existingFile.getId(),
          existing_sha256: existingSha256,
          incoming_sha256: actualSha256
        });
      }
    }

    // Simpan sebagai RAW BINARY PDF (tanpa konversi ke Google Docs)
    var pdfBlob = Utilities.newBlob(bytes, 'application/pdf', safeFileName);
    var createdFile = monthFolder.createFile(pdfBlob);

    // Deskripsi metadata berada di properti Drive (tidak mengubah 1 byte pun isi PDF)
    var sigMode = sanitizeToken_(body.signature_mode || 'UNKNOWN', 32);
    var descLines = [
      'Arsip Bukti Serah-Terima Stok Gudang (Raw Binary PDF)',
      'No. Bukti: ' + noBukti,
      'Mode TTD: ' + sigMode,
      'SHA-256: ' + actualSha256,
      'Ukuran: ' + bytes.length + ' byte',
      'Diarsipkan: ' + nowWita
    ];
    createdFile.setDescription(descLines.join('\n'));

    // Read-back verification: pastikan byte di Google Drive identik bit-for-bit
    var storedBytes = createdFile.getBlob().getBytes();
    var storedSha256 = bytesToHexSha256_(storedBytes);
    var storedMime = createdFile.getMimeType();
    var integrityOk = (storedSha256 === actualSha256) && (storedMime === 'application/pdf');

    if (!integrityOk) {
      return jsonResponse_({
        ok: false,
        http_hint: 500,
        error_code: 'STORED_INTEGRITY_FAILED',
        error: 'Hash/MIME file tersimpan di Google Drive tidak identik dengan PDF asli.',
        drive_file_id: createdFile.getId(),
        mime_type: storedMime,
        actual_sha256: actualSha256,
        stored_sha256: storedSha256
      });
    }

    return jsonResponse_({
      ok: true,
      action: 'upload_pdf',
      already_existed: false,
      drive_file_id: createdFile.getId(),
      drive_web_url: createdFile.getUrl(),
      file_name: createdFile.getName(),
      folder_path: folderPath,
      folder_id: monthFolder.getId(),
      mime_type: storedMime,
      size_bytes: storedBytes.length,
      actual_sha256: actualSha256,
      stored_sha256: storedSha256,
      integrity_verified: true,
      archived_at_wita: nowWita
    });
  } finally {
    try {
      lock.releaseLock();
    } catch (e2) {
      // abaikan
    }
  }
}

/**
 * Jalankan SEKALI dari dropdown fungsi Apps Script Editor (Run -> initArsipConfigIfEmpty)
 * untuk mengisi Script Properties bawaan tanpa menimpa nilai yang sudah ada.
 */
function initArsipConfigIfEmpty() {
  var props = PropertiesService.getScriptProperties();
  var changed = [];

  if (!props.getProperty('ROOT_FOLDER_NAME')) {
    props.setProperty('ROOT_FOLDER_NAME', DEFAULT_ROOT_FOLDER_NAME);
    changed.push('ROOT_FOLDER_NAME=' + DEFAULT_ROOT_FOLDER_NAME);
  }
  if (!props.getProperty('TIMEZONE')) {
    props.setProperty('TIMEZONE', DEFAULT_TIMEZONE);
    changed.push('TIMEZONE=' + DEFAULT_TIMEZONE);
  }
  if (!props.getProperty('DRIVE_ARCHIVE_SECRET')) {
    var seed = Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + new Date().getTime();
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
    var secretHex = '';
    for (var i = 0; i < digest.length; i++) {
      var b = digest[i];
      if (b < 0) b += 256;
      secretHex += ('0' + b.toString(16)).slice(-2);
    }
    props.setProperty('DRIVE_ARCHIVE_SECRET', secretHex);
    Logger.log('BARU — Salin DRIVE_ARCHIVE_SECRET ini ke Supabase Secret GOOGLE_DRIVE_SECRET: ' + secretHex);
    changed.push('DRIVE_ARCHIVE_SECRET=(dibuat, lihat log di atas)');
  }

  var cfg = getConfig_();
  var root = getOrCreateRootFolder_(cfg);
  Logger.log('Folder root siap: ' + root.getName() + ' (ID: ' + root.getId() + ')');
  Logger.log('Selesai. Properti baru diisi: ' + (changed.length ? changed.join(', ') : 'tidak ada (semua sudah terisi)'));
}

function getConfig_() {
  var props = PropertiesService.getScriptProperties();
  return {
    secret: props.getProperty('DRIVE_ARCHIVE_SECRET') || '',
    rootFolderName: props.getProperty('ROOT_FOLDER_NAME') || DEFAULT_ROOT_FOLDER_NAME,
    rootFolderId: (props.getProperty('ROOT_FOLDER_ID') || '').trim(),
    timezone: props.getProperty('TIMEZONE') || DEFAULT_TIMEZONE
  };
}

function getOrCreateRootFolder_(cfg) {
  if (cfg.rootFolderId) {
    var pinned = DriveApp.getFolderById(cfg.rootFolderId);
    if (pinned.isTrashed()) {
      throw new Error('Folder ROOT_FOLDER_ID sedang berada di Sampah (Trash).');
    }
    return pinned;
  }
  return getOrCreateChildFolder_(DriveApp.getRootFolder(), cfg.rootFolderName);
}

function getOrCreateChildFolder_(parentFolder, childName) {
  var iter = parentFolder.getFoldersByName(childName);
  while (iter.hasNext()) {
    var existing = iter.next();
    if (!existing.isTrashed()) {
      return existing;
    }
  }
  return parentFolder.createFolder(childName);
}

function resolvePeriodeYm_(rawYm, timezone) {
  var s = typeof rawYm === 'string' ? rawYm.trim() : '';
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) {
    return s;
  }
  return Utilities.formatDate(new Date(), timezone, 'yyyy-MM');
}

function sanitizeToken_(val, maxLen) {
  var clean = String(val || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!clean) clean = 'DOC';
  return clean.slice(0, maxLen || 60);
}

function sanitizePdfFileName_(rawName, noBukti) {
  var base = typeof rawName === 'string' && rawName.trim()
    ? rawName.trim()
    : ('BUKTI_' + noBukti + '.pdf');
  base = base.replace(/^.*[\\\/]/, ''); // cegah path traversal
  base = base.replace(/[^A-Za-z0-9._-]+/g, '_');
  base = base.replace(/^\.+/, '');
  if (!/\.pdf$/i.test(base)) {
    base = base + '.pdf';
  }
  if (base.length > 120) {
    base = base.slice(0, 116) + '.pdf';
  }
  return base;
}

function hasPdfMagicBytes_(bytes) {
  if (!bytes || bytes.length < 5) return false;
  return (bytes[0] & 0xff) === 0x25 && // %
         (bytes[1] & 0xff) === 0x50 && // P
         (bytes[2] & 0xff) === 0x44 && // D
         (bytes[3] & 0xff) === 0x46 && // F
         (bytes[4] & 0xff) === 0x2d;   // -
}

function bytesToHexSha256_(bytes) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  var hex = '';
  for (var i = 0; i < digest.length; i++) {
    var b = digest[i];
    if (b < 0) b += 256;
    hex += ('0' + b.toString(16)).slice(-2);
  }
  return hex.toLowerCase();
}

function timingSafeEqual_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  var maxLen = Math.max(sa.length, sb.length);
  var diff = sa.length ^ sb.length;
  for (var i = 0; i < maxLen; i++) {
    var ca = i < sa.length ? sa.charCodeAt(i) : 0;
    var cb = i < sb.length ? sb.charCodeAt(i) : 0;
    diff |= (ca ^ cb);
  }
  return diff === 0 && sa.length > 0;
}

function formatWita_(dateObj, timezone) {
  return Utilities.formatDate(dateObj, timezone || DEFAULT_TIMEZONE, 'yyyy-MM-dd HH:mm:ss') + ' WITA';
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function errorResponse_(code, message, httpHint) {
  return jsonResponse_({
    ok: false,
    http_hint: httpHint || 400,
    error_code: code,
    error: message
  });
}