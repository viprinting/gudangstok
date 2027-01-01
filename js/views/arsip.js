/* View Arsip & Log Bukti PDF */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;

  function renderArsipView(container, ctx) {
    const isMgr = Auth.isManager();
    const state = {
      search: "",
      statusFilter: "SEMUA",
      rows: [],
      loading: false,
      error: null
    };

    function loadArsip() {
      if (!Supa.isConfigured()) {
        state.error = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        render();
        return;
      }
      state.loading = true;
      state.error = null;
      render();

      const client = Supa.getClient();
      client
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, status, catatan, created_at, telegram_sent_at")
        .order("created_at", { ascending: false })
        .limit(50)
        .then(function (res) {
          if (res.error) {
            state.loading = false;
            state.error = res.error.message;
            state.rows = [];
            render();
            return;
          }
          const trxRows = res.data || [];
          if (trxRows.length === 0) {
            state.loading = false;
            state.rows = [];
            render();
            return;
          }
          const ids = trxRows.map(function (r) { return r.id; });
          return client
            .from("bukti_verifikasi_stok")
            .select("transaksi_id, status_ttd, signature_mode, pdf_sha256, error_terakhir")
            .in("transaksi_id", ids)
            .then(function (bRes) {
              const map = {};
              if (bRes && !bRes.error && bRes.data) {
                for (let i = 0; i < bRes.data.length; i++) {
                  map[bRes.data[i].transaksi_id] = bRes.data[i];
                }
              }
              state.rows = trxRows.map(function (r) {
                return Object.assign({}, r, { bukti: map[r.id] || null });
              });
              state.loading = false;
              if (document.getElementById("ar-root")) render();
            });
        });
    }

    function callFinalize(transaksiId, btnEl, openAfter) {
      const orig = btnEl.innerHTML;
      btnEl.disabled = true;
      btnEl.textContent = "Memproses...";
      Supa.callEdgeFunction("finalisasi-bukti-stok", {
        body: { transaksi_id: transaksiId }
      }).then(function (res) {
        btnEl.disabled = false;
        btnEl.innerHTML = orig;
        if (!res.ok) {
          UI.toast("Gagal menerbitkan PDF: " + (res.error || "Periksa server."), "error", 5000);
          return;
        }
        const d = res.data || {};
        if (openAfter && d.signed_url) {
          window.open(d.signed_url, "_blank", "noopener");
        }
        const bgQueued = Boolean(
          (d.telegram && d.telegram.queued) ||
          (d.drive && d.drive.queued) ||
          (d.wa_notif && d.wa_notif.queued)
        );
        UI.toast(
          bgQueued
            ? "Bukti PDF siap (" + (d.status_ttd || "SIGNED") + "). Pengiriman arsip berjalan di latar belakang."
            : "Bukti PDF siap (" + (d.status_ttd || "SIGNED") + ").",
          "success"
        );
        loadArsip();
      });
    }

    function callRetryDist(transaksiId, btnEl) {
      const orig = btnEl.innerHTML;
      btnEl.disabled = true;
      btnEl.textContent = "Mengirim...";
      Supa.callEdgeFunction("retry-distribusi-bukti", {
        body: { transaksi_id: transaksiId }
      }).then(function (res) {
        btnEl.disabled = false;
        btnEl.innerHTML = orig;
        if (!res.ok) {
          UI.toast("Retry distribusi gagal: " + (res.error || "Periksa konfigurasi Telegram/Drive."), "error", 5000);
          return;
        }
        const d = res.data || {};
        const fails = [];
        const oks = [];
        if (d.telegram) {
          if (d.telegram.ok) oks.push("Telegram");
          else fails.push("Telegram: " + (d.telegram.error || "gagal"));
        }
        if (d.drive) {
          if (d.drive.ok) oks.push("Google Drive");
          else fails.push("Google Drive: " + (d.drive.error || "gagal"));
        }
        if (fails.length > 0 && oks.length > 0) {
          UI.toast("Sebagian berhasil (" + oks.join(", ") + "). Gagal - " + fails.join(" | "), "warning", 6500);
        } else if (fails.length > 0) {
          UI.toast("Retry gagal - " + fails.join(" | "), "error", 7000);
        } else {
          UI.toast("Distribusi " + (oks.length ? oks.join(" & ") : "Telegram/Drive") + " berhasil diulang.", "success");
        }
        loadArsip();
      });
    }

    function render() {
      const q = state.search.trim().toLowerCase();
      const filtered = state.rows.filter(function (r) {
        if (state.statusFilter !== "SEMUA") {
          const stBukti = r.bukti ? r.bukti.status_ttd : "BELUM_ADA";
          if (stBukti !== state.statusFilter) return false;
        }
        if (!q) return true;
        return (
          String(r.nomor_bukti || "").toLowerCase().indexOf(q) !== -1 ||
          String(r.tujuan_cabang || "").toLowerCase().indexOf(q) !== -1 ||
          String((r.bukti && r.bukti.pdf_sha256) || "").toLowerCase().indexOf(q) !== -1
        );
      });

      const filters = [
        { k: "SEMUA", label: "Semua" },
        { k: "SIGNED", label: "SIGNED" },
        { k: "MENUNGGU_TTD_PSRE", label: "Menunggu PSrE" },
        { k: "GAGAL_TTD", label: "Gagal TTD" },
        { k: "BELUM_ADA", label: "Belum Ada PDF" }
      ];

      container.innerHTML =
        "<div id=\"ar-root\">" +
          "<div class=\"card\">" +
            "<div class=\"card-header\">" +
              "<div><h3 class=\"card-title\">Arsip &amp; Log Bukti PDF</h3><p class=\"card-sub\">50 transaksi terakhir beserta status tanda tangan &amp; distribusi</p></div>" +
              "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"ar-refresh\">" + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
            "</div>" +
            "<div class=\"flex flex-wrap gap-2\" style=\"margin-bottom:10px;\">" +
              "<input id=\"ar-search\" class=\"form-control\" type=\"search\" style=\"flex:1;min-width:210px;\" value=\"" + UI.escapeHtml(state.search) + "\" placeholder=\"Cari nomor bukti, tujuan, atau hash SHA-256...\">" +
            "</div>" +
            "<div class=\"flex flex-wrap gap-2\" style=\"margin-bottom:12px;\">" +
              filters.map(function (fl) {
                return "<button type=\"button\" class=\"btn btn-sm " + (state.statusFilter === fl.k ? "btn-primary" : "btn-outline") + "\" data-ar-filter=\"" + fl.k + "\">" + UI.escapeHtml(fl.label) + "</button>";
              }).join("") +
            "</div>" +
            (state.error
              ? UI.renderErrorCard("Gagal memuat arsip", state.error)
              : state.loading
                ? UI.renderLoading("Memuat arsip...")
                : filtered.length === 0
                  ? UI.renderEmpty("Tidak ada data arsip", "Coba ubah filter status atau kata kunci pencarian.")
                  : "<div class=\"table-wrap\"><table class=\"data-table\">" +
                      "<thead><tr><th>No. Bukti</th><th>Jenis</th><th>Status Trx</th><th>Status PDF</th><th>SHA-256</th><th>Waktu</th><th>Aksi</th></tr></thead>" +
                      "<tbody>" +
                        filtered.map(function (r) {
                          const bukti = r.bukti;
                          const stTtd = bukti ? bukti.status_ttd : null;
                          const hash = bukti ? bukti.pdf_sha256 : "";
                          return (
                            "<tr>" +
                              "<td class=\"mono\"><strong>" + UI.escapeHtml(r.nomor_bukti) + "</strong><div class=\"text-sm\" style=\"color:var(--slate-500);\">" + UI.escapeHtml(r.tujuan_cabang) + "</div></td>" +
                              "<td>" + UI.escapeHtml(r.jenis) + "</td>" +
                              "<td>" + UI.renderStatusBadge(r.status) + "</td>" +
                              "<td>" + (stTtd ? UI.renderStatusBadge(stTtd) : "<span class=\"badge badge-slate\">Belum Ada</span>") +
                                (bukti && bukti.signature_mode ? "<div class=\"text-sm\" style=\"color:var(--slate-500);\">" + UI.escapeHtml(bukti.signature_mode) + "</div>" : "") +
                              "</td>" +
                              "<td class=\"mono text-sm\">" +
                                (hash
                                  ? "<span title=\"" + UI.escapeHtml(hash) + "\">" + UI.escapeHtml(UI.shortenHex(hash, 8, 6)) + "</span> <button type=\"button\" class=\"btn btn-outline btn-sm\" data-ar-copy=\"" + UI.escapeHtml(hash) + "\" style=\"min-height:24px;padding:1px 6px;font-size:11px;\">Salin</button>"
                                  : "-") +
                              "</td>" +
                              "<td class=\"text-sm\">" + UI.escapeHtml(UI.formatWitaDateTime(r.created_at)) + "</td>" +
                              "<td><div class=\"flex flex-wrap gap-2\">" +
                                (r.status === "SELESAI"
                                  ? "<button type=\"button\" class=\"btn btn-primary btn-sm\" data-ar-fin=\"" + UI.escapeHtml(r.id) + "\" data-ar-open=\"" + (stTtd === "SIGNED" ? "1" : "0") + "\">" + (stTtd === "SIGNED" ? "Unduh PDF" : "Terbitkan PDF") + "</button>"
                                  : "") +
                                (isMgr && stTtd === "SIGNED"
                                  ? "<button type=\"button\" class=\"btn btn-soft btn-sm\" data-ar-retry=\"" + UI.escapeHtml(r.id) + "\">Retry Dist.</button>"
                                  : "") +
                                "<button type=\"button\" class=\"btn btn-outline btn-sm\" data-ar-verify=\"" + UI.escapeHtml(r.nomor_bukti) + "\">Cek</button>" +
                              "</div></td>" +
                            "</tr>"
                          );
                        }).join("") +
                      "</tbody>" +
                    "</table></div>") +
          "</div>" +
        "</div>";

      document.getElementById("ar-refresh").addEventListener("click", loadArsip);
      const sEl = document.getElementById("ar-search");
      sEl.addEventListener("input", UI.debounce(function () {
        state.search = sEl.value;
        render();
      }, 200));

      container.querySelectorAll("[data-ar-filter]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.statusFilter = btn.getAttribute("data-ar-filter");
          render();
        });
      });
      container.querySelectorAll("[data-ar-copy]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          UI.copyText(btn.getAttribute("data-ar-copy"));
        });
      });
      container.querySelectorAll("[data-ar-fin]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          callFinalize(btn.getAttribute("data-ar-fin"), btn, btn.getAttribute("data-ar-open") === "1");
        });
      });
      container.querySelectorAll("[data-ar-retry]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          callRetryDist(btn.getAttribute("data-ar-retry"), btn);
        });
      });
      container.querySelectorAll("[data-ar-verify]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          ctx.navigate("/verifikasi", { nomor_bukti: btn.getAttribute("data-ar-verify") });
        });
      });
    }

    loadArsip();
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/arsip", renderArsipView);
  }
})();