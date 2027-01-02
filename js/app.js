/* Router, Shell Responsif & Registry View - Gudang Stok BLIMI */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;
  const CFG = window.GUDANG_CONFIG || {};

  const ROUTES = [
        {
      path: "/profil",
      title: "Profil Saya",
      shortLabel: "Profil",
      icon: "users",
      roles: ["guest", "staf", "kepala_gudang", "owner"],
      public: false,
      mobileRoles: []
    },
    {
      path: "/dashboard",
      title: "Ringkasan",
      shortLabel: "Beranda",
      icon: "home",
      roles: ["staf", "kepala_gudang", "owner"],
      public: false,
      mobileRoles: ["staf", "kepala_gudang", "owner"]
    },
    {
      path: "/stok-masuk",
      title: "Stok Masuk",
      shortLabel: "Masuk",
      icon: "inbox",
      roles: ["kepala_gudang", "owner"],
      allowPlt: false,
      public: false,
      mobileRoles: ["kepala_gudang", "owner"],
      stageHint: "Tahap 7"
    },
    {
      path: "/katalog",
      title: "Katalog Barang",
      shortLabel: "Katalog",
      icon: "layers",
      roles: ["guest", "staf", "kepala_gudang", "owner"],
      public: false,
      mobileRoles: ["guest", "kepala_gudang"],
      stageHint: "Tahap 7"
    },
    {
      path: "/pengajuan",
      title: "Pengajuan Barang",
      shortLabel: "Ajukan",
      icon: "send",
      roles: ["staf", "kepala_gudang", "owner"],
      public: false,
      mobileRoles: ["staf"],
      stageHint: "Tahap 7"
    },
    {
      path: "/packing",
      title: "Siapkan / Packing",
      shortLabel: "Packing",
      icon: "package",
      roles: ["kepala_gudang", "owner"],
      allowPlt: true,
      public: false,
      mobileRoles: ["kepala_gudang", "owner"],
      stageHint: "Tahap 8"
    },
    {
      path: "/serah-terima",
      title: "Scan Serah-Terima",
      shortLabel: "Scan QR",
      icon: "qr",
      roles: ["kepala_gudang", "owner"],
      allowPlt: true,
      public: false,
      mobileRoles: ["kepala_gudang", "owner"],
      stageHint: "Tahap 8"
    },
    {
      path: "/arsip",
      title: "Arsip & Log",
      shortLabel: "Arsip",
      icon: "archive",
      roles: ["staf", "kepala_gudang", "owner"],
      public: false,
      mobileRoles: ["staf", "kepala_gudang", "owner"],
      stageHint: "Tahap 9"
    },
    {
      path: "/verifikasi",
      title: "Verifikasi Bukti PDF",
      shortLabel: "Cek PDF",
      icon: "shield",
      roles: ["staf", "kepala_gudang", "owner"],
      public: true,
      mobileRoles: ["staf"],
      stageHint: "Tahap 9"
    },
    {
      path: "/admin-akun",
      title: "Profil & Akun",
      shortLabel: "Akun",
      icon: "users",
      roles: ["kepala_gudang", "owner"],
      public: false,
      mobileRoles: [],
      stageHint: "Tahap 9"
    }
  ];

  const customViews = {};
  let pendingSwWorker = null;
  let drawerOpen = false;
  let currentPath = "/dashboard";

  function registerView(path, renderer) {
    if (typeof path === "string" && typeof renderer === "function") {
      customViews[path] = renderer;
    }
  }

  function findRoute(path) {
    for (let i = 0; i < ROUTES.length; i++) {
      if (ROUTES[i].path === path) return ROUTES[i];
    }
    return null;
  }

  function parseHash() {
    const raw = window.location.hash || "#/dashboard";
    const stripped = raw.charAt(0) === "#" ? raw.slice(1) : raw;
    const qIdx = stripped.indexOf("?");
    let path = qIdx >= 0 ? stripped.slice(0, qIdx) : stripped;
    const queryStr = qIdx >= 0 ? stripped.slice(qIdx + 1) : "";

    if (!path || path === "/") path = "/dashboard";
    if (path.charAt(0) !== "/") path = "/" + path;
    if (path.length > 1 && path.charAt(path.length - 1) === "/") path = path.slice(0, -1);

    const params = {};
    if (queryStr) {
      const sp = new URLSearchParams(queryStr);
      sp.forEach(function (v, k) {
        params[k] = v;
      });
    }
    return { path: path, params: params };
  }

  function navigate(path, params) {
    let target = path.charAt(0) === "/" ? path : "/" + path;
    if (params && typeof params === "object") {
      const sp = new URLSearchParams();
      Object.keys(params).forEach(function (k) {
        if (params[k] !== null && params[k] !== undefined && params[k] !== "") {
          sp.set(k, String(params[k]));
        }
      });
      const qs = sp.toString();
      if (qs) target += "?" + qs;
    }
    drawerOpen = false;
    window.location.hash = "#" + target;
  }

  function isRouteAllowed(route) {
    if (!route) return false;
    const role = Auth.getRole();
    if (route.roles.indexOf(role) !== -1) return true;
    if (route.allowPlt && Auth.isPltActive && Auth.isPltActive()) return true;
    return false;
  }

  function getAllowedRoutesForRole(role) {
    const pltActive = Boolean(role === "staf" && Auth.isPltActive && Auth.isPltActive());
    return ROUTES.filter(function (r) {
      return r.roles.indexOf(role) !== -1 || (pltActive && r.allowPlt === true);
    });
  }

  function getBottomNavRoutes(role) {
    const pltActive = Boolean(role === "staf" && Auth.isPltActive && Auth.isPltActive());
    return ROUTES.filter(function (r) {
      const allowed = r.roles.indexOf(role) !== -1 || (pltActive && r.allowPlt === true);
      const inMobile = r.mobileRoles.indexOf(role) !== -1 || (pltActive && r.allowPlt === true && (r.path === "/packing" || r.path === "/serah-terima"));
      return allowed && inMobile;
    }).slice(0, 5);
  }

  function buildBannersHtml() {
    const items = [];
    if (!Supa.isConfigured()) {
      items.push(
        '<div class="alert-banner danger">' +
          "<div><strong>Konfigurasi Supabase belum lengkap.</strong> Isi nilai <code>SUPABASE_ANON_KEY</code> pada file <code>js/config.js</code> dengan Publishable/Anon Key dari Dashboard Supabase project <code>" +
          UI.escapeHtml(CFG.SUPABASE_PROJECT_REF || "blimimks") +
          "</code>.</div>" +
        "</div>"
      );
    }
    if (!navigator.onLine) {
      items.push(
        '<div class="alert-banner">' +
          "<div><strong>Mode Offline.</strong> Perubahan stok dan verifikasi bukti PDF memerlukan koneksi internet aktif.</div>" +
        "</div>"
      );
    }
    if (pendingSwWorker) {
      items.push(
        '<div class="alert-banner info">' +
          "<div><strong>Versi aplikasi baru tersedia.</strong> Muat ulang untuk menggunakan pembaruan terbaru.</div>" +
          '<button type="button" class="btn btn-primary btn-sm" id="btn-sw-update">Muat Ulang</button>' +
        "</div>"
      );
    }
    return items.join("");
  }

  function bindBannerActions() {
    const updBtn = document.getElementById("btn-sw-update");
    if (updBtn && pendingSwWorker) {
      updBtn.addEventListener("click", function () {
        pendingSwWorker.postMessage({ type: "SKIP_WAITING" });
      });
    }
  }

  function renderLoginView(root, params) {
    const errFromAuth = Auth.getLastError();
    root.innerHTML =
      '<div class="auth-page">' +
        '<div class="auth-card">' +
          '<div class="auth-brand">' +
            '<img src="./assets/icon.svg" alt="Ikon Gudang Stok">' +
            "<div>" +
              '<div style="font-size:18px;font-weight:800;color:var(--emerald-900);">' + UI.escapeHtml(CFG.APP_NAME || "Gudang Stok BLIMI") + "</div>" +
              '<div class="text-sm" style="color:var(--slate-600);">Cabang ' + UI.escapeHtml(CFG.DEFAULT_CABANG || "blimi") + " - Akses Internal Operasional</div>" +
            "</div>" +
          "</div>" +
          (!Supa.isConfigured()
            ? '<div class="alert-banner danger" style="margin-bottom:14px;"><div><strong>SUPABASE_ANON_KEY kosong.</strong> Isi kunci publik/anon pada <code>js/config.js</code> sebelum login.</div></div>'
            : "") +
          (errFromAuth
            ? '<div class="alert-banner danger" style="margin-bottom:14px;"><div>' + UI.escapeHtml(errFromAuth) + "</div></div>"
            : "") +
          '<div id="login-error-box" class="alert-banner danger hidden" style="margin-bottom:14px;"></div>' +
          '<form id="form-login" novalidate>' +
            '<div class="form-group">' +
              '<label class="form-label" for="login-email">Nomor WA Akun</label>' +
              '<input id="login-email" class="form-control" type="text" inputmode="text" autocomplete="username" placeholder="Contoh: 081234567890 (atau email lama)" required>' +
              '<div class="form-hint mt-1 mb-0">Bisa ketik 08xx atau 628xx. Akun lama yang belum pindah masih bisa masuk pakai email.</div>' +
            "</div>" +
            '<div class="form-group">' +
              '<label class="form-label" for="login-password">Password</label>' +
              '<div class="input-group">' +
                '<input id="login-password" class="form-control" type="password" autocomplete="current-password" placeholder="Masukkan password" required>' +
                '<button type="button" class="input-addon-btn" id="btn-toggle-pass">Lihat</button>' +
              "</div>" +
            "</div>" +
            '<button type="submit" class="btn btn-primary btn-block" id="btn-login-submit">' +
              UI.icon("lock") + "<span>Masuk ke Aplikasi</span>" +
            "</button>" +
          "</form>" +
          '<div class="mt-3" style="padding-top:14px;border-top:1px solid var(--border-soft);text-align:center;">' +
            '<a href="#/daftar" class="btn btn-outline btn-block" style="margin-bottom:8px;">' +
              UI.icon("users") + "<span>Daftar Akun Baru (OTP WA)</span>" +
            "</a>" +
            '<a href="#/verifikasi" class="btn btn-soft btn-block">' +
              UI.icon("shield") + "<span>Cek Keaslian Bukti PDF (Publik)</span>" +
            "</a>" +
          "</div>" +
          '<p class="form-hint mt-3 mb-0" style="text-align:center;">Tambah akun baru, ubah email lama ke Nomor WA, dan reset password dikelola dari menu Profil &amp; Akun.</p>' +
        "</div>" +
      "</div>";

    const passInput = document.getElementById("login-password");
    const toggleBtn = document.getElementById("btn-toggle-pass");
    toggleBtn.addEventListener("click", function () {
      const show = passInput.type === "password";
      passInput.type = show ? "text" : "password";
      toggleBtn.textContent = show ? "Tutup" : "Lihat";
    });

    const form = document.getElementById("form-login");
    const errBox = document.getElementById("login-error-box");
    const submitBtn = document.getElementById("btn-login-submit");

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      errBox.classList.add("hidden");
      const email = document.getElementById("login-email").value;
      const password = passInput.value;

      submitBtn.disabled = true;
      submitBtn.innerHTML = '<span class="spinner spinner-sm"></span><span>Memverifikasi...</span>';

      Auth.signIn(email, password).then(function (res) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = UI.icon("lock") + "<span>Masuk ke Aplikasi</span>";

        if (!res.ok) {
          errBox.textContent = res.error || "Login gagal.";
          errBox.classList.remove("hidden");
          return;
        }
        UI.toast("Selamat datang, " + res.profile.nama_lengkap + ".", "success");
        const defaultHome = res.profile.role === "guest" ? "/katalog" : "/dashboard";
        const nextRoute = (params && params.next && res.profile.role !== "guest") ? String(params.next) : defaultHome;
        navigate(nextRoute);
      });
    });
  }

  function renderNavButtons(routes, activePath, cssClass) {
    return routes.map(function (r) {
      const active = r.path === activePath ? " active" : "";
      const label = cssClass === "bottom-nav-item" ? r.shortLabel : r.title;
      return (
        '<button type="button" class="' + cssClass + active + '" data-route="' + UI.escapeHtml(r.path) + '">' +
          UI.icon(r.icon) +
          "<span>" + UI.escapeHtml(label) + "</span>" +
        "</button>"
      );
    }).join("");
  }

  function renderDashboardView(container, ctx) {
    const profile = ctx.profile;
    const isMgr = Auth.isOpsManager ? Auth.isOpsManager() : Auth.isManager();
    const pltInfo = Auth.getPltInfo ? Auth.getPltInfo() : null;

    const tiles = [
      Auth.isManager() ? { path: "/stok-masuk", icon: "inbox", title: "Input Stok Masuk", desc: "Catat barang datang & mutasi" } : null,
      isMgr ? { path: "/katalog", icon: "layers", title: "Katalog Barang", desc: "Cari SKU, cek stok & tambah barang" } : null,
      { path: "/pengajuan", icon: "send", title: "Ajukan Barang Keluar", desc: "Buat permintaan stok & draft" },
      isMgr ? { path: "/packing", icon: "package", title: "Siapkan & Packing", desc: "Validasi qty fisik & siap serah" } : null,
      isMgr ? { path: "/serah-terima", icon: "qr", title: "Scan Serah-Terima", desc: "Scan QR penerima & terbitkan PDF" } : null,
      { path: "/arsip", icon: "archive", title: "Arsip & Log Bukti", desc: "Unduh PDF & pantau Telegram/Drive" },
      { path: "/verifikasi", icon: "shield", title: "Verifikasi Bukti PDF", desc: "Cek SHA-256 / QR keaslian" }
    ].filter(Boolean);

    container.innerHTML =
      '<div class="card" style="background:linear-gradient(125deg,#065f46 0%,#059669 100%);color:#fff;border:0;margin-bottom:14px;">' +
        '<div class="flex items-center justify-between flex-wrap gap-2">' +
          "<div>" +
            '<div style="font-size:12px;color:#d1fae5;font-weight:600;">Cabang ' + UI.escapeHtml(profile.cabang) + "</div>" +
            '<h2 style="margin:2px 0 4px;font-size:20px;">Halo, ' + UI.escapeHtml(profile.nama_lengkap) + "</h2>" +
            '<div style="font-size:12.5px;color:#ecfdf5;">Peran aktif: <strong>' + UI.escapeHtml(Auth.getRoleLabel(profile.role)) + "</strong></div>" +
            (pltInfo
              ? '<div style="font-size:12px;color:#fef3c7;margin-top:4px;">PLT Kepala Gudang (Cabang ' + UI.escapeHtml(pltInfo.cabang || profile.cabang) + ') s.d. <strong>' + UI.escapeHtml(UI.formatWitaDateTime(pltInfo.selesai_at)) + '</strong>' + (pltInfo.pemberi_nama ? ' &middot; dari ' + UI.escapeHtml(pltInfo.pemberi_nama) : '') + '</div>'
              : "") +
          "</div>" +
          '<button type="button" class="btn btn-sm" id="btn-dash-refresh" style="background:rgba(255,255,255,0.16);color:#fff;border:1px solid rgba(255,255,255,0.35);">' +
            UI.icon("refresh") + "<span>Segarkan</span>" +
          "</button>" +
        "</div>" +
      "</div>" +
      '<div id="dash-kpi-grid" class="grid-kpi">' +
        '<div class="kpi-card sky"><div class="kpi-label">Diajukan</div><div class="kpi-value" id="kpi-diajukan">-</div><div class="kpi-hint">Menunggu disiapkan</div></div>' +
        '<div class="kpi-card amber"><div class="kpi-label">Menunggu Terima</div><div class="kpi-value" id="kpi-siap">-</div><div class="kpi-hint">Proses serah-terima</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">Selesai</div><div class="kpi-value" id="kpi-selesai">-</div><div class="kpi-hint">Transaksi tertutup</div></div>' +
        '<div class="kpi-card rose"><div class="kpi-label">TTD Tertunda / Gagal</div><div class="kpi-value" id="kpi-ttd-warn">-</div><div class="kpi-hint">Perlu cek bukti digital</div></div>' +
      "</div>" +
      '<div class="card">' +
        '<div class="card-header"><div><h3 class="card-title">Aksi Cepat</h3><p class="card-sub">Alur kerja operasional stok gudang</p></div></div>' +
        '<div class="grid-actions">' +
          tiles.map(function (t) {
            return (
              '<button type="button" class="action-tile" data-nav="' + UI.escapeHtml(t.path) + '">' +
                UI.icon(t.icon) +
                '<div><div class="action-tile-title">' + UI.escapeHtml(t.title) + '</div><div class="action-tile-desc">' + UI.escapeHtml(t.desc) + "</div></div>" +
              "</button>"
            );
          }).join("") +
        "</div>" +
      "</div>" +
      '<div class="card">' +
        '<div class="card-header"><div><h3 class="card-title">Transaksi Terbaru</h3><p class="card-sub">Maksimal 8 transaksi terakhir yang dapat Anda akses</p></div></div>' +
        '<div id="dash-recent-wrap">' + UI.renderLoading("Mengambil ringkasan transaksi...") + "</div>" +
      "</div>";

    container.querySelectorAll("[data-nav]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        navigate(btn.getAttribute("data-nav"));
      });
    });

    function loadSummary() {
      if (!Supa.isConfigured()) {
        document.getElementById("dash-recent-wrap").innerHTML = UI.renderErrorCard(
          "Menunggu SUPABASE_ANON_KEY",
          "Isi SUPABASE_ANON_KEY pada file js/config.js untuk memuat ringkasan langsung dari database."
        );
        return;
      }

      const client = Supa.getClient();
      const countStatus = function (statuses) {
        return client
          .from("transaksi_stok")
          .select("id", { count: "exact", head: true })
          .in("status", statuses)
          .then(function (r) { return r.error ? "-" : String(r.count || 0); });
      };

      const countTtdWarn = function () {
        return client
          .from("bukti_verifikasi_stok")
          .select("id", { count: "exact", head: true })
          .in("status_ttd", ["MENUNGGU_TTD_PSRE", "GAGAL_TTD"])
          .then(function (r) { return r.error ? "-" : String(r.count || 0); });
      };

      Promise.all([
        countStatus(["DIAJUKAN"]),
        countStatus(["MENUNGGU_TERIMA"]),
        countStatus(["SELESAI"]),
        countTtdWarn(),
        client
          .from("transaksi_stok")
          .select("id, nomor_bukti, jenis, tujuan_cabang, status, created_at")
          .order("created_at", { ascending: false })
          .limit(8)
      ]).then(function (results) {
        const elDiajukan = document.getElementById("kpi-diajukan");
        const elSiap = document.getElementById("kpi-siap");
        const elSelesai = document.getElementById("kpi-selesai");
        const elWarn = document.getElementById("kpi-ttd-warn");
        const wrap = document.getElementById("dash-recent-wrap");
        if (!wrap) return;

        if (elDiajukan) elDiajukan.textContent = results[0];
        if (elSiap) elSiap.textContent = results[1];
        if (elSelesai) elSelesai.textContent = results[2];
        if (elWarn) elWarn.textContent = results[3];

        const recentRes = results[4];
        if (recentRes.error) {
          wrap.innerHTML = UI.renderErrorCard("Gagal memuat transaksi", recentRes.error.message);
          return;
        }
        const rows = recentRes.data || [];
        if (rows.length === 0) {
          wrap.innerHTML = UI.renderEmpty(
            "Belum ada transaksi stok",
            "Transaksi yang dibuat pada modul Stok Masuk atau Pengajuan akan tampil di sini."
          );
          return;
        }

        wrap.innerHTML =
          '<div class="table-wrap"><table class="data-table">' +
            "<thead><tr><th>No. Bukti</th><th>Jenis</th><th>Tujuan</th><th>Status</th><th>Waktu</th></tr></thead>" +
            "<tbody>" +
              rows.map(function (row) {
                return (
                  "<tr>" +
                    '<td class="mono"><strong>' + UI.escapeHtml(row.nomor_bukti) + "</strong></td>" +
                    "<td>" + UI.escapeHtml(row.jenis) + "</td>" +
                    "<td>" + UI.escapeHtml(row.tujuan_cabang) + "</td>" +
                    "<td>" + UI.renderStatusBadge(row.status) + "</td>" +
                    '<td class="text-sm">' + UI.escapeHtml(UI.formatWitaDateTime(row.created_at)) + "</td>" +
                  "</tr>"
                );
              }).join("") +
            "</tbody>" +
          "</table></div>";
      });
    }

    document.getElementById("btn-dash-refresh").addEventListener("click", loadSummary);
    loadSummary();
  }

  function renderAdminAkunFallback(container) {
    container.innerHTML =
      '<div class="card">' +
        '<div class="card-header"><div><h3 class="card-title">Profil Gudang Terdaftar</h3><p class="card-sub">Daftar akun dari tabel public.gudang_profil</p></div>' +
        '<button type="button" class="btn btn-outline btn-sm" id="btn-akun-refresh">' + UI.icon("refresh") + "<span>Muat Ulang</span></button></div>" +
        '<div id="akun-table-wrap">' + UI.renderLoading("Memuat profil gudang...") + "</div>" +
      "</div>";

    function loadProfiles() {
      const wrap = document.getElementById("akun-table-wrap");
      if (!Supa.isConfigured()) {
        wrap.innerHTML = UI.renderErrorCard("Konfigurasi belum lengkap", "Isi SUPABASE_ANON_KEY di js/config.js.");
        return;
      }
      Supa.getClient()
        .from("gudang_profil")
        .select("user_id, nama_lengkap, role, cabang, aktif")
        .order("role", { ascending: true })
        .order("nama_lengkap", { ascending: true })
        .then(function (res) {
          if (!wrap) return;
          if (res.error) {
            wrap.innerHTML = UI.renderErrorCard("Gagal membaca profil", res.error.message);
            return;
          }
          const rows = res.data || [];
          if (rows.length === 0) {
            wrap.innerHTML = UI.renderEmpty("Belum ada profil", "Tambahkan akun melalui Supabase Authentication dan tabel gudang_profil.");
            return;
          }
          wrap.innerHTML =
            '<div class="table-wrap"><table class="data-table">' +
              "<thead><tr><th>Nama</th><th>Role</th><th>Cabang</th><th>Status</th><th>User ID</th></tr></thead>" +
              "<tbody>" +
                rows.map(function (r) {
                  return (
                    "<tr>" +
                      "<td><strong>" + UI.escapeHtml(r.nama_lengkap) + "</strong></td>" +
                      "<td>" + UI.escapeHtml(Auth.getRoleLabel(r.role)) + "</td>" +
                      "<td>" + UI.escapeHtml(r.cabang) + "</td>" +
                      "<td>" + (r.aktif ? '<span class="badge badge-emerald">Aktif</span>' : '<span class="badge badge-rose">Nonaktif</span>') + "</td>" +
                      '<td class="mono text-sm">' + UI.escapeHtml(UI.shortenHex(r.user_id, 8, 6)) + "</td>" +
                    "</tr>"
                  );
                }).join("") +
              "</tbody>" +
            "</table></div>" +
            '<p class="form-hint mt-3 mb-0">Pengelolaan status aktif/nonaktif dan panduan audit lanjutan akan dilengkapi pada Tahap 9.</p>';
        });
    }

    document.getElementById("btn-akun-refresh").addEventListener("click", loadProfiles);
    loadProfiles();
  }

  function renderModulePlaceholder(container, route, params) {
    const queryKeys = Object.keys(params || {});
    const qsInfo = queryKeys.length > 0
      ? '<p class="text-sm mt-2">Parameter URL terdeteksi: <span class="mono">' +
        UI.escapeHtml(queryKeys.map(function (k) { return k + "=" + UI.shortenHex(params[k], 12, 6); }).join(", ")) +
        "</span></p>"
      : "";

    container.innerHTML =
      '<div class="card">' +
        '<div class="card-header">' +
          "<div>" +
            '<h3 class="card-title">' + UI.escapeHtml(route.title) + "</h3>" +
            '<p class="card-sub">Fondasi shell &amp; routing sudah siap terhubung</p>' +
          "</div>" +
          '<span class="badge badge-emerald">' + UI.escapeHtml(route.stageHint || "Siap") + "</span>" +
        "</div>" +
        '<div class="alert-banner info">' +
          "<div>Modul halaman <strong>" + UI.escapeHtml(route.title) + "</strong> akan diaktifkan pada <strong>" + UI.escapeHtml(route.stageHint || "tahap berikutnya") + "</strong> tanpa perlu mengubah shell navigasi Tahap 6." + qsInfo + "</div>" +
        "</div>" +
      "</div>";
  }

  function renderPublicVerifikasiShell(root, route, params) {
    const isAuth = Auth.isAuthenticated();
    root.innerHTML =
      '<div class="public-page-shell">' +
        '<header class="public-topbar">' +
          '<div class="flex items-center gap-2">' +
            '<img src="./assets/icon.svg" alt="Ikon" style="width:32px;height:32px;border-radius:8px;background:#fff;padding:2px;">' +
            "<div>" +
              '<div style="font-size:14px;font-weight:700;">Verifikasi Bukti PDF</div>' +
              '<div style="font-size:11px;color:#d1fae5;">' + UI.escapeHtml(CFG.APP_NAME || "Gudang Stok BLIMI") + "</div>" +
            "</div>" +
          "</div>" +
          (isAuth
            ? '<button type="button" class="btn btn-sm" id="btn-pub-back" style="background:rgba(255,255,255,0.16);color:#fff;border:1px solid rgba(255,255,255,0.35);">Kembali ke Dasbor</button>'
            : '<button type="button" class="btn btn-sm" id="btn-pub-login" style="background:#ffffff;color:#065f46;">Login Internal</button>') +
        "</header>" +
        '<div class="banner-stack">' + buildBannersHtml() + "</div>" +
        '<main class="public-content" id="view-mount"></main>' +
      "</div>";

    bindBannerActions();
    const backBtn = document.getElementById("btn-pub-back");
    if (backBtn) backBtn.addEventListener("click", function () { navigate("/dashboard"); });
    const loginBtn = document.getElementById("btn-pub-login");
    if (loginBtn) loginBtn.addEventListener("click", function () { navigate("/login"); });

    const mount = document.getElementById("view-mount");
    const ctx = {
      path: route.path,
      params: params,
      profile: Auth.getProfile(),
      role: Auth.getRole(),
      navigate: navigate,
      refresh: renderCurrentRoute
    };

    if (customViews[route.path]) {
      customViews[route.path](mount, ctx);
    } else if (route.path === "/profil") {
      renderProfileView(mount, ctx);
    } else {
      renderModulePlaceholder(mount, route, params);
    }
  }

  function renderAuthenticatedShell(root, route, params) {
    const profile = Auth.getProfile();
    const allowedRoutes = getAllowedRoutesForRole(profile.role);
    const bottomRoutes = getBottomNavRoutes(profile.role);
    const online = navigator.onLine;

    root.innerHTML =
      '<div class="layout-app">' +
        '<aside class="sidebar" aria-label="Menu Samping">' +
          '<div class="sidebar-brand">' +
            '<img class="brand-mark" src="./assets/icon.svg" alt="Ikon">' +
            "<div>" +
              '<div class="brand-title">' + UI.escapeHtml(CFG.APP_NAME || "Gudang Stok BLIMI") + "</div>" +
              '<div class="brand-sub">Cabang ' + UI.escapeHtml(profile.cabang) + "</div>" +
            "</div>" +
          "</div>" +
          '<nav class="sidebar-nav">' + renderNavButtons(allowedRoutes, route.path, "nav-item") + "</nav>" +
          '<div class="sidebar-footer">' +
            '<div class="user-pill" style="cursor:pointer;" title="Buka Profil Saya" data-route="/profil">' +
              '<div class="user-pill-name">' + UI.escapeHtml(profile.nama_lengkap) + "</div>" +
              '<div class="user-pill-meta">' + UI.escapeHtml(Auth.getRoleLabel(profile.role) + (Auth.isPltActive && Auth.isPltActive() ? " • PLT" : "")) + "</div>" +
            "</div>" +
            '<button type="button" class="nav-item" id="btn-logout-desktop" style="background:rgba(255,255,255,0.08);">' +
              UI.icon("logout") + "<span>Keluar</span>" +
            "</button>" +
          "</div>" +
        "</aside>" +
        '<div class="main-col">' +
          '<header class="topbar">' +
            '<div class="topbar-left">' +
              '<button type="button" class="icon-btn mobile-only" id="btn-open-drawer" aria-label="Buka Menu">' + UI.icon("menu") + "</button>" +
              '<div class="topbar-title">' + UI.escapeHtml(route.title) + "</div>" +
            "</div>" +
            '<div class="topbar-right">' +
              '<span class="net-chip' + (online ? "" : " offline") + '"><span class="net-dot"></span><span>' + (online ? "Online" : "Offline") + "</span></span>" +
              '<button type="button" class="icon-btn mobile-only" id="btn-logout-mobile" aria-label="Keluar">' + UI.icon("logout") + "</button>" +
            "</div>" +
          "</header>" +
          '<div class="banner-stack">' + buildBannersHtml() + "</div>" +
          '<main class="content-area" id="view-mount"></main>' +
        "</div>" +
        '<nav class="bottom-nav" aria-label="Navigasi Bawah">' + renderNavButtons(bottomRoutes, route.path, "bottom-nav-item") + "</nav>" +
        (drawerOpen
          ? '<div class="drawer-backdrop mobile-only" id="drawer-backdrop">' +
              '<div class="drawer-panel">' +
                '<div class="sidebar-brand" style="justify-content:space-between;">' +
                  '<div class="flex items-center gap-2">' +
                    '<img class="brand-mark" src="./assets/icon.svg" alt="Ikon">' +
                    '<div><div class="brand-title">' + UI.escapeHtml(CFG.APP_SHORT_NAME || "StokBLIMI") + '</div><div class="brand-sub">' + UI.escapeHtml(profile.nama_lengkap + (Auth.isPltActive && Auth.isPltActive() ? " (PLT)" : "")) + "</div></div>" +
                  "</div>" +
                  '<button type="button" class="nav-item" id="btn-close-drawer" style="width:auto;padding:6px;">' + UI.icon("close") + "</button>" +
                "</div>" +
                '<nav class="sidebar-nav">' + renderNavButtons(allowedRoutes, route.path, "nav-item") + "</nav>" +
                '<div class="sidebar-footer">' +
                  '<button type="button" class="nav-item" id="btn-logout-drawer" style="background:rgba(255,255,255,0.08);">' + UI.icon("logout") + "<span>Keluar</span></button>" +
                "</div>" +
              "</div>" +
            "</div>"
          : "") +
      "</div>";

    bindBannerActions();

    root.querySelectorAll("[data-route]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        navigate(btn.getAttribute("data-route"));
      });
    });

    const handleLogout = function () {
      UI.confirmModal({
        title: "Keluar dari aplikasi?",
        message: "Sesi aktif pada perangkat ini akan ditutup.",
        confirmText: "Keluar",
        danger: true
      }).then(function (yes) {
        if (!yes) return;
        Auth.signOut().then(function () {
          navigate("/login");
        });
      });
    };

    const loDesk = document.getElementById("btn-logout-desktop");
    if (loDesk) loDesk.addEventListener("click", handleLogout);
    const loMob = document.getElementById("btn-logout-mobile");
    if (loMob) loMob.addEventListener("click", handleLogout);
    const loDraw = document.getElementById("btn-logout-drawer");
    if (loDraw) loDraw.addEventListener("click", handleLogout);

    const openBtn = document.getElementById("btn-open-drawer");
    if (openBtn) {
      openBtn.addEventListener("click", function () {
        drawerOpen = true;
        renderCurrentRoute();
      });
    }
    const closeBtn = document.getElementById("btn-close-drawer");
    if (closeBtn) {
      closeBtn.addEventListener("click", function () {
        drawerOpen = false;
        renderCurrentRoute();
      });
    }
    const backdrop = document.getElementById("drawer-backdrop");
    if (backdrop) {
      backdrop.addEventListener("click", function (e) {
        if (e.target === backdrop) {
          drawerOpen = false;
          renderCurrentRoute();
        }
      });
    }

    const mount = document.getElementById("view-mount");
    const ctx = {
      path: route.path,
      params: params,
      profile: profile,
      role: profile.role,
      navigate: navigate,
      refresh: renderCurrentRoute
    };

    if (customViews[route.path]) {
      customViews[route.path](mount, ctx);
    } else if (route.path === "/profil") {
      renderProfileView(mount, ctx);
    } else if (route.path === "/dashboard") {
      renderDashboardView(mount, ctx);
    } else if (route.path === "/admin-akun") {
      renderAdminAkunFallback(mount, ctx);
    } else {
      renderModulePlaceholder(mount, route, params);
    }
  }

  function renderSignupView(root) {
    root.innerHTML =
      '<div class="auth-page">' +
        '<div class="auth-card">' +
          '<div class="auth-brand">' +
            '<img src="./assets/icon.svg" alt="Ikon Gudang Stok">' +
            '<div>' +
              '<div style="font-size:18px;font-weight:800;color:var(--emerald-900);">Daftar Akun Baru</div>' +
              '<div class="text-sm" style="color:var(--slate-600);">' + UI.escapeHtml(CFG.APP_NAME || "Gudang Stok BLIMI") + '</div>' +
            '</div>' +
          '</div>' +
          '<div id="sg-err" class="alert-banner danger hidden" style="margin-bottom:12px;"></div>' +
          '<div id="sg-ok" class="alert-banner info hidden" style="margin-bottom:12px;"></div>' +
          '<form id="sg-form">' +
            '<div class="form-group">' +
              '<label class="form-label" for="sg-nama">Nama Lengkap</label>' +
              '<input id="sg-nama" class="form-control" type="text" placeholder="Contoh: Siti" required>' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label" for="sg-wa">Nomor WhatsApp</label>' +
              '<input id="sg-wa" class="form-control" type="tel" inputmode="tel" placeholder="081234567890" required>' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label" for="sg-role">Jenis Akun</label>' +
              '<select id="sg-role" class="form-control">' +
                '<option value="guest">Tamu Katalog (Langsung Aktif)</option>' +
                '<option value="staf">Staf Gudang (Perlu Persetujuan Admin)</option>' +
              '</select>' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label" for="sg-pass">Password (min. 8 karakter)</label>' +
              '<div class="input-group"><input id="sg-pass" class="form-control" type="password" autocomplete="new-password" placeholder="Minimal 8 karakter" required><button type="button" class="input-addon-btn" data-toggle-pass="sg-pass">Lihat</button></div>' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label" for="sg-pass2">Ulangi Password</label>' +
              '<div class="input-group"><input id="sg-pass2" class="form-control" type="password" autocomplete="new-password" placeholder="Ulangi password yang sama" required><button type="button" class="input-addon-btn" data-toggle-pass="sg-pass2">Lihat</button></div>' +
            '</div>' +
            '<button type="submit" class="btn btn-primary btn-block" id="sg-btn-submit">Sign up</button>' +
          '</form>' +
          '<div class="mt-3" style="padding-top:12px;border-top:1px solid var(--border-soft);text-align:center;">' +
            '<a href="#/login" class="btn btn-outline btn-block">Kembali ke Login</a>' +
          '</div>' +
        '</div>' +
      '</div>';

    let otpId = null;
    let pendingPass = "";
    const errBox = document.getElementById("sg-err");
    const okBox = document.getElementById("sg-ok");
    const form = document.getElementById("sg-form");

    function showErr(msg) {
      okBox.classList.add("hidden");
      errBox.textContent = msg;
      errBox.classList.remove("hidden");
    }
    function showOk(msg) {
      errBox.classList.add("hidden");
      okBox.textContent = msg;
      okBox.classList.remove("hidden");
    }

    function openOtpModal(noWaMasked) {
      const mRoot = document.getElementById("modal-root");
      if (!mRoot) {
        showErr("Komponen modal tidak ditemukan.");
        return;
      }
      mRoot.hidden = false;
      mRoot.innerHTML =
        '<div class="modal-card" role="dialog" aria-modal="true">' +
          '<h3 class="modal-title">Verifikasi Kode OTP</h3>' +
          '<p class="text-sm" style="margin-top:0;color:var(--slate-600);">Masukkan 6 digit kode OTP yang dikirim ke <strong>' + UI.escapeHtml(noWaMasked || "WhatsApp Anda") + '</strong> (berlaku 3 menit).</p>' +
          '<div id="sg-m-err" class="alert-banner danger hidden" style="margin-bottom:10px;"></div>' +
          '<form id="sg-m-form">' +
            '<div class="form-group">' +
              '<label class="form-label" for="sg-m-otp">Kode OTP (6 digit)</label>' +
              '<input id="sg-m-otp" class="form-control mono" type="text" inputmode="numeric" maxlength="6" placeholder="123456" style="text-align:center;font-size:20px;letter-spacing:4px;" required>' +
            '</div>' +
            '<div class="modal-actions">' +
              '<button type="button" class="btn btn-outline" id="sg-m-cancel">Batal</button>' +
              '<button type="submit" class="btn btn-primary" id="sg-m-verify">Verifikasi</button>' +
            '</div>' +
          '</form>' +
        '</div>';

      const closeModal = function () {
        mRoot.hidden = true;
        mRoot.innerHTML = "";
      };

      document.getElementById("sg-m-cancel").addEventListener("click", closeModal);
      const otpInput = document.getElementById("sg-m-otp");
      if (otpInput) otpInput.focus();

      document.getElementById("sg-m-form").addEventListener("submit", function (ev) {
        ev.preventDefault();
        const mErr = document.getElementById("sg-m-err");
        mErr.classList.add("hidden");
        const code = (otpInput.value || "").trim();
        if (!/^\d{6}$/.test(code)) {
          mErr.textContent = "Masukkan 6 digit angka kode OTP.";
          mErr.classList.remove("hidden");
          return;
        }
        const vBtn = document.getElementById("sg-m-verify");
        vBtn.disabled = true;
        vBtn.textContent = "Memverifikasi...";

        Supa.callEdgeFunction("daftar-akun-wa", {
          method: "POST",
          auth: false,
          body: {
            action: "verify_and_signup",
            otp_id: otpId,
            otp_code: code,
            password: pendingPass
          }
        }).then(function (res) {
          vBtn.disabled = false;
          vBtn.textContent = "Verifikasi";
          if (!res.ok || !res.data) {
            mErr.textContent = (res && res.error) || "Verifikasi OTP gagal.";
            mErr.classList.remove("hidden");
            return;
          }
          closeModal();
          const msg = res.data.message || "Akun berhasil dibuat.";
          showOk(msg);
          form.classList.add("hidden");
          UI.toast(msg, "success", 6000);
        });
      });
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      errBox.classList.add("hidden");

      const nama = document.getElementById("sg-nama").value.trim();
      const noWa = document.getElementById("sg-wa").value.trim();
      const role = document.getElementById("sg-role").value;
      const pass = document.getElementById("sg-pass").value;
      const pass2 = document.getElementById("sg-pass2").value;

      if (!nama || !noWa || !pass || !pass2) {
        showErr("Semua kolom wajib diisi.");
        return;
      }
      if (pass.length < 8) {
        showErr("Password minimal 8 karakter.");
        return;
      }
      if (pass !== pass2) {
        showErr("Ulangi password tidak sama dengan password.");
        return;
      }

      const btn = document.getElementById("sg-btn-submit");
      btn.disabled = true;
      btn.textContent = "Mengirim OTP...";

      Supa.callEdgeFunction("daftar-akun-wa", {
        method: "POST",
        auth: false,
        body: {
          action: "request_otp",
          nama_lengkap: nama,
          no_wa: noWa,
          requested_role: role
        }
      }).then(function (res) {
        btn.disabled = false;
        btn.textContent = "Sign up";
        if (!res.ok || !res.data || !res.data.otp_id) {
          showErr((res && res.error) || "Gagal mengirim OTP.");
          return;
        }
        otpId = res.data.otp_id;
        pendingPass = pass;
        openOtpModal(res.data.no_wa_masked);
      });
    });
  }

  function renderProfileView(container, ctx) {
    const profile = ctx.profile || {};
    container.innerHTML =
      '<div class="card" style="max-width:560px;margin:0 auto;">' +
        '<div class="card-header"><div><h3 class="card-title">Profil Saya</h3><p class="card-sub">Perbarui nama, nomor WA (via OTP), atau password akun Anda</p></div></div>' +
        '<div id="pf-msg" class="alert-banner hidden" style="margin-bottom:12px;"></div>' +
        '<div class="form-group">' +
          '<label class="form-label" for="pf-nama">Nama Lengkap</label>' +
          '<div class="flex gap-2">' +
            '<input id="pf-nama" class="form-control" type="text" value="' + UI.escapeHtml(profile.nama_lengkap || "") + '">' +
            '<button type="button" class="btn btn-primary" id="pf-btn-nama">Simpan</button>' +
          '</div>' +
        '</div>' +
        '<hr style="border:0;border-top:1px solid var(--border-soft);margin:16px 0;">' +
        '<div class="form-group">' +
          '<label class="form-label" for="pf-wa">Nomor WhatsApp Baru (Wajib OTP)</label>' +
          '<div class="flex gap-2">' +
            '<input id="pf-wa" class="form-control" type="tel" inputmode="tel" placeholder="081234567890">' +
            '<button type="button" class="btn btn-primary" id="pf-btn-wa">Kirim OTP</button>' +
          '</div>' +
          '<div class="form-hint mt-1 mb-0" id="pf-wa-cur">Memuat nomor WA saat ini...</div>' +
        '</div>' +
        '<hr style="border:0;border-top:1px solid var(--border-soft);margin:16px 0;">' +
        '<form id="pf-form-pass">' +
          '<div class="form-group">' +
            '<label class="form-label" for="pf-pass">Password Baru (min. 8 karakter)</label>' +
            '<div class="input-group"><input id="pf-pass" class="form-control" type="password" autocomplete="new-password" placeholder="Minimal 8 karakter" required><button type="button" class="input-addon-btn" data-toggle-pass="pf-pass">Lihat</button></div>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label" for="pf-pass2">Ulangi Password Baru</label>' +
            '<div class="input-group"><input id="pf-pass2" class="form-control" type="password" autocomplete="new-password" placeholder="Ulangi password baru" required><button type="button" class="input-addon-btn" data-toggle-pass="pf-pass2">Lihat</button></div>' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-block" id="pf-btn-pass">Ubah Password</button>' +
        '</form>' +
      '</div>';

    const msgBox = document.getElementById("pf-msg");
    function showMsg(text, isErr) {
      msgBox.className = "alert-banner " + (isErr ? "danger" : "info");
      msgBox.textContent = text;
    }

    // Ambil no_wa terbaru dari server
    Supa.callEdgeFunction("profil-saya", { method: "POST", body: { action: "get" } }).then(function (res) {
      const curEl = document.getElementById("pf-wa-cur");
      if (!curEl) return;
      if (res.ok && res.data && res.data.profile) {
        const wa = res.data.profile.no_wa || "-";
        curEl.textContent = "Nomor WA aktif: " + (wa !== "-" && Auth.formatWaDisplay ? Auth.formatWaDisplay(wa) : wa);
        if (res.data.profile.nama_lengkap) {
          document.getElementById("pf-nama").value = res.data.profile.nama_lengkap;
        }
      } else {
        curEl.textContent = "Nomor WA aktif belum dapat dimuat.";
      }
    });

    // Simpan Nama
    document.getElementById("pf-btn-nama").addEventListener("click", function () {
      const nama = document.getElementById("pf-nama").value.trim();
      if (nama.length < 2) { showMsg("Nama lengkap minimal 2 karakter.", true); return; }
      const btn = document.getElementById("pf-btn-nama");
      btn.disabled = true; btn.textContent = "...";
      Supa.callEdgeFunction("profil-saya", { method: "POST", body: { action: "update_name", nama_lengkap: nama } }).then(function (res) {
        btn.disabled = false; btn.textContent = "Simpan";
        if (!res.ok) { showMsg(res.error || "Gagal menyimpan nama.", true); return; }
        profile.nama_lengkap = nama;
        showMsg("Nama berhasil diperbarui.", false);
        UI.toast("Nama berhasil diperbarui.", "success");
      });
    });

    // Ganti Nomor WA + Modal OTP
    document.getElementById("pf-btn-wa").addEventListener("click", function () {
      const wa = document.getElementById("pf-wa").value.trim();
      if (!wa) { showMsg("Masukkan Nomor WA baru terlebih dahulu.", true); return; }
      const btn = document.getElementById("pf-btn-wa");
      btn.disabled = true; btn.textContent = "Mengirim...";
      Supa.callEdgeFunction("profil-saya", { method: "POST", body: { action: "request_wa_otp", no_wa: wa } }).then(function (res) {
        btn.disabled = false; btn.textContent = "Kirim OTP";
        if (!res.ok || !res.data || !res.data.otp_id) {
          showMsg((res && res.error) || "Gagal mengirim OTP.", true);
          return;
        }
        const otpId = res.data.otp_id;
        const mRoot = document.getElementById("modal-root");
        mRoot.hidden = false;
        mRoot.innerHTML =
          '<div class="modal-card" role="dialog" aria-modal="true">' +
            '<h3 class="modal-title">Verifikasi Nomor WA Baru</h3>' +
            '<p class="text-sm" style="margin-top:0;color:var(--slate-600);">Masukkan 6 digit kode OTP yang dikirim ke <strong>' + UI.escapeHtml(res.data.no_wa_masked || wa) + '</strong>.</p>' +
            '<div id="pf-m-err" class="alert-banner danger hidden" style="margin-bottom:10px;"></div>' +
            '<form id="pf-m-form">' +
              '<div class="form-group"><input id="pf-m-otp" class="form-control mono" type="text" inputmode="numeric" maxlength="6" placeholder="123456" style="text-align:center;font-size:20px;letter-spacing:4px;" required></div>' +
              '<div class="modal-actions">' +
                '<button type="button" class="btn btn-outline" id="pf-m-cancel">Batal</button>' +
                '<button type="submit" class="btn btn-primary" id="pf-m-verify">Verifikasi &amp; Simpan</button>' +
              '</div>' +
            '</form>' +
          '</div>';
        const closeM = function () { mRoot.hidden = true; mRoot.innerHTML = ""; };
        document.getElementById("pf-m-cancel").addEventListener("click", closeM);
        document.getElementById("pf-m-otp").focus();
        document.getElementById("pf-m-form").addEventListener("submit", function (ev) {
          ev.preventDefault();
          const mErr = document.getElementById("pf-m-err");
          mErr.classList.add("hidden");
          const code = document.getElementById("pf-m-otp").value.trim();
          const vBtn = document.getElementById("pf-m-verify");
          vBtn.disabled = true; vBtn.textContent = "Memverifikasi...";
          Supa.callEdgeFunction("profil-saya", {
            method: "POST",
            body: { action: "verify_wa_change", otp_id: otpId, otp_code: code }
          }).then(function (vRes) {
            vBtn.disabled = false; vBtn.textContent = "Verifikasi & Simpan";
            if (!vRes.ok) {
              mErr.textContent = vRes.error || "Kode OTP salah.";
              mErr.classList.remove("hidden");
              return;
            }
            closeM();
            document.getElementById("pf-wa").value = "";
            document.getElementById("pf-wa-cur").textContent = "Nomor WA aktif: " + (Auth.formatWaDisplay ? Auth.formatWaDisplay(vRes.data.no_wa) : vRes.data.no_wa);
            showMsg("Nomor WA berhasil diperbarui.", false);
            UI.toast("Nomor WA berhasil diperbarui.", "success");
          });
        });
      });
    });

    // Ubah Password
    document.getElementById("pf-form-pass").addEventListener("submit", function (e) {
      e.preventDefault();
      const p1 = document.getElementById("pf-pass").value;
      const p2 = document.getElementById("pf-pass2").value;
      if (p1.length < 8) { showMsg("Password minimal 8 karakter.", true); return; }
      if (p1 !== p2) { showMsg("Ulangi password tidak sama.", true); return; }
      const btn = document.getElementById("pf-btn-pass");
      btn.disabled = true; btn.textContent = "Menyimpan...";
      Supa.callEdgeFunction("profil-saya", { method: "POST", body: { action: "update_password", password: p1 } }).then(function (res) {
        btn.disabled = false; btn.textContent = "Ubah Password";
        if (!res.ok) { showMsg(res.error || "Gagal memperbarui password.", true); return; }
        document.getElementById("pf-pass").value = "";
        document.getElementById("pf-pass2").value = "";
        showMsg("Password berhasil diperbarui.", false);
        UI.toast("Password berhasil diperbarui.", "success");
      });
    });
  }

  function renderCurrentRoute() {
    const root = document.getElementById("app");
    if (!root) return;

    const parsed = parseHash();
    const path = parsed.path;
    const params = parsed.params;
    currentPath = path;

    if (path === "/daftar") {
      renderSignupView(root);
      return;
    }

    if (path === "/login") {
      if (Auth.isAuthenticated()) {
        navigate(Auth.getRole() === "guest" ? "/katalog" : "/dashboard");
        return;
      }
      renderLoginView(root, params);
      return;
    }

    const route = findRoute(path) || findRoute("/dashboard");

    // Halaman verifikasi dapat dibuka tanpa login (mode publik terbatas)
    if (route.public) {
      renderPublicVerifikasiShell(root, route, params);
      return;
    }

    if (!Auth.isAuthenticated()) {
      navigate("/login", { next: path });
      return;
    }

    if (!isRouteAllowed(route)) {
      const fallbackHome = Auth.getRole() === "guest" ? "/katalog" : "/dashboard";
      UI.toast("Akses ditolak untuk peran " + Auth.getRoleLabel(Auth.getRole()) + ".", "warning");
      navigate(fallbackHome);
      return;
    }

    renderAuthenticatedShell(root, route, params);
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("./sw.js").then(function (reg) {
      reg.addEventListener("updatefound", function () {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener("statechange", function () {
          if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
            pendingSwWorker = newWorker;
            renderCurrentRoute();
          }
        });
      });
    }).catch(function (err) {
      console.warn("Service worker dilewati:", err && err.message ? err.message : err);
    });

    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
  }

  function setupKeyboardAndNetworkWatchers() {
    window.addEventListener("online", renderCurrentRoute);
    window.addEventListener("offline", renderCurrentRoute);
    window.addEventListener("hashchange", function () {
      drawerOpen = false;
      renderCurrentRoute();
    });

    if (window.visualViewport) {
      const baseHeight = window.innerHeight;
      window.visualViewport.addEventListener("resize", function () {
        const kbOpen = window.visualViewport.height < baseHeight * 0.78 && window.innerWidth < 960;
        document.body.classList.toggle("keyboard-open", kbOpen);
      });
    }
  }

  window.GudangApp = {
    ROUTES: ROUTES,
    registerView: registerView,
    navigate: navigate,
    getCurrentPath: function () { return currentPath; },
    rerender: renderCurrentRoute
  };

  document.addEventListener("click", function (ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest("[data-toggle-pass]") : null;
    if (!btn) return;
    const targetId = btn.getAttribute("data-toggle-pass");
    const inp = targetId ? document.getElementById(targetId) : null;
    if (!inp) return;
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    btn.textContent = show ? "Tutup" : "Lihat";
  });

  /* AUTO_MOBILE_TABLE_LABELS */
  function applyMobileTableLabels() {
    document.querySelectorAll("table.data-table").forEach(function (tbl) {
      var headers = Array.prototype.map.call(tbl.querySelectorAll("thead th"), function (th) {
        return (th.textContent || "").trim();
      });
      if (!headers.length) return;
      tbl.querySelectorAll("tbody tr").forEach(function (tr) {
        var cells = tr.children;
        for (var i = 0; i < cells.length; i++) {
          if (cells[i].tagName === "TD" && headers[i] && !cells[i].hasAttribute("data-label")) {
            cells[i].setAttribute("data-label", headers[i]);
          }
        }
      });
    });
  }
  applyMobileTableLabels();
  if (typeof MutationObserver !== "undefined") {
    var _tblObsTimer = null;
    new MutationObserver(function () {
      if (_tblObsTimer) return;
      _tblObsTimer = setTimeout(function () {
        _tblObsTimer = null;
        applyMobileTableLabels();
      }, 60);
    }).observe(document.body, { childList: true, subtree: true });
  }

  /* SEARCH_FOCUS_TOGGLE */
  (function initSearchFocusToggle() {
    var pairs = {
      "sm-search": "sm-search-results",
      "pj-search": "pj-search-results"
    };
    var blurTimers = {};

    function setOpen(resId, open) {
      var box = document.getElementById(resId);
      if (!box) return;
      if (open) box.classList.add("is-search-open");
      else box.classList.remove("is-search-open");
    }

    document.addEventListener("focusin", function (ev) {
      var id = ev.target && ev.target.id;
      if (!id || !pairs[id]) return;
      if (blurTimers[id]) {
        clearTimeout(blurTimers[id]);
        delete blurTimers[id];
      }
      setOpen(pairs[id], true);
    });

    document.addEventListener("focusout", function (ev) {
      var id = ev.target && ev.target.id;
      if (!id || !pairs[id]) return;
      blurTimers[id] = setTimeout(function () {
        setOpen(pairs[id], false);
      }, 180);
    });
  })();

  document.addEventListener("DOMContentLoaded", function () {
    setupKeyboardAndNetworkWatchers();
    registerServiceWorker();
    Auth.init().then(function () {
      renderCurrentRoute();
    });
  });
})();