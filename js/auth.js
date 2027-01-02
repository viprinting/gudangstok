/* Autentikasi & Profil Aktif gudang_profil (Mendukung Login Nomor WA & Email Lama) */
(function () {
  "use strict";

  const ROLE_LABELS = {
    guest: "Tamu (Katalog)",
    staf: "Staf",
    kepala_gudang: "Kepala Gudang",
    owner: "Owner"
  };

  const state = {
    initialized: false,
    session: null,
    user: null,
    profile: null,
    plt: null,
    lastError: null
  };
  let clockOffsetMs = 0;

  function refreshPltStatus() {
    if (!state.profile || state.profile.role !== "staf" || state.profile.aktif !== true) {
      state.plt = null;
      return Promise.resolve(null);
    }
    const client = window.GudangSupa && window.GudangSupa.isConfigured()
      ? window.GudangSupa.getClient()
      : null;
    if (!client) {
      state.plt = null;
      return Promise.resolve(null);
    }
    return client.rpc("rpc_status_plt_saya").then(function (res) {
      if (res.error || !res.data) {
        state.plt = null;
        return null;
      }
      const row = Array.isArray(res.data) ? res.data[0] : res.data;
      if (row && row.server_now) {
        const sMs = new Date(row.server_now).getTime();
        if (Number.isFinite(sMs)) clockOffsetMs = sMs - Date.now();
      }
      if (row && row.is_plt === true && row.delegasi) {
        state.plt = Object.assign({ aktif: true }, row.delegasi);
      } else if (row && row.aktif === true) {
        state.plt = row;
      } else {
        state.plt = null;
      }
      return state.plt;
    }, function () {
      state.plt = null;
      return null;
    });
  }

  const listeners = [];
  let subscriptionBound = false;

  function getWaEmailDomain() {
    const cfg = window.GUDANG_CONFIG || {};
    const raw = String(cfg.WA_EMAIL_DOMAIN || "blimi.internal").trim().toLowerCase();
    return raw.replace(/^@+/, "") || "blimi.internal";
  }

  function normalizeWaNumber(raw) {
    const text = String(raw || "").trim();
    if (!text || text.indexOf("@") !== -1) return "";
    let digits = text.replace(/[^0-9]/g, "");
    if (!digits) return "";
    if (digits.indexOf("0") === 0) {
      digits = "62" + digits.slice(1);
    } else if (digits.indexOf("8") === 0) {
      digits = "62" + digits;
    }
    if (!/^62[0-9]{8,14}$/.test(digits)) return "";
    return digits;
  }

  function formatWaDisplay(raw) {
    const norm = normalizeWaNumber(raw);
    if (!norm) return String(raw || "").trim();
    if (norm.indexOf("62") === 0) return "0" + norm.slice(2);
    return norm;
  }

  function toAuthEmailFromIdentifier(identifier) {
    const clean = String(identifier || "").trim();
    if (!clean) {
      return { ok: false, error: "Nomor WA (atau email lama) wajib diisi." };
    }
    if (clean.indexOf("@") !== -1) {
      const lowerEmail = clean.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lowerEmail)) {
        return { ok: false, error: "Format email tidak valid." };
      }
      return { ok: true, mode: "email", email: lowerEmail, no_wa: null };
    }
    const wa = normalizeWaNumber(clean);
    if (!wa) {
      return {
        ok: false,
        error: "Format Nomor WA tidak valid. Gunakan awalan 08xx atau 628xx (10-16 digit)."
      };
    }
    return {
      ok: true,
      mode: "wa",
      email: wa + "@" + getWaEmailDomain(),
      no_wa: wa
    };
  }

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
      .select("user_id, nama_lengkap, role, cabang, aktif, status_approval, requested_role, alasan_tolak")
      .eq("user_id", userId)
      .maybeSingle()
      .then(function (res) {
        if (res.error) {
          return { ok: false, profile: null, error: "Gagal membaca profil gudang: " + res.error.message };
        }
        if (!res.data) {
          return { ok: false, profile: null, error: "Akun belum terdaftar pada tabel public.gudang_profil." };
        }
        if (res.data.status_approval === "pending") {
          return { ok: false, profile: null, error: "Pendaftaran akun Anda sedang menunggu persetujuan Kepala Gudang / Owner." };
        }
        if (res.data.status_approval === "rejected") {
          return { ok: false, profile: null, error: "Pendaftaran akun ditolak" + (res.data.alasan_tolak ? ": " + res.data.alasan_tolak : ".") };
        }
        if (res.data.aktif !== true) {
          return { ok: false, profile: null, error: "Akun gudang ini berstatus nonaktif. Hubungi Owner / Kepala Gudang." };
        }
        if (["guest", "staf", "kepala_gudang", "owner"].indexOf(res.data.role) === -1) {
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
        return refreshPltStatus().then(function () { return state; });
      });
    }).then(function () {
      if (!subscriptionBound) {
        subscriptionBound = true;
        client.auth.onAuthStateChange(function (event, nextSession) {
          if (event === "SIGNED_OUT") {
            state.session = null;
            state.user = null;
            state.profile = null;
            state.plt = null;
            clockOffsetMs = 0;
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

  function signIn(identifier, password) {
    if (!window.GudangSupa.isConfigured()) {
      return Promise.resolve({
        ok: false,
        error: "SUPABASE_ANON_KEY belum diisi pada js/config.js."
      });
    }
    const resolved = toAuthEmailFromIdentifier(identifier);
    if (!resolved.ok) {
      return Promise.resolve({ ok: false, error: resolved.error });
    }
    const cleanPass = String(password || "");
    if (!cleanPass) {
      return Promise.resolve({ ok: false, error: "Password wajib diisi." });
    }

    const client = window.GudangSupa.getClient();
    return client.auth.signInWithPassword({ email: resolved.email, password: cleanPass }).then(function (res) {
      if (res.error || !res.data || !res.data.session) {
        const rawMsg = (res.error && res.error.message) ? String(res.error.message) : "";
        const friendly = /invalid login credentials/i.test(rawMsg)
          ? "Nomor WA / email atau password tidak sesuai."
          : (rawMsg || "Login gagal. Periksa Nomor WA / email dan password Anda.");
        return { ok: false, error: friendly };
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
        return refreshPltStatus().then(function () {
          notify();
          return { ok: true, profile: profRes.profile, error: null };
        });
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
    state.plt = null;
    clockOffsetMs = 0;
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

  function isGuest() {
    return getRole() === "guest";
  }

  function isManager() {
    return hasRole(["kepala_gudang", "owner"]);
  }

  function isPltActive() {
    if (!state.profile || state.profile.role !== "staf" || state.profile.aktif !== true) return false;
    const p = state.plt;
    if (!p || (p.aktif !== true && p.status !== "AKTIF")) return false;
    const now = Date.now() + clockOffsetMs;
    const startMs = p.mulai_at ? new Date(p.mulai_at).getTime() : 0;
    const endMs = p.selesai_at ? new Date(p.selesai_at).getTime() : 0;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return false;
    return now >= startMs && now <= endMs;
  }

  function getPltInfo() {
    return isPltActive() ? state.plt : null;
  }

  function isOpsManager() {
    return isManager() || isPltActive();
  }

  function hasPltScope(scopeKey) {
    if (isManager()) return true;
    if (!isPltActive()) return false;
    return Boolean(state.plt && state.plt[scopeKey] === true);
  }

  function canManageDelegasi() {
    return hasRole(["kepala_gudang", "owner"]);
  }

  function onChange(cb) {
    if (typeof cb === "function") listeners.push(cb);
  }

  window.GudangAuth = {
    ROLE_LABELS: ROLE_LABELS,
    getWaEmailDomain: getWaEmailDomain,
    normalizeWaNumber: normalizeWaNumber,
    formatWaDisplay: formatWaDisplay,
    toAuthEmailFromIdentifier: toAuthEmailFromIdentifier,
    init: init,
    signIn: signIn,
    signOut: signOut,
    isAuthenticated: isAuthenticated,
    getProfile: getProfile,
    getRole: getRole,
    getRoleLabel: getRoleLabel,
    hasRole: hasRole,
    isGuest: isGuest,
    isManager: isManager,
    isPltActive: isPltActive,
    getPltInfo: getPltInfo,
    isOpsManager: isOpsManager,
    hasPltScope: hasPltScope,
    canManageDelegasi: canManageDelegasi,
    refreshPltStatus: function () {
      return refreshPltStatus().then(function (p) {
        notify();
        return p;
      });
    },
    getLastError: function () { return state.lastError; },
    onChange: onChange
  };
})();