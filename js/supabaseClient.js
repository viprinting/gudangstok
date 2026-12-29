/* Wrapper Supabase Client, Edge Function & SHA-256 Browser */
(function () {
  "use strict";

  let clientInstance = null;

  function getConfig() {
    return window.GUDANG_CONFIG || {};
  }

  function isConfigured() {
    const cfg = getConfig();
    const url = String(cfg.SUPABASE_URL || "").trim();
    const key = String(cfg.SUPABASE_ANON_KEY || "").trim();
    return /^https:\/\/.+\.supabase\.co$/i.test(url) && key.length >= 20;
  }

  function getClient() {
    if (clientInstance) return clientInstance;
    if (!isConfigured()) return null;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      throw new Error("Library @supabase/supabase-js belum berhasil dimuat dari CDN.");
    }
    const cfg = getConfig();
    clientInstance = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: "gudang_stok_blimi_auth_v1"
      }
    });
    return clientInstance;
  }

  function getFunctionUrl(fnName) {
    const cfg = getConfig();
    const base = String(cfg.SUPABASE_URL || "").replace(/\/+$/, "");
    return base + "/functions/v1/" + encodeURIComponent(fnName);
  }

  function getAccessToken() {
    const client = getClient();
    if (!client) return Promise.resolve(null);
    return client.auth.getSession().then(function (res) {
      return (res && res.data && res.data.session && res.data.session.access_token) || null;
    }).catch(function () {
      return null;
    });
  }

  function callEdgeFunction(fnName, opts) {
    const options = opts || {};
    if (!isConfigured()) {
      return Promise.resolve({
        ok: false,
        status: 0,
        data: null,
        error: "SUPABASE_ANON_KEY belum diisi di file js/config.js."
      });
    }

    const cfg = getConfig();
    const method = (options.method || "POST").toUpperCase();
    const requireAuth = options.auth !== false && options.optionalAuth !== true;

    return getAccessToken().then(function (token) {
      if (requireAuth && !token) {
        return {
          ok: false,
          status: 401,
          data: null,
          error: "Sesi login tidak ditemukan. Silakan masuk kembali."
        };
      }

      const headers = {
        "apikey": cfg.SUPABASE_ANON_KEY
      };
      if (token && options.auth !== false) {
        headers["Authorization"] = "Bearer " + token;
      }

      let url = getFunctionUrl(fnName);
      const fetchOpts = { method: method, headers: headers, cache: "no-store" };

      if (method === "GET" && options.query && typeof options.query === "object") {
        const sp = new URLSearchParams();
        Object.keys(options.query).forEach(function (k) {
          const v = options.query[k];
          if (v !== null && v !== undefined && v !== "") sp.set(k, String(v));
        });
        const qs = sp.toString();
        if (qs) url += "?" + qs;
      } else if (method !== "GET") {
        headers["Content-Type"] = "application/json";
        fetchOpts.body = JSON.stringify(options.body || {});
      }

      return fetch(url, fetchOpts).then(function (resp) {
        return resp.json().catch(function () {
          return null;
        }).then(function (data) {
          const errMsg = !resp.ok
            ? ((data && (data.error || data.message)) || ("HTTP " + resp.status))
            : null;
          return {
            ok: resp.ok && (!data || data.ok !== false),
            status: resp.status,
            data: data,
            error: errMsg
          };
        });
      }).catch(function (err) {
        return {
          ok: false,
          status: 0,
          data: null,
          error: err && err.message ? err.message : "Gagal menghubungi server."
        };
      });
    });
  }

  function invokeRpc(rpcName, params) {
    const client = getClient();
    if (!client) {
      return Promise.resolve({
        data: null,
        error: { message: "SUPABASE_ANON_KEY belum diisi di file js/config.js." }
      });
    }
    return client.rpc(rpcName, params || {});
  }

  function bytesToHex(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
  }

  function sha256HexFromBlob(blobOrFile) {
    return blobOrFile.arrayBuffer().then(function (buf) {
      return crypto.subtle.digest("SHA-256", buf);
    }).then(function (hashBuf) {
      return bytesToHex(new Uint8Array(hashBuf));
    });
  }

  function sha256HexFromText(text) {
    const enc = new TextEncoder();
    return crypto.subtle.digest("SHA-256", enc.encode(String(text || ""))).then(function (hashBuf) {
      return bytesToHex(new Uint8Array(hashBuf));
    });
  }

  window.GudangSupa = {
    isConfigured: isConfigured,
    getClient: getClient,
    getFunctionUrl: getFunctionUrl,
    getAccessToken: getAccessToken,
    callEdgeFunction: callEdgeFunction,
    invokeRpc: invokeRpc,
    sha256HexFromBlob: sha256HexFromBlob,
    sha256HexFromText: sha256HexFromText
  };
})();