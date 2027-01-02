/* Service Worker Gudang Stok BLIMI - Anti-Cache Mutasi & Verifikasi */
const CACHE_NAME = "gudang-stok-pwa-v32";

const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./assets/icon.svg",
  "./css/app.css?v=4",
  "./js/config.js?v=2",
  "./js/ui.js?v=4",
  "./js/supabaseClient.js?v=1",
  "./js/auth.js?v=4",
  "./js/app.js?v=13",
  "./js/views/stokMasuk.js?v=6",
  "./js/views/pengajuan.js?v=5",
  "./js/views/packing.js?v=13",
  "./js/views/serahTerima.js?v=13",
  "./js/views/arsip.js?v=6",
  "./js/views/verifikasi.js?v=7",
  "./js/views/adminAkun.js?v=8"
];

const BYPASS_HOSTS = [
  "supabase.co",
  "supabase.in",
  "script.google.com",
  "script.googleusercontent.com",
  "api.telegram.org",
  "tte.komdigi.go.id"
];

const BYPASS_PATH_PATTERNS = [
  "/rest/v1/",
  "/auth/v1/",
  "/functions/v1/",
  "/storage/v1/",
  "/realtime/v1/",
  "verifikasi-bukti",
  "finalisasi-bukti-stok",
  "retry-distribusi-bukti",
  "kirim-draft-telegram",
  "psre-webhook",
  "kelola-akun-gudang",
  "daftar-akun-wa",
  "otp-serah-terima",
  "media-folder-barang"
];

function shouldBypassCache(request) {
  if (!request || request.method !== "GET") return true;
  if (request.headers.get("authorization") || request.headers.get("Authorization")) {
    return true;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return true;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return true;

  const host = url.hostname.toLowerCase();
  for (let i = 0; i < BYPASS_HOSTS.length; i++) {
    if (host === BYPASS_HOSTS[i] || host.endsWith("." + BYPASS_HOSTS[i])) {
      return true;
    }
  }

  const pathAndSearch = (url.pathname + url.search).toLowerCase();
  for (let i = 0; i < BYPASS_PATH_PATTERNS.length; i++) {
    if (pathAndSearch.indexOf(BYPASS_PATH_PATTERNS[i]) !== -1) {
      return true;
    }
  }

  if (url.origin !== self.location.origin) {
    return true;
  }

  return false;
}

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(SHELL_ASSETS).catch(function () {
        return Promise.resolve();
      });
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (k) {
            return k.indexOf("gudang-stok-pwa-") === 0 && k !== CACHE_NAME;
          })
          .map(function (k) {
            return caches.delete(k);
          })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", function (event) {
  const req = event.request;
  if (shouldBypassCache(req)) {
    return;
  }

  event.respondWith(
    fetch(req, { cache: "no-store" })
      .then(function (networkResp) {
        if (networkResp && networkResp.ok && networkResp.type === "basic") {
          const clone = networkResp.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(req, clone).catch(function () {});
          });
        }
        return networkResp;
      })
      .catch(function () {
        return caches.match(req).then(function (cached) {
          if (cached) return cached;
          if (req.mode === "navigate") {
            return caches.match("./index.html");
          }
          return new Response("Offline: sumber daya belum tersimpan di cache.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
        });
      })
  );
});
