/* View Pengajuan Barang Keluar, Kirim Draft Telegram & OTP WA PDF QR Penerima */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;
  const CFG = window.GUDANG_CONFIG || {};

  function parseNum(val) {
    if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
    const cleaned = String(val === null || val === undefined ? "" : val)
      .trim()
      .replace(",", ".");
    if (cleaned === "") return NaN;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : NaN;
  }

  function unwrapRpcRow(data) {
    if (!data) return null;
    if (Array.isArray(data)) return data.length > 0 ? data[0] : null;
    return data;
  }

  function normalizeItem(row) {
    return {
      id: row.id,
      sku: String(row.sku || "-"),
      barcode_sku: String(row.barcode_sku || ""),
      nama_barang: String(row.nama_barang || "Barang"),
      satuan: String(row.satuan || "pcs"),
      stok_saat_ini: Number(row.stok_saat_ini || 0),
      stok_minimum: Number(row.stok_minimum || 0)
    };
  }

  function toMs(iso) {
    if (!iso) return 0;
    const t = new Date(iso).getTime();
    return Number.isFinite(t) ? t : 0;
  }

  function formatCountdown(sec) {
    const s = Math.max(0, Math.floor(sec));
    if (s >= 3600) {
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const r = s % 60;
      return h + "j " + (m < 10 ? "0" : "") + m + "m " + (r < 10 ? "0" : "") + r + "d";
    }
    if (s >= 60) {
      const m = Math.floor(s / 60);
      const r = s % 60;
      return m + ":" + (r < 10 ? "0" : "") + r;
    }
    return s + " dtk";
  }

  function extractEdgePayload(res) {
    return res && res.data && typeof res.data === "object" ? res.data : {};
  }

  function extractEdgeError(res, fallback) {
    const d = extractEdgePayload(res);
    return d.error || (res && res.error) || d.message || fallback;
  }

  function downloadBase64Pdf(base64, filename) {
    const clean = String(base64 || "").replace(/\s+/g, "");
    if (!clean) throw new Error("Data PDF kosong dari server.");
    const binStr = atob(clean);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i) & 0xff;
    }
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename || "QR_SERAH.pdf";
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { document.body.removeChild(a); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 10000);
  }

  function renderPengajuanView(container, ctx) {
    const profile = ctx.profile;
    const isMgr = Auth.isManager();
    const defaultCabang = profile.cabang || CFG.DEFAULT_CABANG || "blimi";
    const initialTab = ctx.params && ctx.params.tab === "daftar" ? "daftar" : "buat";

    const state = {
      activeTab: initialTab,
      catalog: [],
      catalogLoaded: false,
      catalogError: null,
      searchQuery: "",
      tujuanCabang: defaultCabang,
      catatan: "",
      autoDraftTelegram: true,
      draftFormat: "pdf",
      cart: [],
      submitting: false,
      lastResult: null,
      listRows: [],
      listLoading: false,
      listError: null,
      statusFilter: "SEMUA",
      batchMap: {},
      skipMap: {},
      showSkipped: false,
      autoBusy: {},
      autoNotice: null,
      listReqSeq: 0,
      otpMap: {},
      otpLoading: false,
      otpDrafts: {},
      otpBusy: {},
      otpErrors: {}
    };

    let otpTickTimer = null;

    function stopOtpTicker() {
      if (otpTickTimer) {
        clearInterval(otpTickTimer);
        otpTickTimer = null;
      }
    }

    function onHashChangeOtp() {
      if (!document.getElementById("pj-root")) {
        stopOtpTicker();
        window.removeEventListener("hashchange", onHashChangeOtp);
      }
    }
    window.addEventListener("hashchange", onHashChangeOtp);

    function findListRowById(trxId) {
      for (let i = 0; i < state.listRows.length; i++) {
        if (state.listRows[i].id === trxId) return state.listRows[i];
      }
      return null;
    }

    function findCatalogById(id) {
      for (let i = 0; i < state.catalog.length; i++) {
        if (state.catalog[i].id === id) return state.catalog[i];
      }
      return null;
    }

    function updateOtpCountdownsOnly() {
      const root = document.getElementById("pj-root");
      if (!root || state.activeTab !== "daftar") {
        stopOtpTicker();
        return;
      }
      const now = Date.now();
      let needPanelRefreshIds = [];

      root.querySelectorAll("[data-pj-cd-otp]").forEach(function (el) {
        const expMs = Number(el.getAttribute("data-pj-cd-otp") || 0);
        const rem = Math.max(0, Math.ceil((expMs - now) / 1000));
        el.textContent = rem > 0 ? formatCountdown(rem) : "Kedaluwarsa";
        if (rem === 0 && el.getAttribute("data-pj-expired") !== "1") {
          el.setAttribute("data-pj-expired", "1");
          const tid = el.getAttribute("data-pj-trx");
          if (tid) needPanelRefreshIds.push(tid);
        }
      });

      root.querySelectorAll("[data-pj-cd-qr]").forEach(function (el) {
        const expMs = Number(el.getAttribute("data-pj-cd-qr") || 0);
        const rem = Math.max(0, Math.ceil((expMs - now) / 1000));
        el.textContent = rem > 0 ? formatCountdown(rem) : "Kedaluwarsa";
        if (rem === 0 && el.getAttribute("data-pj-expired") !== "1") {
          el.setAttribute("data-pj-expired", "1");
          const tid = el.getAttribute("data-pj-trx");
          if (tid) needPanelRefreshIds.push(tid);
        }
      });

      root.querySelectorAll("[data-pj-cd-cool]").forEach(function (btn) {
        const coolMs = Number(btn.getAttribute("data-pj-cd-cool") || 0);
        const tid = btn.getAttribute("data-pj-send-otp");
        const rem = Math.max(0, Math.ceil((coolMs - now) / 1000));
        const baseLbl = btn.getAttribute("data-pj-label") || "Kirim Ulang OTP WA";
        if (rem > 0) {
          btn.disabled = true;
          btn.textContent = baseLbl + " (" + rem + " dtk)";
        } else if (btn.getAttribute("data-pj-cool-done") !== "1") {
          btn.setAttribute("data-pj-cool-done", "1");
          btn.textContent = baseLbl;
          if (!tid || !state.otpBusy[tid]) btn.disabled = false;
        }
      });

      if (needPanelRefreshIds.length > 0) {
        const uniq = {};
        needPanelRefreshIds.forEach(function (id) {
          if (!uniq[id]) {
            uniq[id] = true;
            refreshSingleOtpPanel(id, true);
          }
        });
      }
    }

    function ensureOtpTicker() {
      stopOtpTicker();
      if (state.activeTab !== "daftar" || !document.getElementById("pj-root")) return;
      const hasWaiting = state.listRows.some(function (r) { return r.status === "MENUNGGU_TERIMA"; });
      if (!hasWaiting) return;
      otpTickTimer = setInterval(updateOtpCountdownsOnly, 1000);
    }

    function addItemToCart(item) {
      if (!item) return;
      for (let i = 0; i < state.cart.length; i++) {
        if (state.cart[i].barang_id === item.id) {
          const cur = parseNum(state.cart[i].qty_diminta);
          state.cart[i].qty_diminta = String((Number.isFinite(cur) ? cur : 0) + 1);
          UI.toast("Qty " + item.nama_barang + " ditambah +1.", "success", 2000);
          renderCartOnly();
          return;
        }
      }
      state.cart.push({
        barang_id: item.id,
        sku: item.sku,
        nama_barang: item.nama_barang,
        satuan: item.satuan,
        stok_saat_ini: item.stok_saat_ini,
        qty_diminta: "1"
      });
      UI.toast(item.nama_barang + " masuk ke daftar pengajuan.", "success", 2000);
      renderCartOnly();
    }

    function loadCatalog(forceToast) {
      if (!Supa.isConfigured()) {
        state.catalogError = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        renderTabBody();
        return;
      }
      Supa.getClient()
        .from("master_barang")
        .select("id, sku, barcode_sku, nama_barang, satuan, stok_minimum, stok_saat_ini")
        .order("nama_barang", { ascending: true })
        .limit(500)
        .then(function (res) {
          if (res.error) {
            state.catalogError = res.error.message;
          } else {
            state.catalog = (res.data || []).map(normalizeItem);
            state.catalogError = null;
            for (let i = 0; i < state.cart.length; i++) {
              const latest = findCatalogById(state.cart[i].barang_id);
              if (latest) state.cart[i].stok_saat_ini = latest.stok_saat_ini;
            }
            if (forceToast) UI.toast("Stok barang diperbarui.", "success", 2000);
          }
          state.catalogLoaded = true;
          if (document.getElementById("pj-root") && state.activeTab === "buat") {
            renderSearchResultsOnly();
            renderCartOnly();
          }
        });
    }

    function loadOtpStatuses(targetIds, skipIfFocused) {
      if (!Supa.isConfigured()) return Promise.resolve();
      const ids = (targetIds || state.listRows.filter(function (r) {
        return r.status === "MENUNGGU_TERIMA";
      }).map(function (r) {
        return r.id;
      })).slice(0, 100);

      if (ids.length === 0) {
        state.otpLoading = false;
        stopOtpTicker();
        return Promise.resolve();
      }

      if (!targetIds) state.otpLoading = true;
      return Supa.getClient()
        .rpc("rpc_status_qr_penerima", { p_transaksi_ids: ids })
        .then(function (res) {
          state.otpLoading = false;
          if (!res.error && Array.isArray(res.data)) {
            const seen = {};
            res.data.forEach(function (row) {
              state.otpMap[row.transaksi_id] = row;
              seen[row.transaksi_id] = true;
            });
            ids.forEach(function (id) {
              if (!seen[id] && state.otpMap[id]) {
                delete state.otpMap[id];
              }
            });
          }
          if (document.getElementById("pj-root") && state.activeTab === "daftar") {
            ids.forEach(function (id) {
              refreshSingleOtpPanel(id, Boolean(skipIfFocused));
            });
            ensureOtpTicker();
          }
        })
        .catch(function () {
          state.otpLoading = false;
          if (document.getElementById("pj-root") && state.activeTab === "daftar") {
            ids.forEach(function (id) {
              refreshSingleOtpPanel(id, Boolean(skipIfFocused));
            });
            ensureOtpTicker();
          }
        });
    }

    function isClaimRole() {
      return profile.role === "staf" || profile.role === "kepala_gudang";
    }

    function getActivePlt() {
      return (Auth && typeof Auth.getPltInfo === "function") ? Auth.getPltInfo() : null;
    }

    function canOperateRow(r) {
      if (isMgr) return true;
      const p = getActivePlt();
      if (!p || !r) return false;
      if (!p.cabang) return true;
      return String(p.cabang).trim().toLowerCase() === String(r.cabang_asal || "").trim().toLowerCase();
    }

    function isUnclaimedAutoRow(r) {
      return Boolean(
        r &&
        r.sumber_transaksi === "PENGAJUAN" &&
        r.status === "DIAJUKAN" &&
        !r.diajukan_oleh &&
        Object.prototype.hasOwnProperty.call(state.batchMap, r.id)
      );
    }

    function isClaimedAutoMine(r) {
      return Boolean(
        r &&
        r.sumber_transaksi === "PENGAJUAN" &&
        r.status === "DIAJUKAN" &&
        r.diajukan_oleh &&
        r.diajukan_oleh === profile.user_id &&
        Object.prototype.hasOwnProperty.call(state.batchMap, r.id)
      );
    }

    function notifyAuto(msg, kind) {
      state.autoNotice = { kind: kind || "info", text: msg };
      if (UI && typeof UI.showToast === "function") {
        UI.showToast(msg, kind || "info");
      }
    }

    function klaimAutoKasir(trxRow) {
      if (!trxRow || state.autoBusy[trxRow.id]) return;
      const ok = window.confirm(
        "Ajukan antrean " + trxRow.nomor_bukti + " atas nama Anda?\n" +
        "Selama diajukan atas nama Anda, Staf/Kepala Gudang lain tidak dapat mengajukan antrean ini sampai Anda memilih Tidak Mengajukan.\n" +
        "Barang akan disiapkan pihak lain (Owner/Kepala Gudang/PLT aktif) dan OTP WA serah-terima dikirim ke nomor WA Anda."
      );
      if (!ok) return;

      state.autoBusy[trxRow.id] = "klaim";
      state.autoNotice = null;
      if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();

      Supa.getClient()
        .rpc("rpc_klaim_pengajuan_autokasir", { p_transaksi_id: trxRow.id })
        .then(function (res) {
          delete state.autoBusy[trxRow.id];
          if (res.error) {
            notifyAuto("Gagal mengajukan " + trxRow.nomor_bukti + ": " + res.error.message, "error");
            loadList();
            return;
          }
          delete state.skipMap[trxRow.id];
          notifyAuto("Antrean " + trxRow.nomor_bukti + " berhasil diajukan atas nama Anda.", "success");
          loadList();
        });
    }

    function toggleLewatiAutoKasir(trxRow, batalLewati) {
      if (!trxRow || state.autoBusy[trxRow.id]) return;
      const isReleaseClaim = !batalLewati && isClaimedAutoMine(trxRow);
      if (isReleaseClaim) {
        const ok = window.confirm(
          "Pilih Tidak Mengajukan untuk antrean " + trxRow.nomor_bukti + "?\n" +
          "Pengajuan Anda akan dilepas dan antrean kembali terbuka bagi Staf/Kepala Gudang lain. Anda tetap dapat mengajukannya kembali selama belum diajukan user lain."
        );
        if (!ok) return;
      }

      state.autoBusy[trxRow.id] = "skip";
      state.autoNotice = null;
      if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();

      Supa.getClient()
        .rpc("rpc_lewati_pengajuan_autokasir", {
          p_transaksi_id: trxRow.id,
          p_batal_lewati: Boolean(batalLewati)
        })
        .then(function (res) {
          delete state.autoBusy[trxRow.id];
          if (res.error) {
            notifyAuto("Gagal memperbarui pilihan: " + res.error.message, "error");
            loadList();
            return;
          }
          const payload = res.data || {};
          if (batalLewati) {
            delete state.skipMap[trxRow.id];
            notifyAuto("Antrean " + trxRow.nomor_bukti + " ditampilkan kembali.", "info");
            if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();
            return;
          }
          state.skipMap[trxRow.id] = true;
          if (payload.dilepas_klaim === true || isReleaseClaim) {
            notifyAuto("Pengajuan " + trxRow.nomor_bukti + " dilepas & ditandai Tidak Mengajukan. Antrean kembali terbuka untuk Staf/Kepala Gudang lain (Anda tetap dapat mengajukannya kembali selama belum diambil).", "info");
            loadList();
            return;
          }
          notifyAuto("Antrean " + trxRow.nomor_bukti + " dilewati. Tetap terbuka untuk Staf/Kepala Gudang lain, dan Anda tetap dapat mengajukannya kembali.", "info");
          if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();
        });
    }

    function loadList() {
      stopOtpTicker();
      if (!Supa.isConfigured()) {
        state.listError = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();
        return;
      }
      state.listReqSeq = (state.listReqSeq || 0) + 1;
      const mySeq = state.listReqSeq;
      state.listLoading = true;
      state.listError = null;
      if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();

      let q = Supa.getClient()
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, sumber_transaksi, cabang_asal, tujuan_cabang, status, catatan, diajukan_oleh, diajukan_at, created_at")
        .eq("jenis", "KELUAR")
        .order("created_at", { ascending: false })
        .limit(50);

      if (!isMgr && !getActivePlt()) {
        q = q.or("diajukan_oleh.eq." + profile.user_id + ",and(sumber_transaksi.eq.PENGAJUAN,status.eq.DIAJUKAN,diajukan_oleh.is.null)");
      }
      if (state.statusFilter !== "SEMUA") {
        q = q.eq("status", state.statusFilter);
      }

      function finishList(rows, batchMap, skipMap) {
        if (mySeq !== state.listReqSeq) return;
        state.listLoading = false;
        state.listRows = rows;
        state.batchMap = batchMap;
        state.skipMap = skipMap;
        const waitingIds = state.listRows.filter(function (r) {
          return r.status === "MENUNGGU_TERIMA";
        }).map(function (r) { return r.id; });
        state.otpLoading = waitingIds.length > 0;
        if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();
        if (waitingIds.length > 0) loadOtpStatuses(waitingIds, false);
      }

      q.then(function (res) {
        if (mySeq !== state.listReqSeq) return;
        if (res.error) {
          state.listLoading = false;
          state.listError = res.error.message;
          state.listRows = [];
          state.batchMap = {};
          state.skipMap = {};
          if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();
          return;
        }
        const rows = res.data || [];
        const nullIds = rows.filter(function (r) {
          return r.sumber_transaksi === "PENGAJUAN" && r.status === "DIAJUKAN" && !r.diajukan_oleh;
        }).map(function (r) { return r.id; });
        const autoCheckIds = rows.filter(function (r) {
          return r.sumber_transaksi === "PENGAJUAN" && r.status === "DIAJUKAN" && (!r.diajukan_oleh || r.diajukan_oleh === profile.user_id);
        }).map(function (r) { return r.id; });

        if (autoCheckIds.length === 0) {
          finishList(rows, {}, {});
          return;
        }

        const pBatch = Supa.getClient()
          .from("kasir_gudang_batch")
          .select("transaksi_stok_id, jumlah_trx_kasir")
          .in("transaksi_stok_id", autoCheckIds);

        const pSkip = (isClaimRole() && nullIds.length > 0)
          ? Supa.getClient()
              .from("kasir_gudang_batch_skip")
              .select("transaksi_stok_id")
              .eq("user_id", profile.user_id)
              .in("transaksi_stok_id", nullIds)
          : Promise.resolve({ data: [], error: null });

        Promise.all([pBatch, pSkip]).then(function (pair) {
          if (mySeq !== state.listReqSeq) return;
          const bRes = pair[0];
          const sRes = pair[1];
          const batchMap = {};
          const skipMap = {};
          if (!bRes.error && Array.isArray(bRes.data)) {
            bRes.data.forEach(function (b) {
              batchMap[b.transaksi_stok_id] = Number(b.jumlah_trx_kasir || 0);
            });
          } else if (bRes.error) {
            state.autoNotice = { kind: "error", text: "Gagal membaca status antrean kasir: " + bRes.error.message };
          }
          if (!sRes.error && Array.isArray(sRes.data)) {
            sRes.data.forEach(function (s) {
              skipMap[s.transaksi_stok_id] = true;
            });
          } else if (sRes.error) {
            state.autoNotice = { kind: "error", text: "Gagal membaca daftar antrean dilewati: " + sRes.error.message };
          }
          finishList(rows, batchMap, skipMap);
        });
      });
    }

    function callOtpEdge(trxId, payload) {
      return Supa.callEdgeFunction("otp-serah-terima", {
        body: Object.assign({ transaksi_id: trxId }, payload)
      }).catch(function (err) {
        return {
          ok: false,
          error: (err && err.message) || "Koneksi ke server OTP terputus.",
          data: null
        };
      });
    }

    function triggerSendOtp(trxId, skipConfirm) {
      if (state.otpBusy[trxId]) return;
      const curOtp = state.otpMap[trxId];
      const qrActive = curOtp && curOtp.otp_state === "SIAP_UNDUH" && toMs(curOtp.qr_expires_at) > Date.now();

      const execute = function () {
        state.otpBusy[trxId] = "send";
        state.otpErrors[trxId] = "";
        refreshSingleOtpPanel(trxId, false);

        callOtpEdge(trxId, { action: "send_otp" }).then(function (res) {
          const d = extractEdgePayload(res);
          state.otpBusy[trxId] = null;

          if (!res.ok || d.ok === false) {
            const errMsg = extractEdgeError(res, "Gagal mengirim kode OTP WA.");
            state.otpErrors[trxId] = errMsg;
            if (d.error_code === "OTP_COOLDOWN") {
              const prev = state.otpMap[trxId] || { transaksi_id: trxId, otp_state: "BELUM_OTP" };
              const coolUntil = d.cooldown_until || (
                typeof d.retry_after_sec === "number"
                  ? new Date(Date.now() + d.retry_after_sec * 1000).toISOString()
                  : prev.cooldown_until
              );
              state.otpMap[trxId] = Object.assign({}, prev, { cooldown_until: coolUntil });
            }
            UI.toast(errMsg, "error", 5500);
            refreshSingleOtpPanel(trxId, false);
            loadOtpStatuses([trxId], true);
            return;
          }

          state.otpDrafts[trxId] = "";
          state.otpErrors[trxId] = "";
          state.otpMap[trxId] = Object.assign({}, state.otpMap[trxId] || {}, {
            transaksi_id: trxId,
            is_penerima_berhak: true,
            otp_state: "MENUNGGU_OTP",
            no_wa_masked: d.no_wa_masked || "",
            otp_sent_at: d.sent_at || new Date().toISOString(),
            otp_expires_at: d.otp_expires_at || null,
            cooldown_until: d.cooldown_until || null,
            attempt_count: 0,
            max_attempts: d.max_attempts || 5,
            verified_at: null,
            qr_expires_at: null
          });
          UI.toast(
            "OTP WA terkirim ke " + (d.no_wa_masked || "nomor Anda") + " (berlaku 3 menit).",
            "success",
            4500
          );
          refreshSingleOtpPanel(trxId, false);
          ensureOtpTicker();
          const inp = document.querySelector('[data-pj-otp-input="' + trxId + '"]');
          if (inp) inp.focus();
          loadOtpStatuses([trxId], true);
        });
      };

      if (qrActive && !skipConfirm) {
        UI.confirmModal({
          title: "Kirim OTP Baru & Ganti PDF QR?",
          htmlMessage:
            "<p>PDF QR sebelumnya masih aktif. Jika Anda meminta OTP baru, <strong>PDF QR lama langsung hangus</strong> dan tidak bisa di-scan lagi.</p>",
          confirmText: "Ya, Kirim OTP Baru"
        }).then(function (yes) {
          if (yes) execute();
        });
        return;
      }
      execute();
    }

    function triggerVerifyOtp(trxId) {
      if (state.otpBusy[trxId]) return;
      const code = String(state.otpDrafts[trxId] || "").replace(/\D+/g, "");
      if (!/^[0-9]{6}$/.test(code)) {
        state.otpErrors[trxId] = "Masukkan tepat 6 angka kode OTP dari WhatsApp.";
        UI.toast(state.otpErrors[trxId], "warning", 3500);
        refreshSingleOtpPanel(trxId, false);
        const inp = document.querySelector('[data-pj-otp-input="' + trxId + '"]');
        if (inp) inp.focus();
        return;
      }

      state.otpBusy[trxId] = "verify";
      state.otpErrors[trxId] = "";
      refreshSingleOtpPanel(trxId, false);

      callOtpEdge(trxId, { action: "verify_otp", otp_code: code }).then(function (res) {
        const d = extractEdgePayload(res);
        state.otpBusy[trxId] = null;

        if (!res.ok || d.ok === false || !d.pdf_base64) {
          const errMsg = extractEdgeError(res, "Verifikasi OTP gagal.");
          state.otpErrors[trxId] = errMsg;
          if (d.error_code === "OTP_INVALID" && typeof d.remaining_attempts === "number" && state.otpMap[trxId]) {
            const maxA = state.otpMap[trxId].max_attempts || 5;
            state.otpMap[trxId] = Object.assign({}, state.otpMap[trxId], {
              attempt_count: Math.max(0, maxA - d.remaining_attempts)
            });
          }
          UI.toast(errMsg, "error", 5500);
          refreshSingleOtpPanel(trxId, false);
          loadOtpStatuses([trxId], true);
          return;
        }

        let dlOk = true;
        try {
          downloadBase64Pdf(d.pdf_base64, d.filename || "QR_SERAH.pdf");
        } catch (dlErr) {
          dlOk = false;
          state.otpErrors[trxId] = "OTP valid, tetapi unduhan otomatis gagal (" + dlErr.message + "). Tekan Unduh Ulang PDF QR.";
        }

        state.otpDrafts[trxId] = "";
        if (dlOk) state.otpErrors[trxId] = "";
        state.otpMap[trxId] = Object.assign({}, state.otpMap[trxId] || {}, {
          transaksi_id: trxId,
          is_penerima_berhak: true,
          otp_state: "SIAP_UNDUH",
          no_wa_masked: d.no_wa_masked || (state.otpMap[trxId] && state.otpMap[trxId].no_wa_masked) || "",
          verified_at: d.verified_at || new Date().toISOString(),
          qr_expires_at: d.qr_expires_at || null,
          download_count: d.download_count || 1
        });
        UI.toast(
          dlOk
            ? "OTP valid! PDF QR (" + (d.filename || "QR_SERAH.pdf") + ") otomatis diunduh."
            : "OTP valid! Tekan Unduh Ulang PDF QR untuk menyimpan file.",
          dlOk ? "success" : "warning",
          5500
        );
        refreshSingleOtpPanel(trxId, false);
        ensureOtpTicker();
        loadOtpStatuses([trxId], true);
      });
    }

    function triggerDownloadPdf(trxId) {
      if (state.otpBusy[trxId]) return;
      state.otpBusy[trxId] = "download";
      state.otpErrors[trxId] = "";
      refreshSingleOtpPanel(trxId, false);

      callOtpEdge(trxId, { action: "download_pdf" }).then(function (res) {
        const d = extractEdgePayload(res);
        state.otpBusy[trxId] = null;

        if (!res.ok || d.ok === false || !d.pdf_base64) {
          const errMsg = extractEdgeError(res, "Gagal mengunduh ulang PDF QR.");
          state.otpErrors[trxId] = errMsg;
          UI.toast(errMsg, "error", 5500);
          refreshSingleOtpPanel(trxId, false);
          loadOtpStatuses([trxId], true);
          return;
        }

        try {
          downloadBase64Pdf(d.pdf_base64, d.filename || "QR_SERAH.pdf");
          state.otpErrors[trxId] = "";
          if (state.otpMap[trxId]) {
            state.otpMap[trxId] = Object.assign({}, state.otpMap[trxId], {
              download_count: d.download_count || ((state.otpMap[trxId].download_count || 0) + 1)
            });
          }
          UI.toast("PDF QR berhasil diunduh ulang.", "success", 3600);
        } catch (dlErr) {
          state.otpErrors[trxId] = "Gagal menyimpan PDF di browser: " + dlErr.message;
          UI.toast(state.otpErrors[trxId], "error", 5000);
        }
        refreshSingleOtpPanel(trxId, false);
        loadOtpStatuses([trxId], true);
      });
    }

    function buildOtpPanelHtml(r) {
      if (!r || r.status !== "MENUNGGU_TERIMA") return "";
      const isRecipient = Boolean(r.diajukan_oleh && r.diajukan_oleh === profile.user_id);
      const otp = state.otpMap[r.id] || null;
      const now = Date.now();
      const busy = state.otpBusy[r.id] || null;
      const errMsg = state.otpErrors[r.id] || "";

      if (!isRecipient) {
        if (state.otpLoading && !otp) {
          return '<div class="text-sm" style="margin-top:8px;padding:8px 10px;border-radius:var(--radius-sm);background:#f8fafc;border:1px solid var(--border-soft,#e2e8f0);color:var(--slate-600);">Memeriksa status OTP/QR penerima...</div>';
        }
        const stView = (otp && otp.otp_state) || "BELUM_OTP";
        const qrExpMsV = toMs(otp && otp.qr_expires_at);
        const otpExpMsV = toMs(otp && otp.otp_expires_at);
        if (stView === "SIAP_UNDUH" && qrExpMsV > now) {
          return (
            '<div class="text-sm" style="margin-top:8px;padding:8px 10px;border-radius:var(--radius-sm);background:var(--emerald-50,#ecfdf5);border:1px solid var(--emerald-500,#10b981);color:var(--emerald-900,#064e3b);">' +
              '<strong>PDF QR Penerima Aktif</strong> &middot; Berlaku s/d ' + UI.escapeHtml(UI.formatWitaDateTime(otp.qr_expires_at)) +
              ' (<span data-pj-cd-qr="' + qrExpMsV + '" data-pj-trx="' + UI.escapeHtml(r.id) + '">' + formatCountdown((qrExpMsV - now) / 1000) + '</span>)' +
              (otp.download_count ? ' &middot; Unduh ' + UI.escapeHtml(String(otp.download_count)) + 'x' : '') +
            '</div>'
          );
        }
        if (stView === "MENUNGGU_OTP" && otpExpMsV > now) {
          return (
            '<div class="text-sm" style="margin-top:8px;padding:8px 10px;border-radius:var(--radius-sm);background:var(--amber-bg,#fffbeb);border:1px solid var(--amber-border,#f59e0b);color:#92400e;">' +
              '<strong>Menunggu Penerima Input OTP WA</strong> (<span data-pj-cd-otp="' + otpExpMsV + '" data-pj-trx="' + UI.escapeHtml(r.id) + '">' + formatCountdown((otpExpMsV - now) / 1000) + '</span>)' +
            '</div>'
          );
        }
        if (stView === "OTP_KEDALUWARSA" || (stView === "SIAP_UNDUH" && qrExpMsV <= now) || (stView === "MENUNGGU_OTP" && otpExpMsV <= now)) {
          return (
            '<div class="text-sm" style="margin-top:8px;padding:8px 10px;border-radius:var(--radius-sm);background:var(--rose-bg,#fff1f2);border:1px solid var(--rose-border,#fecdd3);color:var(--rose-text,#9f1239);">' +
              'OTP/QR penerima sudah kedaluwarsa. Minta penerima mengirim ulang OTP WA.' +
            '</div>'
          );
        }
        return (
          '<div class="text-sm" style="margin-top:8px;padding:8px 10px;border-radius:var(--radius-sm);background:#f8fafc;border:1px solid var(--border-soft,#e2e8f0);color:var(--slate-600);">' +
            'Menunggu penerima meminta OTP WA &amp; mengunduh PDF QR.' +
          '</div>'
        );
      }

      // Panel interaktif khusus penerima / pengaju transaksi
      if (state.otpLoading && !otp) {
        return '<div class="text-sm" style="margin-top:10px;padding:10px;border-radius:var(--radius-sm);background:#f8fafc;border:1px solid var(--border-soft,#e2e8f0);color:var(--slate-600);">Memuat status OTP WA &amp; PDF QR...</div>';
      }

      const rawState = (otp && otp.otp_state) || "BELUM_OTP";
      const coolMs = toMs(otp && otp.cooldown_until);
      const coolRem = Math.max(0, Math.ceil((coolMs - now) / 1000));
      const otpExpMs = toMs(otp && otp.otp_expires_at);
      const otpRem = Math.max(0, Math.ceil((otpExpMs - now) / 1000));
      const qrExpMs = toMs(otp && otp.qr_expires_at);
      const qrRem = Math.max(0, Math.ceil((qrExpMs - now) / 1000));

      const isQrActive = rawState === "SIAP_UNDUH" && qrExpMs > 0 && qrRem > 0;
      const isWaitingOtp = rawState === "MENUNGGU_OTP" && otpExpMs > 0 && otpRem > 0;
      const isExpired = rawState === "OTP_KEDALUWARSA" ||
        (rawState === "MENUNGGU_OTP" && otpExpMs > 0 && otpRem === 0) ||
        (rawState === "SIAP_UNDUH" && qrExpMs > 0 && qrRem === 0);

      const errHtml = errMsg
        ? '<div class="text-sm mt-2" style="color:var(--rose-text,#9f1239);font-weight:600;">' + UI.escapeHtml(errMsg) + '</div>'
        : '';

      if (isQrActive) {
        const resendLabel = "Kirim OTP Baru (Ganti QR)";
        return (
          '<div style="margin-top:10px;padding:11px;border-radius:var(--radius-sm);background:var(--emerald-50,#ecfdf5);border:1px solid var(--emerald-500,#10b981);">' +
            '<div class="flex items-center justify-between flex-wrap gap-2">' +
              '<strong style="font-size:12.5px;color:var(--emerald-900,#064e3b);">OTP WA Terverifikasi &mdash; PDF QR Siap</strong>' +
              '<span class="badge badge-emerald" data-pj-cd-qr="' + qrExpMs + '" data-pj-trx="' + UI.escapeHtml(r.id) + '">' + formatCountdown(qrRem) + '</span>' +
            '</div>' +
            '<div class="text-sm mt-1" style="color:var(--emerald-800,#065f46);">' +
              'WA: <strong>' + UI.escapeHtml(otp.no_wa_masked || "-") + '</strong> &middot; ' +
              'Berlaku s/d ' + UI.escapeHtml(UI.formatWitaDateTime(otp.qr_expires_at)) + ' &middot; ' +
              'Diunduh ' + UI.escapeHtml(String(otp.download_count || 1)) + 'x' +
            '</div>' +
            '<div class="text-sm mt-1" style="color:var(--slate-700);">' +
              (isMgr
                ? 'Karena Anda pengaju transaksi ini, minta Kepala Gudang/Owner lain atau PLT aktif memindai QR Anda.'
                : 'Tunjukkan PDF QR (atau kode cadangan 6 digit di PDF) ke Kepala Gudang / PLT aktif saat pengambilan. QR hangus sekali pakai.') +
            '</div>' +
            '<div class="flex flex-wrap gap-2 mt-2">' +
              '<button type="button" class="btn btn-primary btn-sm" data-pj-dl-pdf="' + UI.escapeHtml(r.id) + '"' + (busy ? ' disabled' : '') + '>' +
                (busy === "download" ? '<span class="spinner spinner-sm"></span><span>Mengunduh...</span>' : 'Unduh Ulang PDF QR') +
              '</button>' +
              '<button type="button" class="btn btn-outline btn-sm" data-pj-send-otp="' + UI.escapeHtml(r.id) + '" data-pj-label="' + resendLabel + '"' + (coolRem > 0 ? ' data-pj-cd-cool="' + coolMs + '"' : '') + ((busy || coolRem > 0) ? ' disabled' : '') + '>' +
                (busy === "send" ? 'Mengirim...' : (coolRem > 0 ? resendLabel + ' (' + coolRem + ' dtk)' : resendLabel)) +
              '</button>' +
            '</div>' +
            errHtml +
          '</div>'
        );
      }

      if (isWaitingOtp) {
        const draftVal = state.otpDrafts[r.id] || "";
        const resendLabel = "Kirim Ulang OTP WA";
        const attempts = Number(otp.attempt_count || 0);
        const maxAtt = Number(otp.max_attempts || 5);
        return (
          '<div style="margin-top:10px;padding:11px;border-radius:var(--radius-sm);background:var(--amber-bg,#fffbeb);border:1px solid var(--amber-border,#f59e0b);">' +
            '<div class="flex items-center justify-between flex-wrap gap-2">' +
              '<strong style="font-size:12.5px;color:#92400e;">Masukkan Kode OTP WhatsApp</strong>' +
              '<span class="badge badge-amber" data-pj-cd-otp="' + otpExpMs + '" data-pj-trx="' + UI.escapeHtml(r.id) + '">' + formatCountdown(otpRem) + '</span>' +
            '</div>' +
            '<div class="text-sm mt-1" style="color:var(--slate-700);">' +
              'Dikirim ke <strong>' + UI.escapeHtml(otp.no_wa_masked || "-") + '</strong> &middot; ' +
              'Berlaku s/d ' + UI.escapeHtml(UI.formatWitaDateTime(otp.otp_expires_at)) + ' &middot; ' +
              'Salah: ' + attempts + '/' + maxAtt +
            '</div>' +
            '<div class="flex flex-wrap gap-2 mt-2 items-center">' +
              '<input type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" class="form-control mono" data-pj-otp-input="' + UI.escapeHtml(r.id) + '" value="' + UI.escapeHtml(draftVal) + '" placeholder="6 digit OTP" style="width:140px;min-height:38px;text-align:center;font-weight:800;letter-spacing:2px;"' + (busy ? ' disabled' : '') + '>' +
              '<button type="button" class="btn btn-primary btn-sm" data-pj-verify-otp="' + UI.escapeHtml(r.id) + '"' + (busy ? ' disabled' : '') + '>' +
                (busy === "verify" ? '<span class="spinner spinner-sm"></span><span>Memverifikasi...</span>' : 'Verifikasi &amp; Unduh PDF QR') +
              '</button>' +
              '<button type="button" class="btn btn-outline btn-sm" data-pj-send-otp="' + UI.escapeHtml(r.id) + '" data-pj-label="' + resendLabel + '"' + (coolRem > 0 ? ' data-pj-cd-cool="' + coolMs + '"' : '') + ((busy || coolRem > 0) ? ' disabled' : '') + '>' +
                (busy === "send" ? 'Mengirim...' : (coolRem > 0 ? resendLabel + ' (' + coolRem + ' dtk)' : resendLabel)) +
              '</button>' +
            '</div>' +
            errHtml +
          '</div>'
        );
      }

      const btnLabel = isExpired ? "Kirim Ulang OTP WA" : "Kirim OTP WA";
      return (
        '<div style="margin-top:10px;padding:11px;border-radius:var(--radius-sm);background:' + (isExpired ? 'var(--rose-bg,#fff1f2)' : '#f8fafc') + ';border:1px solid ' + (isExpired ? 'var(--rose-border,#fecdd3)' : 'var(--border-soft,#e2e8f0)') + ';">' +
          '<div class="flex items-center justify-between flex-wrap gap-2">' +
            '<div class="text-sm" style="color:' + (isExpired ? 'var(--rose-text,#9f1239)' : 'var(--slate-700)') + ';">' +
              (isExpired
                ? '<strong>OTP/QR sebelumnya kedaluwarsa atau hangus.</strong> Minta kode OTP WA baru untuk mengunduh PDF QR.'
                : 'Barang sudah disiapkan. Verifikasi <strong>OTP WhatsApp</strong> (3 menit) untuk mengunduh PDF QR pengambilan.') +
            '</div>' +
            '<button type="button" class="btn btn-primary btn-sm" data-pj-send-otp="' + UI.escapeHtml(r.id) + '" data-pj-label="' + btnLabel + '"' + (coolRem > 0 ? ' data-pj-cd-cool="' + coolMs + '"' : '') + ((busy || coolRem > 0) ? ' disabled' : '') + '>' +
              (busy === "send" ? '<span class="spinner spinner-sm"></span><span>Mengirim OTP...</span>' : (coolRem > 0 ? btnLabel + ' (' + coolRem + ' dtk)' : btnLabel)) +
            '</button>' +
          '</div>' +
          errHtml +
        '</div>'
      );
    }

    function bindOtpPanelEvents(wrap, r) {
      if (!wrap || !r) return;
      const sendBtn = wrap.querySelector('[data-pj-send-otp="' + r.id + '"]');
      if (sendBtn) {
        sendBtn.addEventListener("click", function () { triggerSendOtp(r.id, false); });
      }
      const otpInp = wrap.querySelector('[data-pj-otp-input="' + r.id + '"]');
      if (otpInp) {
        otpInp.addEventListener("input", function (e) {
          const digits = String(e.target.value || "").replace(/\D+/g, "").slice(0, 6);
          if (e.target.value !== digits) e.target.value = digits;
          state.otpDrafts[r.id] = digits;
        });
        otpInp.addEventListener("keydown", function (e) {
          if (e.key === "Enter") {
            e.preventDefault();
            triggerVerifyOtp(r.id);
          }
        });
      }
      const verBtn = wrap.querySelector('[data-pj-verify-otp="' + r.id + '"]');
      if (verBtn) {
        verBtn.addEventListener("click", function () { triggerVerifyOtp(r.id); });
      }
      const dlBtn = wrap.querySelector('[data-pj-dl-pdf="' + r.id + '"]');
      if (dlBtn) {
        dlBtn.addEventListener("click", function () { triggerDownloadPdf(r.id); });
      }
    }

    function refreshSingleOtpPanel(trxId, skipIfFocused) {
      const wrap = document.querySelector('[data-pj-otp-wrap="' + trxId + '"]');
      if (!wrap) return;
      if (skipIfFocused && document.activeElement && wrap.contains(document.activeElement)) return;
      const r = findListRowById(trxId);
      if (!r) return;
      wrap.innerHTML = buildOtpPanelHtml(r);
      bindOtpPanelEvents(wrap, r);
    }

    function sendDraftTelegram(transaksiId, format, btnEl) {
      const origHtml = btnEl ? btnEl.innerHTML : "";
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<span class="spinner spinner-sm"></span><span>Mengirim...</span>';
      }
      return Supa.callEdgeFunction("kirim-draft-telegram", {
        body: { transaksi_id: transaksiId, format: format }
      }).then(function (res) {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = origHtml;
        }
        if (!res.ok) {
          UI.toast("Gagal kirim draft Telegram: " + (res.error || "Periksa konfigurasi Bot Telegram."), "error", 5000);
          return { ok: false, error: res.error };
        }
        UI.toast("Draft " + format.toUpperCase() + " terkirim ke Telegram (tanpa PSrE).", "success", 3600);
        return { ok: true, data: res.data };
      });
    }

    function openDetailModal(trxRow) {
      UI.infoModal({
        title: "Rincian Pengajuan " + trxRow.nomor_bukti,
        htmlContent: '<div id="pj-detail-body"><div class="spinner" style="margin:12px auto;"></div></div>',
        closeText: "Tutup"
      });

      Supa.getClient()
        .from("transaksi_stok_detail")
        .select("id, barang_id, qty_diminta, qty_fisik, qty_diterima, satuan, catatan_selisih, master_barang(sku, nama_barang)")
        .eq("transaksi_id", trxRow.id)
        .then(function (res) {
          const box = document.getElementById("pj-detail-body");
          if (!box) return;
          if (res.error) {
            box.innerHTML = UI.renderErrorCard("Gagal membaca rincian", res.error.message);
            return;
          }
          const items = res.data || [];
          box.innerHTML =
            '<div class="text-sm" style="margin-bottom:10px;">' +
              "<strong>Rute:</strong> " + UI.escapeHtml(trxRow.cabang_asal) + " -&gt; " + UI.escapeHtml(trxRow.tujuan_cabang) + "<br>" +
              "<strong>Status:</strong> " + UI.renderStatusBadge(trxRow.status) + "<br>" +
              (isUnclaimedAutoRow(trxRow) ? "<strong>Pengaju:</strong> Belum diajukan staf (Antrean Kasir)<br>" : "") +
              "<strong>Waktu:</strong> " + UI.escapeHtml(UI.formatWitaDateTime(trxRow.diajukan_at || trxRow.created_at)) + "<br>" +
              (trxRow.catatan ? "<strong>Catatan:</strong> " + UI.escapeHtml(trxRow.catatan) : "") +
            "</div>" +
            (items.length === 0
              ? '<p class="text-muted">Tidak ada item.</p>'
              : '<div class="table-wrap"><table class="data-table">' +
                  "<thead><tr><th>Barang</th><th>Diminta</th><th>Fisik</th><th>Terima</th></tr></thead>" +
                  "<tbody>" +
                    items.map(function (it) {
                      const mb = Array.isArray(it.master_barang) ? it.master_barang[0] : it.master_barang;
                      const nama = (mb && mb.nama_barang) || "Barang";
                      const sku = (mb && mb.sku) || "-";
                      return (
                        "<tr>" +
                          "<td><strong>" + UI.escapeHtml(nama) + '</strong><div class="mono text-sm" style="color:var(--slate-500);">' + UI.escapeHtml(sku) + "</div></td>" +
                          "<td>" + UI.escapeHtml(UI.formatNumber(it.qty_diminta)) + " " + UI.escapeHtml(it.satuan || "") + "</td>" +
                          "<td>" + UI.escapeHtml(UI.formatNumber(it.qty_fisik)) + "</td>" +
                          "<td>" + (it.qty_diterima === null || it.qty_diterima === undefined ? "-" : UI.escapeHtml(UI.formatNumber(it.qty_diterima))) + "</td>" +
                        "</tr>"
                      );
                    }).join("") +
                  "</tbody>" +
                "</table></div>");
        });
    }

    function renderSearchResultsOnly() {
      const box = document.getElementById("pj-search-results");
      if (!box) return;
      if (state.catalogError) {
        box.innerHTML = UI.renderErrorCard("Gagal memuat master barang", state.catalogError);
        return;
      }
      if (!state.catalogLoaded) {
        box.innerHTML = '<div class="text-muted" style="padding:10px 0;">Memuat daftar barang...</div>';
        return;
      }
      const q = state.searchQuery.trim().toLowerCase();
      const filtered = state.catalog.filter(function (it) {
        if (!q) return true;
        return (
          it.nama_barang.toLowerCase().indexOf(q) !== -1 ||
          it.sku.toLowerCase().indexOf(q) !== -1 ||
          it.barcode_sku.toLowerCase().indexOf(q) !== -1
        );
      }).slice(0, 12);

      if (filtered.length === 0) {
        box.innerHTML = '<div class="text-muted" style="padding:10px 0;">Tidak ada barang cocok dengan "' + UI.escapeHtml(state.searchQuery) + '".</div>';
        return;
      }

      box.innerHTML =
        '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px;margin-top:8px;">' +
          filtered.map(function (it) {
            return (
              '<button type="button" class="btn btn-outline" data-pj-add="' + UI.escapeHtml(it.id) + '" style="flex-direction:column;align-items:flex-start;text-align:left;padding:10px;min-height:auto;">' +
                '<span style="font-weight:700;font-size:13px;color:var(--slate-900);">' + UI.escapeHtml(it.nama_barang) + "</span>" +
                '<span class="mono" style="font-size:11px;color:var(--slate-500);">' + UI.escapeHtml(it.sku) + (it.barcode_sku ? " | " + UI.escapeHtml(it.barcode_sku) : "") + "</span>" +
                '<span style="font-size:11.5px;margin-top:2px;color:var(--emerald-800);font-weight:700;">Tersedia: ' + UI.escapeHtml(UI.formatNumber(it.stok_saat_ini)) + " " + UI.escapeHtml(it.satuan) + "</span>" +
              "</button>"
            );
          }).join("") +
        "</div>";

      box.querySelectorAll("[data-pj-add]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          addItemToCart(findCatalogById(btn.getAttribute("data-pj-add")));
        });
      });
    }

    function renderCartOnly() {
      const box = document.getElementById("pj-cart-box");
      const bar = document.getElementById("pj-bar-summary");
      if (!box) return;

      const totalQty = state.cart.reduce(function (acc, it) {
        const n = parseNum(it.qty_diminta);
        return acc + (Number.isFinite(n) && n > 0 ? n : 0);
      }, 0);

      if (bar) {
        bar.textContent = state.cart.length + " jenis | Total " + UI.formatNumber(totalQty) + " qty diminta";
      }

      if (state.cart.length === 0) {
        box.innerHTML = UI.renderEmpty(
          "Belum ada barang diminta",
          "Pilih barang dari kotak pencarian di atas untuk mulai membuat pengajuan keluar."
        );
        return;
      }

      box.innerHTML = state.cart.map(function (entry, idx) {
        const q = parseNum(entry.qty_diminta);
        const overStock = Number.isFinite(q) && q > entry.stok_saat_ini;
        return (
          '<div style="border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:12px;margin-bottom:10px;background:' + (overStock ? "var(--amber-bg)" : "#ffffff") + ';">' +
            '<div class="flex items-center justify-between gap-2">' +
              "<div>" +
                '<div style="font-weight:700;font-size:14px;">' + UI.escapeHtml(entry.nama_barang) + "</div>" +
                '<div class="mono text-sm" style="color:var(--slate-500);">' + UI.escapeHtml(entry.sku) + " | Stok gudang: " + UI.escapeHtml(UI.formatNumber(entry.stok_saat_ini)) + " " + UI.escapeHtml(entry.satuan) + "</div>" +
              "</div>" +
              '<button type="button" class="btn btn-outline btn-sm" data-pj-rm="' + idx + '" style="color:var(--rose-text);border-color:var(--rose-border);">Hapus</button>' +
            "</div>" +
            '<div class="flex items-center justify-between flex-wrap gap-2 mt-2">' +
              '<div class="flex gap-2 items-center" style="min-width:170px;">' +
                '<button type="button" class="btn btn-outline btn-sm" data-pj-step="' + idx + '" data-delta="-1" style="min-width:38px;min-height:38px;">-</button>' +
                '<input type="text" inputmode="decimal" class="form-control" data-pj-qty="' + idx + '" value="' + UI.escapeHtml(entry.qty_diminta) + '" style="width:82px;min-height:38px;text-align:center;font-weight:700;">' +
                '<button type="button" class="btn btn-outline btn-sm" data-pj-step="' + idx + '" data-delta="1" style="min-width:38px;min-height:38px;">+</button>' +
                '<span class="text-sm" style="color:var(--slate-600);">' + UI.escapeHtml(entry.satuan) + "</span>" +
              "</div>" +
              (overStock ? '<span class="badge badge-amber">Melebihi stok tercatat</span>' : '<span class="badge badge-emerald">Stok mencukupi</span>') +
            "</div>" +
          "</div>"
        );
      }).join("");

      box.querySelectorAll("[data-pj-rm]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.cart.splice(Number(btn.getAttribute("data-pj-rm")), 1);
          renderCartOnly();
        });
      });
      box.querySelectorAll("[data-pj-step]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const i = Number(btn.getAttribute("data-pj-step"));
          const d = Number(btn.getAttribute("data-delta"));
          const cur = parseNum(state.cart[i].qty_diminta);
          let next = (Number.isFinite(cur) ? cur : 0) + d;
          if (next < 1) next = 1;
          state.cart[i].qty_diminta = String(Number(next.toFixed(2)));
          renderCartOnly();
        });
      });
      box.querySelectorAll("[data-pj-qty]").forEach(function (inp) {
        inp.addEventListener("change", function () {
          state.cart[Number(inp.getAttribute("data-pj-qty"))].qty_diminta = inp.value;
          renderCartOnly();
        });
        inp.addEventListener("input", function () {
          state.cart[Number(inp.getAttribute("data-pj-qty"))].qty_diminta = inp.value;
        });
      });
    }

    function submitPengajuan() {
      if (state.submitting) return;
      if (!Supa.isConfigured()) {
        UI.toast("SUPABASE_ANON_KEY belum diisi pada js/config.js.", "error");
        return;
      }
      if (state.cart.length === 0) {
        UI.toast("Tambahkan minimal 1 barang ke pengajuan.", "warning");
        return;
      }

      const tujuan = state.tujuanCabang.trim() || defaultCabang;
      const catatan = state.catatan.trim();
      const items = [];
      for (let i = 0; i < state.cart.length; i++) {
        const entry = state.cart[i];
        const q = parseNum(entry.qty_diminta);
        if (!Number.isFinite(q) || q <= 0) {
          UI.toast("Qty diminta untuk " + entry.nama_barang + " wajib lebih dari 0.", "warning");
          return;
        }
        items.push({ barang_id: entry.barang_id, qty_diminta: q });
      }

      UI.confirmModal({
        title: "Kirim Pengajuan Barang Keluar?",
        htmlMessage:
          "<p>Tujuan / kebutuhan: <strong>" + UI.escapeHtml(tujuan) + "</strong><br>" +
          "Jumlah barang: <strong>" + items.length + " jenis</strong><br>" +
          "Kirim draft Telegram: <strong>" + (state.autoDraftTelegram ? "Ya (" + state.draftFormat.toUpperCase() + ")" : "Tidak") + "</strong></p>" +
          '<p class="form-hint mt-2 mb-0">Pengajuan disimpan berstatus DIAJUKAN dan menunggu Kepala Gudang menyiapkan barang.</p>',
        confirmText: "Ajukan Sekarang"
      }).then(function (yes) {
        if (!yes) return;
        state.submitting = true;
        const submitBtn = document.getElementById("pj-btn-submit");
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.innerHTML = '<span class="spinner spinner-sm"></span><span>Mengajukan...</span>';
        }

        Supa.invokeRpc("rpc_ajukan_permintaan", {
          p_tujuan_cabang: tujuan,
          p_catatan: catatan || null,
          p_items: items
        }).then(function (rpcRes) {
          if (rpcRes.error) {
            state.submitting = false;
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.innerHTML = UI.icon("send") + "<span>Ajukan Barang Keluar</span>";
            }
            UI.toast("Gagal mengajukan barang: " + rpcRes.error.message, "error", 5500);
            return;
          }

          const row = unwrapRpcRow(rpcRes.data) || {};
          const trxId = row.transaksi_id || row.id || null;
          const noBukti = row.nomor_bukti || "-";

          state.lastResult = {
            transaksi_id: trxId,
            nomor_bukti: noBukti,
            draft_attempted: false,
            draft_ok: false,
            draft_error: null
          };
          state.cart = [];
          state.catatan = "";
          UI.toast("Pengajuan " + noBukti + " berhasil dibuat!", "success", 3600);

          const finish = function () {
            state.submitting = false;
            if (document.getElementById("pj-root")) renderTabBody();
          };

          if (state.autoDraftTelegram && trxId) {
            state.lastResult.draft_attempted = true;
            sendDraftTelegram(trxId, state.draftFormat, null).then(function (tgRes) {
              state.lastResult.draft_ok = tgRes.ok;
              state.lastResult.draft_error = tgRes.ok ? null : (tgRes.error || "Gagal kirim draft.");
              finish();
            });
          } else {
            finish();
          }
        });
      });
    }

    function renderLastResultBanner() {
      const r = state.lastResult;
      if (!r) return "";
      return (
        '<div class="card" style="border-color:var(--emerald-500);background:var(--emerald-50);margin-bottom:14px;">' +
          '<div class="flex items-center justify-between flex-wrap gap-2">' +
            "<div>" +
              '<div style="font-weight:800;color:var(--emerald-900);">Pengajuan Berhasil Dibuat</div>' +
              '<div class="mono" style="font-size:13px;">No. Bukti: <strong>' + UI.escapeHtml(r.nomor_bukti) + "</strong> (Status: DIAJUKAN)</div>" +
              (r.draft_attempted
                ? (r.draft_ok
                    ? '<div class="text-sm mt-2" style="color:var(--emerald-800);">Notifikasi draft berhasil dikirim ke Telegram (tanpa PSrE).</div>'
                    : '<div class="text-sm mt-2" style="color:var(--rose-text);">Pengajuan sudah tersimpan, tetapi kirim draft Telegram gagal: ' + UI.escapeHtml(r.draft_error || "-") + "</div>")
                : '<div class="text-sm mt-2" style="color:var(--slate-700);">Draft Telegram belum dikirim.</div>') +
            "</div>" +
            '<div class="flex flex-wrap gap-2">' +
              (r.transaksi_id
                ? '<button type="button" class="btn btn-primary btn-sm" id="pj-res-draft-pdf">Kirim Draft PDF</button>' +
                  '<button type="button" class="btn btn-outline btn-sm" id="pj-res-draft-txt">Kirim Teks</button>'
                : "") +
              '<button type="button" class="btn btn-outline btn-sm" id="pj-res-list">Lihat Daftar</button>' +
              '<button type="button" class="btn btn-outline btn-sm" id="pj-res-close">Tutup</button>' +
            "</div>" +
          "</div>" +
        "</div>"
      );
    }

    function renderBuatTab(mount) {
      stopOtpTicker();
      mount.innerHTML =
        renderLastResultBanner() +
        '<div class="card">' +
          '<div class="card-header"><div><h3 class="card-title">Pengajuan Barang Keluar</h3><p class="card-sub">Diajukan oleh: <strong>' + UI.escapeHtml(profile.nama_lengkap) + "</strong> (" + UI.escapeHtml(Auth.getRoleLabel(profile.role)) + ")</p></div></div>" +
          '<div class="flex flex-wrap gap-3">' +
            '<div class="form-group" style="flex:1;min-width:200px;">' +
              '<label class="form-label" for="pj-tujuan">Tujuan / Kebutuhan</label>' +
              '<input id="pj-tujuan" class="form-control" type="text" list="pj-tujuan-list" value="' + UI.escapeHtml(state.tujuanCabang) + '" placeholder="Mis. packing_online / blimi / shopee">' +
              '<datalist id="pj-tujuan-list"><option value="blimi"><option value="vip"><option value="packing_online"><option value="shopee"><option value="tiktok"></datalist>' +
            "</div>" +
            '<div class="form-group" style="flex:1.4;min-width:220px;">' +
              '<label class="form-label" for="pj-catatan">Catatan Pengajuan</label>' +
              '<input id="pj-catatan" class="form-control" type="text" value="' + UI.escapeHtml(state.catatan) + '" placeholder="Mis. Pesanan shift pagi / butuh segera">' +
            "</div>" +
          "</div>" +
          '<div class="alert-banner info" style="margin-top:2px;">' +
            '<div class="flex flex-wrap items-center justify-between gap-2" style="width:100%;">' +
              '<label class="flex items-center gap-2 text-sm" style="cursor:pointer;">' +
                '<input type="checkbox" id="pj-auto-tg"' + (state.autoDraftTelegram ? " checked" : "") + ">" +
                "<span>Kirim notifikasi <strong>DRAFT</strong> ke Telegram setelah diajukan</span>" +
              "</label>" +
              '<select id="pj-tg-format" class="form-control" style="width:auto;min-height:34px;padding:4px 10px;"' + (state.autoDraftTelegram ? "" : " disabled") + ">" +
                '<option value="pdf"' + (state.draftFormat === "pdf" ? " selected" : "") + ">PDF Ber-watermark DRAFT</option>" +
                '<option value="text"' + (state.draftFormat === "text" ? " selected" : "") + ">Ringkasan Teks Cepat</option>" +
              "</select>" +
            "</div>" +
          "</div>" +
          '<p class="form-hint mt-2 mb-0">Draft Telegram selalu diberi label <strong>DRAFT - BELUM DITANDATANGANI</strong> dan tidak memanggil API PSrE.</p>' +
        "</div>" +
        '<div class="card">' +
          '<div class="card-header">' +
            "<div><h3 class=\"card-title\">Cari &amp; Tambah Barang</h3><p class=\"card-sub\">Ketik nama/SKU atau scan barcode (Enter untuk tambah cepat)</p></div>" +
            '<button type="button" class="btn btn-outline btn-sm" id="pj-reload-cat">' + UI.icon("refresh") + "<span>Segarkan Stok</span></button>" +
          "</div>" +
          '<input id="pj-search" class="form-control" type="search" value="' + UI.escapeHtml(state.searchQuery) + '" placeholder="Cari nama barang, SKU, atau barcode...">' +
          '<div id="pj-search-results"></div>' +
        "</div>" +
        '<div class="card">' +
          '<div class="card-header"><div><h3 class="card-title">Daftar Barang Diminta</h3><p class="card-sub">Atur jumlah permintaan sebelum dikirim</p></div></div>' +
          '<div id="pj-cart-box"></div>' +
        "</div>" +
        '<div class="floating-action-bar items-center justify-between flex-wrap">' +
          '<div id="pj-bar-summary" style="font-size:13px;font-weight:700;color:var(--emerald-900);"></div>' +
          '<button type="button" class="btn btn-primary" id="pj-btn-submit">' + UI.icon("send") + "<span>Ajukan Barang Keluar</span></button>" +
        "</div>";

      document.getElementById("pj-tujuan").addEventListener("input", function (e) {
        state.tujuanCabang = e.target.value;
      });
      document.getElementById("pj-catatan").addEventListener("input", function (e) {
        state.catatan = e.target.value;
      });
      document.getElementById("pj-auto-tg").addEventListener("change", function (e) {
        state.autoDraftTelegram = e.target.checked;
        const fmt = document.getElementById("pj-tg-format");
        if (fmt) fmt.disabled = !state.autoDraftTelegram;
      });
      document.getElementById("pj-tg-format").addEventListener("change", function (e) {
        state.draftFormat = e.target.value === "text" ? "text" : "pdf";
      });

      const searchEl = document.getElementById("pj-search");
      const debounced = UI.debounce(renderSearchResultsOnly, 150);
      searchEl.addEventListener("input", function (e) {
        state.searchQuery = e.target.value;
        debounced();
      });
      searchEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          const key = state.searchQuery.trim().toLowerCase();
          if (!key) return;
          const exact = state.catalog.filter(function (it) {
            return it.sku.toLowerCase() === key || (it.barcode_sku && it.barcode_sku.toLowerCase() === key);
          });
          if (exact.length === 1) {
            addItemToCart(exact[0]);
            state.searchQuery = "";
            searchEl.value = "";
            renderSearchResultsOnly();
          } else {
            renderSearchResultsOnly();
          }
        }
      });

      document.getElementById("pj-reload-cat").addEventListener("click", function () { loadCatalog(true); });
      document.getElementById("pj-btn-submit").addEventListener("click", submitPengajuan);

      const resPdf = document.getElementById("pj-res-draft-pdf");
      if (resPdf && state.lastResult && state.lastResult.transaksi_id) {
        resPdf.addEventListener("click", function () {
          sendDraftTelegram(state.lastResult.transaksi_id, "pdf", resPdf).then(function (tgRes) {
            state.lastResult.draft_attempted = true;
            state.lastResult.draft_ok = tgRes.ok;
            state.lastResult.draft_error = tgRes.ok ? null : (tgRes.error || "Gagal kirim draft.");
            renderTabBody();
          });
        });
      }
      const resTxt = document.getElementById("pj-res-draft-txt");
      if (resTxt && state.lastResult && state.lastResult.transaksi_id) {
        resTxt.addEventListener("click", function () {
          sendDraftTelegram(state.lastResult.transaksi_id, "text", resTxt).then(function (tgRes) {
            state.lastResult.draft_attempted = true;
            state.lastResult.draft_ok = tgRes.ok;
            state.lastResult.draft_error = tgRes.ok ? null : (tgRes.error || "Gagal kirim draft.");
            renderTabBody();
          });
        });
      }
      const resList = document.getElementById("pj-res-list");
      if (resList) {
        resList.addEventListener("click", function () {
          state.activeTab = "daftar";
          renderShell();
          loadList();
        });
      }
      const resClose = document.getElementById("pj-res-close");
      if (resClose) {
        resClose.addEventListener("click", function () {
          state.lastResult = null;
          renderTabBody();
        });
      }

      renderSearchResultsOnly();
      renderCartOnly();
    }

    function renderDaftarTab(mount) {
      const filters = ["SEMUA", "DIAJUKAN", "MENUNGGU_TERIMA", "SELESAI", "DIBATALKAN"];
      const canClaim = isClaimRole();
      const pltInfo = getActivePlt();
      const skippedCount = canClaim ? state.listRows.filter(function (r) {
        return isUnclaimedAutoRow(r) && Boolean(state.skipMap[r.id]);
      }).length : 0;
      const visibleRows = state.listRows.filter(function (r) {
        if (canClaim && !state.showSkipped && isUnclaimedAutoRow(r) && state.skipMap[r.id]) {
          return false;
        }
        return true;
      });
      const noticeHtml = state.autoNotice
        ? '<div class="text-sm" style="margin-bottom:12px;padding:10px 12px;border-radius:var(--radius-sm);border:1px solid ' +
            (state.autoNotice.kind === "error" ? "#fecaca;background:#fef2f2;color:#991b1b;" : state.autoNotice.kind === "success" ? "#a7f3d0;background:#ecfdf5;color:#065f46;" : "#bae6fd;background:#f0f9ff;color:#075985;") +
            '">' + UI.escapeHtml(state.autoNotice.text) + "</div>"
        : "";
      const skippedBannerHtml = (canClaim && skippedCount > 0 && !state.showSkipped && visibleRows.length > 0)
        ? '<div class="flex items-center justify-between flex-wrap gap-2 text-sm" style="margin-bottom:12px;padding:9px 12px;border-radius:var(--radius-sm);border:1px solid #cbd5e1;background:#f8fafc;color:#334155;">' +
            "<span>Ada <strong>" + skippedCount + " antrean kasir</strong> yang Anda pilih Tidak Mengajukan. Anda tetap dapat mengajukannya kembali selama belum diambil user lain.</span>" +
            '<button type="button" class="btn btn-outline btn-sm" id="pj-banner-show-skipped">Tampilkan &amp; Ajukan Kembali (' + skippedCount + ")</button>" +
          "</div>"
        : "";

      mount.innerHTML =
        '<div class="card">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">Daftar Pengajuan Barang Keluar</h3><p class="card-sub">' + ((isMgr || pltInfo) ? "Menampilkan seluruh pengajuan cabang" : "Menampilkan pengajuan Anda &amp; antrean kasir cabang " + UI.escapeHtml(defaultCabang)) + "</p></div>" +
            '<button type="button" class="btn btn-outline btn-sm" id="pj-list-refresh">' + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
          "</div>" +
          noticeHtml +
          skippedBannerHtml +
          '<div class="flex flex-wrap gap-2 items-center" style="margin-bottom:12px;">' +
            filters.map(function (st) {
              return '<button type="button" class="btn btn-sm ' + (state.statusFilter === st ? "btn-primary" : "btn-outline") + '" data-pj-filter="' + st + '">' + UI.escapeHtml(st === "SEMUA" ? "Semua" : st.replace(/_/g, " ")) + "</button>";
            }).join("") +
            (canClaim && skippedCount > 0
              ? '<button type="button" class="btn btn-sm ' + (state.showSkipped ? "btn-soft" : "btn-outline") + '" id="pj-toggle-skipped">' +
                  (state.showSkipped ? "Sembunyikan Dilewati (" + skippedCount + ")" : "Tampilkan Dilewati (" + skippedCount + ")") +
                "</button>"
              : "") +
          "</div>" +
          (state.listError
            ? UI.renderErrorCard("Gagal memuat pengajuan", state.listError)
            : state.listLoading
              ? UI.renderLoading("Memuat daftar pengajuan...")
              : state.listRows.length === 0
                ? UI.renderEmpty("Belum ada pengajuan", "Pengajuan baru yang dikirim akan tampil di daftar ini.")
                : visibleRows.length === 0
                  ? '<div style="text-align:center;padding:28px 16px;border:1px dashed var(--border-soft);border-radius:var(--radius-sm);background:#f8fafc;">' +
                      '<div style="font-weight:700;font-size:14px;color:var(--slate-800);">Semua antrean sedang dilewati (' + skippedCount + ")</div>" +
                      '<p class="text-sm" style="color:var(--slate-600);margin:6px auto 14px;max-width:440px;">Anda tetap dapat mengajukan kembali antrean kasir tersebut selama belum diajukan Staf atau Kepala Gudang lain.</p>' +
                      '<button type="button" class="btn btn-primary btn-sm" id="pj-empty-show-skipped">Tampilkan &amp; Ajukan Kembali (' + skippedCount + ")</button>" +
                    "</div>"
                  : '<div style="display:flex;flex-direction:column;gap:10px;">' +
                      visibleRows.map(function (r) {
                        const isUnclaimedAuto = isUnclaimedAutoRow(r);
                        const isMyClaimedAuto = canClaim && isClaimedAutoMine(r);
                        const isSkipped = Boolean(isUnclaimedAuto && state.skipMap[r.id]);
                        const busyMode = state.autoBusy[r.id] || "";
                        const jmlTrxAuto = (isUnclaimedAuto || isMyClaimedAuto) ? Number(state.batchMap[r.id] || 0) : 0;
                        const isSelfRow = Boolean(r.diajukan_oleh && r.diajukan_oleh === profile.user_id);
                        const isOpsRow = canOperateRow(r);
                        const canDraft = !isUnclaimedAuto && ["DIAJUKAN", "SIAP_DIAMBIL", "MENUNGGU_TERIMA"].indexOf(r.status) !== -1;
                        const canPack = isOpsRow && r.status === "DIAJUKAN" && !isUnclaimedAuto && !isSelfRow;
                        const canScan = isOpsRow && r.status === "MENUNGGU_TERIMA" && r.diajukan_oleh && !isSelfRow;
                        const cardStyle = isUnclaimedAuto
                          ? "border:1px solid #f59e0b;border-radius:var(--radius-sm);padding:12px;background:#fffbeb;"
                          : "border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:12px;background:#ffffff;";
                        return (
                          '<div style="' + cardStyle + '">' +
                            '<div class="flex items-center justify-between flex-wrap gap-2">' +
                              "<div>" +
                                '<div class="mono" style="font-weight:800;font-size:13.5px;color:var(--emerald-900);">' + UI.escapeHtml(r.nomor_bukti) + "</div>" +
                                '<div class="text-sm" style="color:var(--slate-600);">' + UI.escapeHtml(r.cabang_asal) + " -&gt; <strong>" + UI.escapeHtml(r.tujuan_cabang) + "</strong> | " + UI.escapeHtml(UI.formatWitaDateTime(r.diajukan_at || r.created_at)) + "</div>" +
                                (r.catatan ? '<div class="text-sm" style="color:var(--slate-700);margin-top:2px;">Catatan: ' + UI.escapeHtml(r.catatan) + "</div>" : "") +
                              "</div>" +
                              '<div class="flex flex-wrap gap-2 items-center">' +
                                (isUnclaimedAuto
                                  ? '<span style="font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;background:#fef3c7;color:#92400e;border:1px solid #fcd34d;">Belum Diajukan' + (jmlTrxAuto > 0 ? " (" + jmlTrxAuto + " trx)" : "") + "</span>"
                                  : (isMyClaimedAuto
                                    ? '<span style="font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;background:#dcfce7;color:#166534;border:1px solid #86efac;">Diajukan Anda' + (jmlTrxAuto > 0 ? " (" + jmlTrxAuto + " trx)" : "") + "</span>"
                                    : "")) +
                                (isSkipped
                                  ? '<span style="font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;background:#e2e8f0;color:#334155;">Dilewati Anda</span>'
                                  : "") +
                                UI.renderStatusBadge(r.status) +
                              "</div>" +
                            "</div>" +
                            (isUnclaimedAuto
                              ? '<div class="text-sm" style="margin-top:6px;color:#92400e;">' +
                                  (canClaim
                                    ? "Pilih <strong>Ajukan</strong> agar terkunci atas nama Anda dan OTP WA serah-terima masuk ke akun Anda, atau <strong>Tidak Mengajukan</strong> untuk melewati (tetap terbuka bagi Staf/Kepala Gudang lain &amp; Anda tetap dapat mengajukannya kembali)."
                                    : "Menunggu Staf atau Kepala Gudang cabang memilih <strong>Ajukan</strong> sebelum barang dapat disiapkan/packing.") +
                                "</div>"
                              : (isMyClaimedAuto
                                ? '<div class="text-sm" style="margin-top:6px;color:#166534;">Sedang diajukan atas nama Anda (terkunci bagi Staf/Kepala Gudang lain). Menunggu packing pihak lain (Owner/Kepala Gudang lain/PLT aktif), atau pilih <strong>Tidak Mengajukan</strong> untuk melepas pengajuan.</div>'
                                : "")) +
                            '<div data-pj-otp-wrap="' + UI.escapeHtml(r.id) + '">' + buildOtpPanelHtml(r) + "</div>" +
                            '<div class="flex flex-wrap gap-2 mt-3">' +
                              '<button type="button" class="btn btn-outline btn-sm" data-pj-detail="' + UI.escapeHtml(r.id) + '">Rincian Barang</button>' +
                              (isUnclaimedAuto && canClaim
                                ? '<button type="button" class="btn btn-primary btn-sm" data-pj-claim="' + UI.escapeHtml(r.id) + '"' + (busyMode ? " disabled" : "") + ">" + (busyMode === "klaim" ? "Mengajukan..." : "Ajukan") + "</button>" +
                                  (isSkipped
                                    ? '<button type="button" class="btn btn-outline btn-sm" data-pj-unskip="' + UI.escapeHtml(r.id) + '"' + (busyMode ? " disabled" : "") + ">" + (busyMode === "skip" ? "Memproses..." : "Batal Lewati") + "</button>"
                                    : '<button type="button" class="btn btn-outline btn-sm" data-pj-skip="' + UI.escapeHtml(r.id) + '"' + (busyMode ? " disabled" : "") + ">" + (busyMode === "skip" ? "Memproses..." : "Tidak Mengajukan") + "</button>")
                                : (isMyClaimedAuto
                                  ? '<button type="button" class="btn btn-outline btn-sm" data-pj-skip="' + UI.escapeHtml(r.id) + '"' + (busyMode ? " disabled" : "") + ">" + (busyMode === "skip" ? "Melepas..." : "Tidak Mengajukan") + "</button>"
                                  : "")) +
                              (canDraft
                                ? '<button type="button" class="btn btn-soft btn-sm" data-pj-draft-pdf="' + UI.escapeHtml(r.id) + '">Draft PDF</button>' +
                                  '<button type="button" class="btn btn-outline btn-sm" data-pj-draft-txt="' + UI.escapeHtml(r.id) + '">Draft Teks</button>'
                                : "") +
                              (canPack ? '<button type="button" class="btn btn-primary btn-sm" data-pj-go-pack="1">Proses Packing</button>' : "") +
                              (canScan ? '<button type="button" class="btn btn-primary btn-sm" data-pj-go-scan="1">Scan Terima</button>' : "") +
                            "</div>" +
                          "</div>"
                        );
                      }).join("") +
                    "</div>") +
        "</div>";

      document.getElementById("pj-list-refresh").addEventListener("click", loadList);
      const toggleSkipBtn = document.getElementById("pj-toggle-skipped");
      if (toggleSkipBtn) {
        toggleSkipBtn.addEventListener("click", function () {
          state.showSkipped = !state.showSkipped;
          renderTabBody();
        });
      }
      const emptyShowBtn = document.getElementById("pj-empty-show-skipped");
      if (emptyShowBtn) {
        emptyShowBtn.addEventListener("click", function () {
          state.showSkipped = true;
          renderTabBody();
        });
      }
      const bannerShowBtn = document.getElementById("pj-banner-show-skipped");
      if (bannerShowBtn) {
        bannerShowBtn.addEventListener("click", function () {
          state.showSkipped = true;
          renderTabBody();
        });
      }
      mount.querySelectorAll("[data-pj-filter]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.statusFilter = btn.getAttribute("data-pj-filter");
          state.autoNotice = null;
          loadList();
        });
      });
      mount.querySelectorAll("[data-pj-detail]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const row = findListRowById(btn.getAttribute("data-pj-detail"));
          if (row) openDetailModal(row);
        });
      });
      mount.querySelectorAll("[data-pj-claim]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const row = findListRowById(btn.getAttribute("data-pj-claim"));
          if (row) klaimAutoKasir(row);
        });
      });
      mount.querySelectorAll("[data-pj-skip]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const row = findListRowById(btn.getAttribute("data-pj-skip"));
          if (row) toggleLewatiAutoKasir(row, false);
        });
      });
      mount.querySelectorAll("[data-pj-unskip]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const row = findListRowById(btn.getAttribute("data-pj-unskip"));
          if (row) toggleLewatiAutoKasir(row, true);
        });
      });
      mount.querySelectorAll("[data-pj-draft-pdf]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          sendDraftTelegram(btn.getAttribute("data-pj-draft-pdf"), "pdf", btn);
        });
      });
      mount.querySelectorAll("[data-pj-draft-txt]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          sendDraftTelegram(btn.getAttribute("data-pj-draft-txt"), "text", btn);
        });
      });
      mount.querySelectorAll("[data-pj-go-pack]").forEach(function (btn) {
        btn.addEventListener("click", function () { ctx.navigate("/packing"); });
      });
      mount.querySelectorAll("[data-pj-go-scan]").forEach(function (btn) {
        btn.addEventListener("click", function () { ctx.navigate("/serah-terima"); });
      });
      visibleRows.forEach(function (r) {
        if (r.status === "MENUNGGU_TERIMA") {
          const wrap = mount.querySelector('[data-pj-otp-wrap="' + r.id + '"]');
          if (wrap) bindOtpPanelEvents(wrap, r);
        }
      });
      ensureOtpTicker();
    }

    function renderTabBody() {
      const body = document.getElementById("pj-tab-body");
      if (!body) return;
      if (state.activeTab === "buat") renderBuatTab(body);
      else renderDaftarTab(body);
    }

    function renderShell() {
      container.innerHTML =
        '<div id="pj-root">' +
          '<div class="flex flex-wrap gap-2" style="margin-bottom:14px;">' +
            '<button type="button" class="btn ' + (state.activeTab === "buat" ? "btn-primary" : "btn-outline") + ' btn-sm" data-pj-tab="buat">' + UI.icon("send") + "<span>Buat Pengajuan</span></button>" +
            '<button type="button" class="btn ' + (state.activeTab === "daftar" ? "btn-primary" : "btn-outline") + ' btn-sm" data-pj-tab="daftar">' + UI.icon("archive") + "<span>Daftar Pengajuan</span></button>" +
          "</div>" +
          '<div id="pj-tab-body"></div>' +
        "</div>";

      container.querySelectorAll("[data-pj-tab]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.activeTab = btn.getAttribute("data-pj-tab");
          renderShell();
          if (state.activeTab === "daftar") loadList();
          else stopOtpTicker();
        });
      });

      renderTabBody();
    }

    renderShell();
    loadCatalog(false);
    if (state.activeTab === "daftar") loadList();
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/pengajuan", renderPengajuanView);
  }
})();
