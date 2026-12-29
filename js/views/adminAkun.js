/* View Profil & Akun Gudang */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;

  function renderAdminAkunView(container, ctx) {
    const isOwner = Auth.hasRole(["owner"]);
    const me = ctx.profile;
    const state = {
      rows: [],
      loading: false,
      error: null
    };

    function loadProfiles() {
      if (!Supa.isConfigured()) {
        state.error = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        render();
        return;
      }
      state.loading = true;
      state.error = null;
      render();

      Supa.getClient()
        .from("gudang_profil")
        .select("user_id, nama_lengkap, role, cabang, aktif")
        .order("role", { ascending: true })
        .order("nama_lengkap", { ascending: true })
        .then(function (res) {
          state.loading = false;
          if (res.error) {
            state.error = res.error.message;
            state.rows = [];
          } else {
            state.rows = res.data || [];
          }
          if (document.getElementById("ak-root")) render();
        });
    }

    function toggleAktif(row) {
      if (!isOwner) return;
      if (row.user_id === me.user_id && row.aktif) {
        UI.toast("Anda tidak dapat menonaktifkan akun Anda sendiri.", "warning");
        return;
      }
      const nextVal = !row.aktif;
      UI.confirmModal({
        title: (nextVal ? "Aktifkan" : "Nonaktifkan") + " Akun?",
        message: "Akun " + row.nama_lengkap + " (" + Auth.getRoleLabel(row.role) + ") akan diubah menjadi " + (nextVal ? "AKTIF" : "NONAKTIF") + ".",
        confirmText: nextVal ? "Aktifkan" : "Nonaktifkan",
        danger: !nextVal
      }).then(function (yes) {
        if (!yes) return;
        Supa.getClient()
          .from("gudang_profil")
          .update({ aktif: nextVal })
          .eq("user_id", row.user_id)
          .then(function (res) {
            if (res.error) {
              UI.toast("Gagal memperbarui status akun: " + res.error.message, "error");
              return;
            }
            UI.toast("Status akun " + row.nama_lengkap + " diperbarui.", "success");
            loadProfiles();
          });
      });
    }

    function render() {
      container.innerHTML =
        "<div id=\"ak-root\">" +
          "<div class=\"card\">" +
            "<div class=\"card-header\">" +
              "<div><h3 class=\"card-title\">Profil &amp; Akun Gudang</h3><p class=\"card-sub\">Sumber data: public.gudang_profil</p></div>" +
              "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"ak-refresh\">" + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
            "</div>" +
            (state.error
              ? UI.renderErrorCard("Gagal memuat profil", state.error)
              : state.loading
                ? UI.renderLoading("Memuat akun gudang...")
                : state.rows.length === 0
                  ? UI.renderEmpty("Belum ada profil", "Tambahkan user pada Supabase Authentication & tabel gudang_profil.")
                  : "<div class=\"table-wrap\"><table class=\"data-table\">" +
                      "<thead><tr><th>Nama</th><th>Role</th><th>Cabang</th><th>Status</th><th>User ID</th>" + (isOwner ? "<th>Aksi</th>" : "") + "</tr></thead>" +
                      "<tbody>" +
                        state.rows.map(function (r, idx) {
                          return (
                            "<tr>" +
                              "<td><strong>" + UI.escapeHtml(r.nama_lengkap) + "</strong>" + (r.user_id === me.user_id ? " <span class=\"badge badge-sky\">Anda</span>" : "") + "</td>" +
                              "<td>" + UI.escapeHtml(Auth.getRoleLabel(r.role)) + "</td>" +
                              "<td>" + UI.escapeHtml(r.cabang) + "</td>" +
                              "<td>" + (r.aktif ? "<span class=\"badge badge-emerald\">Aktif</span>" : "<span class=\"badge badge-rose\">Nonaktif</span>") + "</td>" +
                              "<td class=\"mono text-sm\">" + UI.escapeHtml(UI.shortenHex(r.user_id, 8, 6)) + "</td>" +
                              (isOwner
                                ? "<td><button type=\"button\" class=\"btn btn-sm " + (r.aktif ? "btn-outline" : "btn-primary") + "\" data-ak-toggle=\"" + idx + "\">" + (r.aktif ? "Nonaktifkan" : "Aktifkan") + "</button></td>"
                                : "") +
                            "</tr>"
                          );
                        }).join("") +
                      "</tbody>" +
                    "</table></div>") +
            "<p class=\"form-hint mt-3 mb-0\">Pembuatan akun baru dan reset password dilakukan dari Dashboard Supabase &gt; Authentication &gt; Users.</p>" +
          "</div>" +
        "</div>";

      document.getElementById("ak-refresh").addEventListener("click", loadProfiles);
      container.querySelectorAll("[data-ak-toggle]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          toggleAktif(state.rows[Number(btn.getAttribute("data-ak-toggle"))]);
        });
      });
    }

    loadProfiles();
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/admin-akun", renderAdminAkunView);
  }
})();