/* View Profil & Akun Gudang - Kelola Akun & Migrasi Email ke Nomor WA */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;
  const CFG = window.GUDANG_CONFIG || {};

  function renderAdminAkunView(container, ctx) {
    const isOwner = Auth.hasRole(["owner"]);
    const isKepala = Auth.hasRole(["kepala_gudang"]);
    const canManage = isOwner || isKepala;
    const me = ctx.profile;
    const waDomain = (Auth.getWaEmailDomain && Auth.getWaEmailDomain()) || String(CFG.WA_EMAIL_DOMAIN || "blimi.internal");

    const state = {
      rows: [],
      loading: false,
      saving: false,
      error: null,
      edgeAvailable: true,
      edgeNotice: null,
      noWaColumnReady: true,
      formMode: null, // null | "create" | "edit" | "reset"
      targetRow: null,
      formError: null,
      draft: {
        nama_lengkap: "",
        no_wa: "",
        role: "staf",
        cabang: String(CFG.DEFAULT_CABANG || "blimi"),
        password: ""
      }
    };

    function canEditRow(row) {
      if (!row) return false;
      if (isOwner) return true;
      if (isKepala) return row.role === "staf" || row.user_id === me.user_id;
      return false;
    }

    function canResetRow(row) {
      if (!row) return false;
      if (isOwner) return true;
      if (isKepala) return row.role === "staf" || row.user_id === me.user_id;
      return false;
    }

    function canToggleRow(row) {
      if (!row) return false;
      if (row.user_id === me.user_id && row.aktif) return false;
      if (isOwner) return true;
      if (isKepala) return row.role === "staf";
      return false;
    }

    function loadFallbackProfiles(reasonMsg) {
      state.edgeAvailable = false;
      state.edgeNotice = reasonMsg || "Edge Function kelola-akun-gudang belum aktif / belum dideploy.";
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
            state.rows = (res.data || []).map(function (r) {
              return {
                user_id: r.user_id,
                nama_lengkap: r.nama_lengkap,
                role: r.role,
                cabang: r.cabang,
                aktif: r.aktif,
                no_wa: null,
                email: null,
                is_wa_email: false
              };
            });
          }
          if (document.getElementById("ak-root")) render();
        });
    }

    function loadProfiles() {
      if (!Supa.isConfigured()) {
        state.error = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        render();
        return;
      }
      state.loading = true;
      state.error = null;
      render();

      Supa.callEdgeFunction("kelola-akun-gudang", {
        method: "POST",
        body: { action: "list" }
      }).then(function (res) {
        if (!res.ok || !res.data || !Array.isArray(res.data.accounts)) {
          loadFallbackProfiles(res.error || "Gagal menghubungi fungsi kelola-akun-gudang.");
          return;
        }
        state.loading = false;
        state.edgeAvailable = true;
        state.edgeNotice = null;
        state.noWaColumnReady = res.data.no_wa_column_ready !== false;
        state.rows = res.data.accounts;
        if (document.getElementById("ak-root")) render();
      });
    }

    function openCreateForm() {
      if (!canManage || !state.edgeAvailable) return;
      state.formMode = "create";
      state.targetRow = null;
      state.formError = null;
      state.draft = {
        nama_lengkap: "",
        no_wa: "",
        role: "staf",
        cabang: String((me && me.cabang) || CFG.DEFAULT_CABANG || "blimi"),
        password: ""
      };
      render();
      const inp = document.getElementById("ak-f-nama");
      if (inp) inp.focus();
    }

    function openEditForm(row) {
      if (!canEditRow(row) || !state.edgeAvailable) return;
      state.formMode = "edit";
      state.targetRow = row;
      state.formError = null;
      state.draft = {
        nama_lengkap: String(row.nama_lengkap || ""),
        no_wa: row.no_wa ? Auth.formatWaDisplay(row.no_wa) : "",
        role: row.role || "staf",
        cabang: String(row.cabang || CFG.DEFAULT_CABANG || "blimi"),
        password: ""
      };
      render();
      const inp = document.getElementById("ak-f-wa");
      if (inp) inp.focus();
    }

    function openResetForm(row) {
      if (!canResetRow(row) || !state.edgeAvailable) return;
      state.formMode = "reset";
      state.targetRow = row;
      state.formError = null;
      state.draft.password = "";
      render();
      const inp = document.getElementById("ak-r-pass");
      if (inp) inp.focus();
    }

    function closeForm() {
      state.formMode = null;
      state.targetRow = null;
      state.formError = null;
      state.saving = false;
      render();
    }

    function updateWaPreview(rawVal) {
      const el = document.getElementById("ak-wa-preview");
      if (!el) return;
      const trimmed = String(rawVal || "").trim();
      if (!trimmed) {
        el.textContent = state.formMode === "edit"
          ? "Kosongkan bila hanya ingin ubah nama/cabang tanpa mengubah login Auth."
          : "Format login Auth: 628xxxxxxxxxx@" + waDomain;
        el.style.color = "var(--slate-600)";
        return;
      }
      const norm = Auth.normalizeWaNumber(trimmed);
      if (!norm) {
        el.textContent = "Nomor WA belum valid. Contoh: 081234567890 atau 6281234567890.";
        el.style.color = "#dc2626";
        return;
      }
      el.textContent = "Format login Auth: " + norm + "@" + waDomain;
      el.style.color = "#047857";
    }

    function approveRow(row, targetRole) {
      UI.confirmModal({
        title: "Setujui Pendaftaran?",
        message: "Akun " + row.nama_lengkap + " akan diaktifkan sebagai " + Auth.getRoleLabel(targetRole) + ".",
        confirmText: "Setujui"
      }).then(function (yes) {
        if (!yes) return;
        Supa.callEdgeFunction("kelola-akun-gudang", {
          method: "POST",
          body: { action: "approve_signup", user_id: row.user_id, role: targetRole }
        }).then(function (res) {
          if (!res.ok) { UI.toast("Gagal menyetujui: " + (res.error || "-"), "error"); return; }
          UI.toast("Akun " + row.nama_lengkap + " disetujui sebagai " + Auth.getRoleLabel(targetRole) + ".", "success");
          loadProfiles();
        });
      });
    }

    function rejectRow(row) {
      UI.confirmModal({
        title: "Tolak Pendaftaran?",
        message: "Akun " + row.nama_lengkap + " akan ditolak dan tetap nonaktif.",
        confirmText: "Tolak",
        danger: true
      }).then(function (yes) {
        if (!yes) return;
        Supa.callEdgeFunction("kelola-akun-gudang", {
          method: "POST",
          body: { action: "reject_signup", user_id: row.user_id, alasan_tolak: "Ditolak oleh admin." }
        }).then(function (res) {
          if (!res.ok) { UI.toast("Gagal menolak: " + (res.error || "-"), "error"); return; }
          UI.toast("Pendaftaran " + row.nama_lengkap + " ditolak.", "info");
          loadProfiles();
        });
      });
    }

    function toggleAktif(row) {
      if (!canToggleRow(row) || !state.edgeAvailable) return;
      const nextVal = !row.aktif;
      UI.confirmModal({
        title: (nextVal ? "Aktifkan" : "Nonaktifkan") + " Akun?",
        message: "Akun " + row.nama_lengkap + " (" + Auth.getRoleLabel(row.role) + ") akan diubah menjadi " + (nextVal ? "AKTIF" : "NONAKTIF") + ".",
        confirmText: nextVal ? "Aktifkan" : "Nonaktifkan",
        danger: !nextVal
      }).then(function (yes) {
        if (!yes) return;
        Supa.callEdgeFunction("kelola-akun-gudang", {
          method: "POST",
          body: {
            action: "toggle_aktif",
            user_id: row.user_id,
            aktif: nextVal
          }
        }).then(function (res) {
          if (!res.ok) {
            UI.toast("Gagal memperbarui status akun: " + (res.error || "Terjadi kesalahan."), "error");
            return;
          }
          UI.toast("Status akun " + row.nama_lengkap + " diperbarui.", "success");
          loadProfiles();
        });
      });
    }

    function submitCreateOrEdit(e) {
      e.preventDefault();
      if (state.saving) return;

      const nama = (document.getElementById("ak-f-nama").value || "").trim();
      const waRaw = (document.getElementById("ak-f-wa").value || "").trim();
      const cabang = (document.getElementById("ak-f-cabang").value || "").trim() || String(CFG.DEFAULT_CABANG || "blimi");
      const roleEl = document.getElementById("ak-f-role");
      const role = roleEl ? roleEl.value : (state.targetRow ? state.targetRow.role : "staf");

      state.draft.nama_lengkap = nama;
      state.draft.no_wa = waRaw;
      state.draft.cabang = cabang;
      state.draft.role = role;

      if (nama.length < 2) {
        state.formError = "Nama lengkap minimal 2 karakter.";
        render();
        return;
      }

      let waNorm = "";
      if (state.formMode === "create" || waRaw) {
        waNorm = Auth.normalizeWaNumber(waRaw);
        if (!waNorm) {
          state.formError = "Nomor WA tidak valid. Gunakan awalan 08xx atau 628xx (10-16 digit).";
          render();
          return;
        }
      }

      let payload;
      if (state.formMode === "create") {
        const pass = document.getElementById("ak-f-pass").value || "";
        state.draft.password = pass;
        if (pass.length < 8) {
          state.formError = "Password awal minimal 8 karakter.";
          render();
          return;
        }
        payload = {
          action: "create",
          nama_lengkap: nama,
          no_wa: waNorm,
          role: role,
          cabang: cabang,
          password: pass
        };
      } else {
        payload = {
          action: "update",
          user_id: state.targetRow.user_id,
          nama_lengkap: nama,
          cabang: cabang,
          role: role
        };
        if (waNorm) payload.no_wa = waNorm;
      }

      state.saving = true;
      state.formError = null;
      render();

      Supa.callEdgeFunction("kelola-akun-gudang", {
        method: "POST",
        body: payload
      }).then(function (res) {
        state.saving = false;
        if (!res.ok) {
          state.formError = res.error || "Gagal menyimpan akun.";
          if (document.getElementById("ak-root")) render();
          return;
        }
        const wasSelfEdit = state.formMode === "edit" && state.targetRow && state.targetRow.user_id === me.user_id;
        const migrated = Boolean(res.data && res.data.migrated_to_wa);
        const msg = state.formMode === "create"
          ? "Akun " + nama + " berhasil dibuat. Login memakai Nomor WA " + Auth.formatWaDisplay(waNorm) + "."
          : migrated && wasSelfEdit
            ? "Profil & Nomor WA Anda diperbarui. Login berikutnya gunakan Nomor WA " + Auth.formatWaDisplay(waNorm) + "."
            : migrated
              ? "Akun " + nama + " berhasil diubah ke Nomor WA " + Auth.formatWaDisplay(waNorm) + "."
              : "Profil akun " + nama + " berhasil diperbarui.";
        state.formMode = null;
        state.targetRow = null;
        state.formError = null;
        UI.toast(msg, "success", 6000);
        loadProfiles();
      });
    }

    function submitResetPass(e) {
      e.preventDefault();
      if (state.saving || !state.targetRow) return;
      const newPass = document.getElementById("ak-r-pass").value || "";
      state.draft.password = newPass;
      if (newPass.length < 8) {
        state.formError = "Password baru minimal 8 karakter.";
        render();
        return;
      }
      state.saving = true;
      state.formError = null;
      render();

      Supa.callEdgeFunction("kelola-akun-gudang", {
        method: "POST",
        body: {
          action: "reset_password",
          user_id: state.targetRow.user_id,
          new_password: newPass
        }
      }).then(function (res) {
        state.saving = false;
        if (!res.ok) {
          state.formError = res.error || "Gagal mereset password.";
          if (document.getElementById("ak-root")) render();
          return;
        }
        const targetName = state.targetRow.nama_lengkap;
        state.formMode = null;
        state.targetRow = null;
        state.draft.password = "";
        UI.toast("Password untuk " + targetName + " berhasil diperbarui.", "success");
        loadProfiles();
      });
    }

    function renderFormCard() {
      if (state.formMode === "create" || state.formMode === "edit") {
        const isCreate = state.formMode === "create";
        const isSelfEdit = !isCreate && state.targetRow && state.targetRow.user_id === me.user_id;
        const canSelectRole = isOwner && !isSelfEdit;
        const roleOptions = isOwner
          ? [
              { val: "staf", label: "Staf" },
              { val: "kepala_gudang", label: "Kepala Gudang" },
              { val: "owner", label: "Owner" }
            ]
          : [{ val: "staf", label: "Staf" }];

        return (
          "<div class=\"card\" style=\"margin-bottom:14px;border:1px solid var(--emerald-300,#6ee7b7);\">" +
            "<div class=\"card-header\">" +
              "<div>" +
                "<h3 class=\"card-title\">" + (isCreate ? "Tambah Akun Gudang Baru" : "Edit Profil / Ubah ke Nomor WA: " + UI.escapeHtml(state.targetRow.nama_lengkap)) + "</h3>" +
                "<p class=\"card-sub\">" +
                  (isCreate
                    ? "Nomor WA otomatis dikonversi ke format login internal @" + UI.escapeHtml(waDomain) + " tanpa OTP."
                    : (state.targetRow.email ? "Email Auth saat ini: " + UI.escapeHtml(state.targetRow.email) : "Perbarui data akun atau migrasi login ke Nomor WA.")) +
                "</p>" +
              "</div>" +
              "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"ak-form-cancel\">Batal</button>" +
            "</div>" +
            (state.formError
              ? "<div class=\"alert-banner danger\" style=\"margin-bottom:12px;\"><div>" + UI.escapeHtml(state.formError) + "</div></div>"
              : "") +
            "<form id=\"ak-form\" novalidate>" +
              "<div class=\"form-group\">" +
                "<label class=\"form-label\" for=\"ak-f-nama\">Nama Lengkap</label>" +
                "<input id=\"ak-f-nama\" class=\"form-control\" type=\"text\" value=\"" + UI.escapeHtml(state.draft.nama_lengkap) + "\" placeholder=\"Contoh: Budi\" required>" +
              "</div>" +
              "<div class=\"form-group\">" +
                "<label class=\"form-label\" for=\"ak-f-wa\">Nomor WA Login" + (isCreate ? " (Wajib)" : " (Isi untuk Ubah / Migrasi WA)") + "</label>" +
                "<input id=\"ak-f-wa\" class=\"form-control\" type=\"tel\" inputmode=\"tel\" value=\"" + UI.escapeHtml(state.draft.no_wa) + "\" placeholder=\"Contoh: 081234567890\">" +
                "<div class=\"form-hint mt-1 mb-0\" id=\"ak-wa-preview\">Format login Auth: 628xxxxxxxxxx@" + UI.escapeHtml(waDomain) + "</div>" +
              "</div>" +
              "<div class=\"form-group\">" +
                "<label class=\"form-label\" for=\"ak-f-role\">Role</label>" +
                (canSelectRole
                  ? "<select id=\"ak-f-role\" class=\"form-control\">" +
                      roleOptions.map(function (o) {
                        return "<option value=\"" + o.val + "\"" + (state.draft.role === o.val ? " selected" : "") + ">" + o.label + "</option>";
                      }).join("") +
                    "</select>"
                  : "<input id=\"ak-f-role\" type=\"hidden\" value=\"" + UI.escapeHtml(isCreate ? "staf" : state.targetRow.role) + "\">" +
                    "<div class=\"form-control\" style=\"background:#f8fafc;color:var(--slate-700);\">" +
                      UI.escapeHtml(Auth.getRoleLabel(isCreate ? "staf" : state.targetRow.role)) +
                      (isSelfEdit ? " (role akun sendiri tidak dapat diubah)" : " (Kepala Gudang hanya membuat akun Staf)") +
                    "</div>") +
              "</div>" +
              "<div class=\"form-group\">" +
                "<label class=\"form-label\" for=\"ak-f-cabang\">Cabang</label>" +
                "<input id=\"ak-f-cabang\" class=\"form-control\" type=\"text\" value=\"" + UI.escapeHtml(state.draft.cabang) + "\" placeholder=\"blimi\">" +
              "</div>" +
              (isCreate
                ? "<div class=\"form-group\">" +
                    "<label class=\"form-label\" for=\"ak-f-pass\">Password Awal (minimal 8 karakter)</label>" +
                    "<div class=\"input-group\">" +
                      "<input id=\"ak-f-pass\" class=\"form-control\" type=\"password\" value=\"" + UI.escapeHtml(state.draft.password) + "\" placeholder=\"Minimal 8 karakter\" required>" +
                      "<button type=\"button\" class=\"input-addon-btn\" id=\"ak-f-pass-toggle\">Lihat</button>" +
                    "</div>" +
                  "</div>"
                : "") +
              "<div class=\"flex gap-2 flex-wrap\">" +
                "<button type=\"submit\" class=\"btn btn-primary\" id=\"ak-form-submit\"" + (state.saving ? " disabled" : "") + ">" +
                  (state.saving ? "<span class=\"spinner spinner-sm\"></span><span>Menyimpan...</span>" : "<span>" + (isCreate ? "Simpan Akun Baru" : "Simpan Perubahan") + "</span>") +
                "</button>" +
                "<button type=\"button\" class=\"btn btn-outline\" id=\"ak-form-cancel-2\"" + (state.saving ? " disabled" : "") + ">Batal</button>" +
              "</div>" +
            "</form>" +
          "</div>"
        );
      }

      if (state.formMode === "reset" && state.targetRow) {
        return (
          "<div class=\"card\" style=\"margin-bottom:14px;border:1px solid #fcd34d;\">" +
            "<div class=\"card-header\">" +
              "<div>" +
                "<h3 class=\"card-title\">Reset Password: " + UI.escapeHtml(state.targetRow.nama_lengkap) + "</h3>" +
                "<p class=\"card-sub\">Login: " + UI.escapeHtml(state.targetRow.no_wa ? Auth.formatWaDisplay(state.targetRow.no_wa) : (state.targetRow.email || "-")) + "</p>" +
              "</div>" +
              "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"ak-form-cancel\">Batal</button>" +
            "</div>" +
            (state.formError
              ? "<div class=\"alert-banner danger\" style=\"margin-bottom:12px;\"><div>" + UI.escapeHtml(state.formError) + "</div></div>"
              : "") +
            "<form id=\"ak-reset-form\" novalidate>" +
              "<div class=\"form-group\">" +
                "<label class=\"form-label\" for=\"ak-r-pass\">Password Baru (minimal 8 karakter)</label>" +
                "<div class=\"input-group\">" +
                  "<input id=\"ak-r-pass\" class=\"form-control\" type=\"password\" value=\"" + UI.escapeHtml(state.draft.password) + "\" placeholder=\"Masukkan password baru\" required>" +
                  "<button type=\"button\" class=\"input-addon-btn\" id=\"ak-r-pass-toggle\">Lihat</button>" +
                "</div>" +
              "</div>" +
              "<div class=\"flex gap-2 flex-wrap\">" +
                "<button type=\"submit\" class=\"btn btn-primary\"" + (state.saving ? " disabled" : "") + ">" +
                  (state.saving ? "<span class=\"spinner spinner-sm\"></span><span>Menyimpan...</span>" : "<span>Simpan Password Baru</span>") +
                "</button>" +
                "<button type=\"button\" class=\"btn btn-outline\" id=\"ak-form-cancel-2\"" + (state.saving ? " disabled" : "") + ">Batal</button>" +
              "</div>" +
            "</form>" +
          "</div>"
        );
      }

      return "";
    }

    function renderWaCell(r) {
      if (r.no_wa) {
        return "<div><strong>" + UI.escapeHtml(Auth.formatWaDisplay(r.no_wa)) + "</strong> <span class=\"badge badge-emerald\">WA</span></div>" +
               (r.email ? "<div class=\"mono text-sm\" style=\"color:var(--slate-500);\">" + UI.escapeHtml(r.email) + "</div>" : "");
      }
      if (r.email) {
        return "<div><span class=\"mono text-sm\">" + UI.escapeHtml(r.email) + "</span> <span class=\"badge badge-amber\">" + (r.is_wa_email ? "WA Auth" : "Email Lama") + "</span></div>";
      }
      return "<span class=\"text-sm\" style=\"color:var(--slate-500);\">-</span>";
    }

    function render() {
      container.innerHTML =
        "<div id=\"ak-root\">" +
          (!state.edgeAvailable && state.edgeNotice
            ? "<div class=\"alert-banner\" style=\"margin-bottom:14px;\"><div><strong>Mode Baca Saja:</strong> " + UI.escapeHtml(state.edgeNotice) + " Deploy Edge Function <code>kelola-akun-gudang</code> untuk mengaktifkan tambah akun, ubah ke Nomor WA, dan reset password.</div></div>"
            : "") +
          (state.edgeAvailable && !state.noWaColumnReady
            ? "<div class=\"alert-banner\" style=\"margin-bottom:14px;\"><div><strong>Kolom <code>no_wa</code> belum ditemukan.</strong> Jalankan file <code>sql/03_migrasi_no_wa_gudang.sql</code> di Supabase SQL Editor agar Nomor WA tersimpan rapi di tabel <code>public.gudang_profil</code>.</div></div>"
            : "") +
          renderFormCard() +
          "<div class=\"card\">" +
            "<div class=\"card-header\">" +
              "<div><h3 class=\"card-title\">Profil &amp; Akun Gudang</h3><p class=\"card-sub\">Sumber data: public.gudang_profil &amp; Supabase Auth (login Nomor WA @" + UI.escapeHtml(waDomain) + ")</p></div>" +
              "<div class=\"flex gap-2 flex-wrap\">" +
                (canManage && state.edgeAvailable
                  ? "<button type=\"button\" class=\"btn btn-primary btn-sm\" id=\"ak-add\">" + UI.icon("users") + "<span>+ Tambah Akun</span></button>"
                  : "") +
                "<button type=\"button\" class=\"btn btn-outline btn-sm\" id=\"ak-refresh\">" + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
              "</div>" +
            "</div>" +
            (state.error
              ? UI.renderErrorCard("Gagal memuat profil", state.error)
              : state.loading
                ? UI.renderLoading("Memuat akun gudang...")
                : state.rows.length === 0
                  ? UI.renderEmpty("Belum ada profil", "Klik + Tambah Akun untuk membuat akun gudang pertama.")
                  : "<div class=\"table-wrap\"><table class=\"data-table\">" +
                      "<thead><tr><th>Nama</th><th>No. WA / Login</th><th>Role</th><th>Cabang</th><th>Status</th>" + (canManage && state.edgeAvailable ? "<th>Aksi</th>" : "") + "</tr></thead>" +
                      "<tbody>" +
                        state.rows.map(function (r, idx) {
                          const btns = [];
                          if (state.edgeAvailable && r.status_approval === "pending" && canManage) {
                            btns.push("<button type=\"button\" class=\"btn btn-sm btn-primary\" data-ak-approve-staf=\"" + idx + "\">Setujui Staf</button>");
                            btns.push("<button type=\"button\" class=\"btn btn-sm btn-soft\" data-ak-approve-guest=\"" + idx + "\">Guest</button>");
                            btns.push("<button type=\"button\" class=\"btn btn-sm btn-outline\" data-ak-reject=\"" + idx + "\">Tolak</button>");
                          }
                          if (state.edgeAvailable && canEditRow(r)) {
                            btns.push("<button type=\"button\" class=\"btn btn-sm btn-soft\" data-ak-edit=\"" + idx + "\">" + (r.is_wa_email ? "Edit" : "Ubah WA") + "</button>");
                          }
                          if (state.edgeAvailable && canResetRow(r)) {
                            btns.push("<button type=\"button\" class=\"btn btn-sm btn-outline\" data-ak-reset=\"" + idx + "\">Reset Pass</button>");
                          }
                          if (state.edgeAvailable && canToggleRow(r)) {
                            btns.push("<button type=\"button\" class=\"btn btn-sm " + (r.aktif ? "btn-outline" : "btn-primary") + "\" data-ak-toggle=\"" + idx + "\">" + (r.aktif ? "Nonaktifkan" : "Aktifkan") + "</button>");
                          }
                          return (
                            "<tr>" +
                              "<td><div><strong>" + UI.escapeHtml(r.nama_lengkap) + "</strong>" + (r.user_id === me.user_id ? " <span class=\"badge badge-sky\">Anda</span>" : "") + "</div>" +
                              "<div class=\"mono text-sm\" style=\"color:var(--slate-500);\">" + UI.escapeHtml(UI.shortenHex(r.user_id, 8, 6)) + "</div></td>" +
                              "<td>" + renderWaCell(r) + "</td>" +
                              "<td>" + UI.escapeHtml(Auth.getRoleLabel(r.role)) + "</td>" +
                              "<td>" + UI.escapeHtml(r.cabang) + "</td>" +
                              "<td>" + (r.status_approval === "pending" ? "<span class=\"badge badge-amber\">Pending</span>" : (r.status_approval === "rejected" ? "<span class=\"badge badge-rose\">Ditolak</span>" : (r.aktif ? "<span class=\"badge badge-emerald\">Aktif</span>" : "<span class=\"badge badge-rose\">Nonaktif</span>"))) + "</td>" +
                              (canManage && state.edgeAvailable
                                ? "<td><div class=\"flex gap-2 flex-wrap\">" + (btns.length ? btns.join("") : "<span class=\"text-sm\" style=\"color:var(--slate-500);\">Terproteksi</span>") + "</div></td>"
                                : "") +
                            "</tr>"
                          );
                        }).join("") +
                      "</tbody>" +
                    "</table></div>") +
            "<p class=\"form-hint mt-3 mb-0\">Akun lama berformat email tetap dapat masuk sampai Nomor WA diisi lewat tombol <strong>Ubah WA</strong>. Kepala Gudang dapat mengelola akun Staf serta mengubah Nomor WA miliknya sendiri.</p>" +
          "</div>" +
        "</div>";

      const refreshBtn = document.getElementById("ak-refresh");
      if (refreshBtn) refreshBtn.addEventListener("click", loadProfiles);

      const addBtn = document.getElementById("ak-add");
      if (addBtn) addBtn.addEventListener("click", openCreateForm);

      const c1 = document.getElementById("ak-form-cancel");
      const c2 = document.getElementById("ak-form-cancel-2");
      if (c1) c1.addEventListener("click", closeForm);
      if (c2) c2.addEventListener("click", closeForm);

      const form = document.getElementById("ak-form");
      if (form) {
        form.addEventListener("submit", submitCreateOrEdit);
        const waInp = document.getElementById("ak-f-wa");
        if (waInp) {
          updateWaPreview(waInp.value);
          waInp.addEventListener("input", function () {
            updateWaPreview(waInp.value);
          });
        }
        const passToggle = document.getElementById("ak-f-pass-toggle");
        const passInp = document.getElementById("ak-f-pass");
        if (passToggle && passInp) {
          passToggle.addEventListener("click", function () {
            const show = passInp.type === "password";
            passInp.type = show ? "text" : "password";
            passToggle.textContent = show ? "Tutup" : "Lihat";
          });
        }
      }

      const rForm = document.getElementById("ak-reset-form");
      if (rForm) {
        rForm.addEventListener("submit", submitResetPass);
        const rToggle = document.getElementById("ak-r-pass-toggle");
        const rInp = document.getElementById("ak-r-pass");
        if (rToggle && rInp) {
          rToggle.addEventListener("click", function () {
            const show = rInp.type === "password";
            rInp.type = show ? "text" : "password";
            rToggle.textContent = show ? "Tutup" : "Lihat";
          });
        }
      }

      container.querySelectorAll("[data-ak-edit]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          openEditForm(state.rows[Number(btn.getAttribute("data-ak-edit"))]);
        });
      });
      container.querySelectorAll("[data-ak-reset]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          openResetForm(state.rows[Number(btn.getAttribute("data-ak-reset"))]);
        });
      });
      container.querySelectorAll("[data-ak-approve-staf]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          approveRow(state.rows[Number(btn.getAttribute("data-ak-approve-staf"))], "staf");
        });
      });
      container.querySelectorAll("[data-ak-approve-guest]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          approveRow(state.rows[Number(btn.getAttribute("data-ak-approve-guest"))], "guest");
        });
      });
      container.querySelectorAll("[data-ak-reject]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          rejectRow(state.rows[Number(btn.getAttribute("data-ak-reject"))]);
        });
      });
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