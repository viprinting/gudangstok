/* View Scan Barcode/QR Serah-Terima (Kepala Gudang/Owner/PLT aktif, via rpc_konfirmasi_terima_qr + finalisasi PDF) */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;

  let activeScanner = null;
  let activeState = null;

  function stopScannerQuietly() {
    if (!activeScanner) return Promise.resolve();
    const inst = activeScanner;
    activeScanner = null;
    return inst.stop().catch(function () {}).then(function () {
      try { inst.clear(); } catch (e) {}
    });
  }

  function unwrapRpcRow(data) {
    if (!data) return null;
    if (Array.isArray(data)) return data.length > 0 ? data[0] : null;
    return data;
  }

  function normalizeScanInput(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    if (/^GUDANG:TX:/i.test(trimmed)) {
      return "GUDANG:TX:" + trimmed.slice(10).replace(/\s+/g, "").toLowerCase();
    }
    const compact = trimmed.replace(/\s+/g, "");
    if (/^[0-9]{6}$/.test(compact)) return compact;
    if (/^[0-9a-fA-F]{32}$/.test(compact)) return compact.toLowerCase();
    return compact;
  }

  function renderOtpBadgeHtml(otp) {
    if (!otp) return "";
    const now = Date.now();
    const st = otp.otp_state;
    const qrMs = otp.qr_expires_at ? new Date(otp.qr_expires_at).getTime() : 0;
    const otpMs = otp.otp_expires_at ? new Date(otp.otp_expires_at).getTime() : 0;
    if (st === "SIAP_UNDUH" && qrMs > now) {
      return '<span class="badge badge-emerald">QR Aktif</span>';
    }
    if (st === "MENUNGGU_OTP" && otpMs > now) {
      return '<span class="badge badge-amber">Menunggu Input OTP</span>';
    }
    if (st === "OTP_KEDALUWARSA" || (st === "SIAP_UNDUH" && qrMs <= now) || (st === "MENUNGGU_OTP" && otpMs <= now)) {
      return '<span class="badge badge-amber">OTP/QR Hangus</span>';
    }
    return '<span class="badge" style="background:#f1f5f9;color:#475569;">Belum OTP WA</span>';
  }

  function renderSerahTerimaView(container, ctx) {
    const profile = (ctx && ctx.profile) || {};
    const isMgr = Auth && typeof Auth.isOpsManager === "function"
      ? Auth.isOpsManager()
      : (Auth && typeof Auth.isManager === "function"
        ? Auth.isManager()
        : (profile.role === "kepala_gudang" || profile.role === "owner"));
    const pltInfo = (Auth && typeof Auth.getPltInfo === "function") ? Auth.getPltInfo() : null;

    if (!isMgr) {
      stopScannerQuietly();
      container.innerHTML =
        '<div id="st-root">' +
          '<div class="card">' +
            '<div class="card-header"><div><h3 class="card-title">Scan Terima Khusus Kepala Gudang / Owner / PLT Aktif</h3><p class="card-sub">Alur serah-terima terbaru menggunakan OTP WA penerima</p></div></div>' +
            '<p class="text-sm" style="color:var(--slate-700);">Sebagai penerima barang, buka menu <strong>Pengajuan &rarr; Daftar Pengajuan</strong>, lalu tekan <strong>Kirim OTP WA</strong> pada transaksi berstatus <strong>MENUNGGU TERIMA</strong> untuk mengunduh PDF QR. Tunjukkan PDF QR tersebut kepada Kepala Gudang/Owner saat pengambilan.</p>' +
            '<div class="mt-3"><button type="button" class="btn btn-primary btn-sm" id="st-go-pengajuan">Buka Pengajuan</button></div>' +
          '</div>' +
        '</div>';
      const goBtn = document.getElementById("st-go-pengajuan");
      if (goBtn) {
        goBtn.addEventListener("click", function () {
          ctx.navigate("/pengajuan");
        });
      }
      return;
    }

    const initialCode = (ctx.params && (ctx.params.kode || ctx.params.token)) || "";

    const state = {
      codeInput: String(initialCode),
      scanning: false,
      previewTrx: null,
      previewItems: [],
      previewLoading: false,
      readyList: [],
      otpStatusMap: {},
      listLoading: false,
      confirming: false,
      doneResult: null
    };
    activeState = state;

    function loadOtpStatuses(rows) {
      if (!rows || rows.length === 0 || !Supa.isConfigured()) return;
      const ids = rows.map(function (r) { return r.id; }).slice(0, 100);
      Supa.getClient()
        .rpc("rpc_status_qr_penerima", { p_transaksi_ids: ids })
        .then(function (res) {
          if (!res.error && Array.isArray(res.data)) {
            const nextMap = {};
            res.data.forEach(function (item) {
              nextMap[item.transaksi_id] = item;
            });
            state.otpStatusMap = nextMap;
            if (document.getElementById("st-root")) render();
          }
        })
        .catch(function () {});
    }

    function loadReadyList() {
      if (!Supa.isConfigured()) return;
      state.listLoading = true;
      render();
      Supa.getClient()
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, tujuan_cabang, status, catatan, diajukan_oleh, created_at")
        .in("status", ["MENUNGGU_TERIMA"])
        .order("created_at", { ascending: false })
        .limit(20)
        .then(function (res) {
          state.listLoading = false;
          state.readyList = res && !res.error && res.data ? res.data : [];
          if (document.getElementById("st-root")) render();
          loadOtpStatuses(state.readyList);
        });
    }

    function loadPreviewByNomor(nomorBukti) {
      if (!nomorBukti || !Supa.isConfigured()) return;
      state.previewLoading = true;
      render();

      const client = Supa.getClient();
      client
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, status, catatan, diajukan_oleh, created_at")
        .eq("nomor_bukti", nomorBukti)
        .maybeSingle()
        .then(function (res) {
          if (res.error || !res.data) {
            state.previewLoading = false;
            state.previewTrx = null;
            state.previewItems = [];
            if (res.error) UI.toast("Gagal memuat preview: " + res.error.message, "error");
            render();
            return;
          }
          const trx = res.data;
          return client
            .from("transaksi_stok_detail")
            .select("id, qty_diminta, qty_fisik, satuan, master_barang(sku, nama_barang)")
            .eq("transaksi_id", trx.id)
            .then(function (dRes) {
              state.previewLoading = false;
              state.previewTrx = trx;
              state.previewItems = (dRes && !dRes.error && dRes.data ? dRes.data : []).map(function (it) {
                const mb = Array.isArray(it.master_barang) ? it.master_barang[0] : it.master_barang;
                return {
                  sku: (mb && mb.sku) || "-",
                  nama_barang: (mb && mb.nama_barang) || "Barang",
                  satuan: it.satuan || "pcs",
                  qty_diminta: Number(it.qty_diminta || 0),
                  qty_fisik: Number(it.qty_fisik !== null && it.qty_fisik !== undefined ? it.qty_fisik : it.qty_diminta || 0)
                };
              });
              if (document.getElementById("st-root")) {
                render();
                const codeInp = document.getElementById("st-code-input");
                if (codeInp) codeInp.focus();
              }
            });
        });
    }

    function runFinalize(trxId) {
      return Supa.callEdgeFunction("finalisasi-bukti-stok", {
        body: { transaksi_id: trxId }
      });
    }

    function confirmByTokenOrCode(rawCode) {
      if (state.confirming) return;
      const tokenAtauKode = normalizeScanInput(rawCode);
      if (!tokenAtauKode) {
        UI.toast("Masukkan kode cadangan 6 digit atau scan PDF QR terlebih dahulu.", "warning");
        return;
      }
      if (!Supa.isConfigured()) {
        UI.toast("SUPABASE_ANON_KEY belum diisi pada js/config.js.", "error");
        return;
      }

      if (activeScanner) {
        stopScannerQuietly();
        state.scanning = false;
      }

      state.codeInput = tokenAtauKode;
      state.confirming = true;
      state.doneResult = null;
      render();

      Supa.getClient()
        .rpc("rpc_konfirmasi_terima_qr", {
          p_token_atau_kode: tokenAtauKode
        })
        .then(function (rpcRes) {
          if (rpcRes.error) {
            state.confirming = false;
            UI.toast("Verifikasi QR/kode gagal: " + rpcRes.error.message, "error", 6500);
            render();
            return;
          }
          const row = unwrapRpcRow(rpcRes.data) || {};
          const trxId = row.transaksi_id;
          const noBukti = row.nomor_bukti || "-";
          const buktiHash = row.bukti_hash || "";

          if (!trxId) {
            state.confirming = false;
            UI.toast("Konfirmasi berhasil tetapi transaksi_id tidak dikembalikan server.", "warning", 5000);
            loadReadyList();
            return;
          }

          return runFinalize(trxId)
            .catch(function (err) {
              return {
                ok: false,
                error: (err && err.message) || "Koneksi terputus saat menerbitkan PDF.",
                data: null
              };
            })
            .then(function (pdfRes) {
              const pdfData = pdfRes && pdfRes.data ? pdfRes.data : {};
              const statusTtd = pdfData.status_ttd || null;
              const pdfGagal = !pdfRes.ok || statusTtd === "GAGAL_TTD";

              if (!pdfGagal) {
                state.confirming = false;
                state.previewTrx = null;
                state.previewItems = [];
                state.codeInput = "";
                state.doneResult = {
                  cancelled: false,
                  cancel_ok: false,
                  transaksi_id: trxId,
                  nomor_bukti: noBukti,
                  bukti_hash: buktiHash,
                  pdf_ok: true,
                  pdf_error: null,
                  cancel_error: null,
                  status_ttd: statusTtd,
                  signed_url: pdfData.signed_url || null,
                  tg_queued: Boolean(pdfData.telegram && pdfData.telegram.queued),
                  drive_queued: Boolean(pdfData.drive && pdfData.drive.queued),
                  wa_queued: Boolean(pdfData.wa_notif && pdfData.wa_notif.queued)
                };
                if (statusTtd === "MENUNGGU_TTD_PSRE") {
                  UI.toast("Serah-terima " + noBukti + " selesai; PDF menunggu konfirmasi PSrE.", "info", 4800);
                } else if (state.doneResult.tg_queued || state.doneResult.drive_queued || state.doneResult.wa_queued) {
                  UI.toast("Serah-terima " + noBukti + " selesai! Arsip PDF (Drive/Telegram) & WA diproses di latar belakang.", "success", 4600);
                } else {
                  UI.toast("Serah-terima " + noBukti + " selesai & bukti PDF terbit!", "success", 4200);
                }
                loadReadyList();
                return;
              }

              const pdfErrMsg =
                (pdfRes && pdfRes.error) ||
                pdfData.error ||
                pdfData.message ||
                "Gagal menerbitkan PDF.";

              return Supa.getClient()
                .rpc("rpc_batalkan_serah_terima_gagal_pdf", {
                  p_transaksi_id: trxId,
                  p_alasan: pdfErrMsg
                })
                .then(function (cancelRes) {
                  state.confirming = false;
                  state.previewTrx = null;
                  state.previewItems = [];
                  state.codeInput = "";
                  if (!cancelRes.error) {
                    state.doneResult = {
                      cancelled: true,
                      cancel_ok: true,
                      transaksi_id: trxId,
                      nomor_bukti: noBukti,
                      bukti_hash: buktiHash,
                      pdf_ok: false,
                      pdf_error: pdfErrMsg,
                      cancel_error: null,
                      status_ttd: "GAGAL_TTD",
                      signed_url: null
                    };
                    UI.toast("PDF gagal terbit. Stok dikembalikan & " + noBukti + " kembali ke Menunggu Terima. Minta penerima menerbitkan ulang PDF QR melalui OTP WA di Daftar Pengajuan.", "error", 7500);
                  } else {
                    state.doneResult = {
                      cancelled: false,
                      cancel_ok: false,
                      transaksi_id: trxId,
                      nomor_bukti: noBukti,
                      bukti_hash: buktiHash,
                      pdf_ok: false,
                      pdf_error: pdfErrMsg,
                      cancel_error: cancelRes.error.message,
                      status_ttd: statusTtd,
                      signed_url: null
                    };
                    UI.toast("PDF gagal & pengembalian ke Menunggu Terima gagal: " + cancelRes.error.message, "error", 7000);
                  }
                  loadReadyList();
                })
                .catch(function (cErr) {
                  state.confirming = false;
                  state.previewTrx = null;
                  state.previewItems = [];
                  state.codeInput = "";
                  state.doneResult = {
                    cancelled: false,
                    cancel_ok: false,
                    transaksi_id: trxId,
                    nomor_bukti: noBukti,
                    bukti_hash: buktiHash,
                    pdf_ok: false,
                    pdf_error: pdfErrMsg,
                    cancel_error: (cErr && cErr.message) || "Koneksi gagal saat membatalkan serah-terima.",
                    status_ttd: statusTtd,
                    signed_url: null
                  };
                  UI.toast("PDF gagal & pembatalan otomatis tidak terjangkau.", "error", 7000);
                  loadReadyList();
                });
            });
        })
        .catch(function (err) {
          state.confirming = false;
          UI.toast("Gagal memproses serah-terima: " + ((err && err.message) || "Koneksi bermasalah."), "error", 6000);
          render();
        });
    }

    function toggleCamera() {
      if (state.scanning) {
        stopScannerQuietly().then(function () {
          state.scanning = false;
          render();
        });
        return;
      }
      if (!window.Html5Qrcode) {
        UI.toast("Library scanner html5-qrcode belum termuat. Gunakan input kode cadangan / scanner USB.", "warning", 4500);
        return;
      }
      state.scanning = true;
      render();

      const viewportId = "st-qr-reader";
      const el = document.getElementById(viewportId);
      if (!el) {
        state.scanning = false;
        return;
      }

      const scanner = new window.Html5Qrcode(viewportId);
      activeScanner = scanner;
      scanner
        .start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          function (decodedText) {
            if (state.confirming || !activeScanner) return;
            stopScannerQuietly().then(function () {
              state.scanning = false;
              if (state.confirming) {
                render();
                return;
              }
              state.codeInput = normalizeScanInput(decodedText);
              render();
              if (!state.codeInput) {
                UI.toast("QR terbaca kosong. Coba scan ulang atau masukkan kode manual.", "warning", 3500);
                return;
              }
              UI.toast("QR terbaca, memproses serah-terima & menerbitkan PDF...", "info", 3000);
              confirmByTokenOrCode(state.codeInput);
            });
          },
          function () {}
        )
        .catch(function (err) {
          activeScanner = null;
          state.scanning = false;
          UI.toast("Kamera tidak dapat diakses: " + (err && err.message ? err.message : "Izin ditolak."), "error", 4500);
          render();
        });
    }

    function render() {
      const dr = state.doneResult;
      const isSelfPreview = Boolean(state.previewTrx && state.previewTrx.diajukan_oleh && state.previewTrx.diajukan_oleh === profile.user_id);
      container.innerHTML =
        '<div id="st-root">' +
          (pltInfo
            ? '<div class="alert-banner info" style="margin-bottom:12px;"><div><strong>Mode PLT Kepala Gudang Aktif</strong> (Cabang ' + UI.escapeHtml(pltInfo.cabang || "-") + ') s.d. <strong>' + UI.escapeHtml(UI.formatWitaDateTime(pltInfo.selesai_at)) + '</strong>. Anda dapat memindai serah-terima milik staf lain (aturan 2 pihak tetap berlaku).</div></div>'
            : '') +
          (dr
            ? (dr.cancelled
                ? '<div class="card" style="border-color:var(--rose-border);background:var(--rose-bg);margin-bottom:14px;">' +
                    '<div class="flex items-center justify-between flex-wrap gap-2">' +
                      '<div>' +
                        '<div style="font-weight:800;color:var(--rose-text);">Dikembalikan ke Menunggu Terima</div>' +
                        '<div class="mono" style="font-size:13px;">No. Bukti: <strong>' + UI.escapeHtml(dr.nomor_bukti) + '</strong></div>' +
                        '<div class="text-sm mt-2" style="color:var(--rose-text);">PDF gagal terbit: ' + UI.escapeHtml(dr.pdf_error || "-") + '</div>' +
                        '<div class="text-sm mt-1" style="color:var(--slate-700);">Stok telah dikembalikan otomatis dan dicatat ke buku besar mutasi. Tidak perlu pengajuan ulang &mdash; minta penerima menerbitkan ulang PDF QR melalui OTP WA di menu Daftar Pengajuan.</div>' +
                      '</div>' +
                      '<div class="flex flex-wrap gap-2">' +
                        '<button type="button" class="btn btn-outline btn-sm" id="st-go-arsip">Buka Arsip</button>' +
                      '</div>' +
                    '</div>' +
                  '</div>'
                : '<div class="card" style="border-color:' + (dr.pdf_ok ? 'var(--emerald-500)' : 'var(--amber-border, #f59e0b)') + ';background:' + (dr.pdf_ok ? 'var(--emerald-50)' : 'var(--amber-bg, #fffbeb)') + ';margin-bottom:14px;">' +
                    '<div class="flex items-center justify-between flex-wrap gap-2">' +
                      '<div>' +
                        '<div style="font-weight:800;color:' + (dr.pdf_ok ? 'var(--emerald-900)' : '#92400e') + ';">' + (dr.pdf_ok ? 'Serah-Terima Selesai' : 'Perlu Pemeriksaan (PDF / Pembatalan)') + '</div>' +
                        '<div class="mono" style="font-size:13px;">No. Bukti: <strong>' + UI.escapeHtml(dr.nomor_bukti) + '</strong></div>' +
                        (dr.bukti_hash ? '<div class="mono text-sm" style="color:var(--slate-600);">Hash Ledger: ' + UI.escapeHtml(UI.shortenHex(dr.bukti_hash, 10, 8)) + '</div>' : '') +
                        (dr.pdf_ok
                          ? '<div class="text-sm mt-2" style="color:var(--emerald-800);">Bukti PDF: <strong>' + UI.escapeHtml(dr.status_ttd || "SIGNED") + '</strong></div>' +
                            ((dr.tg_queued || dr.drive_queued || dr.wa_queued)
                              ? '<div class="text-sm mt-1" style="color:var(--slate-600);">Pengiriman arsip ' +
                                UI.escapeHtml([dr.drive_queued ? "Google Drive" : "", dr.tg_queued ? "Telegram" : "", dr.wa_queued ? "WA penerima" : ""].filter(Boolean).join(", ")) +
                                ' berjalan di latar belakang. Cek statusnya di menu Arsip &amp; Log.</div>'
                              : '')
                          : '<div class="text-sm mt-2" style="color:var(--rose-text);">Finalisasi PDF gagal: ' + UI.escapeHtml(dr.pdf_error || "-") + '</div>' +
                            (dr.cancel_error ? '<div class="text-sm mt-1" style="color:#92400e;">Pengembalian status otomatis gagal: ' + UI.escapeHtml(dr.cancel_error) + '</div>' : '')) +
                      '</div>' +
                      '<div class="flex flex-wrap gap-2">' +
                        (dr.signed_url ? '<a class="btn btn-primary btn-sm" href="' + UI.escapeHtml(dr.signed_url) + '" target="_blank" rel="noopener">Unduh PDF</a>' : '') +
                        (!dr.pdf_ok ? '<button type="button" class="btn btn-primary btn-sm" id="st-retry-pdf">Ulangi PDF</button>' : '') +
                        '<button type="button" class="btn btn-outline btn-sm" id="st-go-arsip">Buka Arsip</button>' +
                      '</div>' +
                    '</div>' +
                  '</div>')
            : '') +
          '<div class="card">' +
            '<div class="card-header">' +
              '<div><h3 class="card-title">Scan QR / Kode Serah-Terima</h3><p class="card-sub">Pindai PDF QR atau ketik kode cadangan 6 digit dari staf penerima (setelah OTP WA terverifikasi)</p></div>' +
              '<button type="button" class="btn btn-sm ' + (state.scanning ? 'btn-danger' : 'btn-outline') + '" id="st-btn-cam">' +
                UI.icon("qr") + '<span>' + (state.scanning ? "Hentikan Kamera" : "Mulai Kamera") + '</span>' +
              '</button>' +
            '</div>' +
            (state.scanning ? '<div id="st-qr-reader" class="scanner-viewport" style="margin-bottom:12px;"></div>' : '') +
            '<div class="flex gap-2 flex-wrap">' +
              '<input id="st-code-input" class="form-control mono" style="flex:1;min-width:210px;" type="text" value="' + UI.escapeHtml(state.codeInput) + '" placeholder="Scan QR, tempel token, atau ketik kode 6 digit (spasi otomatis dihapus)">' +
              '<button type="button" class="btn btn-primary" id="st-btn-confirm"' + (state.confirming ? ' disabled' : '') + '>' +
                (state.confirming ? '<span class="spinner spinner-sm"></span><span>Memvalidasi...</span>' : UI.icon("check") + '<span>Konfirmasi Terima</span>') +
              '</button>' +
            '</div>' +
          '</div>' +
          (state.previewLoading
            ? '<div class="card">' + UI.renderLoading("Memuat preview barang...") + '</div>'
            : state.previewTrx
              ? '<div class="card" style="border-color:' + (isSelfPreview ? 'var(--amber-border,#f59e0b)' : 'var(--emerald-500)') + ';">' +
                  '<div class="card-header">' +
                    '<div>' +
                      '<h3 class="card-title">Preview: ' + UI.escapeHtml(state.previewTrx.nomor_bukti) + '</h3>' +
                      '<p class="card-sub">Tujuan: ' + UI.escapeHtml(state.previewTrx.tujuan_cabang) + ' | Pindai QR atau ketik kode 6 digit penerima untuk konfirmasi serah-terima</p>' +
                    '</div>' +
                    UI.renderStatusBadge(state.previewTrx.status) +
                  '</div>' +
                  (isSelfPreview
                    ? '<div class="alert-banner" style="background:var(--amber-bg,#fffbeb);border:1px solid var(--amber-border,#f59e0b);color:#92400e;margin-bottom:10px;">Anda adalah pengaju transaksi ini. Sesuai aturan 2 pihak, QR wajib dipindai oleh akun Kepala Gudang / Owner / PLT lain.</div>'
                    : '') +
                  '<div class="table-wrap"><table class="data-table">' +
                    '<thead><tr><th>Barang</th><th>Diminta</th><th>Fisik Siap</th></tr></thead>' +
                    '<tbody>' +
                      state.previewItems.map(function (it) {
                        return (
                          '<tr>' +
                            '<td><strong>' + UI.escapeHtml(it.nama_barang) + '</strong><div class="mono text-sm" style="color:var(--slate-500);">' + UI.escapeHtml(it.sku) + '</div></td>' +
                            '<td>' + UI.escapeHtml(UI.formatNumber(it.qty_diminta)) + ' ' + UI.escapeHtml(it.satuan) + '</td>' +
                            '<td><span class="badge badge-emerald">' + UI.escapeHtml(UI.formatNumber(it.qty_fisik)) + ' ' + UI.escapeHtml(it.satuan) + '</span></td>' +
                          '</tr>'
                        );
                      }).join("") +
                    '</tbody>' +
                  '</table></div>' +
                '</div>'
              : '') +
          '<div class="card">' +
            '<div class="card-header">' +
              '<div><h3 class="card-title">Siap Diambil / Menunggu Terima</h3><p class="card-sub">Ketuk salah satu nomor bukti untuk melihat rincian barang</p></div>' +
              '<button type="button" class="btn btn-outline btn-sm" id="st-list-refresh">' + UI.icon("refresh") + '<span>Segarkan</span></button>' +
            '</div>' +
            (state.listLoading
              ? UI.renderLoading("Memuat daftar...")
              : state.readyList.length === 0
                ? UI.renderEmpty("Belum ada barang menunggu serah-terima", "Setelah barang disiapkan (Menunggu Terima), daftar akan muncul di sini sambil menunggu penerima memverifikasi OTP WA.")
                : '<div style="display:flex;flex-direction:column;gap:8px;">' +
                    state.readyList.map(function (r) {
                      const isSelfRow = Boolean(r.diajukan_oleh && r.diajukan_oleh === profile.user_id);
                      const otpBadge = renderOtpBadgeHtml(state.otpStatusMap[r.id]);
                      return (
                        '<button type="button" class="btn btn-outline" data-st-pick="' + UI.escapeHtml(r.nomor_bukti) + '" style="justify-content:space-between;width:100%;text-align:left;gap:8px;flex-wrap:wrap;">' +
                          '<span><strong class="mono">' + UI.escapeHtml(r.nomor_bukti) + '</strong><br><span class="text-sm" style="color:var(--slate-600);">Tujuan: ' + UI.escapeHtml(r.tujuan_cabang) + '</span></span>' +
                          '<span class="flex flex-wrap gap-2 items-center">' +
                            (isSelfRow ? '<span class="badge badge-amber">Pengajuan Anda</span>' : '') +
                            otpBadge +
                            UI.renderStatusBadge(r.status) +
                          '</span>' +
                        '</button>'
                      );
                    }).join("") +
                  '</div>') +
          '</div>' +
        '</div>';

      document.getElementById("st-btn-cam").addEventListener("click", toggleCamera);
      document.getElementById("st-list-refresh").addEventListener("click", loadReadyList);

      const codeEl = document.getElementById("st-code-input");
      codeEl.addEventListener("input", function (e) { state.codeInput = e.target.value; });
      codeEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          if (state.confirming) return;
          confirmByTokenOrCode(codeEl.value);
        }
      });
      document.getElementById("st-btn-confirm").addEventListener("click", function () {
        if (state.confirming) return;
        confirmByTokenOrCode(codeEl.value);
      });

      const retryBtn = document.getElementById("st-retry-pdf");
      if (retryBtn && dr) {
        retryBtn.addEventListener("click", function () {
          retryBtn.disabled = true;
          retryBtn.textContent = "Membuat PDF...";
          runFinalize(dr.transaksi_id).then(function (pdfRes) {
            state.doneResult.pdf_ok = pdfRes.ok;
            state.doneResult.pdf_error = pdfRes.ok ? null : (pdfRes.error || "Gagal.");
            state.doneResult.status_ttd = (pdfRes.data && pdfRes.data.status_ttd) || null;
            state.doneResult.signed_url = (pdfRes.data && pdfRes.data.signed_url) || null;
            state.doneResult.tg_queued = Boolean(pdfRes.data && pdfRes.data.telegram && pdfRes.data.telegram.queued);
            state.doneResult.drive_queued = Boolean(pdfRes.data && pdfRes.data.drive && pdfRes.data.drive.queued);
            state.doneResult.wa_queued = Boolean(pdfRes.data && pdfRes.data.wa_notif && pdfRes.data.wa_notif.queued);
            render();
          });
        });
      }
      const goArsip = document.getElementById("st-go-arsip");
      if (goArsip) goArsip.addEventListener("click", function () { ctx.navigate("/arsip"); });

      container.querySelectorAll("[data-st-pick]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          loadPreviewByNomor(btn.getAttribute("data-st-pick"));
        });
      });
    }

    render();
    loadReadyList();
  }

  window.addEventListener("hashchange", function () {
    const targetState = activeState;
    stopScannerQuietly().then(function () {
      if (targetState) {
        targetState.scanning = false;
      }
    });
  });

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/serah-terima", renderSerahTerimaView);
  }
})();
