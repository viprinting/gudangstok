/* View Stok Masuk, Mutasi Langsung & Katalog Barang - Kepala Gudang / Owner */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Auth = window.GudangAuth;
  const Supa = window.GudangSupa;
  const CFG = window.GUDANG_CONFIG || {};

  const sharedCatalog = {
    items: [],
    totalCount: 0,
    loaded: false,
    error: null,
    mutasiMap: {},
    mutasiError: null
  };

  let draftOwnerId = null;
  let sharedDraft = null;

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
      stok_minimum: Number(row.stok_minimum || 0),
      media_folder_id: row.media_folder_id ? String(row.media_folder_id) : "",
      media_folder_url: row.media_folder_url ? String(row.media_folder_url) : "",
      media_folder_name: row.media_folder_name ? String(row.media_folder_name) : ""
    };
  }

  function findCatalogById(id) {
    for (let i = 0; i < sharedCatalog.items.length; i++) {
      if (sharedCatalog.items[i].id === id) return sharedCatalog.items[i];
    }
    return null;
  }

  function getDraftForProfile(profile) {
    const uid = profile && profile.user_id ? profile.user_id : null;
    const defaultCabang = (profile && profile.cabang) || CFG.DEFAULT_CABANG || "blimi";
    if (!sharedDraft || draftOwnerId !== uid) {
      draftOwnerId = uid;
      sharedDraft = {
        activeTab: "mutasi",
        searchQuery: "",
        catalogSearch: "",
        onlyLowStock: false,
        jenis: "MASUK",
        tujuanCabang: defaultCabang,
        catatan: "",
        izinStokMinus: false,
        autoFinalizePdf: true,
        cart: [],
        submitting: false,
        lastResult: null,
        historyRows: [],
        historyLoading: false,
        historyError: null
      };
    }
    return sharedDraft;
  }

  function syncDraftStocks(draft) {
    if (!draft || !Array.isArray(draft.cart)) return;
    for (let i = 0; i < draft.cart.length; i++) {
      const latest = findCatalogById(draft.cart[i].barang_id);
      if (latest) {
        draft.cart[i].stok_saat_ini = latest.stok_saat_ini;
        draft.cart[i].stok_minimum = latest.stok_minimum;
      }
    }
  }

  function addItemToDraftCart(draft, item, opts) {
    if (!draft || !item) return false;
    const quiet = Boolean(opts && opts.quiet);
    for (let i = 0; i < draft.cart.length; i++) {
      if (draft.cart[i].barang_id === item.id) {
        if (draft.jenis === "PENYESUAIAN" && draft.cart[i].mode === "SET_FISIK") {
          if (!quiet) UI.toast(item.nama_barang + " sudah ada di daftar mutasi.", "info");
        } else {
          const cur = parseNum(draft.cart[i].qty);
          draft.cart[i].qty = String((Number.isFinite(cur) ? cur : 0) + 1);
          if (!quiet) UI.toast("Qty " + item.nama_barang + " ditambah +1.", "success", 2200);
        }
        return true;
      }
    }
    draft.cart.push({
      barang_id: item.id,
      sku: item.sku,
      nama_barang: item.nama_barang,
      satuan: item.satuan,
      stok_saat_ini: item.stok_saat_ini,
      stok_minimum: item.stok_minimum,
      qty: draft.jenis === "PENYESUAIAN" ? String(item.stok_saat_ini) : "1",
      mode: draft.jenis === "PENYESUAIAN" ? "SET_FISIK" : "DELTA",
      catatan_selisih: ""
    });
    if (!quiet) UI.toast(item.nama_barang + " ditambahkan ke daftar mutasi.", "success", 2200);
    return true;
  }

  function applyMutasiRows(rows) {
    const map = {};
    if (Array.isArray(rows)) {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r || r.barang_id == null) continue;
        const m = Number(r.total_masuk);
        const k = Number(r.total_keluar);
        map[String(r.barang_id)] = {
          total_masuk: Number.isFinite(m) ? m : 0,
          total_keluar: Number.isFinite(k) ? k : 0
        };
      }
    }
    sharedCatalog.mutasiMap = map;
    sharedCatalog.mutasiError = null;
  }

  function fetchMutasiSummary(client) {
    if (!client || typeof client.rpc !== "function") {
      return Promise.resolve({ ok: false });
    }
    return client
      .rpc("rpc_katalog_ringkasan_mutasi")
      .then(function (res) {
        if (res && res.error) {
          sharedCatalog.mutasiError = res.error.message || "Gagal memuat ringkasan mutasi.";
          console.warn("[Katalog] rpc_katalog_ringkasan_mutasi:", sharedCatalog.mutasiError);
          return { ok: false };
        }
        applyMutasiRows(res ? res.data : []);
        return { ok: true };
      }, function (err) {
        sharedCatalog.mutasiError = (err && err.message) ? err.message : "Gagal memuat ringkasan mutasi.";
        console.warn("[Katalog] rpc_katalog_ringkasan_mutasi:", sharedCatalog.mutasiError);
        return { ok: false };
      });
  }

  function fetchSharedCatalog(forceToast, onDone) {
    if (!Supa.isConfigured()) {
      sharedCatalog.error = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
      sharedCatalog.loaded = true;
      if (typeof onDone === "function") onDone();
      return Promise.resolve();
    }
    const client = Supa.getClient();
    const pMaster = client
      .from("master_barang")
      .select("id, sku, barcode_sku, nama_barang, satuan, stok_minimum, stok_saat_ini, media_folder_id, media_folder_url, media_folder_name", { count: "exact" })
      .order("nama_barang", { ascending: true })
      .limit(500);
    const pMutasi = fetchMutasiSummary(client);

    return Promise.all([pMaster, pMutasi])
      .then(function (pair) {
        const res = pair[0];
        if (res.error) {
          sharedCatalog.error = res.error.message;
        } else {
          sharedCatalog.items = (res.data || []).map(normalizeItem);
          sharedCatalog.totalCount = typeof res.count === "number" ? res.count : sharedCatalog.items.length;
          sharedCatalog.error = null;
          if (sharedDraft) syncDraftStocks(sharedDraft);
          if (forceToast) UI.toast("Katalog barang diperbarui.", "success", 2000);
        }
        sharedCatalog.loaded = true;
        if (typeof onDone === "function") onDone();
      })
      .catch(function (err) {
        sharedCatalog.error = err && err.message ? err.message : "Gagal memuat katalog barang.";
        sharedCatalog.loaded = true;
        if (typeof onDone === "function") onDone();
      });
  }

  function buildAutoCodes(extraExcludeSkus, extraExcludeBarcodes) {
    var existingSkus = {};
    var existingBarcodes = {};
    var maxSkuSeq = 0;

    for (var i = 0; i < sharedCatalog.items.length; i++) {
      var it = sharedCatalog.items[i];
      var s = String(it.sku || "").trim().toUpperCase();
      var b = String(it.barcode_sku || "").trim();
      if (s) existingSkus[s] = true;
      if (b) existingBarcodes[b] = true;
      var m = s.match(/^BLM-(\d+)$/);
      if (m) {
        var n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxSkuSeq) maxSkuSeq = n;
      }
    }

    if (Array.isArray(extraExcludeSkus)) {
      for (var es = 0; es < extraExcludeSkus.length; es++) {
        var exS = String(extraExcludeSkus[es] || "").trim().toUpperCase();
        if (exS) {
          existingSkus[exS] = true;
          var em = exS.match(/^BLM-(\d+)$/);
          if (em) {
            var en = parseInt(em[1], 10);
            if (Number.isFinite(en) && en > maxSkuSeq) maxSkuSeq = en;
          }
        }
      }
    }

    if (Array.isArray(extraExcludeBarcodes)) {
      for (var eb = 0; eb < extraExcludeBarcodes.length; eb++) {
        var exB = String(extraExcludeBarcodes[eb] || "").trim();
        if (exB) existingBarcodes[exB] = true;
      }
    }

    var skuSeq = maxSkuSeq + 1;
    var sku = "";
    do {
      sku = "BLM-" + String(skuSeq).padStart(4, "0");
      skuSeq++;
    } while (existingSkus[sku]);

    var tz = (window.GUDANG_CONFIG && window.GUDANG_CONFIG.TIMEZONE) || "Asia/Makassar";
    var dateParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "2-digit",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
    var dm = {};
    for (var p = 0; p < dateParts.length; p++) {
      if (dateParts[p].type !== "literal") dm[dateParts[p].type] = dateParts[p].value;
    }
    var yymmdd = (dm.year || "26") + (dm.month || "01") + (dm.day || "01");
    var bcPrefix = "20" + yymmdd;
    var maxBcSeq = 0;

    Object.keys(existingBarcodes).forEach(function (code) {
      if (code.length === 13 && code.indexOf(bcPrefix) === 0) {
        var seqPart = parseInt(code.slice(8, 12), 10);
        if (Number.isFinite(seqPart) && seqPart > maxBcSeq) maxBcSeq = seqPart;
      }
    });

    var bcSeq = maxBcSeq + 1;
    var barcode = "";
    do {
      var body12 = bcPrefix + String(bcSeq).padStart(4, "0");
      var sum = 0;
      for (var k = 0; k < 12; k++) {
        var digit = Number(body12.charAt(k));
        sum += k % 2 === 0 ? digit : digit * 3;
      }
      var checkDigit = (10 - (sum % 10)) % 10;
      barcode = body12 + String(checkDigit);
      bcSeq++;
    } while (existingBarcodes[barcode]);

    return { sku: sku, barcode: barcode };
  }

  function openAddBarangModal(onCreated) {
    const root = document.getElementById("modal-root");
    if (!root) return;
    const autoCodes = buildAutoCodes([], []);
    root.hidden = false;
    root.innerHTML =
      '<div class="modal-card" role="dialog" aria-modal="true">' +
        '<h3 class="modal-title">Tambah Barang Master Baru</h3>' +
        '<p class="text-muted" style="margin-top:0;">SKU dan Barcode SKU terisi otomatis. Anda tetap dapat mengedit atau scan barcode pabrik secara manual.</p>' +
        '<div id="mb-add-err" class="alert-banner danger hidden" style="margin-bottom:10px;"></div>' +
        '<form id="form-add-barang">' +
          '<div class="form-group">' +
            '<div class="flex items-center justify-between gap-2">' +
              '<label class="form-label" for="mb-sku" style="margin:0;">SKU (unik)</label>' +
              '<button type="button" class="btn btn-outline btn-sm" id="mb-regen-codes" style="min-height:28px;padding:2px 9px;font-size:11.5px;">Generate Ulang</button>' +
            '</div>' +
            '<input id="mb-sku" class="form-control mono" type="text" value="' + UI.escapeHtml(autoCodes.sku) + '" placeholder="Otomatis: BLM-0001" required>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label" for="mb-barcode">Barcode SKU (EAN-13 internal, bisa di-scan)</label>' +
            '<input id="mb-barcode" class="form-control mono" type="text" value="' + UI.escapeHtml(autoCodes.barcode) + '" placeholder="Otomatis 13 digit / scan barcode">' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label" for="mb-nama">Nama Barang</label>' +
            '<input id="mb-nama" class="form-control" type="text" style="text-transform:uppercase;" placeholder="Contoh: PLASTIK UV 14% 200 MICRON" required>' +
          '</div>' +
          '<div class="flex gap-2">' +
            '<div class="form-group" style="flex:1;">' +
              '<label class="form-label" for="mb-satuan">Satuan</label>' +
              '<input id="mb-satuan" class="form-control" type="text" value="pcs" required>' +
            '</div>' +
            '<div class="form-group" style="flex:1;">' +
              '<label class="form-label" for="mb-min">Stok Minimum</label>' +
              '<input id="mb-min" class="form-control" type="text" inputmode="decimal" value="0">' +
            '</div>' +
            '<div class="form-group" style="flex:1;">' +
              '<label class="form-label" for="mb-awal">Stok Awal</label>' +
              '<input id="mb-awal" class="form-control" type="text" inputmode="decimal" value="0">' +
            '</div>' +
          '</div>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-outline" id="mb-cancel">Batal</button>' +
            '<button type="submit" class="btn btn-primary" id="mb-save">Simpan Barang</button>' +
          '</div>' +
        '</form>' +
      '</div>';

    const close = function () {
      root.hidden = true;
      root.innerHTML = "";
    };
    document.getElementById("mb-cancel").addEventListener("click", close);
    root.onclick = function (e) {
      if (e.target === root) close();
    };

    const skuInput = document.getElementById("mb-sku");
    const barcodeInput = document.getElementById("mb-barcode");
    const namaInput = document.getElementById("mb-nama");
    if (namaInput) namaInput.focus();

    document.getElementById("mb-regen-codes").addEventListener("click", function () {
      const nextCodes = buildAutoCodes([skuInput.value], [barcodeInput.value]);
      skuInput.value = nextCodes.sku;
      barcodeInput.value = nextCodes.barcode;
    });

    document.getElementById("form-add-barang").addEventListener("submit", function (e) {
      e.preventDefault();
      const errBox = document.getElementById("mb-add-err");
      errBox.classList.add("hidden");

      const fallback = buildAutoCodes([], []);
      const sku = (skuInput.value.trim() || fallback.sku).toUpperCase();
      const barcode = barcodeInput.value.trim() || fallback.barcode;
      const nama = namaInput.value.trim().toUpperCase();
      const satuan = document.getElementById("mb-satuan").value.trim().toLowerCase() || "pcs";
      const minVal = parseNum(document.getElementById("mb-min").value);
      const awalVal = parseNum(document.getElementById("mb-awal").value);

      if (!nama) {
        errBox.textContent = "Nama Barang wajib diisi.";
        errBox.classList.remove("hidden");
        return;
      }
      if (!Number.isFinite(minVal) || minVal < 0 || !Number.isFinite(awalVal) || awalVal < 0) {
        errBox.textContent = "Stok minimum dan stok awal harus berupa angka >= 0.";
        errBox.classList.remove("hidden");
        return;
      }

      skuInput.value = sku;
      barcodeInput.value = barcode;
      namaInput.value = nama;

      const saveBtn = document.getElementById("mb-save");
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span class="spinner spinner-sm"></span><span>Menyimpan...</span>';

      const payload = {
        sku: sku,
        barcode_sku: barcode,
        nama_barang: nama,
        satuan: satuan,
        stok_minimum: minVal,
        stok_saat_ini: awalVal
      };

      Supa.getClient()
        .from("master_barang")
        .insert(payload)
        .select("id, sku, barcode_sku, nama_barang, satuan, stok_minimum, stok_saat_ini")
        .single()
        .then(function (res) {
          saveBtn.disabled = false;
          saveBtn.textContent = "Simpan Barang";
          if (res.error) {
            if (res.error.code === "23505") {
              errBox.textContent = "SKU atau Barcode SKU sudah dipakai. Klik Generate Ulang lalu simpan lagi.";
            } else {
              errBox.textContent = "Gagal menyimpan barang: " + res.error.message;
            }
            errBox.classList.remove("hidden");
            return;
          }
          const created = normalizeItem(res.data);
          UI.toast("Barang " + created.nama_barang + " (" + created.sku + ") berhasil ditambahkan.", "success");
          close();
          fetchSharedCatalog(false, function () {
            if (typeof onCreated === "function") onCreated(created);
          });
        });
    });
  }

  function renderStokMasukView(container, ctx) {
    const profile = ctx.profile;
    const defaultCabang = profile.cabang || CFG.DEFAULT_CABANG || "blimi";
    const params = (ctx && ctx.params) || {};

    if (params.tab === "katalog") {
      ctx.navigate("/katalog");
      return;
    }

    const state = getDraftForProfile(profile);
    if (params.tab === "riwayat") {
      state.activeTab = "riwayat";
    } else if (params.tab === "mutasi" || params.add) {
      state.activeTab = "mutasi";
    } else if (state.activeTab !== "riwayat") {
      state.activeTab = "mutasi";
    }

    let pendingAddId = params.add ? String(params.add) : null;

    function addItemToCart(item) {
      if (!item) return;
      addItemToDraftCart(state, item);
      renderCartOnly();
    }

    function calcEstimatedStock(entry) {
      const qty = parseNum(entry.qty);
      if (!Number.isFinite(qty)) return null;
      if (state.jenis === "MASUK") return entry.stok_saat_ini + qty;
      if (state.jenis === "KELUAR") return entry.stok_saat_ini - qty;
      if (entry.mode === "SET_FISIK") return qty;
      return entry.stok_saat_ini + qty;
    }

    function loadCatalog(forceToast) {
      return fetchSharedCatalog(forceToast, function () {
        if (!document.getElementById("sm-root")) return;
        if (pendingAddId) {
          const picked = findCatalogById(pendingAddId);
          pendingAddId = null;
          if (picked) {
            addItemToDraftCart(state, picked);
            try {
              window.history.replaceState(null, "", "#/stok-masuk");
            } catch (e) {}
          }
        }
        if (state.activeTab === "mutasi") {
          renderSearchResultsOnly();
          renderCartOnly();
        }
      });
    }

    function loadHistory() {
      if (!Supa.isConfigured()) {
        state.historyError = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        if (document.getElementById("sm-root")) renderTabBody();
        return;
      }
      state.historyLoading = true;
      state.historyError = null;
      if (document.getElementById("sm-root") && state.activeTab === "riwayat") {
        renderTabBody();
      }

      const client = Supa.getClient();
      client
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, sumber_transaksi, status, catatan, created_at, telegram_sent_at")
        .in("jenis", ["MASUK", "KELUAR", "PENYESUAIAN"])
        .order("created_at", { ascending: false })
        .limit(25)
        .then(function (res) {
          if (res.error) {
            state.historyLoading = false;
            state.historyError = res.error.message;
            if (document.getElementById("sm-root") && state.activeTab === "riwayat") renderTabBody();
            return;
          }
          const rows = res.data || [];
          if (rows.length === 0) {
            state.historyRows = [];
            state.historyLoading = false;
            if (document.getElementById("sm-root") && state.activeTab === "riwayat") renderTabBody();
            return;
          }
          const ids = rows.map(function (r) { return r.id; });
          return client
            .from("bukti_verifikasi_stok")
            .select("transaksi_id, status_ttd, signature_mode, pdf_sha256, error_terakhir")
            .in("transaksi_id", ids)
            .then(function (bRes) {
              const map = {};
              if (bRes && !bRes.error && bRes.data) {
                for (let i = 0; i < bRes.data.length; i++) {
                  map[bRes.data[i].transaksi_id] = bRes.data[i];
                }
              }
              state.historyRows = rows.map(function (r) {
                return Object.assign({}, r, { bukti: map[r.id] || null });
              });
              state.historyLoading = false;
              if (document.getElementById("sm-root") && state.activeTab === "riwayat") renderTabBody();
            });
        });
    }

    function runFinalizePdf(transaksiId, targetBtn) {
      if (targetBtn) {
        targetBtn.disabled = true;
        targetBtn.innerHTML = '<span class="spinner spinner-sm"></span><span>Membuat PDF...</span>';
      }
      return Supa.callEdgeFunction("finalisasi-bukti-stok", {
        body: { transaksi_id: transaksiId }
      }).then(function (res) {
        if (targetBtn) {
          targetBtn.disabled = false;
          targetBtn.innerHTML = UI.icon("shield") + "<span>Terbitkan PDF</span>";
        }
        if (!res.ok) {
          UI.toast("Finalisasi PDF gagal: " + (res.error || "Periksa log server."), "error", 5000);
          return { ok: false, error: res.error, data: res.data };
        }
        const statusTtd = (res.data && res.data.status_ttd) || "SIGNED";
        if (statusTtd === "MENUNGGU_TTD_PSRE") {
          UI.toast("Dokumen dikirim ke PSrE (MENUNGGU_TTD_PSRE).", "info", 4500);
        } else {
          UI.toast("Bukti PDF selesai diterbitkan (" + statusTtd + ").", "success", 3800);
        }
        return { ok: true, data: res.data };
      });
    }

    function renderSearchResultsOnly() {
      const box = document.getElementById("sm-search-results");
      if (!box) return;
      if (sharedCatalog.error) {
        box.innerHTML = UI.renderErrorCard("Gagal memuat master barang", sharedCatalog.error);
        return;
      }
      if (!sharedCatalog.loaded) {
        box.innerHTML = '<div class="text-muted" style="padding:10px 0;">Memuat katalog barang...</div>';
        return;
      }
      const q = state.searchQuery.trim().toLowerCase();
      const filtered = sharedCatalog.items.filter(function (it) {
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
            const isLow = it.stok_saat_ini <= it.stok_minimum;
            return (
              '<button type="button" class="btn btn-outline" data-add-id="' + UI.escapeHtml(it.id) + '" style="flex-direction:column;align-items:flex-start;text-align:left;padding:10px;min-height:auto;">' +
                '<span style="font-weight:700;font-size:13px;color:var(--slate-900);">' + UI.escapeHtml(it.nama_barang) + "</span>" +
                '<span class="mono" style="font-size:11px;color:var(--slate-500);">' + UI.escapeHtml(it.sku) + (it.barcode_sku ? " | " + UI.escapeHtml(it.barcode_sku) : "") + "</span>" +
                '<span style="font-size:11.5px;margin-top:2px;color:' + (isLow ? "var(--rose-text)" : "var(--emerald-800)") + ';font-weight:700;">Stok: ' + UI.escapeHtml(UI.formatNumber(it.stok_saat_ini)) + " " + UI.escapeHtml(it.satuan) + (isLow ? " (Menipis)" : "") + "</span>" +
              "</button>"
            );
          }).join("") +
        "</div>";

      box.querySelectorAll("[data-add-id]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const item = findCatalogById(btn.getAttribute("data-add-id"));
          addItemToCart(item);
        });
      });
    }

    function renderCartOnly() {
      const box = document.getElementById("sm-cart-box");
      const bar = document.getElementById("sm-bar-summary");
      if (!box) return;

      if (bar) {
        bar.textContent = state.cart.length + " jenis barang dipilih (" + state.jenis + ")";
      }

      if (state.cart.length === 0) {
        box.innerHTML = UI.renderEmpty(
          "Daftar mutasi masih kosong",
          "Pilih barang dari kotak pencarian di atas atau scan kode barcode dengan scanner USB."
        );
        return;
      }

      box.innerHTML = state.cart.map(function (entry, idx) {
        const est = calcEstimatedStock(entry);
        const willBeMinus = est !== null && est < 0;
        const estText = est === null
          ? "-"
          : UI.formatNumber(entry.stok_saat_ini) + " -> " + UI.formatNumber(est) + " " + entry.satuan;

        return (
          '<div style="border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:12px;margin-bottom:10px;background:' + (willBeMinus ? "var(--rose-bg)" : "#ffffff") + ';">' +
            '<div class="flex items-center justify-between gap-2">' +
              "<div>" +
                '<div style="font-weight:700;font-size:14px;">' + UI.escapeHtml(entry.nama_barang) + "</div>" +
                '<div class="mono text-sm" style="color:var(--slate-500);">' + UI.escapeHtml(entry.sku) + " | Stok kini: " + UI.escapeHtml(UI.formatNumber(entry.stok_saat_ini)) + " " + UI.escapeHtml(entry.satuan) + "</div>" +
              "</div>" +
              '<button type="button" class="btn btn-outline btn-sm" data-rm-idx="' + idx + '" style="color:var(--rose-text);border-color:var(--rose-border);">Hapus</button>' +
            "</div>" +
            '<div class="flex flex-wrap items-center gap-2 mt-2">' +
              (state.jenis === "PENYESUAIAN"
                ? '<div style="min-width:140px;flex:1;">' +
                    '<label class="form-label" style="font-size:11.5px;">Mode Penyesuaian</label>' +
                    '<select class="form-control" data-mode-idx="' + idx + '" style="min-height:38px;">' +
                      '<option value="SET_FISIK"' + (entry.mode === "SET_FISIK" ? " selected" : "") + ">SET_FISIK (angka akhir)</option>" +
                      '<option value="DELTA"' + (entry.mode === "DELTA" ? " selected" : "") + ">DELTA (+/- selisih)</option>" +
                    "</select>" +
                  "</div>"
                : "") +
              '<div style="min-width:155px;flex:1;">' +
                '<label class="form-label" style="font-size:11.5px;">' + (state.jenis === "PENYESUAIAN" && entry.mode === "SET_FISIK" ? "Stok Fisik Akhir" : (state.jenis === "PENYESUAIAN" ? "Selisih (+/-)" : "Qty")) + " (" + UI.escapeHtml(entry.satuan) + ")</label>" +
                '<div class="flex gap-2">' +
                  '<button type="button" class="btn btn-outline btn-sm" data-step-idx="' + idx + '" data-delta="-1" style="min-width:38px;min-height:38px;">-</button>' +
                  '<input type="text" inputmode="decimal" class="form-control" data-qty-idx="' + idx + '" value="' + UI.escapeHtml(entry.qty) + '" style="min-height:38px;text-align:center;font-weight:700;">' +
                  '<button type="button" class="btn btn-outline btn-sm" data-step-idx="' + idx + '" data-delta="1" style="min-width:38px;min-height:38px;">+</button>' +
                "</div>" +
              "</div>" +
              '<div style="min-width:160px;flex:1.2;">' +
                '<label class="form-label" style="font-size:11.5px;">Catatan Item (opsional)</label>' +
                '<input type="text" class="form-control" data-note-idx="' + idx + '" value="' + UI.escapeHtml(entry.catatan_selisih) + '" placeholder="Mis. dus rusak / nomor batch" style="min-height:38px;">' +
              "</div>" +
            "</div>" +
            '<div class="mt-2 flex items-center justify-between flex-wrap gap-2">' +
              '<span class="badge ' + (willBeMinus ? "badge-rose" : "badge-emerald") + '">Estimasi: ' + UI.escapeHtml(estText) + "</span>" +
              (willBeMinus && !state.izinStokMinus
                ? '<span style="font-size:11.5px;color:var(--rose-text);font-weight:600;">Stok akan minus! Aktifkan izin stok minus bila memang disengaja.</span>'
                : "") +
            "</div>" +
          "</div>"
        );
      }).join("");

      box.querySelectorAll("[data-rm-idx]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.cart.splice(Number(btn.getAttribute("data-rm-idx")), 1);
          renderCartOnly();
        });
      });

      box.querySelectorAll("[data-mode-idx]").forEach(function (sel) {
        sel.addEventListener("change", function () {
          const i = Number(sel.getAttribute("data-mode-idx"));
          state.cart[i].mode = sel.value;
          state.cart[i].qty = sel.value === "SET_FISIK" ? String(state.cart[i].stok_saat_ini) : "0";
          renderCartOnly();
        });
      });

      box.querySelectorAll("[data-step-idx]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const i = Number(btn.getAttribute("data-step-idx"));
          const d = Number(btn.getAttribute("data-delta"));
          const cur = parseNum(state.cart[i].qty);
          let next = (Number.isFinite(cur) ? cur : 0) + d;
          if (state.jenis !== "PENYESUAIAN" || state.cart[i].mode === "SET_FISIK") {
            if (next < 0) next = 0;
          }
          state.cart[i].qty = String(Number(next.toFixed(2)));
          renderCartOnly();
        });
      });

      box.querySelectorAll("[data-qty-idx]").forEach(function (inp) {
        inp.addEventListener("change", function () {
          const i = Number(inp.getAttribute("data-qty-idx"));
          state.cart[i].qty = inp.value;
          renderCartOnly();
        });
        inp.addEventListener("input", function () {
          const i = Number(inp.getAttribute("data-qty-idx"));
          state.cart[i].qty = inp.value;
        });
      });

      box.querySelectorAll("[data-note-idx]").forEach(function (inp) {
        inp.addEventListener("input", function () {
          const i = Number(inp.getAttribute("data-note-idx"));
          state.cart[i].catatan_selisih = inp.value;
        });
      });
    }

    function submitMutasi() {
      if (state.submitting) return;
      if (!Supa.isConfigured()) {
        UI.toast("SUPABASE_ANON_KEY belum diisi pada js/config.js.", "error");
        return;
      }
      if (state.cart.length === 0) {
        UI.toast("Pilih minimal 1 barang terlebih dahulu.", "warning");
        return;
      }

      const tujuan = state.tujuanCabang.trim() || defaultCabang;
      const catatan = state.catatan.trim();
      const payloadItems = [];
      let adaMinus = false;

      for (let i = 0; i < state.cart.length; i++) {
        const entry = state.cart[i];
        const q = parseNum(entry.qty);
        if (!Number.isFinite(q)) {
          UI.toast("Angka qty untuk " + entry.nama_barang + " tidak valid.", "warning");
          return;
        }
        if (state.jenis === "MASUK" || state.jenis === "KELUAR") {
          if (q <= 0) {
            UI.toast("Qty " + entry.nama_barang + " wajib lebih dari 0.", "warning");
            return;
          }
        } else if (entry.mode === "SET_FISIK" && q < 0) {
          UI.toast("Stok fisik akhir " + entry.nama_barang + " tidak boleh negatif.", "warning");
          return;
        } else if (entry.mode === "DELTA" && q === 0) {
          UI.toast("Selisih DELTA untuk " + entry.nama_barang + " tidak boleh 0.", "warning");
          return;
        }
        const est = calcEstimatedStock(entry);
        if (est !== null && est < 0) adaMinus = true;

        payloadItems.push({
          barang_id: entry.barang_id,
          qty: q,
          mode: state.jenis === "PENYESUAIAN" ? entry.mode : "DELTA",
          catatan_selisih: entry.catatan_selisih.trim() || null
        });
      }

      if (adaMinus && !state.izinStokMinus) {
        UI.toast("Ada barang dengan estimasi stok minus. Koreksi qty atau aktifkan izin stok minus.", "warning", 4500);
        return;
      }

      const summaryHtml =
        "<p>Jenis mutasi: <strong>" + UI.escapeHtml(state.jenis) + "</strong><br>" +
        "Cabang asal: <strong>" + UI.escapeHtml(defaultCabang) + "</strong><br>" +
        "Tujuan / ket.: <strong>" + UI.escapeHtml(tujuan) + "</strong><br>" +
        "Jumlah item: <strong>" + payloadItems.length + " jenis barang</strong></p>" +
        (adaMinus ? '<div class="alert-banner danger" style="margin-top:8px;">Perhatian: Izin stok minus aktif untuk transaksi ini.</div>' : "") +
        '<p class="form-hint mt-2 mb-0">Mutasi langsung akan memperbarui master_barang dan langsung mencatat log_mutasi_stok.</p>';

      UI.confirmModal({
        title: "Konfirmasi Simpan Mutasi",
        htmlMessage: summaryHtml,
        confirmText: "Simpan Mutasi"
      }).then(function (yes) {
        if (!yes) return;
        state.submitting = true;
        const submitBtn = document.getElementById("sm-btn-submit");
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.innerHTML = '<span class="spinner spinner-sm"></span><span>Menyimpan...</span>';
        }

        Supa.invokeRpc("rpc_mutasi_langsung", {
          p_jenis: state.jenis,
          p_tujuan_cabang: tujuan,
          p_catatan: catatan || null,
          p_items: payloadItems,
          p_izin_stok_minus: Boolean(state.izinStokMinus)
        }).then(function (rpcRes) {
          if (rpcRes.error) {
            state.submitting = false;
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.innerHTML = UI.icon("check") + "<span>Simpan Mutasi</span>";
            }
            UI.toast("Gagal menyimpan mutasi: " + rpcRes.error.message, "error", 5500);
            return;
          }

          const row = unwrapRpcRow(rpcRes.data) || {};
          const trxId = row.transaksi_id || row.id || null;
          const noBukti = row.nomor_bukti || "-";

          state.lastResult = {
            transaksi_id: trxId,
            nomor_bukti: noBukti,
            jenis: state.jenis,
            status: row.status || "SELESAI",
            pdf_attempted: false,
            pdf_ok: false,
            pdf_status: null,
            pdf_error: null,
            signed_url: null
          };
          state.cart = [];
          state.catatan = "";
          state.izinStokMinus = false;
          UI.toast("Mutasi " + noBukti + " berhasil disimpan!", "success", 3800);

          const finish = function () {
            state.submitting = false;
            loadCatalog(false);
            if (document.getElementById("sm-root")) renderTabBody();
          };

          if (state.autoFinalizePdf && trxId) {
            state.lastResult.pdf_attempted = true;
            if (submitBtn) {
              submitBtn.innerHTML = '<span class="spinner spinner-sm"></span><span>Menerbitkan PDF...</span>';
            }
            runFinalizePdf(trxId, null).then(function (pdfRes) {
              state.lastResult.pdf_ok = pdfRes.ok;
              state.lastResult.pdf_status = (pdfRes.data && pdfRes.data.status_ttd) || null;
              state.lastResult.signed_url = (pdfRes.data && pdfRes.data.signed_url) || null;
              state.lastResult.pdf_error = pdfRes.ok ? null : (pdfRes.error || "Gagal menerbitkan PDF.");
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
              '<div style="font-weight:800;color:var(--emerald-900);">Mutasi Berhasil Disimpan</div>' +
              '<div class="mono" style="font-size:13px;">No. Bukti: <strong>' + UI.escapeHtml(r.nomor_bukti) + "</strong> | Jenis: " + UI.escapeHtml(r.jenis) + "</div>" +
              (r.pdf_attempted
                ? (r.pdf_ok
                    ? '<div class="text-sm mt-2" style="color:var(--emerald-800);">Bukti PDF: <strong>' + UI.escapeHtml(r.pdf_status || "SIGNED") + "</strong></div>"
                    : '<div class="text-sm mt-2" style="color:var(--rose-text);">Mutasi stok sudah tersimpan, tetapi finalisasi PDF gagal: ' + UI.escapeHtml(r.pdf_error || "-") + "</div>")
                : '<div class="text-sm mt-2" style="color:var(--slate-700);">Finalisasi PDF belum dijalankan.</div>') +
            "</div>" +
            '<div class="flex flex-wrap gap-2">' +
              (r.signed_url
                ? '<a class="btn btn-primary btn-sm" href="' + UI.escapeHtml(r.signed_url) + '" target="_blank" rel="noopener">Unduh PDF</a>'
                : "") +
              (!r.pdf_ok && r.transaksi_id
                ? '<button type="button" class="btn btn-primary btn-sm" id="sm-btn-retry-pdf">' + UI.icon("shield") + "<span>Terbitkan / Ulangi PDF</span></button>"
                : "") +
              '<button type="button" class="btn btn-outline btn-sm" id="sm-btn-goto-arsip">Buka Arsip</button>' +
              '<button type="button" class="btn btn-outline btn-sm" id="sm-btn-close-result">Tutup</button>' +
            "</div>" +
          "</div>" +
        "</div>"
      );
    }

    function renderMutasiTab(mount) {
      mount.innerHTML =
        renderLastResultBanner() +
        '<div class="card">' +
          '<div class="card-header"><div><h3 class="card-title">Detail Mutasi Langsung</h3><p class="card-sub">Cabang asal otomatis dari profil aktif: <strong>' + UI.escapeHtml(defaultCabang) + "</strong></p></div></div>" +
          '<div class="flex flex-wrap gap-2" style="margin-bottom:12px;">' +
            ["MASUK", "KELUAR", "PENYESUAIAN"].map(function (j) {
              const active = state.jenis === j;
              return '<button type="button" class="btn ' + (active ? "btn-primary" : "btn-outline") + ' btn-sm" data-jenis="' + j + '">' + j + "</button>";
            }).join("") +
          "</div>" +
          '<div class="flex flex-wrap gap-3">' +
            '<div class="form-group" style="flex:1;min-width:200px;">' +
              '<label class="form-label" for="sm-tujuan">' + (state.jenis === "MASUK" ? "Sumber / Tujuan Cabang" : "Tujuan / Keterangan Cabang") + "</label>" +
              '<input id="sm-tujuan" class="form-control" type="text" list="sm-tujuan-list" value="' + UI.escapeHtml(state.tujuanCabang) + '" placeholder="Mis. blimi / supplier / vip">' +
              '<datalist id="sm-tujuan-list"><option value="blimi"><option value="vip"><option value="supplier"><option value="retur"><option value="opname"></datalist>' +
            "</div>" +
            '<div class="form-group" style="flex:1.4;min-width:220px;">' +
              '<label class="form-label" for="sm-catatan">Catatan Mutasi</label>' +
              '<input id="sm-catatan" class="form-control" type="text" value="' + UI.escapeHtml(state.catatan) + '" placeholder="Contoh: Barang datang PO #12 / Opname akhir bulan">' +
            "</div>" +
          "</div>" +
          '<div class="flex flex-wrap items-center gap-3">' +
            '<label class="flex items-center gap-2 text-sm" style="cursor:pointer;">' +
              '<input type="checkbox" id="sm-auto-pdf"' + (state.autoFinalizePdf ? " checked" : "") + ">" +
              "<span>Otomatis terbitkan bukti PDF &amp; distribusi Telegram/Drive</span>" +
            "</label>" +
            (state.jenis !== "MASUK"
              ? '<label class="flex items-center gap-2 text-sm" style="cursor:pointer;color:var(--rose-text);">' +
                  '<input type="checkbox" id="sm-allow-minus"' + (state.izinStokMinus ? " checked" : "") + ">" +
                  "<span>Izinkan stok minus (darurat)</span>" +
                "</label>"
              : "") +
          "</div>" +
        "</div>" +
        '<div class="card">' +
          '<div class="card-header">' +
            "<div><h3 class=\"card-title\">Pilih Barang</h3><p class=\"card-sub\">Ketik nama/SKU atau scan barcode (tekan Enter untuk tambah cepat)</p></div>" +
            '<div class="flex gap-2">' +
              '<button type="button" class="btn btn-outline btn-sm" id="sm-btn-reload-cat">' + UI.icon("refresh") + "<span>Segarkan</span></button>" +
              '<button type="button" class="btn btn-soft btn-sm" id="sm-btn-new-item">+ Barang</button>' +
            "</div>" +
          "</div>" +
          '<input id="sm-search" class="form-control" type="search" value="' + UI.escapeHtml(state.searchQuery) + '" placeholder="Cari nama barang, SKU, atau barcode...">' +
          '<div id="sm-search-results"></div>' +
        "</div>" +
        '<div class="card">' +
          '<div class="card-header"><div><h3 class="card-title">Daftar Item Mutasi</h3><p class="card-sub">Periksa jumlah dan estimasi stok akhir sebelum menyimpan</p></div></div>' +
          '<div id="sm-cart-box"></div>' +
        "</div>" +
        '<div class="floating-action-bar items-center justify-between flex-wrap">' +
          '<div id="sm-bar-summary" style="font-size:13px;font-weight:700;color:var(--emerald-900);"></div>' +
          '<button type="button" class="btn btn-primary" id="sm-btn-submit">' + UI.icon("check") + "<span>Simpan Mutasi</span></button>" +
        "</div>";

      // Event bindings
      mount.querySelectorAll("[data-jenis]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const next = btn.getAttribute("data-jenis");
          if (state.jenis === next) return;
          state.jenis = next;
          if (next === "MASUK") state.izinStokMinus = false;
          for (let i = 0; i < state.cart.length; i++) {
            if (next === "PENYESUAIAN") {
              state.cart[i].mode = "SET_FISIK";
              state.cart[i].qty = String(state.cart[i].stok_saat_ini);
            } else {
              state.cart[i].mode = "DELTA";
              if (parseNum(state.cart[i].qty) <= 0) state.cart[i].qty = "1";
            }
          }
          renderTabBody();
        });
      });

      document.getElementById("sm-tujuan").addEventListener("input", function (e) {
        state.tujuanCabang = e.target.value;
      });
      document.getElementById("sm-catatan").addEventListener("input", function (e) {
        state.catatan = e.target.value;
      });
      document.getElementById("sm-auto-pdf").addEventListener("change", function (e) {
        state.autoFinalizePdf = e.target.checked;
      });
      const allowMinusEl = document.getElementById("sm-allow-minus");
      if (allowMinusEl) {
        allowMinusEl.addEventListener("change", function (e) {
          state.izinStokMinus = e.target.checked;
          renderCartOnly();
        });
      }

      const searchEl = document.getElementById("sm-search");
      const debouncedSearch = UI.debounce(function () {
        renderSearchResultsOnly();
      }, 150);
      searchEl.addEventListener("input", function (e) {
        state.searchQuery = e.target.value;
        debouncedSearch();
      });
      searchEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          const key = state.searchQuery.trim().toLowerCase();
          if (!key) return;
          const exact = sharedCatalog.items.filter(function (it) {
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

      document.getElementById("sm-btn-reload-cat").addEventListener("click", function () {
        loadCatalog(true);
      });
      document.getElementById("sm-btn-new-item").addEventListener("click", function () {
        openAddBarangModal(function () {
          if (document.getElementById("sm-root") && state.activeTab === "mutasi") {
            renderSearchResultsOnly();
          }
        });
      });
      document.getElementById("sm-btn-submit").addEventListener("click", submitMutasi);

      const retryBtn = document.getElementById("sm-btn-retry-pdf");
      if (retryBtn && state.lastResult && state.lastResult.transaksi_id) {
        retryBtn.addEventListener("click", function () {
          runFinalizePdf(state.lastResult.transaksi_id, retryBtn).then(function (pdfRes) {
            state.lastResult.pdf_attempted = true;
            state.lastResult.pdf_ok = pdfRes.ok;
            state.lastResult.pdf_status = (pdfRes.data && pdfRes.data.status_ttd) || null;
            state.lastResult.signed_url = (pdfRes.data && pdfRes.data.signed_url) || null;
            state.lastResult.pdf_error = pdfRes.ok ? null : (pdfRes.error || "Gagal menerbitkan PDF.");
            renderTabBody();
          });
        });
      }
      const goArsip = document.getElementById("sm-btn-goto-arsip");
      if (goArsip) goArsip.addEventListener("click", function () { ctx.navigate("/arsip"); });
      const closeRes = document.getElementById("sm-btn-close-result");
      if (closeRes) {
        closeRes.addEventListener("click", function () {
          state.lastResult = null;
          renderTabBody();
        });
      }

      renderSearchResultsOnly();
      renderCartOnly();
    }

    function renderRiwayatTab(mount) {
      mount.innerHTML =
        '<div class="card">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">Riwayat Mutasi Terbaru</h3><p class="card-sub">25 transaksi terakhir beserta status bukti PDF</p></div>' +
            '<button type="button" class="btn btn-outline btn-sm" id="hist-refresh">' + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
          "</div>" +
          (state.historyError
            ? UI.renderErrorCard("Gagal memuat riwayat", state.historyError)
            : state.historyLoading
              ? UI.renderLoading("Memuat riwayat mutasi...")
              : state.historyRows.length === 0
                ? UI.renderEmpty("Belum ada riwayat mutasi", "Simpan mutasi pertama pada tab Input Mutasi.")
                : '<div class="table-wrap"><table class="data-table">' +
                    "<thead><tr><th>No. Bukti</th><th>Jenis</th><th>Tujuan</th><th>Status</th><th>Bukti PDF</th><th>Waktu</th><th>Aksi</th></tr></thead>" +
                    "<tbody>" +
                      state.historyRows.map(function (r) {
                        const buktiStatus = r.bukti ? r.bukti.status_ttd : null;
                        const canFinalize = r.status === "SELESAI" && (!buktiStatus || buktiStatus === "GAGAL_TTD");
                        return (
                          "<tr>" +
                            '<td class="mono"><strong>' + UI.escapeHtml(r.nomor_bukti) + "</strong>" + (r.catatan ? '<div class="text-sm" style="color:var(--slate-500);">' + UI.escapeHtml(r.catatan) + "</div>" : "") + "</td>" +
                            "<td>" + UI.escapeHtml(r.jenis) + "</td>" +
                            "<td>" + UI.escapeHtml(r.tujuan_cabang) + "</td>" +
                            "<td>" + UI.renderStatusBadge(r.status) + "</td>" +
                            "<td>" + (buktiStatus ? UI.renderStatusBadge(buktiStatus) : '<span class="badge badge-slate">Belum Ada</span>') + "</td>" +
                            '<td class="text-sm">' + UI.escapeHtml(UI.formatWitaDateTime(r.created_at)) + "</td>" +
                            "<td>" +
                              (canFinalize
                                ? '<button type="button" class="btn btn-primary btn-sm" data-fin-id="' + UI.escapeHtml(r.id) + '">Terbitkan PDF</button>'
                                : (buktiStatus === "SIGNED"
                                    ? '<button type="button" class="btn btn-outline btn-sm" data-go-arsip="1">Arsip</button>'
                                    : "-")) +
                            "</td>" +
                          "</tr>"
                        );
                      }).join("") +
                    "</tbody>" +
                  "</table></div>") +
        "</div>";

      document.getElementById("hist-refresh").addEventListener("click", loadHistory);
      mount.querySelectorAll("[data-fin-id]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          runFinalizePdf(btn.getAttribute("data-fin-id"), btn).then(function () {
            loadHistory();
          });
        });
      });
      mount.querySelectorAll("[data-go-arsip]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          ctx.navigate("/arsip");
        });
      });
    }

    function renderTabBody() {
      const body = document.getElementById("sm-tab-body");
      if (!body) return;
      if (state.activeTab === "mutasi") renderMutasiTab(body);
      else renderRiwayatTab(body);
    }

    function renderShell() {
      container.innerHTML =
        '<div id="sm-root">' +
          '<div class="flex flex-wrap gap-2" style="margin-bottom:14px;">' +
            '<button type="button" class="btn ' + (state.activeTab === "mutasi" ? "btn-primary" : "btn-outline") + ' btn-sm" data-tab="mutasi">' + UI.icon("inbox") + "<span>Input Mutasi</span></button>" +
            '<button type="button" class="btn ' + (state.activeTab === "riwayat" ? "btn-primary" : "btn-outline") + ' btn-sm" data-tab="riwayat">' + UI.icon("archive") + "<span>Riwayat Mutasi</span></button>" +
          "</div>" +
          '<div id="sm-tab-body"></div>' +
        "</div>";

      container.querySelectorAll("[data-tab]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.activeTab = btn.getAttribute("data-tab");
          renderShell();
          if (state.activeTab === "riwayat") loadHistory();
        });
      });

      renderTabBody();
    }

    renderShell();
    if (state.activeTab === "riwayat") loadHistory();
    loadCatalog(false);
  }

  let katalogMountSeq = 0;
  let katalogRealtimeCleanup = null;

  function renderKatalogView(container, ctx) {
    if (typeof katalogRealtimeCleanup === "function") {
      try { katalogRealtimeCleanup(); } catch (e) {}
      katalogRealtimeCleanup = null;
    }
    const mountToken = ++katalogMountSeq;
    const profile = ctx.profile;
    const draft = getDraftForProfile(profile);

    const mediaIsMgr = Auth.isManager ? Auth.isManager() : Boolean(profile && (profile.role === "kepala_gudang" || profile.role === "owner"));
    const mediaCanManage = Boolean(profile && ["staf", "kepala_gudang", "owner"].indexOf(profile.role) !== -1);
    const mediaBusyMap = {};
    const MEDIA_FOLDER_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

    function isSafeDriveFolderUrl(url) {
      return /^https:\/\/drive\.google\.com\/drive\/folders\/[A-Za-z0-9_-]+/i.test(String(url || "").trim());
    }

    function ensureAndOpenMediaFolder(item, forceRecheck) {
      if (!item || !item.id || mediaBusyMap[item.id]) return;
      if (!mediaCanManage) {
        UI.toast("Hanya staf, Kepala Gudang, atau Owner yang dapat membuat folder media baru.", "warning", 3500);
        return;
      }
      if (!Supa.isConfigured()) {
        UI.toast("SUPABASE_ANON_KEY belum diisi pada js/config.js.", "error");
        return;
      }

      // Buka tab kosong secara sinkron saat klik agar tidak diblokir pop-up blocker
      let popupWin = null;
      try {
        popupWin = window.open("about:blank", "_blank");
        if (popupWin) {
          try {
            popupWin.document.title = "Membuka Folder Media...";
            popupWin.document.body.innerHTML =
              '<p style="font-family:system-ui,sans-serif;padding:24px;color:#334155;">Menyiapkan folder Google Drive untuk <strong>' +
              UI.escapeHtml(item.sku + " - " + item.nama_barang) +
              "</strong>...</p>";
          } catch (e) {}
        }
      } catch (e) {
        popupWin = null;
      }

      mediaBusyMap[item.id] = true;
      renderKatalogTableOnly();

      Supa.callEdgeFunction("media-folder-barang", {
        body: {
          barang_id: item.id,
          force_recheck: Boolean(forceRecheck)
        }
      }).then(function (res) {
        delete mediaBusyMap[item.id];
        const data = res && res.data ? res.data : {};
        const folderUrl = isSafeDriveFolderUrl(data.folder_url) ? String(data.folder_url).trim() : "";

        if (!res.ok || !folderUrl) {
          if (popupWin && !popupWin.closed) {
            try { popupWin.close(); } catch (e) {}
          }
          UI.toast("Gagal menyiapkan folder media: " + ((res && res.error) || data.error || "Periksa koneksi / Apps Script."), "error", 5500);
          renderKatalogTableOnly();
          return;
        }

        item.media_folder_id = String(data.folder_id || "");
        item.media_folder_url = folderUrl;
        item.media_folder_name = String(data.folder_name || "");
        renderKatalogTableOnly();

        if (popupWin && !popupWin.closed) {
          popupWin.location.replace(folderUrl);
          try { popupWin.opener = null; } catch (e) {}
        } else {
          window.open(folderUrl, "_blank", "noopener");
          UI.toast("Folder media siap. Klik Buka Media bila tab baru terblokir.", "info", 4200);
        }

        if (data.created) {
          UI.toast("Folder media " + item.sku + " berhasil dibuat di Google Drive.", "success", 3200);
        }
        if (data.share_warning) {
          UI.toast("Folder dibuat, catatan akses: " + data.share_warning, "warning", 5500);
        }
      }).catch(function (err) {
        delete mediaBusyMap[item.id];
        if (popupWin && !popupWin.closed) {
          try { popupWin.close(); } catch (e) {}
        }
        UI.toast("Gagal menyiapkan folder media: " + ((err && err.message) || "Koneksi bermasalah."), "error", 5000);
        renderKatalogTableOnly();
      });
    }

    function renderMediaCellHtml(it) {
      const hasUrl = isSafeDriveFolderUrl(it.media_folder_url);
      const isBusy = Boolean(mediaBusyMap[it.id]);
      if (hasUrl) {
        return (
          '<div class="flex items-center gap-1" style="flex-wrap:nowrap;">' +
            '<a class="btn btn-outline btn-sm" href="' + UI.escapeHtml(it.media_folder_url) + '" target="_blank" rel="noopener noreferrer" title="' + UI.escapeHtml(it.media_folder_name || "Buka folder media Google Drive") + '" style="white-space:nowrap;">' +
              MEDIA_FOLDER_ICON_SVG + "<span>Buka Media</span>" +
            "</a>" +
            (mediaIsMgr
              ? '<button type="button" class="btn btn-outline btn-sm" data-cat-media-sync="' + UI.escapeHtml(it.id) + '"' + (isBusy ? " disabled" : "") + ' title="Periksa ulang / buat ulang folder jika terhapus di Drive" style="min-width:28px;padding:4px 6px;">' + (isBusy ? "..." : UI.icon("refresh")) + "</button>"
              : "") +
          "</div>"
        );
      }
      if (mediaCanManage) {
        return (
          '<button type="button" class="btn btn-outline btn-sm" data-cat-media-create="' + UI.escapeHtml(it.id) + '"' + (isBusy ? " disabled" : "") + ' style="white-space:nowrap;">' +
            (isBusy ? "Membuat..." : (MEDIA_FOLDER_ICON_SVG + "<span>Buat Media</span>")) +
          "</button>"
        );
      }
      return '<span class="badge badge-slate" title="Folder media belum dibuat oleh Kepala Gudang atau Staf">Belum ada</span>';
    }
    const isGuest = Auth.isGuest ? Auth.isGuest() : (ctx.role === "guest");

    function renderKatalogTableOnly() {
      const rootEl = document.getElementById("cat-root");
      const wrap = document.getElementById("cat-table-wrap");
      const elTotal = document.getElementById("cat-kpi-total");
      const elHint = document.getElementById("cat-kpi-hint");
      const elLow = document.getElementById("cat-kpi-low");
      if (!rootEl || !wrap) return;

      const items = sharedCatalog.items;
      const totalShown = items.length;
      const totalExact = sharedCatalog.totalCount > totalShown ? sharedCatalog.totalCount : totalShown;
      const lowCount = items.filter(function (it) { return it.stok_saat_ini <= it.stok_minimum; }).length;

      if (elTotal) elTotal.textContent = sharedCatalog.loaded && !sharedCatalog.error ? UI.formatNumber(totalExact) : "-";
      if (elLow) elLow.textContent = sharedCatalog.loaded && !sharedCatalog.error ? UI.formatNumber(lowCount) : "-";
      if (elHint) {
        elHint.textContent = totalExact > totalShown
          ? "Menampilkan " + UI.formatNumber(totalShown) + " dari " + UI.formatNumber(totalExact) + " SKU"
          : "Total tersimpan di master_barang";
      }

      if (sharedCatalog.error) {
        wrap.innerHTML = UI.renderErrorCard("Gagal memuat katalog", sharedCatalog.error);
        return;
      }
      if (!sharedCatalog.loaded) {
        wrap.innerHTML = UI.renderLoading("Memuat katalog...");
        return;
      }

      const q = draft.catalogSearch.trim().toLowerCase();
      const filtered = items.filter(function (it) {
        if (draft.onlyLowStock && !(it.stok_saat_ini <= it.stok_minimum)) return false;
        if (!q) return true;
        return (
          it.nama_barang.toLowerCase().indexOf(q) !== -1 ||
          it.sku.toLowerCase().indexOf(q) !== -1 ||
          it.barcode_sku.toLowerCase().indexOf(q) !== -1
        );
      });

      if (filtered.length === 0) {
        const hasFilter = Boolean(q || draft.onlyLowStock);
        wrap.innerHTML = UI.renderEmpty(
          "Barang tidak ditemukan",
          hasFilter
            ? "Coba ubah kata kunci pencarian, matikan filter stok menipis, atau tambah barang baru."
            : "Belum ada data barang di public.master_barang.",
          hasFilter ? '<button type="button" class="btn btn-outline btn-sm" id="cat-reset-filter">Reset Pencarian</button>' : ""
        );
        const resetBtn = document.getElementById("cat-reset-filter");
        if (resetBtn) {
          resetBtn.addEventListener("click", function () {
            draft.catalogSearch = "";
            draft.onlyLowStock = false;
            const cs = document.getElementById("cat-search");
            const lo = document.getElementById("cat-low-only");
            if (cs) cs.value = "";
            if (lo) lo.checked = false;
            renderKatalogTableOnly();
          });
        }
        return;
      }

      const mutasiMap = sharedCatalog.mutasiMap || {};
      const mutasiNoteHtml = sharedCatalog.mutasiError
        ? '<div class="text-sm" style="margin-bottom:8px;padding:7px 10px;border-radius:var(--radius-sm);border:1px solid #fcd34d;background:#fffbeb;color:#92400e;">Kolom Total Masuk/Keluar belum aktif: ' + UI.escapeHtml(sharedCatalog.mutasiError) + " (jalankan sql/10_katalog_total_masuk_keluar.sql di Supabase).</div>"
        : "";

      wrap.innerHTML =
        mutasiNoteHtml +
        '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr>' +
            '<th>SKU / Barcode</th>' +
            '<th>Nama Barang</th>' +
            '<th style="text-align:right;white-space:nowrap;">Stok</th>' +
            '<th style="text-align:right;line-height:1.15;" title="Akumulasi stok masuk neto per transaksi dari log_mutasi_stok (rollback gagal PDF dinetralkan)">Total<br>Masuk</th>' +
            '<th style="text-align:right;line-height:1.15;" title="Akumulasi stok keluar neto per transaksi dari log_mutasi_stok (rollback gagal PDF dinetralkan)">Total<br>Keluar</th>' +
            '<th style="text-align:right;">Min</th>' +
            '<th>Satuan</th>' +
            '<th>Media</th>' +
            (mediaIsMgr ? "<th>Aksi</th>" : "") +
          "</tr></thead>" +
          "<tbody>" +
            filtered.map(function (it) {
              const isLow = it.stok_saat_ini <= it.stok_minimum;
              const mut = mutasiMap[String(it.id)] || { total_masuk: 0, total_keluar: 0 };
              const totMasuk = Number(mut.total_masuk || 0);
              const totKeluar = Number(mut.total_keluar || 0);
              return (
                "<tr>" +
                  '<td class="mono" data-label="SKU / Barcode"><strong>' + UI.escapeHtml(it.sku) + "</strong>" + (it.barcode_sku ? '<div class="text-sm" style="color:var(--slate-500);">' + UI.escapeHtml(it.barcode_sku) + "</div>" : "") + "</td>" +
                  '<td data-label="Nama Barang">' + UI.escapeHtml(it.nama_barang) + "</td>" +
                  '<td data-label="Stok" style="text-align:right;white-space:nowrap;"><span class="badge ' + (isLow ? "badge-rose" : "badge-emerald") + '">' + UI.escapeHtml(UI.formatNumber(it.stok_saat_ini)) + "</span></td>" +
                  '<td data-label="Total Masuk" style="text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:600;color:' + (totMasuk > 0 ? "#047857" : "var(--slate-500)") + ';">' + UI.escapeHtml(UI.formatNumber(totMasuk)) + "</td>" +
                  '<td data-label="Total Keluar" style="text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;font-weight:600;color:' + (totKeluar > 0 ? "#b45309" : "var(--slate-500)") + ';">' + UI.escapeHtml(UI.formatNumber(totKeluar)) + "</td>" +
                  '<td data-label="Min" style="text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;">' + UI.escapeHtml(UI.formatNumber(it.stok_minimum)) + "</td>" +
                  '<td data-label="Satuan" style="white-space:nowrap;">' + UI.escapeHtml(it.satuan) + "</td>" +
                  '<td data-label="Media">' + renderMediaCellHtml(it) + "</td>" +
                  (mediaIsMgr ? '<td data-label="Aksi" style="white-space:nowrap;"><button type="button" class="btn btn-soft btn-sm" style="white-space:nowrap;" data-cat-pick="' + UI.escapeHtml(it.id) + '">+ Mutasi</button></td>' : "") +
                "</tr>"
              );
            }).join("") +
          "</tbody>" +
        "</table></div>";

      wrap.querySelectorAll("[data-cat-pick]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const item = findCatalogById(btn.getAttribute("data-cat-pick"));
          if (!item) return;
          addItemToDraftCart(draft, item);
          draft.activeTab = "mutasi";
          ctx.navigate("/stok-masuk");
        });
      });

      wrap.querySelectorAll("[data-cat-media-create]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const item = findCatalogById(btn.getAttribute("data-cat-media-create"));
          ensureAndOpenMediaFolder(item, false);
        });
      });

      wrap.querySelectorAll("[data-cat-media-sync]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const item = findCatalogById(btn.getAttribute("data-cat-media-sync"));
          ensureAndOpenMediaFolder(item, true);
        });
      });
    }

    container.innerHTML =
      '<div id="cat-root">' +
        '<div class="grid-kpi" style="grid-template-columns:repeat(2,minmax(0,1fr));">' +
          '<div class="kpi-card"><div class="kpi-label">Total SKU Master</div><div class="kpi-value" id="cat-kpi-total">-</div><div class="kpi-hint" id="cat-kpi-hint">Total tersimpan di master_barang</div></div>' +
          '<div class="kpi-card rose"><div class="kpi-label">Stok Menipis</div><div class="kpi-value" id="cat-kpi-low">-</div><div class="kpi-hint">Stok &lt;= minimum</div></div>' +
        "</div>" +
        '<div class="card">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">Katalog Master Barang</h3><p class="card-sub">Data dari public.master_barang &middot; <span id="cat-rt-status" style="font-weight:600;color:var(--slate-500);">Menghubungkan live...</span></p></div>' +
            '<div class="flex flex-wrap gap-2">' +
              '<button type="button" class="btn btn-outline btn-sm" id="cat-refresh">' + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
              (isGuest ? '' : '<button type="button" class="btn btn-primary btn-sm" id="cat-add">+ Tambah Barang</button>') +
            "</div>" +
          "</div>" +
          '<div class="flex flex-wrap items-center gap-2" style="margin-bottom:12px;">' +
            '<input id="cat-search" class="form-control" type="search" style="flex:1;min-width:200px;" value="' + UI.escapeHtml(draft.catalogSearch) + '" placeholder="Cari SKU, barcode, atau nama...">' +
            '<label class="flex items-center gap-2 text-sm" style="cursor:pointer;">' +
              '<input type="checkbox" id="cat-low-only"' + (draft.onlyLowStock ? " checked" : "") + ">" +
              "<span>Hanya stok menipis</span>" +
            "</label>" +
          "</div>" +
          '<div class="form-hint" style="margin-bottom:10px;">Total Masuk &amp; Total Keluar dihitung neto per transaksi dari <span class="mono">log_mutasi_stok</span> (rollback gagal PDF dinetralkan; stok awal hasil impor belum tercatat sebagai mutasi).</div>' +
          '<div id="cat-table-wrap"></div>' +
        "</div>" +
      "</div>";

    document.getElementById("cat-refresh").addEventListener("click", function () {
      fetchSharedCatalog(true, renderKatalogTableOnly);
    });
    const catAddBtn = document.getElementById("cat-add");
    if (catAddBtn) catAddBtn.addEventListener("click", function () {
      openAddBarangModal(renderKatalogTableOnly);
    });
    const cs = document.getElementById("cat-search");
    const debouncedCatSearch = UI.debounce(renderKatalogTableOnly, 180);
    cs.addEventListener("input", function () {
      draft.catalogSearch = cs.value;
      debouncedCatSearch();
    });
    document.getElementById("cat-low-only").addEventListener("change", function (e) {
      draft.onlyLowStock = e.target.checked;
      renderKatalogTableOnly();
    });

    let rtChannel = null;
    let rtRenderTimer = null;
    let rtMutasiTimer = null;

    function scheduleMutasiSummaryRefresh() {
      if (rtMutasiTimer) clearTimeout(rtMutasiTimer);
      rtMutasiTimer = setTimeout(function () {
        rtMutasiTimer = null;
        if (!isActiveKatalogMount() || !Supa.isConfigured()) return;
        if (typeof navigator !== "undefined" && navigator.onLine === false) return;
        const client = Supa.getClient();
        if (!client) return;
        fetchMutasiSummary(client).then(function () {
          if (!isActiveKatalogMount()) return;
          scheduleKatalogRender();
        });
      }, 450);
    }
    let rtPollTimer = null;
    let rtSyncBusy = false;
    let rtHasSubscribedOnce = false;
    let rtLastUpdatedLabel = "";
    let rtCurrentState = "connecting";
    let rtDisposed = false;

    function isActiveKatalogMount() {
      return !rtDisposed && katalogMountSeq === mountToken && Boolean(document.getElementById("cat-root"));
    }

    function formatWitaNowTime() {
      try {
        return new Intl.DateTimeFormat("id-ID", {
          timeZone: "Asia/Makassar",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false
        }).format(new Date()).replace(/\./g, ":") + " WITA";
      } catch (e) {
        return "";
      }
    }

    function updateRtBadge(status, labelOverride) {
      if (status) rtCurrentState = status;
      const el = document.getElementById("cat-rt-status");
      if (!el) return;
      const timeSuffix = rtLastUpdatedLabel ? " (update " + rtLastUpdatedLabel + ")" : "";
      if (rtCurrentState === "live") {
        el.style.color = "#059669";
        el.textContent = (labelOverride || "Live Real-Time") + timeSuffix;
      } else if (rtCurrentState === "fallback") {
        el.style.color = "#d97706";
        el.textContent = (labelOverride || "Sinkron otomatis 15 dtk") + timeSuffix;
      } else if (rtCurrentState === "offline") {
        el.style.color = "#64748b";
        el.textContent = labelOverride || "Offline (mode manual)";
      } else {
        el.style.color = "#64748b";
        el.textContent = labelOverride || "Menghubungkan live...";
      }
    }

    function mapRealtimeRow(row, existing) {
      const base = existing ? Object.assign({}, existing) : {
        id: "",
        sku: "",
        barcode_sku: "",
        nama_barang: "",
        satuan: "pcs",
        stok_minimum: 0,
        stok_saat_ini: 0,
        media_folder_id: "",
        media_folder_url: "",
        media_folder_name: ""
      };
      if (row && row.id != null) base.id = String(row.id);
      if (row && Object.prototype.hasOwnProperty.call(row, "sku")) base.sku = String(row.sku || "");
      if (row && Object.prototype.hasOwnProperty.call(row, "barcode_sku")) base.barcode_sku = String(row.barcode_sku || "");
      if (row && Object.prototype.hasOwnProperty.call(row, "nama_barang")) base.nama_barang = String(row.nama_barang || "");
      if (row && Object.prototype.hasOwnProperty.call(row, "satuan")) base.satuan = String(row.satuan || "pcs");
      if (row && Object.prototype.hasOwnProperty.call(row, "stok_minimum")) {
        const mn = Number(row.stok_minimum);
        base.stok_minimum = Number.isFinite(mn) ? mn : 0;
      }
      if (row && Object.prototype.hasOwnProperty.call(row, "stok_saat_ini")) {
        const st = Number(row.stok_saat_ini);
        base.stok_saat_ini = Number.isFinite(st) ? st : 0;
      }
      if (row && Object.prototype.hasOwnProperty.call(row, "media_folder_id")) base.media_folder_id = String(row.media_folder_id || "");
      if (row && Object.prototype.hasOwnProperty.call(row, "media_folder_url")) base.media_folder_url = String(row.media_folder_url || "");
      if (row && Object.prototype.hasOwnProperty.call(row, "media_folder_name")) base.media_folder_name = String(row.media_folder_name || "");
      return base;
    }

    function scheduleKatalogRender() {
      if (rtRenderTimer) clearTimeout(rtRenderTimer);
      rtRenderTimer = setTimeout(function () {
        rtRenderTimer = null;
        if (!isActiveKatalogMount()) {
          cleanupRealtime();
          return;
        }
        renderKatalogTableOnly();
        updateRtBadge(rtCurrentState);
      }, 120);
    }

    function sortCatalogItems(list) {
      list.sort(function (a, b) {
        return String(a.nama_barang || "").localeCompare(String(b.nama_barang || ""), "id", { sensitivity: "base" });
      });
    }

    function silentRefreshCatalog() {
      if (!isActiveKatalogMount() || !Supa.isConfigured() || rtSyncBusy) return;
      if (!sharedCatalog.loaded) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        updateRtBadge("offline");
        return;
      }
      const client = Supa.getClient();
      if (!client) return;

      rtSyncBusy = true;
      const pMaster = client
        .from("master_barang")
        .select("id, sku, barcode_sku, nama_barang, satuan, stok_minimum, stok_saat_ini, media_folder_id, media_folder_url, media_folder_name", { count: "exact" })
        .order("nama_barang", { ascending: true })
        .range(0, 999);
      const pMutasi = fetchMutasiSummary(client);

      Promise.all([pMaster, pMutasi]).then(function (pair) {
        rtSyncBusy = false;
        const res = pair[0];
        if (!isActiveKatalogMount()) {
          cleanupRealtime();
          return;
        }
        if (!res || res.error || !Array.isArray(res.data)) return;
        const oldById = {};
        for (let i = 0; i < sharedCatalog.items.length; i++) {
          oldById[String(sharedCatalog.items[i].id)] = sharedCatalog.items[i];
        }
        sharedCatalog.items = res.data.map(function (r) {
          return mapRealtimeRow(r, oldById[String(r.id)]);
        });
        sharedCatalog.totalCount = typeof res.count === "number" ? res.count : sharedCatalog.items.length;
        sharedCatalog.error = null;
        sharedCatalog.loaded = true;
        rtLastUpdatedLabel = formatWitaNowTime();
        scheduleKatalogRender();
      }, function () {
        rtSyncBusy = false;
      });
    }

    function stopFallbackPolling() {
      if (rtPollTimer) {
        clearInterval(rtPollTimer);
        rtPollTimer = null;
      }
    }

    function startFallbackPolling() {
      if (rtPollTimer || !isActiveKatalogMount()) return;
      updateRtBadge("fallback");
      rtPollTimer = setInterval(function () {
        if (!isActiveKatalogMount()) {
          cleanupRealtime();
          return;
        }
        silentRefreshCatalog();
      }, 15000);
    }

    function handleRealtimeChange(payload) {
      if (!isActiveKatalogMount()) {
        cleanupRealtime();
        return;
      }
      if (!sharedCatalog.loaded || !payload) return;
      const ev = payload.eventType;
      const items = sharedCatalog.items;

      if (ev === "DELETE") {
        const oldId = payload.old && payload.old.id != null ? String(payload.old.id) : "";
        if (!oldId) {
          silentRefreshCatalog();
          return;
        }
        const beforeLen = items.length;
        sharedCatalog.items = items.filter(function (it) { return String(it.id) !== oldId; });
        if (sharedCatalog.items.length < beforeLen) {
          if (sharedCatalog.totalCount > 0) {
            sharedCatalog.totalCount = Math.max(0, sharedCatalog.totalCount - (beforeLen - sharedCatalog.items.length));
          }
          rtLastUpdatedLabel = formatWitaNowTime();
          scheduleKatalogRender();
          scheduleMutasiSummaryRefresh();
        }
        return;
      }

      const row = payload.new;
      if (!row || row.id == null) {
        silentRefreshCatalog();
        return;
      }
      const targetId = String(row.id);
      let foundIdx = -1;
      for (let i = 0; i < items.length; i++) {
        if (String(items[i].id) === targetId) {
          foundIdx = i;
          break;
        }
      }

      if (foundIdx !== -1) {
        const oldName = items[foundIdx].nama_barang;
        items[foundIdx] = mapRealtimeRow(row, items[foundIdx]);
        if (oldName !== items[foundIdx].nama_barang) {
          sortCatalogItems(items);
        }
      } else if (ev === "INSERT") {
        const prevLen = items.length;
        items.push(mapRealtimeRow(row, null));
        sortCatalogItems(items);
        if (sharedCatalog.totalCount >= prevLen) {
          sharedCatalog.totalCount += 1;
        }
      } else {
        silentRefreshCatalog();
        return;
      }

      rtLastUpdatedLabel = formatWitaNowTime();
      scheduleKatalogRender();
      scheduleMutasiSummaryRefresh();
    }

    function onVisibilityChange() {
      if (!isActiveKatalogMount()) {
        cleanupRealtime();
        return;
      }
      if (document.visibilityState === "visible") {
        silentRefreshCatalog();
      }
    }

    function onWindowOnline() {
      if (!isActiveKatalogMount()) {
        cleanupRealtime();
        return;
      }
      silentRefreshCatalog();
    }

    function onWindowOffline() {
      if (!isActiveKatalogMount()) {
        cleanupRealtime();
        return;
      }
      updateRtBadge("offline");
    }

    function onHashChange() {
      const h = String(window.location.hash || "").split("?")[0];
      if (h !== "#/katalog" || !document.getElementById("cat-root")) {
        cleanupRealtime();
      }
    }

    function cleanupRealtime() {
      if (rtDisposed) return;
      rtDisposed = true;
      stopFallbackPolling();
      if (rtRenderTimer) {
        clearTimeout(rtRenderTimer);
        rtRenderTimer = null;
      }
      if (rtMutasiTimer) {
        clearTimeout(rtMutasiTimer);
        rtMutasiTimer = null;
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onWindowOnline);
      window.removeEventListener("offline", onWindowOffline);
      window.removeEventListener("hashchange", onHashChange);
      if (rtChannel) {
        const ch = rtChannel;
        rtChannel = null;
        try {
          const client = Supa.getClient();
          if (client && typeof client.removeChannel === "function") {
            client.removeChannel(ch);
          } else if (typeof ch.unsubscribe === "function") {
            ch.unsubscribe();
          }
        } catch (e) {}
      }
      if (katalogRealtimeCleanup === cleanupRealtime) {
        katalogRealtimeCleanup = null;
      }
    }

    function startRealtimeSubscription() {
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("online", onWindowOnline);
      window.addEventListener("offline", onWindowOffline);
      window.addEventListener("hashchange", onHashChange);

      if (!Supa.isConfigured()) {
        updateRtBadge("offline", "Supabase belum dikonfigurasi");
        return;
      }
      const client = Supa.getClient();
      if (!client || typeof client.channel !== "function") {
        startFallbackPolling();
        return;
      }

      try {
        rtChannel = client
          .channel("katalog-master-barang-" + mountToken)
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "master_barang" },
            handleRealtimeChange
          )
          .subscribe(function (status) {
            if (!isActiveKatalogMount()) {
              cleanupRealtime();
              return;
            }
            if (status === "SUBSCRIBED") {
              stopFallbackPolling();
              updateRtBadge("live");
              if (rtHasSubscribedOnce) {
                silentRefreshCatalog();
              } else {
                rtHasSubscribedOnce = true;
              }
            } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              startFallbackPolling();
            }
          });
      } catch (e) {
        startFallbackPolling();
      }
    }

    katalogRealtimeCleanup = cleanupRealtime;

    const alreadyLoadedBeforeMount = Boolean(sharedCatalog.loaded);
    renderKatalogTableOnly();
    fetchSharedCatalog(false, renderKatalogTableOnly);
    startRealtimeSubscription();
    if (alreadyLoadedBeforeMount) {
      silentRefreshCatalog();
    }
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/stok-masuk", renderStokMasukView);
    window.GudangApp.registerView("/katalog", renderKatalogView);
  }
})();
