/* View Scan Barcode/QR Serah-Terima & Finalisasi Otomatis PDF */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Supa = window.GudangSupa;

  let activeScanner = null;

  function stopScannerQuietly() {
    if (!activeScanner) return Promise.resolve();
    const inst = activeScanner;
    activeScanner = null;
    return inst.stop().catch(function () {}).then(function () {
      try { inst.clear(); } catch (e) {}
    });
  }

  function renderSerahTerimaView(container, ctx) {
    const initialCode = (ctx.params && (ctx.params.kode || ctx.params.nomor_bukti)) || "";

    const state = {
      codeInput: String(initialCode),
      scanning: false,
      searching: false,
      selectedTrx: null,
      detailItems: [],
      readyList: [],
      listLoading: false,
      confirming: false,
      doneResult: null
    };

    function loadReadyList() {
      if (!Supa.isConfigured()) return;
      state.listLoading = true;
      render();
      Supa.getClient()
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, tujuan_cabang, status, catatan, created_at")
        .in("status", ["SIAP_DIAMBIL", "MENUNGGU_TERIMA"])
        .order("created_at", { ascending: false })
        .limit(20)
        .then(function (res) {
          state.listLoading = false;
          state.readyList = res && !res.error && res.data ? res.data : [];
          if (document.getElementById("st-root")) render();
        });
    }

    function lookupByCode(rawCode) {
      const code = String(rawCode || "").trim();
      if (!code) {
        UI.toast("Masukkan atau scan kode bukti terlebih dahulu.", "warning");
        return;
      }
      if (!Supa.isConfigured()) {
        UI.toast("SUPABASE_ANON_KEY belum diisi pada js/config.js.", "error");
        return;
      }
      state.codeInput = code;
      state.searching = true;
      state.doneResult = null;
      render();

      const client = Supa.getClient();
      client
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, status, catatan, created_at")
        .eq("nomor_bukti", code)
        .maybeSingle()
        .then(function (res) {
          if (res.error) {
            state.searching = false;
            UI.toast("Gagal mencari transaksi: " + res.error.message, "error");
            render();
            return;
          }
          if (!res.data) {
            state.searching = false;
            state.selectedTrx = null;
            state.detailItems = [];
            UI.toast("Nomor bukti " + code + " tidak ditemukan.", "warning");
            render();
            return;
          }
          const trx = res.data;
          return client
            .from("transaksi_stok_detail")
            .select("id, barang_id, qty_diminta, qty_fisik, qty_diterima, satuan, master_barang(sku, nama_barang)")
            .eq("transaksi_id", trx.id)
            .then(function (dRes) {
              state.searching = false;
              state.selectedTrx = trx;
              state.detailItems = (dRes && !dRes.error && dRes.data ? dRes.data : []).map(function (it) {
                const mb = Array.isArray(it.master_barang) ? it.master_barang[0] : it.master_barang;
                const qtyDefault = it.qty_fisik !== null && it.qty_fisik !== undefined ? it.qty_fisik : it.qty_diminta;
                return {
                  id: it.id,
                  sku: (mb && mb.sku) || "-",
                  nama_barang: (mb && mb.nama_barang) || "Barang",
                  satuan: it.satuan || "pcs",
                  qty_diminta: Number(it.qty_diminta || 0),
                  qty_fisik: Number(qtyDefault || 0),
                  qty_diterima: Number(it.qty_diterima !== null && it.qty_diterima !== undefined ? it.qty_diterima : qtyDefault || 0)
                };
              });
              if (document.getElementById("st-root")) render();
            });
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
        UI.toast("Library scanner html5-qrcode belum termuat. Gunakan input manual / scanner USB.", "warning", 4500);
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
            stopScannerQuietly().then(function () {
              state.scanning = false;
              UI.toast("Kode terbaca: " + decodedText, "success", 2500);
              lookupByCode(decodedText);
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

    function runFinalize(trxId) {
      return Supa.callEdgeFunction("finalisasi-bukti-stok", {
        body: { transaksi_id: trxId }
      });
    }

    function confirmHandover() {
      if (state.confirming || !state.selectedTrx) return;
      const trx = state.selectedTrx;
      UI.confirmModal({
        title: "Konfirmasi Terima Barang?",
        message: "Dengan ini Anda menyatakan barang untuk bukti " + trx.nomor_bukti + " telah diterima dan bukti PDF akan langsung diterbitkan.",
        confirmText: "Konfirmasi & Terbitkan PDF"
      }).then(function (yes) {
        if (!yes) return;
        state.confirming = true;
        render();

        const client = Supa.getClient();
        const detailUpdates = state.detailItems.map(function (it) {
          return client
            .from("transaksi_stok_detail")
            .update({ qty_diterima: it.qty_fisik })
            .eq("id", it.id);
        });

        Promise.all(detailUpdates).then(function () {
          return client
            .from("transaksi_stok")
            .update({ status: "SELESAI" })
            .eq("id", trx.id);
        }).then(function (updRes) {
          if (updRes && updRes.error) {
            state.confirming = false;
            UI.toast("Gagal menyelesaikan serah-terima: " + updRes.error.message, "error", 5000);
            render();
            return;
          }

          return runFinalize(trx.id).then(function (pdfRes) {
            state.confirming = false;
            state.selectedTrx = null;
            state.doneResult = {
              transaksi_id: trx.id,
              nomor_bukti: trx.nomor_bukti,
              pdf_ok: pdfRes.ok,
              pdf_error: pdfRes.ok ? null : (pdfRes.error || "Gagal menerbitkan PDF."),
              status_ttd: (pdfRes.data && pdfRes.data.status_ttd) || null,
              signed_url: (pdfRes.data && pdfRes.data.signed_url) || null
            };
            if (pdfRes.ok) {
              UI.toast("Serah-terima selesai & bukti PDF terbit!", "success", 4000);
            } else {
              UI.toast("Serah-terima selesai, tetapi PDF gagal: " + state.doneResult.pdf_error, "warning", 5000);
            }
            loadReadyList();
          });
        });
      });
    }

    function render() {
      container.innerHTML =
        "<div id=\"st-root\">" +
          (state.doneResult
            ? "<div class=\"card\" style=\"border-color:var(--emerald-500);background:var(--emerald-50);margin-bottom:14px;\">" +
                "<div class=\"flex items-center justify-between flex-wrap gap-2\">" +
                  "<div>" +
                    "<div style=\"font-weight:800;color:var(--emerald-900);\">Serah-Terima Selesai</div>" +
                    "<div class=\"mono\" style=\"font-size:13px;\">No. Bukti: <strong>" + UI.escapeHtml(state.doneResult.nomor_bukti) + "</strong></div>" +
                    (state.doneResult.pdf_ok
                      ? "<div class=\"text-sm mt-2\" style=\"color:var(--emerald-800);\">Bukti PDF: <strong>" + UI.escapeHtml(state.doneResult.status_ttd || "SIGNED") + "</strong></div>"
                      : "<div class=\"text-sm mt-2\" style=\"color:var(--rose-text);\">Finalisasi PDF gagal: " + UI.escapeHtml(state.doneResult.pdf_error || "-") + "</div>") +
                  "</div>" +
                  "<div class=\"flex flex-wrap gap-2\">" +
                    (state.doneResult.signed_url ? "<a class=\"btn btn-primary btn-sm\" href=\"" + UI.escapeHtml(state.doneResult.signed_url) + "\" target=\"_blank\" rel=\"noopener\">Unduh PDF</a>" : "") +
                    (!state.doneResult.pdf_ok ? "<button type=\"button\" class=\"btn btn-primary btn-sm\" id=\"st-retry-pdf\">Ulangi PDF</button>" : "") +
                    "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"st-go-arsip\">Buka Arsip</button>" +
                  "</div>" +
                "</div>" +
              "</div>"
            : "") +
          "<div class=\"card\">" +
            "<div class=\"card-header\">" +
              "<div><h3 class=\"card-title\">Scan Barcode / QR Serah-Terima</h3><p class=\"card-sub\">Gunakan kamera HP atau ketik/scan kode bukti dengan scanner USB</p></div>" +
              "<button type=\"button\" class=\"btn btn-sm " + (state.scanning ? "btn-danger" : "btn-primary") + "\" id=\"st-btn-cam\">" +
                UI.icon("qr") + "<span>" + (state.scanning ? "Hentikan Kamera" : "Mulai Kamera") + "</span>" +
              "</button>" +
            "</div>" +
            (state.scanning ? "<div id=\"st-qr-reader\" class=\"scanner-viewport\" style=\"margin-bottom:12px;\"></div>" : "") +
            "<div class=\"flex gap-2\">" +
              "<input id=\"st-code-input\" class=\"form-control mono\" type=\"text\" value=\"" + UI.escapeHtml(state.codeInput) + "\" placeholder=\"Scan atau ketik nomor bukti (mis. KLR-...)\">" +
              "<button type=\"button\" class=\"btn btn-primary\" id=\"st-btn-search\"" + (state.searching ? " disabled" : "") + ">" + (state.searching ? "Mencari..." : "Cari") + "</button>" +
            "</div>" +
          "</div>" +
          (state.selectedTrx
            ? "<div class=\"card\" style=\"border-color:var(--emerald-500);\">" +
                "<div class=\"card-header\">" +
                  "<div>" +
                    "<h3 class=\"card-title\">Konfirmasi: " + UI.escapeHtml(state.selectedTrx.nomor_bukti) + "</h3>" +
                    "<p class=\"card-sub\">Tujuan: " + UI.escapeHtml(state.selectedTrx.tujuan_cabang) + "</p>" +
                  "</div>" +
                  UI.renderStatusBadge(state.selectedTrx.status) +
                "</div>" +
                "<div class=\"table-wrap\"><table class=\"data-table\">" +
                  "<thead><tr><th>Barang</th><th>Diminta</th><th>Fisik Siap</th></tr></thead>" +
                  "<tbody>" +
                    state.detailItems.map(function (it) {
                      return (
                        "<tr>" +
                          "<td><strong>" + UI.escapeHtml(it.nama_barang) + "</strong><div class=\"mono text-sm\" style=\"color:var(--slate-500);\">" + UI.escapeHtml(it.sku) + "</div></td>" +
                          "<td>" + UI.escapeHtml(UI.formatNumber(it.qty_diminta)) + " " + UI.escapeHtml(it.satuan) + "</td>" +
                          "<td><span class=\"badge badge-emerald\">" + UI.escapeHtml(UI.formatNumber(it.qty_fisik)) + " " + UI.escapeHtml(it.satuan) + "</span></td>" +
                        "</tr>"
                      );
                    }).join("") +
                  "</tbody>" +
                "</table></div>" +
                (state.selectedTrx.status === "SIAP_DIAMBIL" || state.selectedTrx.status === "MENUNGGU_TERIMA"
                  ? "<div class=\"floating-action-bar items-center justify-between flex-wrap\">" +
                      "<div class=\"text-sm\" style=\"color:var(--slate-700);\">Pastikan jumlah fisik sesuai sebelum konfirmasi.</div>" +
                      "<button type=\"button\" class=\"btn btn-primary\" id=\"st-btn-confirm\"" + (state.confirming ? " disabled" : "") + ">" +
                        (state.confirming ? "<span class=\"spinner spinner-sm\"></span><span>Memproses...</span>" : UI.icon("check") + "<span>Konfirmasi Terima</span>") +
                      "</button>" +
                    "</div>"
                  : "<div class=\"alert-banner info\" style=\"margin-top:12px;\">Transaksi ini berstatus <strong>" + UI.escapeHtml(state.selectedTrx.status) + "</strong>.</div>") +
              "</div>"
            : "") +
          "<div class=\"card\">" +
            "<div class=\"card-header\">" +
              "<div><h3 class=\"card-title\">Siap Diambil / Menunggu Terima</h3><p class=\"card-sub\">Ketuk salah satu kode untuk membuka rincian</p></div>" +
              "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"st-list-refresh\">" + UI.icon("refresh") + "<span>Segarkan</span></button>" +
            "</div>" +
            (state.listLoading
              ? UI.renderLoading("Memuat daftar...")
              : state.readyList.length === 0
                ? UI.renderEmpty("Belum ada barang siap diambil", "Setelah Kepala Gudang menyelesaikan Packing, daftar akan muncul di sini.")
                : "<div style=\"display:flex;flex-direction:column;gap:8px;\">" +
                    state.readyList.map(function (r) {
                      return (
                        "<button type=\"button\" class=\"btn btn-outline\" data-st-pick=\"" + UI.escapeHtml(r.nomor_bukti) + "\" style=\"justify-content:space-between;width:100%;text-align:left;\">" +
                          "<span><strong class=\"mono\">" + UI.escapeHtml(r.nomor_bukti) + "</strong><br><span class=\"text-sm\" style=\"color:var(--slate-600);\">Tujuan: " + UI.escapeHtml(r.tujuan_cabang) + "</span></span>" +
                          UI.renderStatusBadge(r.status) +
                        "</button>"
                      );
                    }).join("") +
                  "</div>") +
          "</div>" +
        "</div>";

      document.getElementById("st-btn-cam").addEventListener("click", toggleCamera);
      document.getElementById("st-list-refresh").addEventListener("click", loadReadyList);

      const codeEl = document.getElementById("st-code-input");
      codeEl.addEventListener("input", function (e) { state.codeInput = e.target.value; });
      codeEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          lookupByCode(codeEl.value);
        }
      });
      document.getElementById("st-btn-search").addEventListener("click", function () {
        lookupByCode(codeEl.value);
      });

      const confirmBtn = document.getElementById("st-btn-confirm");
      if (confirmBtn) confirmBtn.addEventListener("click", confirmHandover);

      const retryBtn = document.getElementById("st-retry-pdf");
      if (retryBtn && state.doneResult) {
        retryBtn.addEventListener("click", function () {
          retryBtn.disabled = true;
          retryBtn.textContent = "Membuat PDF...";
          runFinalize(state.doneResult.transaksi_id).then(function (pdfRes) {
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
          lookupByCode(btn.getAttribute("data-st-pick"));
        });
      });
    }

    render();
    loadReadyList();
    if (initialCode) lookupByCode(initialCode);
  }

  window.addEventListener("hashchange", function () {
    stopScannerQuietly();
  });

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/serah-terima", renderSerahTerimaView);
  }
})();