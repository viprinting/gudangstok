/* View Profil & Akun Gudang - Kelola Akun, Migrasi WA & Delegasi PLT */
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
      },
      pltRows: [],
      pltLoading: false,
      pltSaving: false,
      pltError: null,
      pltFormMode: null, // null | "create" | "revoke"
      pltTargetRow: null,
      pltFormError: null,
      pltDraft: {
        penerima_id: "",
        cabang: String((me && me.cabang) || CFG.DEFAULT_CABANG || "blimi"),
        mulai_at: "",
        selesai_at: "",
        alasan: "",
        alasan_cabut: ""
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
          : "Gunakan awalan 08xx atau 628xx (10-16 digit).";
        el.style.color = "var(--slate-600)";
        return;
      }
      const norm = Auth.normalizeWaNumber(trimmed);
      if (!norm) {
        el.textContent = "Nomor WA belum valid. Contoh: 081234567890 atau 6281234567890.";
        el.style.color = "#dc2626";
        return;
      }
      el.textContent = "Format WA valid: " + Auth.formatWaDisplay(norm);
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

    const WITA_OFFSET_MS = 8 * 60 * 60 * 1000;

    function pad2(n) {
      return n < 10 ? "0" + n : String(n);
    }

    function toWitaInputValue(msOrDate) {
      const ms = (msOrDate instanceof Date) ? msOrDate.getTime() : Number(msOrDate);
      if (!Number.isFinite(ms)) return "";
      const d = new Date(ms + WITA_OFFSET_MS);
      return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate()) +
        "T" + pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
    }

    function parseWitaInputToIso(val) {
      const s = String(val || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return null;
      const d = new Date(s + ":00+08:00");
      if (!Number.isFinite(d.getTime())) return null;
      return d.toISOString();
    }

    function getActivePltMap() {
      const map = {};
      const nowMs = Date.now();
      state.pltRows.forEach(function (d) {
        if (d && d.status === "AKTIF" && d.penerima_id) {
          const endMs = d.selesai_at ? new Date(d.selesai_at).getTime() : 0;
          if (Number.isFinite(endMs) && endMs > nowMs) {
            map[d.penerima_id] = d;
          }
        }
      });
      return map;
    }

    function getPltCandidateRows() {
      const myCabang = String((me && me.cabang) || "").trim().toLowerCase();
      return state.rows.filter(function (r) {
        if (!r || r.role !== "staf" || r.aktif !== true) return false;
        if (r.user_id === me.user_id) return false;
        if (r.status_approval === "pending" || r.status_approval === "rejected") return false;
        if (isKepala && !isOwner) {
          return String(r.cabang || "").trim().toLowerCase() === myCabang;
        }
        return true;
      });
    }

    function canRevokePltRow(row) {
      if (!row || row.status !== "AKTIF") return false;
      if (isOwner) return true;
      if (isKepala) {
        const myCabang = String((me && me.cabang) || "").trim().toLowerCase();
        return row.pemberi_id === me.user_id ||
          String(row.cabang || "").trim().toLowerCase() === myCabang;
      }
      return false;
    }

    function loadDelegasiPlt() {
      if (!canManage || !Supa.isConfigured()) return;
      state.pltLoading = true;
      state.pltError = null;
      if (document.getElementById("ak-root")) render();
      Supa.getClient()
        .rpc("rpc_daftar_delegasi_plt")
        .then(function (res) {
          state.pltLoading = false;
          if (res.error) {
            state.pltError = res.error.message || "Gagal memuat daftar delegasi PLT.";
            state.pltRows = [];
          } else {
            state.pltRows = Array.isArray(res.data) ? res.data : [];
          }
          if (document.getElementById("ak-root")) render();
        }, function (err) {
          state.pltLoading = false;
          state.pltError = (err && err.message) ? err.message : "Koneksi terputus saat memuat PLT.";
          if (document.getElementById("ak-root")) render();
        });
    }

    function openPltCreateForm() {
      if (!canManage) return;
      const nowMs = Date.now();
      const candidates = getPltCandidateRows();
      const activeMap = getActivePltMap();
      const firstAvail = candidates.find(function (c) { return !activeMap[c.user_id]; }) || null;
      state.pltFormMode = "create";
      state.pltTargetRow = null;
      state.pltFormError = null;
      state.pltDraft = {
        penerima_id: firstAvail ? firstAvail.user_id : "",
        cabang: firstAvail ? String(firstAvail.cabang || me.cabang || CFG.DEFAULT_CABANG || "blimi") : String((me && me.cabang) || CFG.DEFAULT_CABANG || "blimi"),
        mulai_at: toWitaInputValue(nowMs),
        selesai_at: toWitaInputValue(nowMs + 24 * 60 * 60 * 1000),
        alasan: "",
        alasan_cabut: ""
      };
      render();
      const sel = document.getElementById("ak-plt-penerima");
      if (sel) sel.focus();
    }

    function openPltRevokeForm(row) {
      if (!canRevokePltRow(row)) return;
      state.pltFormMode = "revoke";
      state.pltTargetRow = row;
      state.pltFormError = null;
      state.pltDraft.alasan_cabut = "";
      render();
      const inp = document.getElementById("ak-plt-alasan-cabut");
      if (inp) inp.focus();
    }

    function closePltForm() {
      state.pltFormMode = null;
      state.pltTargetRow = null;
      state.pltFormError = null;
      state.pltSaving = false;
      render();
    }

    function submitPltCreate(e) {
      e.preventDefault();
      if (state.pltSaving) return;

      const penerimaEl = document.getElementById("ak-plt-penerima");
      const cabangEl = document.getElementById("ak-plt-cabang");
      const mulaiEl = document.getElementById("ak-plt-mulai");
      const selesaiEl = document.getElementById("ak-plt-selesai");
      const alasanEl = document.getElementById("ak-plt-alasan");

      const penerimaId = penerimaEl ? String(penerimaEl.value || "").trim() : "";
      const cabang = cabangEl ? String(cabangEl.value || "").trim() : String((me && me.cabang) || CFG.DEFAULT_CABANG || "blimi");
      const mulaiVal = mulaiEl ? String(mulaiEl.value || "").trim() : "";
      const selesaiVal = selesaiEl ? String(selesaiEl.value || "").trim() : "";
      const alasan = alasanEl ? String(alasanEl.value || "").trim() : "";

      state.pltDraft.penerima_id = penerimaId;
      state.pltDraft.cabang = cabang;
      state.pltDraft.mulai_at = mulaiVal;
      state.pltDraft.selesai_at = selesaiVal;
      state.pltDraft.alasan = alasan;

      if (!penerimaId) {
        state.pltFormError = "Pilih staf aktif penerima delegasi PLT terlebih dahulu.";
        render();
        return;
      }
      if (alasan.length < 5) {
        state.pltFormError = "Alasan delegasi wajib diisi minimal 5 karakter.";
        render();
        return;
      }

      const mulaiIso = parseWitaInputToIso(mulaiVal);
      const selesaiIso = parseWitaInputToIso(selesaiVal);
      if (!mulaiIso || !selesaiIso) {
        state.pltFormError = "Format waktu mulai dan selesai WITA tidak valid.";
        render();
        return;
      }
      const mulaiMs = new Date(mulaiIso).getTime();
      const selesaiMs = new Date(selesaiIso).getTime();
      if (selesaiMs <= Date.now()) {
        state.pltFormError = "Waktu selesai delegasi harus di masa depan.";
        render();
        return;
      }
      if (selesaiMs <= mulaiMs) {
        state.pltFormError = "Waktu selesai harus lebih besar dari waktu mulai.";
        render();
        return;
      }
      if ((selesaiMs - mulaiMs) > (7 * 24 * 60 * 60 * 1000)) {
        state.pltFormError = "Durasi delegasi PLT maksimal 7 hari.";
        render();
        return;
      }

      state.pltSaving = true;
      state.pltFormError = null;
      render();

      Supa.getClient()
        .rpc("rpc_buat_delegasi_plt", {
          p_penerima_id: penerimaId,
          p_selesai_at: selesaiIso,
          p_alasan: alasan,
          p_mulai_at: mulaiIso,
          p_cabang: isOwner ? (cabang || null) : null,
          p_izinkan_batch: false
        })
        .then(function (res) {
          state.pltSaving = false;
          if (res.error) {
            state.pltFormError = res.error.message || "Gagal membuat delegasi PLT.";
            if (document.getElementById("ak-root")) render();
            return;
          }
          state.pltFormMode = null;
          state.pltTargetRow = null;
          state.pltFormError = null;
          UI.toast("Delegasi PLT berhasil disimpan.", "success", 4500);
          loadDelegasiPlt();
        }, function (err) {
          state.pltSaving = false;
          state.pltFormError = (err && err.message) ? err.message : "Koneksi terputus.";
          if (document.getElementById("ak-root")) render();
        });
    }

    function submitPltRevoke(e) {
      e.preventDefault();
      if (state.pltSaving || !state.pltTargetRow) return;
      const inp = document.getElementById("ak-plt-alasan-cabut");
      const alasanCabut = inp ? String(inp.value || "").trim() : "";
      state.pltDraft.alasan_cabut = alasanCabut;
      state.pltSaving = true;
      state.pltFormError = null;
      render();

      const targetName = state.pltTargetRow.penerima_nama || "staf";
      Supa.getClient()
        .rpc("rpc_cabut_delegasi_plt", {
          p_delegasi_id: state.pltTargetRow.id,
          p_alasan_cabut: alasanCabut || null
        })
        .then(function (res) {
          state.pltSaving = false;
          if (res.error) {
            state.pltFormError = res.error.message || "Gagal mencabut delegasi PLT.";
            if (document.getElementById("ak-root")) render();
            return;
          }
          state.pltFormMode = null;
          state.pltTargetRow = null;
          state.pltFormError = null;
          state.pltDraft.alasan_cabut = "";
          UI.toast("Delegasi PLT " + targetName + " telah dicabut.", "info", 4500);
          loadDelegasiPlt();
        }, function (err) {
          state.pltSaving = false;
          state.pltFormError = (err && err.message) ? err.message : "Koneksi terputus.";
          if (document.getElementById("ak-root")) render();
        });
    }

    function renderPltBadge(statusEfektif) {
      const s = String(statusEfektif || "KEDALUWARSA").toUpperCase();
      if (s === "AKTIF") return '<span class="badge badge-emerald">AKTIF</span>';
      if (s === "TERJADWAL") return '<span class="badge badge-sky">TERJADWAL</span>';
      if (s === "DICABUT") return '<span class="badge badge-rose">DICABUT</span>';
      return '<span class="badge badge-amber">KEDALUWARSA</span>';
    }

    function renderPltSection() {
      if (!canManage) return "";
      const candidates = getPltCandidateRows();
      const activeMap = getActivePltMap();
      const formHtml = (state.pltFormMode === "create")
        ? '<div class="card" style="margin-bottom:14px;border:1px solid var(--emerald-300,#6ee7b7);background:#f8fafc;">' +
            '<div class="card-header">' +
              '<div><h4 class="card-title" style="font-size:15px;">Tunjuk PLT Sementara</h4><p class="card-sub">Waktu input memakai zona waktu WITA (UTC+08:00).</p></div>' +
              '<button type="button" class="btn btn-outline btn-sm" id="ak-plt-cancel">Batal</button>' +
            '</div>' +
            (state.pltFormError
              ? '<div class="alert-banner danger" style="margin-bottom:12px;"><div>' + UI.escapeHtml(state.pltFormError) + '</div></div>'
              : '') +
            '<form id="ak-plt-form" novalidate>' +
              '<div class="form-group">' +
                '<label class="form-label" for="ak-plt-penerima">Staf Penerima PLT</label>' +
                '<select id="ak-plt-penerima" class="form-control" required>' +
                  '<option value="">-- Pilih Staf Aktif --</option>' +
                  candidates.map(function (c) {
                    const held = Boolean(activeMap[c.user_id]);
                    const sel = state.pltDraft.penerima_id === c.user_id ? ' selected' : '';
                    return '<option value="' + UI.escapeHtml(c.user_id) + '"' + sel + (held ? ' disabled' : '') + '>' +
                      UI.escapeHtml(c.nama_lengkap) + ' (' + UI.escapeHtml(c.cabang || '-') + ')' + (held ? ' - Sudah PLT Aktif' : '') +
                      '</option>';
                  }).join("") +
                '</select>' +
                (candidates.length === 0
                  ? '<div class="form-hint mt-1 mb-0" style="color:#b45309;">Belum ada staf aktif yang memenuhi syarat di cabang Anda.</div>'
                  : '<div class="form-hint mt-1 mb-0">Aturan 2 pihak tetap berlaku: PLT tidak dapat memproses/memindai pengajuannya sendiri.</div>') +
              '</div>' +
              '<div class="form-group">' +
                '<label class="form-label" for="ak-plt-cabang">Cabang</label>' +
                (isOwner
                  ? '<input id="ak-plt-cabang" class="form-control" type="text" value="' + UI.escapeHtml(state.pltDraft.cabang) + '" placeholder="blimi">'
                  : '<input id="ak-plt-cabang" type="hidden" value="' + UI.escapeHtml((me && me.cabang) || '') + '">' +
                    '<div class="form-control" style="background:#f1f5f9;color:var(--slate-700);">' + UI.escapeHtml((me && me.cabang) || '-') + ' (cabang Anda)</div>') +
              '</div>' +
              '<div class="form-group">' +
                '<label class="form-label" for="ak-plt-mulai">Mulai (WITA)</label>' +
                '<input id="ak-plt-mulai" class="form-control" type="datetime-local" value="' + UI.escapeHtml(state.pltDraft.mulai_at) + '" required>' +
              '</div>' +
              '<div class="form-group">' +
                '<label class="form-label" for="ak-plt-selesai">Selesai (WITA, maks. 7 hari)</label>' +
                '<input id="ak-plt-selesai" class="form-control" type="datetime-local" value="' + UI.escapeHtml(state.pltDraft.selesai_at) + '" required>' +
                '<div class="flex gap-2 flex-wrap mt-2">' +
                  '<span class="text-sm" style="color:var(--slate-600);align-self:center;">Preset durasi:</span>' +
                  '<button type="button" class="btn btn-outline btn-sm" data-ak-plt-preset="4">+4 Jam</button>' +
                  '<button type="button" class="btn btn-outline btn-sm" data-ak-plt-preset="24">+1 Hari</button>' +
                  '<button type="button" class="btn btn-outline btn-sm" data-ak-plt-preset="72">+3 Hari</button>' +
                  '<button type="button" class="btn btn-outline btn-sm" data-ak-plt-preset="168">+7 Hari</button>' +
                '</div>' +
              '</div>' +
              '<div class="form-group">' +
                '<label class="form-label" for="ak-plt-alasan">Alasan Delegasi (min. 5 karakter)</label>' +
                '<textarea id="ak-plt-alasan" class="form-control" rows="2" placeholder="Contoh: Cuti / dinas luar kota Kepala Gudang" required>' + UI.escapeHtml(state.pltDraft.alasan) + '</textarea>' +
              '</div>' +
              '<div class="flex gap-2 flex-wrap">' +
                '<button type="submit" class="btn btn-primary" id="ak-plt-submit"' + (state.pltSaving ? ' disabled' : '') + '>' +
                  (state.pltSaving ? '<span class="spinner spinner-sm"></span><span>Menyimpan...</span>' : '<span>Simpan Delegasi PLT</span>') +
                '</button>' +
                '<button type="button" class="btn btn-outline" id="ak-plt-cancel-2"' + (state.pltSaving ? ' disabled' : '') + '>Batal</button>' +
              '</div>' +
            '</form>' +
          '</div>'
        : (state.pltFormMode === "revoke" && state.pltTargetRow)
          ? '<div class="card" style="margin-bottom:14px;border:1px solid #fca5a5;background:#fef2f2;">' +
              '<div class="card-header">' +
                '<div><h4 class="card-title" style="font-size:15px;">Cabut Delegasi PLT: ' + UI.escapeHtml(state.pltTargetRow.penerima_nama || '-') + '</h4>' +
                '<p class="card-sub">Cabang ' + UI.escapeHtml(state.pltTargetRow.cabang || '-') + ' &middot; s.d. ' + UI.escapeHtml(UI.formatWitaDateTime(state.pltTargetRow.selesai_at)) + '</p></div>' +
                '<button type="button" class="btn btn-outline btn-sm" id="ak-plt-revoke-cancel">Batal</button>' +
              '</div>' +
              (state.pltFormError
                ? '<div class="alert-banner danger" style="margin-bottom:12px;"><div>' + UI.escapeHtml(state.pltFormError) + '</div></div>'
                : '') +
              '<form id="ak-plt-revoke-form" novalidate>' +
                '<div class="form-group">' +
                  '<label class="form-label" for="ak-plt-alasan-cabut">Alasan Pencabutan (opsional)</label>' +
                  '<input id="ak-plt-alasan-cabut" class="form-control" type="text" value="' + UI.escapeHtml(state.pltDraft.alasan_cabut) + '" placeholder="Contoh: Kepala Gudang sudah kembali bertugas">' +
                '</div>' +
                '<div class="flex gap-2 flex-wrap">' +
                  '<button type="submit" class="btn btn-outline" id="ak-plt-revoke-submit" style="border-color:#dc2626;color:#b91c1c;background:#fff;"' + (state.pltSaving ? ' disabled' : '') + '>' +
                    (state.pltSaving ? '<span class="spinner spinner-sm"></span><span>Mencabut...</span>' : '<span>Konfirmasi Cabut PLT</span>') +
                  '</button>' +
                  '<button type="button" class="btn btn-outline" id="ak-plt-revoke-cancel-2"' + (state.pltSaving ? ' disabled' : '') + '>Batal</button>' +
                '</div>' +
              '</form>' +
            '</div>'
          : '';

      return (
        '<div class="card" style="margin-top:14px;">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">Kelola Delegasi PLT</h3><p class="card-sub">Delegasi sementara (maks. 7 hari) untuk staf aktif agar dapat membantu Packing &amp; Scan Serah-Terima. Stok Masuk, Opname, dan Kelola Akun tetap khusus Kepala Gudang / Owner.</p></div>' +
            '<div class="flex gap-2 flex-wrap">' +
              '<button type="button" class="btn btn-primary btn-sm" id="ak-plt-add">' + UI.icon("shield") + '<span>Buat Delegasi PLT</span></button>' +
              '<button type="button" class="btn btn-outline btn-sm" id="ak-plt-refresh">' + UI.icon("refresh") + '<span>Muat Ulang</span></button>' +
            '</div>' +
          '</div>' +
          formHtml +
          (state.pltError
            ? UI.renderErrorCard("Gagal memuat delegasi PLT", state.pltError)
            : state.pltLoading
              ? UI.renderLoading("Memuat daftar delegasi PLT...")
              : state.pltRows.length === 0
                ? UI.renderEmpty("Belum ada riwayat delegasi PLT", "Klik Buat Delegasi PLT untuk menunjuk staf sementara.")
                : '<div class="table-wrap"><table class="data-table">' +
                    '<thead><tr><th>Penerima PLT</th><th>Cabang</th><th>Periode (WITA)</th><th>Alasan</th><th>Status</th><th>Diberi Oleh</th><th>Aksi</th></tr></thead>' +
                    '<tbody>' +
                      state.pltRows.map(function (d, idx) {
                        const eff = d.status_efektif || d.status;
                        const canRev = canRevokePltRow(d);
                        return (
                          '<tr>' +
                            '<td><strong>' + UI.escapeHtml(d.penerima_nama || '-') + '</strong></td>' +
                            '<td>' + UI.escapeHtml(d.cabang || '-') + '</td>' +
                            '<td class="text-sm">' +
                              '<div>' + UI.escapeHtml(UI.formatWitaDateTime(d.mulai_at)) + '</div>' +
                              '<div style="color:var(--slate-600);">s.d. ' + UI.escapeHtml(UI.formatWitaDateTime(d.selesai_at)) + '</div>' +
                            '</td>' +
                            '<td class="text-sm">' +
                              '<div>' + UI.escapeHtml(d.alasan || '-') + '</div>' +
                              (d.status === "DICABUT" && (d.dicabut_nama || d.alasan_cabut)
                                ? '<div style="color:#b91c1c;margin-top:2px;">Dicabut' + (d.dicabut_nama ? ' oleh ' + UI.escapeHtml(d.dicabut_nama) : '') + (d.alasan_cabut ? ': ' + UI.escapeHtml(d.alasan_cabut) : '') + '</div>'
                                : '') +
                            '</td>' +
                            '<td>' + renderPltBadge(eff) + '</td>' +
                            '<td class="text-sm">' + UI.escapeHtml(d.pemberi_nama || '-') + '</td>' +
                            '<td>' +
                              (canRev
                                ? '<button type="button" class="btn btn-outline btn-sm" style="border-color:#fca5a5;color:#b91c1c;" data-ak-plt-revoke="' + idx + '">Cabut</button>'
                                : '<span class="text-sm" style="color:var(--slate-500);">-</span>') +
                            '</td>' +
                          '</tr>'
                        );
                      }).join("") +
                    '</tbody>' +
                  '</table></div>') +
          '<p class="form-hint mt-3 mb-0">Menampilkan hingga 100 riwayat delegasi terbaru. Akses PLT otomatis berakhir pada waktu selesai atau segera saat dicabut.</p>' +
        '</div>'
      );
    }

    function bindPltEvents() {
      const addPlt = document.getElementById("ak-plt-add");
      if (addPlt) addPlt.addEventListener("click", openPltCreateForm);
      const refPlt = document.getElementById("ak-plt-refresh");
      if (refPlt) refPlt.addEventListener("click", loadDelegasiPlt);
      const pc1 = document.getElementById("ak-plt-cancel");
      const pc2 = document.getElementById("ak-plt-cancel-2");
      const prc1 = document.getElementById("ak-plt-revoke-cancel");
      const prc2 = document.getElementById("ak-plt-revoke-cancel-2");
      if (pc1) pc1.addEventListener("click", closePltForm);
      if (pc2) pc2.addEventListener("click", closePltForm);
      if (prc1) prc1.addEventListener("click", closePltForm);
      if (prc2) prc2.addEventListener("click", closePltForm);

      const pltForm = document.getElementById("ak-plt-form");
      if (pltForm) {
        pltForm.addEventListener("submit", submitPltCreate);
        const selEl = document.getElementById("ak-plt-penerima");
        const cabEl = document.getElementById("ak-plt-cabang");
        const mulEl = document.getElementById("ak-plt-mulai");
        const selEndEl = document.getElementById("ak-plt-selesai");
        const alEl = document.getElementById("ak-plt-alasan");
        if (selEl) {
          selEl.addEventListener("change", function () {
            state.pltDraft.penerima_id = selEl.value;
            const picked = state.rows.find(function (r) { return r.user_id === selEl.value; });
            if (picked && isOwner && cabEl && picked.cabang) {
              cabEl.value = picked.cabang;
              state.pltDraft.cabang = picked.cabang;
            }
          });
        }
        if (cabEl) cabEl.addEventListener("input", function () { state.pltDraft.cabang = cabEl.value; });
        if (mulEl) mulEl.addEventListener("change", function () { state.pltDraft.mulai_at = mulEl.value; });
        if (selEndEl) selEndEl.addEventListener("change", function () { state.pltDraft.selesai_at = selEndEl.value; });
        if (alEl) alEl.addEventListener("input", function () { state.pltDraft.alasan = alEl.value; });
        pltForm.querySelectorAll("[data-ak-plt-preset]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            const hrs = Number(btn.getAttribute("data-ak-plt-preset"));
            if (!Number.isFinite(hrs) || hrs <= 0) return;
            const baseIso = mulEl ? parseWitaInputToIso(mulEl.value) : null;
            const baseMs = baseIso ? new Date(baseIso).getTime() : Date.now();
            const val = toWitaInputValue(baseMs + hrs * 60 * 60 * 1000);
            state.pltDraft.selesai_at = val;
            if (selEndEl) selEndEl.value = val;
          });
        });
      }

      const revForm = document.getElementById("ak-plt-revoke-form");
      if (revForm) {
        revForm.addEventListener("submit", submitPltRevoke);
        const rcInp = document.getElementById("ak-plt-alasan-cabut");
        if (rcInp) rcInp.addEventListener("input", function () { state.pltDraft.alasan_cabut = rcInp.value; });
      }

      container.querySelectorAll("[data-ak-plt-revoke]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const row = state.pltRows[Number(btn.getAttribute("data-ak-plt-revoke"))];
          if (row) openPltRevokeForm(row);
        });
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
                    ? "Nomor WA digunakan sebagai akun login."
                    : (state.targetRow.email ? "Perbarui data akun atau Nomor WA login." : "Perbarui data akun atau migrasi login ke Nomor WA.")) +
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
                "<div class=\"form-hint mt-1 mb-0\" id=\"ak-wa-preview\">Gunakan awalan 08xx atau 628xx (10-16 digit).</div>" +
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
        return "<div><strong>" + UI.escapeHtml(Auth.formatWaDisplay(r.no_wa)) + "</strong> <span class=\"badge badge-emerald\">WA</span></div>";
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
              "<div><h3 class=\"card-title\">Profil &amp; Akun Gudang</h3><p class=\"card-sub\">Sumber data: public.gudang_profil</p></div>" +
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
                      "<thead><tr><th>Nama</th><th>No. WA</th><th>Role</th><th>Cabang</th><th>Status</th>" + (canManage && state.edgeAvailable ? "<th>Aksi</th>" : "") + "</tr></thead>" +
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
            "<p class=\"form-hint mt-3 mb-0\">Kepala Gudang dapat mengelola akun Staf serta mengubah Nomor WA miliknya sendiri.</p>" +
          "</div>" +
          renderPltSection() +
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
      bindPltEvents();
    }

    loadProfiles();
    if (canManage) loadDelegasiPlt();
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/admin-akun", renderAdminAkunView);
  }
})();