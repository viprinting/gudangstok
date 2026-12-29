/* Autentikasi & Profil Aktif gudang_profil */
(function () {
  "use strict";

  const ROLE_LABELS = {
    staf: "Staf",
    kepala_gudang: "Kepala Gudang",
    owner: "Owner"
  };

  const state = {
    initialized: false,
    session: null,
    user: null,
    profile: null,
    lastError: null
  };

  const listeners = [];
  let subscriptionBound = false;

  function notify() {
    for (let i = 0; i < listeners.length; i++) {
      try {
        listeners[i](state);
      } catch (e) {
        console.error("Auth listener error:", e);
      }
    }
  }

  function loadActiveProfile(userId) {
    const client = window.GudangSupa.getClient();
    if (!client || !userId) return Promise.resolve({ ok: false, profile: null, error: "Sesi tidak valid." });

    return client
      .from("gudang_profil")
      .select("user_id, nama_lengkap, role, cabang, aktif")
      .eq("user_id", userId)
      .maybeSingle()
      .then(function (res) {
        if (res.error) {
          return { ok: false, profile: null, error: "Gagal membaca profil gudang: " + res.error.message };
        }
        if (!res.data) {
          return { ok: false, profile: null, error: "Akun belum terdaftar pada tabel public.gudang_profil." };
        }
        if (res.data.aktif !== true) {
          return { ok: false, profile: null, error: "Akun gudang ini berstatus nonaktif. Hubungi Owner." };
        }
        if (["staf", "kepala_gudang", "owner"].indexOf(res.data.role) === -1) {
          return { ok: false, profile: null, error: "Peran akun tidak valid." };
        }
        return { ok: true, profile: res.data, error: null };
      });
  }

  function init() {
    if (!window.GudangSupa.isConfigured()) {
      state.initialized = true;
      state.session = null;
      state.user = null;
      state.profile = null;
      return Promise.resolve(state);
    }

    const client = window.GudangSupa.getClient();
    return client.auth.getSession().then(function (res) {
      const session = res && res.data ? res.data.session : null;
      if (!session || !session.user) {
        state.session = null;
        state.user = null;
        state.profile = null;
        state.initialized = true;
        return state;
      }

      return loadActiveProfile(session.user.id).then(function (profRes) {
        if (!profRes.ok) {
          state.lastError = profRes.error;
          state.session = null;
          state.user = null;
          state.profile = null;
          state.initialized = true;
          return client.auth.signOut().catch(function () {}).then(function () { return state; });
        }
        state.session = session;
        state.user = session.user;
        state.profile = profRes.profile;
        state.lastError = null;
        state.initialized = true;
        return state;
      });
    }).then(function () {
      if (!subscriptionBound) {
        subscriptionBound = true;
        client.auth.onAuthStateChange(function (event, nextSession) {
          if (event === "SIGNED_OUT") {
            state.session = null;
            state.user = null;
            state.profile = null;
            notify();
          } else if (event === "TOKEN_REFRESHED" && nextSession) {
            state.session = nextSession;
            state.user = nextSession.user;
          }
        });
      }
      return state;
    }).catch(function (err) {
      state.initialized = true;
      state.lastError = err && err.message ? err.message : "Gagal menginisialisasi autentikasi.";
      return state;
    });
  }

  function signIn(email, password) {
    if (!window.GudangSupa.isConfigured()) {
      return Promise.resolve({
        ok: false,
        error: "SUPABASE_ANON_KEY belum diisi pada js/config.js."
      });
    }
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanPass = String(password || "");
    if (!cleanEmail || !cleanPass) {
      return Promise.resolve({ ok: false, error: "Email dan password wajib diisi." });
    }

    const client = window.GudangSupa.getClient();
    return client.auth.signInWithPassword({ email: cleanEmail, password: cleanPass }).then(function (res) {
      if (res.error || !res.data || !res.data.session) {
        return {
          ok: false,
          error: (res.error && res.error.message) || "Login gagal. Periksa email dan password Anda."
        };
      }

      const session = res.data.session;
      return loadActiveProfile(session.user.id).then(function (profRes) {
        if (!profRes.ok) {
          state.session = null;
          state.user = null;
          state.profile = null;
          state.lastError = profRes.error;
          return client.auth.signOut().catch(function () {}).then(function () {
            return { ok: false, error: profRes.error };
          });
        }

        state.session = session;
        state.user = session.user;
        state.profile = profRes.profile;
        state.lastError = null;
        notify();
        return { ok: true, profile: profRes.profile, error: null };
      });
    }).catch(function (err) {
      return { ok: false, error: err && err.message ? err.message : "Terjadi kesalahan saat login." };
    });
  }

  function signOut() {
    const client = window.GudangSupa.isConfigured() ? window.GudangSupa.getClient() : null;
    state.session = null;
    state.user = null;
    state.profile = null;
    state.lastError = null;
    if (!client) {
      notify();
      return Promise.resolve();
    }
    return client.auth.signOut().catch(function () {}).then(function () {
      notify();
    });
  }

  function isAuthenticated() {
    return Boolean(state.session && state.profile && state.profile.aktif === true);
  }

  function getProfile() {
    return state.profile;
  }

  function getRole() {
    return state.profile ? state.profile.role : null;
  }

  function getRoleLabel(role) {
    return ROLE_LABELS[role || getRole()] || "-";
  }

  function hasRole(allowedRoles) {
    const role = getRole();
    if (!role || !Array.isArray(allowedRoles)) return false;
    return allowedRoles.indexOf(role) !== -1;
  }

  function isManager() {
    return hasRole(["kepala_gudang", "owner"]);
  }

  function onChange(cb) {
    if (typeof cb === "function") listeners.push(cb);
  }

  window.GudangAuth = {
    ROLE_LABELS: ROLE_LABELS,
    init: init,
    signIn: signIn,
    signOut: signOut,
    isAuthenticated: isAuthenticated,
    getProfile: getProfile,
    getRole: getRole,
    getRoleLabel: getRoleLabel,
    hasRole: hasRole,
    isManager: isManager,
    getLastError: function () { return state.lastError; },
    onChange: onChange
  };
})();