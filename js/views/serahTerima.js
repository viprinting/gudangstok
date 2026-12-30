/* View Scan Barcode/QR Serah-Terima (via rpc_konfirmasi_terima_qr + finalisasi PDF) */
(function () {
  "use strict";

  const UI = window.GudangUI;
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

  function renderSerahTerimaView(container, ctx) {
    const initialCode = (ctx.params && (ctx.params.kode || ctx.params.token)) || "";

    const state = {
      codeInput: String(initialCode),
      scanning: false,
      previewTrx: null,
      previewItems: [],
      previewLoading: false,
      readyList: [],
      listLoading: false,
      confirming: false,
      doneResult: null
    };
    activeState = state;

    function loadReadyList() {
      if (!Supa.isConfigured()) return;
      state.listLoading = true;
      render();
      Supa.getClient()
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, tujuan_cabang, status, catatan, created_at")
        .in("status", ["MENUNGGU_TERIMA"])
        .order("created_at", { ascending: false })
        .limit(20)
        .then(function (res) {
          state.listLoading = false;
          state.readyList = res && !res.error && res.data ? res.data : [];
          if (document.getElementById("st-root")) render();
        });
    }

    function loadPreviewByNomor(nomorBukti) {
      if (!nomorBukti || !Supa.isConfigured()) return;
      state.previewLoading = true;
      render();

      const client = Supa.getClient();
      client
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, status, catatan, created_at")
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
      const tokenAtauKode = String(rawCode || "").trim();
      if (!tokenAtauKode) {
        UI.toast("Masukkan kode cadangan atau scan QR terlebih dahulu.", "warning");
        return;
      }
      if (!Supa.isConfigured()) {
        UI.toast("SUPABASE_ANON_KEY belum diisi pada js/config.js.", "error");
        return;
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
            UI.toast("Verifikasi kode gagal: " + rpcRes.error.message, "error", 6000);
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
                  signed_url: pdfData.signed_url || null
                };
                if (statusTtd === "MENUNGGU_TTD_PSRE") {
                  UI.toast("Serah-terima " + noBukti + " selesai; PDF menunggu konfirmasi PSrE.", "info", 4800);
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
                    UI.toast("PDF gagal terbit. Stok dikembalikan & " + noBukti + " kembali ke Menunggu Terima. Minta Kepala Gudang perpanjang/buat QR baru.", "error", 7000);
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
              state.codeInput = String(decodedText || "").trim();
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
      container.innerHTML =
        '<div id="st-root">' +
          (dr
            ? (dr.cancelled
                ? '<div class="card" style="border-color:var(--rose-border);background:var(--rose-bg);margin-bottom:14px;">' +
                    '<div class="flex items-center justify-between flex-wrap gap-2">' +
                      '<div>' +
                        '<div style="font-weight:800;color:var(--rose-text);">Dikembalikan ke Menunggu Terima</div>' +
                        '<div class="mono" style="font-size:13px;">No. Bukti: <strong>' + UI.escapeHtml(dr.nomor_bukti) + '</strong></div>' +
                        '<div class="text-sm mt-2" style="color:var(--rose-text);">PDF gagal terbit: ' + UI.escapeHtml(dr.pdf_error || "-") + '</div>' +
                        '<div class="text-sm mt-1" style="color:var(--slate-700);">Stok telah dikembalikan otomatis dan dicatat ke buku besar mutasi. Tidak perlu pengajuan ulang - minta Kepala Gudang membuat/memperpanjang QR baru di menu Siapkan / Packing.</div>' +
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
                          ? '<div class="text-sm mt-2" style="color:var(--emerald-800);">Bukti PDF: <strong>' + UI.escapeHtml(dr.status_ttd || "SIGNED") + '</strong></div>'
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
              '<div><h3 class="card-title">Scan QR / Kode Serah-Terima</h3><p class="card-sub">Masukkan token QR atau kode cadangan dari Kepala Gudang</p></div>' +
              '<button type="button" class="btn btn-sm ' + (state.scanning ? 'btn-danger' : 'btn-outline') + '" id="st-btn-cam">' +
                UI.icon("qr") + '<span>' + (state.scanning ? "Hentikan Kamera" : "Mulai Kamera") + '</span>' +
              '</button>' +
            '</div>' +
            (state.scanning ? '<div id="st-qr-reader" class="scanner-viewport" style="margin-bottom:12px;"></div>' : '') +
            '<div class="flex gap-2 flex-wrap">' +
              '<input id="st-code-input" class="form-control mono" style="flex:1;min-width:210px;" type="text" value="' + UI.escapeHtml(state.codeInput) + '" placeholder="Scan QR, tempel token, atau ketik kode cadangan">' +
              '<button type="button" class="btn btn-primary" id="st-btn-confirm"' + (state.confirming ? ' disabled' : '') + '>' +
                (state.confirming ? '<span class="spinner spinner-sm"></span><span>Memvalidasi...</span>' : UI.icon("check") + '<span>Konfirmasi Terima</span>') +
              '</button>' +
            '</div>' +
          '</div>' +
          (state.previewLoading
            ? '<div class="card">' + UI.renderLoading("Memuat preview barang...") + '</div>'
            : state.previewTrx
              ? '<div class="card" style="border-color:var(--emerald-500);">' +
                  '<div class="card-header">' +
                    '<div>' +
                      '<h3 class="card-title">Preview: ' + UI.escapeHtml(state.previewTrx.nomor_bukti) + '</h3>' +
                      '<p class="card-sub">Tujuan: ' + UI.escapeHtml(state.previewTrx.tujuan_cabang) + ' | Ketik kode cadangan di kolom atas untuk mengonfirmasi terima</p>' +
                    '</div>' +
                    UI.renderStatusBadge(state.previewTrx.status) +
                  '</div>' +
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
                ? UI.renderEmpty("Belum ada barang menunggu serah-terima", "Setelah Kepala Gudang menyelesaikan Packing & membuat kode, daftar akan muncul di sini.")
                : '<div style="display:flex;flex-direction:column;gap:8px;">' +
                    state.readyList.map(function (r) {
                      return (
                        '<button type="button" class="btn btn-outline" data-st-pick="' + UI.escapeHtml(r.nomor_bukti) + '" style="justify-content:space-between;width:100%;text-align:left;">' +
                          '<span><strong class="mono">' + UI.escapeHtml(r.nomor_bukti) + '</strong><br><span class="text-sm" style="color:var(--slate-600);">Tujuan: ' + UI.escapeHtml(r.tujuan_cabang) + '</span></span>' +
                          UI.renderStatusBadge(r.status) +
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