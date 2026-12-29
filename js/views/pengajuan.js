/* View Pengajuan Barang Keluar & Kirim Draft Telegram */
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

  function renderPengajuanView(container, ctx) {
    const profile = ctx.profile;
    const isMgr = Auth.isManager();
    const defaultCabang = profile.cabang || CFG.DEFAULT_CABANG || "blimi";

    const state = {
      activeTab: "buat",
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
      statusFilter: "SEMUA"
    };

    function findCatalogById(id) {
      for (let i = 0; i < state.catalog.length; i++) {
        if (state.catalog[i].id === id) return state.catalog[i];
      }
      return null;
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

    function loadList() {
      if (!Supa.isConfigured()) {
        state.listError = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();
        return;
      }
      state.listLoading = true;
      state.listError = null;
      if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();

      let q = Supa.getClient()
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, status, catatan, diajukan_oleh, diajukan_at, created_at")
        .eq("jenis", "KELUAR")
        .order("created_at", { ascending: false })
        .limit(35);

      if (!isMgr) {
        q = q.eq("diajukan_oleh", profile.user_id);
      }
      if (state.statusFilter !== "SEMUA") {
        q = q.eq("status", state.statusFilter);
      }

      q.then(function (res) {
        state.listLoading = false;
        if (res.error) {
          state.listError = res.error.message;
          state.listRows = [];
        } else {
          state.listRows = res.data || [];
        }
        if (document.getElementById("pj-root") && state.activeTab === "daftar") renderTabBody();
      });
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
      const filters = ["SEMUA", "DIAJUKAN", "SIAP_DIAMBIL", "MENUNGGU_TERIMA", "SELESAI", "DIBATALKAN"];
      mount.innerHTML =
        '<div class="card">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">Daftar Pengajuan Barang Keluar</h3><p class="card-sub">' + (isMgr ? "Menampilkan seluruh pengajuan cabang" : "Menampilkan pengajuan milik Anda") + "</p></div>" +
            '<button type="button" class="btn btn-outline btn-sm" id="pj-list-refresh">' + UI.icon("refresh") + "<span>Muat Ulang</span></button>" +
          "</div>" +
          '<div class="flex flex-wrap gap-2" style="margin-bottom:12px;">' +
            filters.map(function (st) {
              return '<button type="button" class="btn btn-sm ' + (state.statusFilter === st ? "btn-primary" : "btn-outline") + '" data-pj-filter="' + st + '">' + UI.escapeHtml(st === "SEMUA" ? "Semua" : st.replace(/_/g, " ")) + "</button>";
            }).join("") +
          "</div>" +
          (state.listError
            ? UI.renderErrorCard("Gagal memuat pengajuan", state.listError)
            : state.listLoading
              ? UI.renderLoading("Memuat daftar pengajuan...")
              : state.listRows.length === 0
                ? UI.renderEmpty("Belum ada pengajuan", "Pengajuan baru yang dikirim akan tampil di daftar ini.")
                : '<div style="display:flex;flex-direction:column;gap:10px;">' +
                    state.listRows.map(function (r, idx) {
                      const canDraft = ["DIAJUKAN", "SIAP_DIAMBIL", "MENUNGGU_TERIMA"].indexOf(r.status) !== -1;
                      const canPack = isMgr && r.status === "DIAJUKAN";
                      const canReceive = r.status === "SIAP_DIAMBIL" || r.status === "MENUNGGU_TERIMA";
                      return (
                        '<div style="border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:12px;background:#ffffff;">' +
                          '<div class="flex items-center justify-between flex-wrap gap-2">' +
                            "<div>" +
                              '<div class="mono" style="font-weight:800;font-size:13.5px;color:var(--emerald-900);">' + UI.escapeHtml(r.nomor_bukti) + "</div>" +
                              '<div class="text-sm" style="color:var(--slate-600);">' + UI.escapeHtml(r.cabang_asal) + " -&gt; <strong>" + UI.escapeHtml(r.tujuan_cabang) + "</strong> | " + UI.escapeHtml(UI.formatWitaDateTime(r.diajukan_at || r.created_at)) + "</div>" +
                              (r.catatan ? '<div class="text-sm" style="color:var(--slate-700);margin-top:2px;">Catatan: ' + UI.escapeHtml(r.catatan) + "</div>" : "") +
                            "</div>" +
                            UI.renderStatusBadge(r.status) +
                          "</div>" +
                          '<div class="flex flex-wrap gap-2 mt-3">' +
                            '<button type="button" class="btn btn-outline btn-sm" data-pj-detail="' + idx + '">Rincian Barang</button>' +
                            (canDraft
                              ? '<button type="button" class="btn btn-soft btn-sm" data-pj-draft-pdf="' + UI.escapeHtml(r.id) + '">Draft PDF</button>' +
                                '<button type="button" class="btn btn-outline btn-sm" data-pj-draft-txt="' + UI.escapeHtml(r.id) + '">Draft Teks</button>'
                              : "") +
                            (canPack ? '<button type="button" class="btn btn-primary btn-sm" data-pj-go-pack="1">Proses Packing</button>' : "") +
                            (canReceive ? '<button type="button" class="btn btn-primary btn-sm" data-pj-go-scan="1">Scan Terima</button>' : "") +
                          "</div>" +
                        "</div>"
                      );
                    }).join("") +
                  "</div>") +
        "</div>";

      document.getElementById("pj-list-refresh").addEventListener("click", loadList);
      mount.querySelectorAll("[data-pj-filter]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.statusFilter = btn.getAttribute("data-pj-filter");
          loadList();
        });
      });
      mount.querySelectorAll("[data-pj-detail]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          openDetailModal(state.listRows[Number(btn.getAttribute("data-pj-detail"))]);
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
        });
      });

      renderTabBody();
    }

    renderShell();
    loadCatalog(false);
  }

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/pengajuan", renderPengajuanView);
  }
})();
