/* View Verifikasi Publik Bukti PDF (Hash SHA-256 / Nomor Bukti / File PDF) */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Supa = window.GudangSupa;
  const CFG = window.GUDANG_CONFIG || {};

  function renderVerifikasiView(container, ctx) {
    const p = ctx.params || {};
    const initialQuery = p.hash || p.sha256 || p.nomor_bukti || p.kode || "";

    const state = {
      queryInput: String(initialQuery),
      computedHash: "",
      fileName: "",
      checking: false,
      result: null,
      error: null
    };

    function runVerify(payload) {
      if (!Supa.isConfigured()) {
        state.error = "Konfigurasi SUPABASE_ANON_KEY belum diisi di js/config.js.";
        render();
        return;
      }
      state.checking = true;
      state.error = null;
      state.result = null;
      render();

      Supa.callEdgeFunction("verifikasi-bukti", {
        method: "POST",
        optionalAuth: true,
        body: payload
      }).then(function (res) {
        state.checking = false;
        if (!res.ok) {
          state.error = res.error || "Gagal memverifikasi bukti PDF.";
        } else {
          state.result = res.data || { valid: false, status: "TIDAK_DITEMUKAN" };
        }
        if (document.getElementById("vf-root")) render();
      });
    }

    function submitTextQuery() {
      const q = state.queryInput.trim();
      if (!q) {
        UI.toast("Masukkan nomor bukti atau hash SHA-256 terlebih dahulu.", "warning");
        return;
      }
      const isHex64 = /^[0-9a-f]{64}$/i.test(q);
      const body = isHex64 ? { pdf_sha256: q.toLowerCase() } : { nomor_bukti: q };
      runVerify(body);
    }

    function handleFilePick(file) {
      if (!file) return;
      state.fileName = file.name;
      state.computedHash = "";
      state.error = null;
      state.result = null;
      state.checking = true;
      render();

      Supa.sha256HexFromBlob(file).then(function (hex) {
        state.computedHash = hex;
        state.queryInput = hex;
        runVerify({ pdf_sha256: hex });
      }).catch(function (err) {
        state.checking = false;
        state.error = "Gagal menghitung hash SHA-256 file: " + (err && err.message ? err.message : "unknown");
        render();
      });
    }

    function renderResultCard() {
      if (state.error) {
        return UI.renderErrorCard("Gagal Memverifikasi", state.error);
      }
      if (!state.result) return "";
      const r = state.result;
      const isValid = r.valid === true || String(r.status || "").toUpperCase() === "VALID";
      const badgeStatus = isValid ? "VALID" : (String(r.status || "").toUpperCase() === "TIDAK_VALID" ? "TIDAK_VALID" : "TIDAK_DITEMUKAN");
      const meta = r.data || r.bukti || r;

      return (
        "<div class=\"card\" style=\"border-color:" + (isValid ? "var(--emerald-500)" : "var(--rose-border)") + ";background:" + (isValid ? "var(--emerald-50)" : "var(--rose-bg)") + ";margin-top:14px;\">" +
          "<div class=\"flex items-center justify-between flex-wrap gap-2\">" +
            "<h3 class=\"card-title\" style=\"color:" + (isValid ? "var(--emerald-900)" : "var(--rose-text)") + ";\">" +
              (isValid ? "Dokumen Terverifikasi Asli" : "Dokumen Tidak Valid / Tidak Ditemukan") +
            "</h3>" +
            UI.renderStatusBadge(badgeStatus) +
          "</div>" +
          (r.message ? "<p class=\"text-sm mt-2 mb-0\">" + UI.escapeHtml(r.message) + "</p>" : "") +
          (meta && (meta.nomor_bukti || meta.pdf_sha256 || meta.status_ttd)
            ? "<div class=\"table-wrap mt-3\"><table class=\"data-table\"><tbody>" +
                (meta.nomor_bukti ? "<tr><th style=\"width:170px;\">Nomor Bukti</th><td class=\"mono\"><strong>" + UI.escapeHtml(meta.nomor_bukti) + "</strong></td></tr>" : "") +
                (meta.status_ttd ? "<tr><th>Status Tanda Tangan</th><td>" + UI.renderStatusBadge(meta.status_ttd) + "</td></tr>" : "") +
                (meta.signature_mode ? "<tr><th>Mode Tanda Tangan</th><td>" + UI.escapeHtml(meta.signature_mode) + "</td></tr>" : "") +
                (meta.pdf_sha256 ? "<tr><th>SHA-256 Tercatat</th><td class=\"mono\" style=\"word-break:break-all;\">" + UI.escapeHtml(meta.pdf_sha256) + "</td></tr>" : "") +
                (meta.signed_at ? "<tr><th>Waktu TTD</th><td>" + UI.escapeHtml(UI.formatWitaDateTime(meta.signed_at)) + "</td></tr>" : "") +
              "</tbody></table></div>"
            : "") +
          "<div class=\"flex flex-wrap gap-2 mt-3\">" +
            "<a class=\"btn btn-outline btn-sm\" href=\"" + UI.escapeHtml(CFG.VERIFY_EXTERNAL_URL || "https://tte.komdigi.go.id/verifyPDF") + "\" target=\"_blank\" rel=\"noopener\">Cek di Portal Komdigi (PSrE)</a>" +
          "</div>" +
        "</div>"
      );
    }

    function render() {
      container.innerHTML =
        "<div id=\"vf-root\">" +
          "<div class=\"card\">" +
            "<h3 class=\"card-title\">Verifikasi Keaslian Bukti Stok PDF</h3>" +
            "<p class=\"card-sub\">Halaman publik tanpa login. Masukkan nomor bukti, hash SHA-256, atau pilih file PDF langsung dari perangkat Anda.</p>" +
            "<div class=\"form-group mt-3\">" +
              "<label class=\"form-label\" for=\"vf-input\">Nomor Bukti atau Hash SHA-256 (64 karakter hex)</label>" +
              "<div class=\"flex gap-2 flex-wrap\">" +
                "<input id=\"vf-input\" class=\"form-control mono\" style=\"flex:1;min-width:210px;\" type=\"text\" value=\"" + UI.escapeHtml(state.queryInput) + "\" placeholder=\"Mis. MSK-20261230-0003 atau 64 hex SHA-256\">" +
                "<button type=\"button\" class=\"btn btn-primary\" id=\"vf-btn-check\"" + (state.checking ? " disabled" : "") + ">" +
                  (state.checking ? "Memeriksa..." : "Verifikasi") +
                "</button>" +
              "</div>" +
            "</div>" +
            "<div style=\"border-top:1px solid var(--border-soft);padding-top:12px;margin-top:12px;\">" +
              "<label class=\"form-label\" for=\"vf-file\">Atau Cek File PDF Lokal (dihitung privat di browser)</label>" +
              "<input id=\"vf-file\" class=\"form-control\" type=\"file\" accept=\"application/pdf,.pdf\">" +
              (state.computedHash
                ? "<div class=\"form-hint mt-2\">File: <strong>" + UI.escapeHtml(state.fileName) + "</strong><br>SHA-256: <span class=\"mono\" style=\"word-break:break-all;\">" + UI.escapeHtml(state.computedHash) + "</span></div>"
                : "<div class=\"form-hint mt-2\">Isi file PDF tidak diunggah ke server; hanya hash SHA-256 yang dikirim untuk pencocokan.</div>") +
            "</div>" +
          "</div>" +
          renderResultCard() +
        "</div>";

      const inp = document.getElementById("vf-input");
      inp.addEventListener("input", function (e) { state.queryInput = e.target.value; });
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          submitTextQuery();
        }
      });
      document.getElementById("vf-btn-check").addEventListener("click", submitTextQuery);
      document.getElementById("vf-file").addEventListener("change", function (e) {
        const f = e.target.files && e.target.files[0];
        if (f) handleFilePick(f);
      });
    }

    render();
    if (initialQuery) submitTextQuery();
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/verifikasi", renderVerifikasiView);
  }
})();