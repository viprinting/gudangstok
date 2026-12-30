/* Utilitas Antarmuka Aman XSS - Gudang Stok BLIMI */
(function () {
  "use strict";

  const ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 10v10h14V10"/><path d="M9 20v-6h6v6"/></svg>',
    inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h4l2 3h4l2-3h4"/><path d="M5.5 5h13L21 12v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6z"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/></svg>',
    package: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l9 5-9 5-9-5 9-5z"/><path d="M3 7v10l9 5 9-5V7"/><path d="M12 12v10"/></svg>',
    qr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3z"/><path d="M19 14h2v2"/><path d="M14 19h2v2"/><path d="M19 19h2v2"/></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4v5c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V7l8-4z"/><path d="M9 12l2 2 4-4"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>',
    menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M3 12h18"/><path d="M3 18h18"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>'
  };

  function escapeHtml(raw) {
    return String(raw === null || raw === undefined ? "" : raw)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function icon(name) {
    return ICONS[name] || ICONS.info;
  }

  function formatNumber(val) {
    const n = Number(val || 0);
    if (!Number.isFinite(n)) return "0";
    return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(n);
  }

  function formatWitaDateTime(input) {
    if (!input) return "-";
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return "-";
    const tz = (window.GUDANG_CONFIG && window.GUDANG_CONFIG.TIMEZONE) || "Asia/Makassar";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).formatToParts(d);
    const map = {};
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].type !== "literal") map[parts[i].type] = parts[i].value;
    }
    const hh = map.hour === "24" ? "00" : map.hour;
    return map.year + "-" + map.month + "-" + map.day + " " + hh + ":" + map.minute + ":" + map.second + " WITA";
  }

  function formatWitaDate(input) {
    if (!input) return "-";
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return "-";
    const tz = (window.GUDANG_CONFIG && window.GUDANG_CONFIG.TIMEZONE) || "Asia/Makassar";
    return new Intl.DateTimeFormat("id-ID", {
      timeZone: tz,
      day: "2-digit",
      month: "short",
      year: "numeric"
    }).format(d);
  }

  function shortenHex(hex, head, tail) {
    const s = String(hex || "").trim();
    const h = head || 10;
    const t = tail || 8;
    if (!s) return "-";
    if (s.length <= h + t + 3) return s;
    return s.slice(0, h) + "..." + s.slice(-t);
  }

  function debounce(fn, delayMs) {
    let timer = null;
    return function () {
      const ctx = this;
      const args = arguments;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        fn.apply(ctx, args);
      }, delayMs || 250);
    };
  }

  function copyText(text) {
    const value = String(text || "");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value).then(function () {
        toast("Tersalin ke clipboard.", "success");
        return true;
      }).catch(function () {
        toast("Gagal menyalin teks.", "warning");
        return false;
      });
    }
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    document.body.removeChild(ta);
    toast(ok ? "Tersalin ke clipboard." : "Gagal menyalin teks.", ok ? "success" : "warning");
    return Promise.resolve(ok);
  }

  function renderStatusBadge(status) {
    const key = String(status || "").toUpperCase().trim();
    const map = {
      DIAJUKAN: { cls: "badge-sky", label: "Diajukan" },
      MENUNGGU_TERIMA: { cls: "badge-amber", label: "Menunggu Terima" },
      SELESAI: { cls: "badge-emerald", label: "Selesai" },
      DIBATALKAN: { cls: "badge-rose", label: "Dibatalkan" },
      SIGNED: { cls: "badge-emerald", label: "SIGNED" },
      MENUNGGU_TTD_PSRE: { cls: "badge-amber", label: "Menunggu TTD PSrE" },
      GAGAL_TTD: { cls: "badge-rose", label: "Gagal TTD" },
      PSRE_RESMI: { cls: "badge-emerald", label: "PSrE Resmi" },
      SELF_SIGNED_DEMO: { cls: "badge-amber", label: "INTERNAL / DEMO" },
      SUKSES: { cls: "badge-emerald", label: "Sukses" },
      PENDING: { cls: "badge-amber", label: "Pending" },
      GAGAL: { cls: "badge-rose", label: "Gagal" },
      VALID: { cls: "badge-emerald", label: "VALID" },
      TIDAK_VALID: { cls: "badge-rose", label: "TIDAK VALID" },
      TIDAK_DITEMUKAN: { cls: "badge-slate", label: "Tidak Ditemukan" }
    };
    const info = map[key] || { cls: "badge-slate", label: key || "-" };
    return '<span class="badge ' + info.cls + '">' + escapeHtml(info.label) + "</span>";
  }

  function toast(message, type, durationMs) {
    const container = document.getElementById("toast-container");
    if (!container) return;

    const msgText = String(message == null ? "" : message);
    const toastType = type ? String(type) : "";
    const duration = typeof durationMs === "number" && durationMs > 0 ? durationMs : 3500;

    // Bersihkan toast lama agar tidak pernah menumpuk (maksimal 1 toast aktif)
    const existing = container.querySelectorAll(".toast");
    for (let i = 0; i < existing.length; i++) {
      const oldEl = existing[i];
      if (oldEl._toastTimer) {
        clearTimeout(oldEl._toastTimer);
        oldEl._toastTimer = null;
      }
      if (oldEl.parentNode) oldEl.parentNode.removeChild(oldEl);
    }

    const el = document.createElement("div");
    el.className = "toast" + (toastType ? " " + escapeHtml(toastType) : "");
    el.setAttribute("role", toastType === "error" ? "alert" : "status");

    const textSpan = document.createElement("span");
    textSpan.textContent = msgText;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close";
    closeBtn.setAttribute("aria-label", "Tutup notifikasi");
    closeBtn.textContent = "\u00d7";

    const dismiss = function () {
      if (el._toastTimer) {
        clearTimeout(el._toastTimer);
        el._toastTimer = null;
      }
      if (el.parentNode) el.parentNode.removeChild(el);
    };

    closeBtn.addEventListener("click", dismiss);

    el.appendChild(textSpan);
    el.appendChild(closeBtn);
    container.appendChild(el);

    el._toastTimer = setTimeout(dismiss, duration);
  }

  function confirmModal(opts) {
    const options = opts || {};
    const root = document.getElementById("modal-root");
    if (!root) return Promise.resolve(false);

    return new Promise(function (resolve) {
      const btnCls = options.danger ? "btn btn-danger" : "btn btn-primary";
      root.hidden = false;
      root.innerHTML =
        '<div class="modal-card" role="dialog" aria-modal="true">' +
          '<h3 class="modal-title">' + escapeHtml(options.title || "Konfirmasi") + "</h3>" +
          '<div class="text-muted">' + (options.htmlMessage || escapeHtml(options.message || "")) + "</div>" +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-outline" data-act="cancel">' + escapeHtml(options.cancelText || "Batal") + "</button>" +
            '<button type="button" class="' + btnCls + '" data-act="ok">' + escapeHtml(options.confirmText || "Lanjutkan") + "</button>" +
          "</div>" +
        "</div>";

      const cleanup = function (answer) {
        root.hidden = true;
        root.innerHTML = "";
        resolve(answer);
      };

      root.querySelector('[data-act="cancel"]').addEventListener("click", function () { cleanup(false); });
      root.querySelector('[data-act="ok"]').addEventListener("click", function () { cleanup(true); });
      root.onclick = function (e) {
        if (e.target === root) cleanup(false);
      };
    });
  }

  function infoModal(opts) {
    const options = opts || {};
    const root = document.getElementById("modal-root");
    if (!root) return;
    root.hidden = false;
    root.innerHTML =
      '<div class="modal-card" role="dialog" aria-modal="true">' +
        '<h3 class="modal-title">' + escapeHtml(options.title || "Informasi") + "</h3>" +
        "<div>" + (options.htmlContent || escapeHtml(options.message || "")) + "</div>" +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-primary" data-act="close">' + escapeHtml(options.closeText || "Tutup") + "</button>" +
        "</div>" +
      "</div>";
    const close = function () {
      root.hidden = true;
      root.innerHTML = "";
    };
    root.querySelector('[data-act="close"]').addEventListener("click", close);
    root.onclick = function (e) {
      if (e.target === root) close();
    };
  }

  function renderLoading(text) {
    return (
      '<div class="card" style="text-align:center;padding:30px 16px;">' +
        '<div class="spinner" style="margin:0 auto 10px;"></div>' +
        '<div class="text-muted">' + escapeHtml(text || "Memuat data...") + "</div>" +
      "</div>"
    );
  }

  function renderEmpty(title, desc, actionHtml) {
    return (
      '<div class="empty-state">' +
        '<div style="display:inline-flex;width:44px;height:44px;border-radius:12px;align-items:center;justify-content:center;background:#ecfdf5;color:#059669;">' +
          icon("package") +
        "</div>" +
        '<div class="empty-state-title">' + escapeHtml(title || "Belum ada data") + "</div>" +
        '<div class="text-muted">' + escapeHtml(desc || "") + "</div>" +
        (actionHtml ? '<div class="mt-3">' + actionHtml + "</div>" : "") +
      "</div>"
    );
  }

  function renderErrorCard(title, desc) {
    return (
      '<div class="alert-banner danger">' +
        "<div><strong>" + escapeHtml(title || "Terjadi kesalahan") + "</strong><br>" + escapeHtml(desc || "") + "</div>" +
      "</div>"
    );
  }

  window.GudangUI = {
    escapeHtml: escapeHtml,
    icon: icon,
    formatNumber: formatNumber,
    formatWitaDateTime: formatWitaDateTime,
    formatWitaDate: formatWitaDate,
    shortenHex: shortenHex,
    debounce: debounce,
    copyText: copyText,
    renderStatusBadge: renderStatusBadge,
    toast: toast,
    confirmModal: confirmModal,
    infoModal: infoModal,
    renderLoading: renderLoading,
    renderEmpty: renderEmpty,
    renderErrorCard: renderErrorCard
  };
})();