/* View Verifikasi Publik Bukti PDF (File PDF Lokal SHA-256 / Hash / QR HMAC + Download PDF Resmi) */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;
  const CFG = window.GUDANG_CONFIG || {};

  function isLoggedIn() {
    return Boolean(Auth && typeof Auth.isAuthenticated === "function" && Auth.isAuthenticated());
  }

  function isSafeHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || "").trim());
  }

  function buildPdfFilename(noBukti) {
    const clean = String(noBukti || "bukti-stok").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    return "Bukti-" + (clean || "stok") + ".pdf";
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(".", ",") + " KB";
    return (n / (1024 * 1024)).toFixed(2).replace(".", ",") + " MB";
  }

  function formatExpiresLabel(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n >= 60 && n % 60 === 0) return (n / 60) + " menit";
    if (n >= 120) return Math.round(n / 60) + " menit";
    return n + " detik";
  }

  function downloadFileFromUrl(url, filename, btnEl) {
    if (!isSafeHttpUrl(url)) {
      UI.toast("Tautan download PDF tidak valid.", "error");
      return;
    }
    const origHtml = btnEl ? btnEl.innerHTML : "";
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "Mengunduh...";
    }

    fetch(url)
      .then(function (resp) {
        if (!resp.ok) throw new Error("HTTP " + resp.status);
        return resp.blob();
      })
      .then(function (blob) {
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download = filename;
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () {
          URL.revokeObjectURL(objUrl);
        }, 2000);
        UI.toast("File " + filename + " mulai diunduh.", "success", 3200);
      })
      .catch(function () {
        window.open(url, "_blank", "noopener");
        UI.toast("Membuka PDF di tab baru. Gunakan ikon Unduh di browser untuk menyimpan file.", "info", 4200);
      })
      .then(function () {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = origHtml;
        }
      });
  }

  function friendlyErrorMessage(rawError, errCode) {
    const msg = String(rawError || "").trim();
    const code = String(errCode || "").toUpperCase();
    const low = msg.toLowerCase();

    if (code.indexOf("RATE") !== -1 || low.indexOf("rate") !== -1 || low.indexOf("429") !== -1 || low.indexOf("terlalu banyak") !== -1) {
      return "Terlalu banyak percobaan pengecekan dalam waktu singkat. Tunggu sekitar 1 menit lalu coba lagi.";
    }
    if (low.indexOf("failed to fetch") !== -1 || low.indexOf("network") !== -1 || low.indexOf("fetch") !== -1) {
      return "Koneksi ke server sedang bermasalah. Periksa jaringan internet Anda lalu coba ulang.";
    }
    if (code.indexOf("SIG") !== -1 || low.indexOf("hmac") !== -1 || low.indexOf("signature") !== -1) {
      return "Tanda tangan QR tidak cocok atau tidak valid. Pastikan teks QR disalin utuh atau cek langsung menggunakan file PDF.";
    }
    if (low.indexOf("hash") !== -1 || low.indexOf("sha256") !== -1 || low.indexOf("64") !== -1) {
      return "Format hash SHA-256 harus 64 karakter (huruf a-f dan angka 0-9). Cara paling mudah: gunakan tombol pilih file PDF di atas.";
    }
    if (low.indexOf("nomor") !== -1 && (low.indexOf("wajib") !== -1 || low.indexOf("hanya") !== -1 || low.indexOf("dilarang") !== -1)) {
      return "Demi keamanan data, pengecekan tidak bisa hanya memakai nomor bukti. Pilih file PDF asli atau tempel hash SHA-256.";
    }
    return msg || "Server belum bisa memproses pengecekan saat ini. Coba ulang beberapa saat lagi.";
  }

  function parseManualInput(raw) {
    const text = String(raw || "").trim();
    if (!text) return { kind: "empty" };
    if (/^[0-9a-f]{64}$/i.test(text)) {
      return { kind: "hash", pdf_sha256: text.toLowerCase() };
    }
    if (text.charAt(0) === "{") {
      try {
        const obj = JSON.parse(text);
        if (obj && typeof obj === "object" && ((obj.n && obj.h) || (obj.no_bukti && obj.sig))) {
          return {
            kind: "qr",
            qr_raw: text,
            no_bukti_hint: String(obj.n || obj.no_bukti || "").trim(),
            sig: String(obj.h || obj.sig || "").trim()
          };
        }
      } catch (e) {}
    }
    return { kind: "nomor_only", nomor_bukti: text };
  }

  function renderVerifikasiView(container, ctx) {
    const p = ctx.params || {};
    const paramNoBukti = String(p.nomor_bukti || p.no_bukti || p.n || "").trim();
    const paramHash = String(p.hash || p.sha256 || p.pdf_sha256 || "").trim();
    const paramSig = String(p.sig || p.h || "").trim();
    const paramQrRaw = String(p.qr_raw || p.qr || "").trim();

    const state = {
      noBuktiHint: paramNoBukti,
      queryInput: paramHash || paramQrRaw || "",
      computedHash: "",
      fileName: "",
      infoNotice: "",
      checking: false,
      downloadingPdf: false,
      downloadInfo: null,
      result: null,
      error: null
    };

    function runVerify(payload) {
      if (!Supa.isConfigured()) {
        state.error = "Koneksi aplikasi belum dikonfigurasi (SUPABASE_ANON_KEY belum diisi pada js/config.js).";
        render();
        return;
      }
      state.checking = true;
      state.error = null;
      state.infoNotice = "";
      state.result = null;
      render();

      Supa.callEdgeFunction("verifikasi-bukti", {
        method: "POST",
        optionalAuth: true,
        body: payload
      }).then(function (res) {
        state.checking = false;
        const data = res && res.data ? res.data : null;

        if (!res.ok) {
          state.error = friendlyErrorMessage(
            (data && (data.error || data.message)) || res.error,
            data && data.error_code
          );
        } else if (data && data.ok === false && !data.status_verifikasi && !data.verdict) {
          state.error = friendlyErrorMessage(data.error || data.message, data.error_code);
        } else {
          state.result = data || { status_verifikasi: "TIDAK_DITEMUKAN" };
        }
        if (document.getElementById("vf-root")) render();
      });
    }

    function downloadPdfByNomorBukti(rawNomor, triggerBtn) {
      const noBukti = String(rawNomor || "").trim();
      if (!isLoggedIn()) {
        UI.toast("Silakan login terlebih dahulu untuk mengunduh file PDF asli.", "warning", 4000);
        return;
      }
      if (!noBukti) {
        UI.toast("Isi Nomor Bukti terlebih dahulu untuk mengunduh file PDF.", "warning", 3600);
        return;
      }
      if (!Supa.isConfigured()) {
        UI.toast("SUPABASE_ANON_KEY belum diisi pada js/config.js.", "error");
        return;
      }
      if (state.downloadingPdf) return;

      state.downloadingPdf = true;
      state.downloadInfo = null;
      if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = "Menyiapkan PDF...";
      }

      const client = Supa.getClient();
      client
        .from("transaksi_stok")
        .select("id, nomor_bukti, status")
        .eq("nomor_bukti", noBukti)
        .maybeSingle()
        .then(function (tRes) {
          if (tRes.error) throw new Error(tRes.error.message);
          if (!tRes.data) {
            throw new Error("Nomor bukti " + noBukti + " tidak ditemukan di database.");
          }
          const trx = tRes.data;
          if (trx.status !== "SELESAI") {
            throw new Error("Transaksi " + noBukti + " masih berstatus " + trx.status + ". PDF bukti resmi baru tersedia setelah serah-terima selesai.");
          }

          return client
            .from("bukti_verifikasi_stok")
            .select("status_ttd")
            .eq("transaksi_id", trx.id)
            .maybeSingle()
            .then(function (bRes) {
              if (!bRes.error && (!bRes.data || bRes.data.status_ttd !== "SIGNED")) {
                throw new Error("PDF resmi untuk " + noBukti + " belum berstatus SIGNED. Terbitkan dulu di menu Arsip & Log.");
              }
              return Supa.callEdgeFunction("finalisasi-bukti-stok", {
                body: { transaksi_id: trx.id }
              }).then(function (fRes) {
                if (!fRes.ok || !fRes.data || !isSafeHttpUrl(fRes.data.signed_url)) {
                  throw new Error((fRes && fRes.error) || "Tautan download PDF tidak tersedia.");
                }
                const dlObj = {
                  no_bukti: noBukti,
                  filename: buildPdfFilename(noBukti),
                  signed_url: fRes.data.signed_url,
                  status_ttd: fRes.data.status_ttd || "SIGNED",
                  expires_in: Number(fRes.data.signed_url_expires_in || 0)
                };
                state.downloadInfo = dlObj;
                state.downloadingPdf = false;
                if (document.getElementById("vf-root")) render();
                downloadFileFromUrl(dlObj.signed_url, dlObj.filename, null);
              });
            });
        })
        .catch(function (err) {
          state.downloadingPdf = false;
          UI.toast((err && err.message) || "Gagal menyiapkan download PDF.", "error", 5200);
          if (document.getElementById("vf-root")) render();
        });
    }

    function submitManualQuery() {
      const parsed = parseManualInput(state.queryInput);
      const hint = state.noBuktiHint.trim();

      if (parsed.kind === "empty") {
        state.result = null;
        state.error = null;
        state.infoNotice = hint
          ? "Nomor bukti " + hint + " tidak bisa dicek sendirian. Silakan pilih file PDF aslinya lewat tombol \"Pilih File PDF\" di atas" + (isLoggedIn() ? " (atau klik \"Download PDF\" di samping Nomor Bukti untuk mengambil file resminya)" : "") + ", atau tempel hash SHA-256 (64 karakter)."
          : "Pilih file PDF bukti terlebih dahulu, atau tempel hash SHA-256 (64 karakter) / teks JSON QR.";
        render();
        return;
      }

      if (parsed.kind === "nomor_only") {
        state.noBuktiHint = parsed.nomor_bukti;
        state.queryInput = "";
        state.result = null;
        state.error = null;
        state.infoNotice = "Demi keamanan, pengecekan publik tidak bisa hanya memakai nomor bukti (" + parsed.nomor_bukti + "). Nomor sudah dipindahkan ke kolom pencocokan. Silakan pilih file PDF asli di atas, atau tempel hash SHA-256 / teks JSON QR.";
        render();
        return;
      }

      if (parsed.kind === "hash") {
        const body = { mode: "file", pdf_sha256: parsed.pdf_sha256 };
        if (hint) body.no_bukti_hint = hint;
        runVerify(body);
        return;
      }

      if (parsed.kind === "qr") {
        const qrBody = { mode: "qr", qr_raw: parsed.qr_raw };
        if (parsed.no_bukti_hint || hint) qrBody.no_bukti_hint = parsed.no_bukti_hint || hint;
        if (parsed.sig) qrBody.sig = parsed.sig;
        runVerify(qrBody);
      }
    }

    function handleFilePick(file) {
      if (!file) return;
      state.fileName = file.name;
      state.computedHash = "";
      state.error = null;
      state.infoNotice = "";
      state.result = null;
      state.checking = true;
      render();

      Supa.sha256HexFromBlob(file).then(function (hex) {
        state.computedHash = hex;
        state.queryInput = hex;
        const body = { mode: "file", pdf_sha256: hex };
        if (state.noBuktiHint.trim()) body.no_bukti_hint = state.noBuktiHint.trim();
        runVerify(body);
      }).catch(function () {
        state.checking = false;
        state.error = "File PDF tidak dapat dibaca di browser. Pastikan file tidak rusak lalu pilih ulang.";
        render();
      });
    }

    function renderDownloadBanner() {
      const dl = state.downloadInfo;
      if (!dl) return "";
      const expText = formatExpiresLabel(dl.expires_in);
      return (
        '<div class="alert-banner success" style="margin-top:12px;">' +
          '<div class="flex items-center justify-between flex-wrap gap-2" style="width:100%;">' +
            '<div>' +
              '<strong>File PDF siap diunduh:</strong> <span class="mono">' + UI.escapeHtml(dl.filename) + '</span>' +
              (expText ? '<div class="text-sm" style="margin-top:2px;">Tautan berlaku sekitar ' + UI.escapeHtml(expText) + '.</div>' : '') +
            '</div>' +
            '<div class="flex flex-wrap gap-2">' +
              '<button type="button" class="btn btn-primary btn-sm" id="vf-dl-again">Download PDF</button>' +
              '<a class="btn btn-outline btn-sm" href="' + UI.escapeHtml(dl.signed_url) + '" target="_blank" rel="noopener">Buka Tab PDF</a>' +
              '<button type="button" class="btn btn-outline btn-sm" id="vf-dl-dismiss">Tutup</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    function renderResultCard() {
      if (state.infoNotice) {
        return '<div class="alert-banner info" style="margin-top:14px;">' + UI.escapeHtml(state.infoNotice) + '</div>';
      }
      if (state.error) {
        return UI.renderErrorCard("Pengecekan Belum Berhasil", state.error);
      }
      if (!state.result) return "";

      const r = state.result;
      const loggedIn = isLoggedIn();
      const rawStatus = String(r.status_verifikasi || r.verdict || r.status || "").toUpperCase();
      const isValid = rawStatus === "VALID" || (!rawStatus && r.valid === true);
      const isTampered = rawStatus === "TIDAK_VALID_TERMODIFIKASI" || rawStatus === "TIDAK_VALID";

      const badgeStatus = isValid ? "VALID" : (isTampered ? "TIDAK_VALID" : "TIDAK_DITEMUKAN");
      const cardBorder = isValid ? "var(--emerald-500)" : (isTampered ? "var(--rose-border)" : "var(--amber-border, #f59e0b)");
      const cardBg = isValid ? "var(--emerald-50)" : (isTampered ? "var(--rose-bg)" : "var(--amber-bg, #fffbeb)");
      const titleColor = isValid ? "var(--emerald-900)" : (isTampered ? "var(--rose-text)" : "#92400e");

      let headline = "Bukti PDF Belum Ditemukan";
      let fallbackMsg = "Catatan bukti yang cocok belum ada. Pastikan file berasal dari sistem Gudang Stok BLIMI dan transaksi di menu Arsip & Log sudah berstatus SIGNED (PDF sudah terbit).";
      if (isValid) {
        headline = "Dokumen Asli & Terverifikasi";
        fallbackMsg = "File PDF ini cocok dengan catatan resmi di database dan belum mengalami perubahan.";
      } else if (isTampered) {
        headline = "Peringatan: Dokumen Tidak Valid / Berubah";
        fallbackMsg = "Sidik jari file PDF berbeda dengan catatan resmi. File ini kemungkinan telah diedit, rusak, atau disimpan ulang dengan aplikasi PDF lain.";
      }

      const detail = r.detail || r.data || r.bukti || {};
      const cmp = r.perbandingan_hash || {};
      const noBukti = detail.no_bukti || detail.nomor_bukti || r.nomor_bukti || "";
      const stTtd = detail.status_ttd || r.status_ttd || "";
      const sigMode = detail.signature_mode || r.signature_mode || "";
      const hashResmi = cmp.sha256_resmi_db || detail.pdf_sha256_resmi || detail.pdf_sha256 || r.pdf_sha256 || "";
      const hashDicek = cmp.sha256_file_dicek || state.computedHash || "";
      const waktuTerbit = detail.waktu_terbit || detail.signed_at || r.signed_at || "";
      const ukuranText = formatBytes(detail.ukuran_byte);
      const items = Array.isArray(detail.items) ? detail.items : [];

      const rawSignedUrl = r.signed_url || detail.signed_url || "";
      const signedUrl = isSafeHttpUrl(rawSignedUrl) ? rawSignedUrl : "";
      const signedExpires = formatExpiresLabel(r.signed_url_expires_in || detail.signed_url_expires_in || 0);
      const rawDriveUrl = detail.drive_web_url || r.drive_web_url || "";
      const driveUrl = isSafeHttpUrl(rawDriveUrl) ? rawDriveUrl : "";
      const extUrl = (r.panduan_verifikasi_eksternal && r.panduan_verifikasi_eksternal.url) || CFG.VERIFY_EXTERNAL_URL || "https://tte.komdigi.go.id/verifyPDF";

      const hasMeta = Boolean(noBukti || stTtd || sigMode || hashResmi || hashDicek || waktuTerbit || ukuranText || typeof r.qr_sig_cocok === "boolean");

      return (
        '<div class="card" style="border-color:' + cardBorder + ';background:' + cardBg + ';margin-top:14px;">' +
          '<div class="flex items-center justify-between flex-wrap gap-2">' +
            '<h3 class="card-title" style="color:' + titleColor + ';">' + UI.escapeHtml(headline) + '</h3>' +
            UI.renderStatusBadge(badgeStatus) +
          '</div>' +
          '<p class="text-sm mt-2 mb-0" style="color:var(--slate-700);">' + UI.escapeHtml(r.message || fallbackMsg) + '</p>' +
          (hasMeta
            ? '<div class="table-wrap mt-3"><table class="data-table"><tbody>' +
                (noBukti ? '<tr><th style="width:180px;">Nomor Bukti</th><td class="mono"><strong>' + UI.escapeHtml(noBukti) + '</strong></td></tr>' : '') +
                (stTtd ? '<tr><th>Status Tanda Tangan</th><td>' + UI.renderStatusBadge(stTtd) + '</td></tr>' : '') +
                (sigMode ? '<tr><th>Mode Tanda Tangan</th><td>' + UI.escapeHtml(sigMode) + '</td></tr>' : '') +
                (typeof r.qr_sig_cocok === "boolean"
                  ? '<tr><th>Kecocokan Tanda Tangan QR</th><td>' + (r.qr_sig_cocok ? '<span class="badge badge-emerald">Cocok</span>' : '<span class="badge badge-rose">Tidak Cocok</span>') + '</td></tr>'
                  : '') +
                (waktuTerbit ? '<tr><th>Waktu Terbit</th><td>' + UI.escapeHtml(UI.formatWitaDateTime(waktuTerbit)) + '</td></tr>' : '') +
                (ukuranText ? '<tr><th>Ukuran File Resmi</th><td>' + UI.escapeHtml(ukuranText) + '</td></tr>' : '') +
                (hashDicek ? '<tr><th>SHA-256 File Dicek</th><td class="mono" style="word-break:break-all;font-size:12px;">' + UI.escapeHtml(hashDicek) + '</td></tr>' : '') +
                (hashResmi ? '<tr><th>SHA-256 Resmi (DB)</th><td class="mono" style="word-break:break-all;font-size:12px;">' + UI.escapeHtml(hashResmi) + '</td></tr>' : '') +
              '</tbody></table></div>'
            : '') +
          (items.length > 0
            ? '<div class="mt-3"><div style="font-weight:700;font-size:13px;margin-bottom:6px;color:var(--slate-800);">Ringkasan Barang di Bukti Ini</div>' +
                '<div class="table-wrap"><table class="data-table"><thead><tr><th>Barang</th><th>Jumlah</th></tr></thead><tbody>' +
                  items.map(function (it) {
                    const qty = it.qty_diterima !== undefined && it.qty_diterima !== null
                      ? it.qty_diterima
                      : (it.qty_fisik !== undefined && it.qty_fisik !== null ? it.qty_fisik : it.qty_diminta);
                    return (
                      '<tr>' +
                        '<td><strong>' + UI.escapeHtml(it.nama_barang || it.nama || "Barang") + '</strong>' + (it.sku ? ' <span class="mono text-sm" style="color:var(--slate-500);">(' + UI.escapeHtml(it.sku) + ')</span>' : '') + '</td>' +
                        '<td>' + UI.escapeHtml(UI.formatNumber(qty || 0)) + ' ' + UI.escapeHtml(it.satuan || "pcs") + '</td>' +
                      '</tr>'
                    );
                  }).join("") +
                '</tbody></table></div>' +
              '</div>'
            : '') +
          '<div class="flex flex-wrap gap-2 mt-3">' +
            (signedUrl
              ? '<button type="button" class="btn btn-primary btn-sm" id="vf-res-dl-pdf">Download PDF Resmi</button>' +
                '<a class="btn btn-outline btn-sm" href="' + UI.escapeHtml(signedUrl) + '" target="_blank" rel="noopener">Buka Tab PDF</a>'
              : (loggedIn && isValid && noBukti
                ? '<button type="button" class="btn btn-primary btn-sm" id="vf-res-fetch-pdf"' + (state.downloadingPdf ? ' disabled' : '') + '>' + (state.downloadingPdf ? 'Menyiapkan PDF...' : 'Download PDF Resmi') + '</button>'
                : '')) +
            (driveUrl ? '<a class="btn btn-soft btn-sm" href="' + UI.escapeHtml(driveUrl) + '" target="_blank" rel="noopener">Buka di Google Drive</a>' : '') +
            '<a class="btn btn-outline btn-sm" href="' + UI.escapeHtml(extUrl) + '" target="_blank" rel="noopener">Cek di Portal Komdigi (PSrE)</a>' +
          '</div>' +
          (signedUrl && signedExpires
            ? '<div class="form-hint mt-2">Tautan download PDF berlaku sekitar ' + UI.escapeHtml(signedExpires) + '.</div>'
            : (!signedUrl && isValid && !loggedIn
              ? '<div class="form-hint mt-2">File PDF asli hanya dapat diunduh setelah login melalui akun gudang (menu Arsip &amp; Log) demi keamanan dokumen.</div>'
              : '')) +
        '</div>'
      );
    }

    function render() {
      const loggedIn = isLoggedIn();
      container.innerHTML =
        '<div id="vf-root">' +
          '<div class="card">' +
            '<h3 class="card-title">Verifikasi Keaslian Bukti Stok PDF</h3>' +
            '<p class="card-sub">Alat cek asli atau palsu untuk file PDF bukti stok. Dapat dibuka tanpa login.</p>' +

            '<div class="form-group mt-3" style="padding:12px;border:1px dashed var(--emerald-500);border-radius:var(--radius-sm);background:var(--emerald-50);">' +
              '<label class="form-label" for="vf-file" style="color:var(--emerald-900);">Cara 1 (Paling Mudah): Pilih File PDF dari Perangkat</label>' +
              '<input id="vf-file" class="form-control" type="file" accept="application/pdf,.pdf" style="background:#fff;">' +
              (state.computedHash
                ? '<div class="form-hint mt-2">File dipilih: <strong>' + UI.escapeHtml(state.fileName) + '</strong><br>Hash SHA-256: <span class="mono" style="word-break:break-all;">' + UI.escapeHtml(state.computedHash) + '</span></div>'
                : '<div class="form-hint mt-2">Isi file tidak diunggah ke server. Browser hanya mencocokkan sidik jari digital (SHA-256) dengan catatan asli.</div>') +
            '</div>' +

            '<div style="border-top:1px solid var(--border-soft);padding-top:12px;margin-top:12px;">' +
              '<div class="form-group">' +
                '<label class="form-label" for="vf-hint">Nomor Bukti untuk Pencocokan (Opsional)</label>' +
                '<div class="flex gap-2 flex-wrap">' +
                  '<input id="vf-hint" class="form-control mono" style="flex:1;min-width:210px;" type="text" value="' + UI.escapeHtml(state.noBuktiHint) + '" placeholder="Mis. PBK-20261230-0001 (opsional, diisi otomatis dari Arsip)">' +
                  (loggedIn
                    ? '<button type="button" class="btn btn-outline" id="vf-btn-dl-hint"' + (state.downloadingPdf ? ' disabled' : '') + '>' + (state.downloadingPdf ? 'Menyiapkan PDF...' : 'Download PDF') + '</button>'
                    : '') +
                '</div>' +
                (loggedIn
                  ? '<div class="form-hint mt-2">Khusus akun login: klik <strong>Download PDF</strong> untuk mengunduh file PDF resmi yang sudah berstatus SIGNED.</div>'
                  : '') +
              '</div>' +
              '<div class="form-group mb-0">' +
                '<label class="form-label" for="vf-input">Cara 2: Tempel Hash SHA-256 (64 karakter) atau Teks QR</label>' +
                '<div class="flex gap-2 flex-wrap">' +
                  '<input id="vf-input" class="form-control mono" style="flex:1;min-width:210px;" type="text" value="' + UI.escapeHtml(state.queryInput) + '" placeholder="Tempel 64 karakter hex SHA-256 atau JSON QR">' +
                  '<button type="button" class="btn btn-primary" id="vf-btn-check"' + (state.checking ? ' disabled' : '') + '>' +
                    (state.checking ? 'Memeriksa...' : 'Verifikasi') +
                  '</button>' +
                '</div>' +
                '<div class="form-hint mt-2">Demi keamanan, pengecekan publik tidak bisa hanya memasukkan nomor bukti tanpa file PDF, hash SHA-256, atau QR bertanda tangan.</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
          renderDownloadBanner() +
          renderResultCard() +
        '</div>';

      const hintEl = document.getElementById("vf-hint");
      hintEl.addEventListener("input", function (e) { state.noBuktiHint = e.target.value; });

      const dlHintBtn = document.getElementById("vf-btn-dl-hint");
      if (dlHintBtn) {
        dlHintBtn.addEventListener("click", function () {
          downloadPdfByNomorBukti(state.noBuktiHint, dlHintBtn);
        });
      }

      const dlAgainBtn = document.getElementById("vf-dl-again");
      if (dlAgainBtn && state.downloadInfo) {
        dlAgainBtn.addEventListener("click", function () {
          downloadFileFromUrl(state.downloadInfo.signed_url, state.downloadInfo.filename, dlAgainBtn);
        });
      }
      const dlDismissBtn = document.getElementById("vf-dl-dismiss");
      if (dlDismissBtn) {
        dlDismissBtn.addEventListener("click", function () {
          state.downloadInfo = null;
          render();
        });
      }

      const resDlBtn = document.getElementById("vf-res-dl-pdf");
      if (resDlBtn && state.result) {
        const resDetail = state.result.detail || state.result.data || state.result.bukti || {};
        const resUrl = state.result.signed_url || resDetail.signed_url || "";
        const resNo = resDetail.no_bukti || resDetail.nomor_bukti || state.result.nomor_bukti || state.noBuktiHint;
        resDlBtn.addEventListener("click", function () {
          downloadFileFromUrl(resUrl, buildPdfFilename(resNo), resDlBtn);
        });
      }

      const resFetchBtn = document.getElementById("vf-res-fetch-pdf");
      if (resFetchBtn && state.result) {
        const fetchDetail = state.result.detail || state.result.data || state.result.bukti || {};
        const fetchNo = fetchDetail.no_bukti || fetchDetail.nomor_bukti || state.result.nomor_bukti || state.noBuktiHint;
        resFetchBtn.addEventListener("click", function () {
          downloadPdfByNomorBukti(fetchNo, resFetchBtn);
        });
      }

      const inp = document.getElementById("vf-input");
      inp.addEventListener("input", function (e) { state.queryInput = e.target.value; });
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          submitManualQuery();
        }
      });

      document.getElementById("vf-btn-check").addEventListener("click", submitManualQuery);
      document.getElementById("vf-file").addEventListener("change", function (e) {
        const f = e.target.files && e.target.files[0];
        if (f) handleFilePick(f);
      });
    }

    // Penanganan parameter URL awal tanpa auto-hit nomor bukti saja
    if (paramQrRaw) {
      render();
      runVerify({ mode: "qr", qr_raw: paramQrRaw, no_bukti_hint: paramNoBukti || undefined });
    } else if (paramNoBukti && paramSig) {
      render();
      runVerify({
        mode: "qr",
        qr_raw: JSON.stringify({ n: paramNoBukti, h: paramSig }),
        no_bukti_hint: paramNoBukti,
        sig: paramSig
      });
    } else if (/^[0-9a-f]{64}$/i.test(paramHash)) {
      render();
      const payload = { mode: "file", pdf_sha256: paramHash.toLowerCase() };
      if (paramNoBukti) payload.no_bukti_hint = paramNoBukti;
      runVerify(payload);
    } else {
      if (paramNoBukti) {
        state.infoNotice = "Nomor bukti " + paramNoBukti + " sudah disiapkan. Pilih file PDF bukti lewat tombol \"Pilih File PDF\" di atas" + (isLoggedIn() ? " (atau klik \"Download PDF\" di samping Nomor Bukti untuk mengunduh file resminya terlebih dahulu)" : "") + ", atau tempel hash SHA-256 (64 karakter).";
      }
      render();
    }
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/verifikasi", renderVerifikasiView);
  }
})();