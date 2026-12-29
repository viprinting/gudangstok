/* View Siapkan / Packing - Kepala Gudang / Owner */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Supa = window.GudangSupa;

  function parseNum(val) {
    if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
    const cleaned = String(val === null || val === undefined ? "" : val).trim().replace(",", ".");
    if (cleaned === "") return NaN;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : NaN;
  }

  function unwrapRpcRow(data) {
    if (!data) return null;
    if (Array.isArray(data)) return data.length > 0 ? data[0] : null;
    return data;
  }

  function renderPackingView(container, ctx) {
    const state = {
      filter: "DIAJUKAN",
      rows: [],
      loading: false,
      error: null,
      selectedTrx: null,
      detailItems: [],
      detailLoading: false,
      submitting: false,
      readyCard: null
    };

    function loadList() {
      if (!Supa.isConfigured()) {
        state.error = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        render();
        return;
      }
      state.loading = true;
      state.error = null;
      render();

      let q = Supa.getClient()
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, status, catatan, diajukan_at, created_at")
        .eq("jenis", "KELUAR")
        .order("created_at", { ascending: false })
        .limit(40);

      if (state.filter === "ALL_OPEN") {
        q = q.in("status", ["DIAJUKAN", "SIAP_DIAMBIL", "MENUNGGU_TERIMA"]);
      } else {
        q = q.eq("status", state.filter);
      }

      q.then(function (res) {
        state.loading = false;
        if (res.error) {
          state.error = res.error.message;
          state.rows = [];
        } else {
          state.rows = res.data || [];
        }
        if (document.getElementById("pk-root")) render();
      });
    }

    function selectTransaction(trx) {
      state.selectedTrx = trx;
      state.detailItems = [];
      state.detailLoading = true;
      state.readyCard = null;
      render();

      Supa.getClient()
        .from("transaksi_stok_detail")
        .select("id, barang_id, qty_diminta, qty_fisik, satuan, catatan_selisih, master_barang(sku, barcode_sku, nama_barang, stok_saat_ini)")
        .eq("transaksi_id", trx.id)
        .then(function (res) {
          state.detailLoading = false;
          if (res.error) {
            UI.toast("Gagal memuat detail barang: " + res.error.message, "error");
            state.selectedTrx = null;
            render();
            return;
          }
          state.detailItems = (res.data || []).map(function (it) {
            const mb = Array.isArray(it.master_barang) ? it.master_barang[0] : it.master_barang;
            const diminta = Number(it.qty_diminta || 0);
            const fisik = it.qty_fisik !== null && it.qty_fisik !== undefined ? Number(it.qty_fisik) : diminta;
            return {
              id: it.id,
              barang_id: it.barang_id,
              sku: (mb && mb.sku) || "-",
              barcode_sku: (mb && mb.barcode_sku) || "",
              nama_barang: (mb && mb.nama_barang) || "Barang",
              stok_saat_ini: Number((mb && mb.stok_saat_ini) || 0),
              satuan: it.satuan || "pcs",
              qty_diminta: diminta,
              qty_fisik: String(fisik),
              catatan_selisih: it.catatan_selisih || ""
            };
          });
          if (document.getElementById("pk-root")) render();
        });
    }

    function markSiapDiambil() {
      if (state.submitting || !state.selectedTrx) return;
      const itemsPayload = [];
      for (let i = 0; i < state.detailItems.length; i++) {
        const it = state.detailItems[i];
        const qf = parseNum(it.qty_fisik);
        if (!Number.isFinite(qf) || qf < 0) {
          UI.toast("Qty fisik untuk " + it.nama_barang + " harus angka >= 0.", "warning");
          return;
        }
        itemsPayload.push({
          detail_id: it.id,
          barang_id: it.barang_id,
          qty_fisik: qf,
          catatan_selisih: it.catatan_selisih.trim() || null
        });
      }

      const trx = state.selectedTrx;
      UI.confirmModal({
        title: "Tandai Barang Siap Diambil?",
        message: "Transaksi " + trx.nomor_bukti + " akan diubah menjadi SIAP_DIAMBIL dan siap di-scan oleh staf penerima.",
        confirmText: "Tandai Siap Diambil"
      }).then(function (yes) {
        if (!yes) return;
        state.submitting = true;
        render();

        const client = Supa.getClient();
        const updateDetailPromises = itemsPayload.map(function (p) {
          return client
            .from("transaksi_stok_detail")
            .update({ qty_fisik: p.qty_fisik, catatan_selisih: p.catatan_selisih })
            .eq("id", p.detail_id);
        });

        Promise.all(updateDetailPromises).then(function (results) {
          const firstErr = results.find(function (r) { return r && r.error; });
          if (firstErr) {
            state.submitting = false;
            UI.toast("Gagal menyimpan qty fisik: " + firstErr.error.message, "error", 5000);
            render();
            return;
          }

          return client
            .from("transaksi_stok")
            .update({ status: "SIAP_DIAMBIL" })
            .eq("id", trx.id)
            .select("id, nomor_bukti, status")
            .single()
            .then(function (updRes) {
              state.submitting = false;
              if (updRes.error) {
                UI.toast("Gagal mengubah status transaksi: " + updRes.error.message, "error", 5000);
                render();
                return;
              }
              const row = unwrapRpcRow(updRes.data) || trx;
              state.readyCard = {
                id: row.id || trx.id,
                nomor_bukti: row.nomor_bukti || trx.nomor_bukti,
                status: row.status || "SIAP_DIAMBIL"
              };
              state.selectedTrx = null;
              UI.toast("Transaksi " + state.readyCard.nomor_bukti + " siap diambil!", "success", 3600);
              loadList();
            });
        });
      });
    }

    function render() {
      const filters = [
        { k: "DIAJUKAN", label: "Diajukan" },
        { k: "SIAP_DIAMBIL", label: "Siap Diambil" },
        { k: "MENUNGGU_TERIMA", label: "Menunggu Terima" },
        { k: "ALL_OPEN", label: "Semua Aktif" }
      ];

      container.innerHTML =
        "<div id=\"pk-root\">" +
          (state.readyCard
            ? "<div class=\"card\" style=\"border-color:var(--emerald-500);background:var(--emerald-50);margin-bottom:14px;\">" +
                "<div class=\"flex items-center justify-between flex-wrap gap-2\">" +
                  "<div>" +
                    "<div style=\"font-weight:800;color:var(--emerald-900);\">Barang Siap Diambil (Siap Scan Serah-Terima)</div>" +
                    "<div class=\"mono\" style=\"font-size:15px;margin-top:4px;\">Kode Bukti: <strong>" + UI.escapeHtml(state.readyCard.nomor_bukti) + "</strong></div>" +
                  "</div>" +
                  "<div class=\"flex flex-wrap gap-2\">" +
                    "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"pk-copy-code\">Salin Kode</button>" +
                    "<button type=\"button\" class=\"btn btn-primary btn-sm\" id=\"pk-go-scan\">Buka Scan Serah-Terima</button>" +
                  "</div>" +
                "</div>" +
              "</div>"
            : "") +
          (state.selectedTrx
            ? "<div class=\"card\" style=\"margin-bottom:14px;border-color:var(--emerald-500);\">" +
                "<div class=\"card-header\">" +
                  "<div>" +
                    "<h3 class=\"card-title\">Siapkan Barang: " + UI.escapeHtml(state.selectedTrx.nomor_bukti) + "</h3>" +
                    "<p class=\"card-sub\">Tujuan: " + UI.escapeHtml(state.selectedTrx.tujuan_cabang) + " | Sesuaikan qty fisik bila berbeda</p>" +
                  "</div>" +
                  "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"pk-back-list\">Kembali</button>" +
                "</div>" +
                (state.detailLoading
                  ? UI.renderLoading("Memuat rincian barang...")
                  : "<div style=\"display:flex;flex-direction:column;gap:10px;\">" +
                      state.detailItems.map(function (it, idx) {
                        return (
                          "<div style=\"border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:12px;\">" +
                            "<div style=\"font-weight:700;\">" + UI.escapeHtml(it.nama_barang) + "</div>" +
                            "<div class=\"mono text-sm\" style=\"color:var(--slate-500);\">" + UI.escapeHtml(it.sku) + " | Diminta: <strong>" + UI.escapeHtml(UI.formatNumber(it.qty_diminta)) + " " + UI.escapeHtml(it.satuan) + "</strong> | Stok: " + UI.escapeHtml(UI.formatNumber(it.stok_saat_ini)) + "</div>" +
                            "<div class=\"flex flex-wrap gap-2 mt-2\">" +
                              "<div style=\"min-width:120px;flex:1;\">" +
                                "<label class=\"form-label\" style=\"font-size:11.5px;\">Qty Fisik</label>" +
                                "<input type=\"text\" inputmode=\"decimal\" class=\"form-control\" data-pk-qty=\"" + idx + "\" value=\"" + UI.escapeHtml(it.qty_fisik) + "\" style=\"min-height:38px;\">" +
                              "</div>" +
                              "<div style=\"min-width:180px;flex:2;\">" +
                                "<label class=\"form-label\" style=\"font-size:11.5px;\">Catatan Selisih (opsional)</label>" +
                                "<input type=\"text\" class=\"form-control\" data-pk-note=\"" + idx + "\" value=\"" + UI.escapeHtml(it.catatan_selisih) + "\" placeholder=\"Kosongkan bila sesuai\" style=\"min-height:38px;\">" +
                              "</div>" +
                            "</div>" +
                          "</div>"
                        );
                      }).join("") +
                    "</div>" +
                    "<div class=\"floating-action-bar items-center justify-between flex-wrap\">" +
                      "<div style=\"font-size:13px;font-weight:700;color:var(--emerald-900);\">" + state.detailItems.length + " jenis barang dicek</div>" +
                      "<button type=\"button\" class=\"btn btn-primary\" id=\"pk-btn-ready\"" + (state.submitting ? " disabled" : "") + ">" +
                        (state.submitting ? "<span class=\"spinner spinner-sm\"></span><span>Menyimpan...</span>" : UI.icon("check") + "<span>Tandai Siap Diambil</span>") +
                      "</button>" +
                    "</div>") +
              "</div>"
            : "") +
          "<div class=\"card\">" +
            "<div class=\"card-header\">" +
              "<div><h3 class=\"card-title\">Antrean Siapkan / Packing</h3><p class=\"card-sub\">Pilih pengajuan untuk validasi fisik barang keluar</p></div>" +
              "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"pk-refresh\">" + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
            "</div>" +
            "<div class=\"flex flex-wrap gap-2\" style=\"margin-bottom:12px;\">" +
              filters.map(function (fl) {
                return "<button type=\"button\" class=\"btn btn-sm " + (state.filter === fl.k ? "btn-primary" : "btn-outline") + "\" data-pk-filter=\"" + fl.k + "\">" + UI.escapeHtml(fl.label) + "</button>";
              }).join("") +
            "</div>" +
            (state.error
              ? UI.renderErrorCard("Gagal memuat antrean", state.error)
              : state.loading
                ? UI.renderLoading("Memuat pengajuan...")
                : state.rows.length === 0
                  ? UI.renderEmpty("Antrean kosong", "Tidak ada pengajuan pada status ini.")
                  : "<div style=\"display:flex;flex-direction:column;gap:10px;\">" +
                      state.rows.map(function (r, idx) {
                        return (
                          "<div style=\"border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:12px;background:#fff;\">" +
                            "<div class=\"flex items-center justify-between flex-wrap gap-2\">" +
                              "<div>" +
                                "<div class=\"mono\" style=\"font-weight:800;font-size:13.5px;color:var(--emerald-900);\">" + UI.escapeHtml(r.nomor_bukti) + "</div>" +
                                "<div class=\"text-sm\" style=\"color:var(--slate-600);\">Tujuan: <strong>" + UI.escapeHtml(r.tujuan_cabang) + "</strong> | " + UI.escapeHtml(UI.formatWitaDateTime(r.diajukan_at || r.created_at)) + "</div>" +
                                (r.catatan ? "<div class=\"text-sm\" style=\"color:var(--slate-700);margin-top:2px;\">" + UI.escapeHtml(r.catatan) + "</div>" : "") +
                              "</div>" +
                              "<div class=\"flex items-center gap-2\">" +
                                UI.renderStatusBadge(r.status) +
                                (r.status === "DIAJUKAN"
                                  ? "<button type=\"button\" class=\"btn btn-primary btn-sm\" data-pk-open=\"" + idx + "\">Siapkan</button>"
                                  : "<button type=\"button\" class=\"btn btn-soft btn-sm\" data-pk-scan=\"1\">Scan QR</button>") +
                              "</div>" +
                            "</div>" +
                          "</div>"
                        );
                      }).join("") +
                    "</div>") +
          "</div>" +
        "</div>";

      const refreshBtn = document.getElementById("pk-refresh");
      if (refreshBtn) refreshBtn.addEventListener("click", loadList);

      const copyBtn = document.getElementById("pk-copy-code");
      if (copyBtn && state.readyCard) {
        copyBtn.addEventListener("click", function () {
          UI.copyText(state.readyCard.nomor_bukti);
        });
      }
      const goScanBtn = document.getElementById("pk-go-scan");
      if (goScanBtn && state.readyCard) {
        goScanBtn.addEventListener("click", function () {
          ctx.navigate("/serah-terima", { kode: state.readyCard.nomor_bukti });
        });
      }

      const backBtn = document.getElementById("pk-back-list");
      if (backBtn) {
        backBtn.addEventListener("click", function () {
          state.selectedTrx = null;
          render();
        });
      }
      const readyBtn = document.getElementById("pk-btn-ready");
      if (readyBtn) readyBtn.addEventListener("click", markSiapDiambil);

      container.querySelectorAll("[data-pk-qty]").forEach(function (inp) {
        inp.addEventListener("input", function () {
          state.detailItems[Number(inp.getAttribute("data-pk-qty"))].qty_fisik = inp.value;
        });
      });
      container.querySelectorAll("[data-pk-note]").forEach(function (inp) {
        inp.addEventListener("input", function () {
          state.detailItems[Number(inp.getAttribute("data-pk-note"))].catatan_selisih = inp.value;
        });
      });
      container.querySelectorAll("[data-pk-filter]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.filter = btn.getAttribute("data-pk-filter");
          loadList();
        });
      });
      container.querySelectorAll("[data-pk-open]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          selectTransaction(state.rows[Number(btn.getAttribute("data-pk-open"))]);
        });
      });
      container.querySelectorAll("[data-pk-scan]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          ctx.navigate("/serah-terima");
        });
      });
    }

    loadList();
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/packing", renderPackingView);
  }
})();