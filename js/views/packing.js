/* View Siapkan / Packing - Kepala Gudang / Owner (via rpc_buat_atau_perpanjang_qr + QR SVG offline) */
(function () {
  "use strict";

  const UI = window.GudangUI;
  const Supa = window.GudangSupa;

  let countdownTimer = null;

  /* --- Generator QR Code SVG Murni JS (ISO/IEC 18004, Byte Mode, ECC M, V1-V6 <= 106 byte) --- */
  const QR_GF_EXP = new Array(512).fill(0);
  const QR_GF_LOG = new Array(256).fill(0);
  (function initGf() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      QR_GF_EXP[i] = x;
      QR_GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      QR_GF_EXP[i] = QR_GF_EXP[i - 255];
    }
  })();

  function qrGfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
  }

  function qrRsEncode(data, ecLen) {
    let gen = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(gen.length + 1).fill(0);
      const alpha = QR_GF_EXP[i];
      for (let j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= qrGfMul(gen[j], alpha);
      }
      gen = next;
    }
    const buf = data.slice();
    for (let i = 0; i < ecLen; i++) buf.push(0);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          buf[i + j] ^= qrGfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  function qrUtf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(String(str)));
    }
    const s = String(str);
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return out;
  }

  function qrFormatBits(ecBits, mask) {
    const data = (ecBits << 3) | mask;
    let d = data << 10;
    for (let i = 14; i >= 10; i--) {
      if (d & (1 << i)) d ^= 0x537 << (i - 10);
    }
    return ((data << 10) | d) ^ 0x5412;
  }

  function qrMaskFn(m, r, c) {
    if (m === 0) return (r + c) % 2 === 0;
    if (m === 1) return r % 2 === 0;
    if (m === 2) return c % 3 === 0;
    if (m === 3) return (r + c) % 3 === 0;
    if (m === 4) return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    if (m === 5) return ((r * c) % 2) + ((r * c) % 3) === 0;
    if (m === 6) return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }

  function buildQrMatrix(text) {
    const raw = qrUtf8Bytes(text);
    const specsM = [
      [1, 16, 10, 1, []],
      [2, 28, 16, 1, [6, 18]],
      [3, 44, 26, 1, [6, 22]],
      [4, 64, 18, 2, [6, 26]],
      [5, 86, 24, 2, [6, 30]],
      [6, 108, 16, 4, [6, 34]]
    ];
    let spec = null;
    for (let i = 0; i < specsM.length; i++) {
      if (raw.length <= specsM[i][1] - 2) {
        spec = specsM[i];
        break;
      }
    }
    if (!spec) throw new Error("Payload QR melebihi 106 byte.");

    const ver = spec[0];
    const totalData = spec[1];
    const ecPerBlk = spec[2];
    const numBlks = spec[3];
    const aligns = spec[4];

    const bits = [];
    function pushBits(val, n) {
      for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
    }
    pushBits(4, 4);
    pushBits(raw.length, 8);
    for (let i = 0; i < raw.length; i++) pushBits(raw[i], 8);
    const maxBits = totalData * 8;
    const term = Math.min(4, maxBits - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      dataCw.push(v);
    }
    let padToggle = 0;
    while (dataCw.length < totalData) {
      dataCw.push(padToggle === 0 ? 0xec : 0x11);
      padToggle ^= 1;
    }

    const blkLen = totalData / numBlks;
    const dBlocks = [];
    const eBlocks = [];
    for (let b = 0; b < numBlks; b++) {
      const d = dataCw.slice(b * blkLen, (b + 1) * blkLen);
      dBlocks.push(d);
      eBlocks.push(qrRsEncode(d, ecPerBlk));
    }

    const finalCw = [];
    for (let i = 0; i < blkLen; i++) {
      for (let b = 0; b < numBlks; b++) finalCw.push(dBlocks[b][i]);
    }
    for (let i = 0; i < ecPerBlk; i++) {
      for (let b = 0; b < numBlks; b++) finalCw.push(eBlocks[b][i]);
    }

    const size = 17 + 4 * ver;
    const grid = [];
    const isFunc = [];
    for (let r = 0; r < size; r++) {
      grid.push(new Array(size).fill(0));
      isFunc.push(new Array(size).fill(false));
    }

    function setFunc(r, c, val) {
      grid[r][c] = val ? 1 : 0;
      isFunc[r][c] = true;
    }

    function placeFinder(top, left) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r >= 0 && r < size && c >= 0 && c < size) {
            const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            const dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
            setFunc(r, c, dark);
          }
        }
      }
    }

    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    for (let ai = 0; ai < aligns.length; ai++) {
      for (let aj = 0; aj < aligns.length; aj++) {
        const ar = aligns[ai];
        const ac = aligns[aj];
        if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }
    setFunc(size - 8, 8, true);

    for (let i = 0; i < 9; i++) {
      if (!isFunc[8][i]) setFunc(8, i, false);
      if (!isFunc[i][8]) setFunc(i, 8, false);
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, false);
      if (i < 7) setFunc(size - 1 - i, 8, false);
    }

    const dataBits = [];
    for (let i = 0; i < finalCw.length; i++) {
      for (let b = 7; b >= 0; b--) dataBits.push((finalCw[i] >> b) & 1);
    }

    let bitIdx = 0;
    let up = true;
    for (let c = size - 1; c > 0; c -= 2) {
      if (c === 6) c--;
      for (let step = 0; step < size; step++) {
        const r = up ? size - 1 - step : step;
        for (let dc = 0; dc >= -1; dc--) {
          const cc = c + dc;
          if (!isFunc[r][cc]) {
            if (bitIdx < dataBits.length) {
              grid[r][cc] = dataBits[bitIdx];
              bitIdx++;
            }
          }
        }
      }
      up = !up;
    }

    const copy1 = [
      [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
      [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]
    ];
    const copy2 = [
      [8, size - 1], [8, size - 2], [8, size - 3], [8, size - 4],
      [8, size - 5], [8, size - 6], [8, size - 7], [8, size - 8],
      [size - 7, 8], [size - 6, 8], [size - 5, 8], [size - 4, 8],
      [size - 3, 8], [size - 2, 8], [size - 1, 8]
    ];

    function calcPenalty(mat) {
      let score = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (mat[r][c] === mat[r][c - 1]) run++;
          else {
            if (run >= 5) score += run - 2;
            run = 1;
          }
        }
        if (run >= 5) score += run - 2;
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (mat[r][c] === mat[r - 1][c]) run++;
          else {
            if (run >= 5) score += run - 2;
            run = 1;
          }
        }
        if (run >= 5) score += run - 2;
      }
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const s = mat[r][c] + mat[r][c + 1] + mat[r + 1][c] + mat[r + 1][c + 1];
          if (s === 0 || s === 4) score += 3;
        }
      }
      const p1 = "10111010000";
      const p2 = "00001011101";
      for (let r = 0; r < size; r++) {
        const rowStr = mat[r].join("");
        for (let c = 0; c <= size - 11; c++) {
          const seg = rowStr.slice(c, c + 11);
          if (seg === p1 || seg === p2) score += 40;
        }
      }
      for (let c = 0; c < size; c++) {
        let colStr = "";
        for (let r = 0; r < size; r++) colStr += String(mat[r][c]);
        for (let r = 0; r <= size - 11; r++) {
          const seg = colStr.slice(r, r + 11);
          if (seg === p1 || seg === p2) score += 40;
        }
      }
      let dark = 0;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) dark += mat[r][c];
      }
      const pct = Math.floor((dark * 100) / (size * size));
      const prev5 = Math.abs(Math.floor(pct / 5) * 5 - 50) / 5;
      const next5 = Math.abs(Math.floor(pct / 5) * 5 + 5 - 50) / 5;
      score += Math.min(prev5, next5) * 10;
      return score;
    }

    let bestMat = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const mat = grid.map(function (row) { return row.slice(); });
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && qrMaskFn(m, r, c)) mat[r][c] ^= 1;
        }
      }
      const fb = qrFormatBits(0, m);
      for (let i = 0; i < 15; i++) {
        const bit = (fb >> i) & 1;
        mat[copy1[i][0]][copy1[i][1]] = bit;
        mat[copy2[i][0]][copy2[i][1]] = bit;
      }
      const sc = calcPenalty(mat);
      if (sc < bestScore) {
        bestScore = sc;
        bestMat = mat;
      }
    }
    return bestMat;
  }

  function renderQrSvg(text, pxSize) {
    if (!text) return "";
    try {
      const mat = buildQrMatrix(text);
      const size = mat.length;
      const quiet = 4;
      const total = size + quiet * 2;
      const parts = [];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (mat[r][c]) {
            parts.push("M" + (c + quiet) + "," + (r + quiet) + "h1v1h-1z");
          }
        }
      }
      const dim = pxSize || 200;
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + dim + '" height="' + dim + '" ' +
        'viewBox="0 0 ' + total + ' ' + total + '" shape-rendering="crispEdges" role="img" ' +
        'aria-label="QR Code Serah-Terima" style="display:block;width:100%;height:100%;max-width:' + dim + 'px;max-height:' + dim + 'px;">' +
        '<rect width="' + total + '" height="' + total + '" fill="#ffffff"/>' +
        '<path d="' + parts.join("") + '" fill="#000000"/>' +
        '</svg>'
      );
    } catch (err) {
      return '<div class="text-sm" style="color:var(--rose-text);padding:12px;">Gagal membuat QR: ' + UI.escapeHtml(err.message || "unknown") + '</div>';
    }
  }

  function openQrZoomModal(rc, qrPayload) {
    const root = document.getElementById("modal-root");
    if (!root) return;
    root.hidden = false;
    root.innerHTML =
      '<div class="modal-card" role="dialog" aria-modal="true" style="text-align:center;max-width:380px;">' +
        '<h3 class="modal-title" style="margin-bottom:4px;">QR Serah-Terima</h3>' +
        '<div class="mono text-sm" style="color:var(--slate-600);margin-bottom:14px;">' + UI.escapeHtml(rc.nomor_bukti) + '</div>' +
        '<div style="background:#ffffff;padding:12px;border:1px solid var(--border-soft);border-radius:12px;display:inline-flex;align-items:center;justify-content:center;width:min(76vw,300px);height:min(76vw,300px);">' +
          renderQrSvg(qrPayload, 300) +
        '</div>' +
        (rc.kode_cadangan
          ? '<div class="mt-3"><div class="text-sm" style="color:var(--slate-600);">Kode Cadangan 6 Digit</div>' +
            '<div class="mono" style="font-size:24px;font-weight:800;letter-spacing:3px;color:var(--emerald-900);">' + UI.escapeHtml(rc.kode_cadangan) + '</div></div>'
          : '') +
        '<div class="modal-actions" style="justify-content:center;margin-top:16px;">' +
          '<button type="button" class="btn btn-primary" id="pk-qr-modal-close">Tutup</button>' +
        '</div>' +
      '</div>';

    const close = function () {
      root.hidden = true;
      root.innerHTML = "";
    };
    document.getElementById("pk-qr-modal-close").addEventListener("click", close);
    root.onclick = function (e) {
      if (e.target === root) close();
    };
  }
  /* --- Akhir Generator QR Code --- */

  function clearCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function parseNum(val) {
    if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
    const cleaned = String(val === null || val === undefined ? "" : val).trim().replace(/,/g, ".");
    if (cleaned === "") return NaN;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : NaN;
  }

  function unwrapRpcRow(data) {
    if (!data) return null;
    if (Array.isArray(data)) return data.length > 0 ? data[0] : null;
    return data;
  }

  function getItemShortage(it) {
    const diminta = Number((it && it.qty_diminta) || 0);
    const stok = Number((it && it.stok_saat_ini) || 0);
    const qf = parseNum(it ? it.qty_fisik : "");
    const target = Number.isFinite(qf) && qf > 0 ? Math.max(diminta, qf) : diminta;
    const kurang = Math.max(0, Math.round((target - stok) * 10000) / 10000);
    return {
      diminta: diminta,
      stok: stok,
      target: target,
      kurang: kurang,
      isShort: stok < target
    };
  }

  function formatRemaining(expiresAtIso) {
    if (!expiresAtIso) return "-";
    const diffMs = new Date(expiresAtIso).getTime() - Date.now();
    if (!Number.isFinite(diffMs)) return "-";
    if (diffMs <= 0) return "Kedaluwarsa";
    const totalSec = Math.floor(diffMs / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return String(h) + "j " + String(m).padStart(2, "0") + "m " + String(s).padStart(2, "0") + "d";
    return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
  }

  function renderPackingView(container, ctx) {
    const state = {
      filter: "DIAJUKAN",
      rows: [],
      loading: false,
      error: null,
      selectedTrx: null,
      detailItems: [],
      detailLoading: false,
      durasiDetik: 300,
      submitting: false,
      opnameSaving: false,
      readyCard: null
    };

    function startCountdown() {
      clearCountdown();
      if (!state.readyCard || !state.readyCard.expires_at) return;
      const updateEl = function () {
        const el = document.getElementById("pk-countdown");
        if (!el || !state.readyCard) {
          clearCountdown();
          return;
        }
        el.textContent = formatRemaining(state.readyCard.expires_at);
      };
      updateEl();
      countdownTimer = setInterval(updateEl, 1000);
    }

    function loadList() {
      if (!Supa.isConfigured()) {
        state.error = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
        render();
        return;
      }
      state.loading = true;
      state.error = null;
      render();

      let q = Supa.getClient()
        .from("transaksi_stok")
        .select("id, nomor_bukti, jenis, cabang_asal, tujuan_cabang, status, catatan, diajukan_at, created_at")
        .eq("jenis", "KELUAR")
        .order("created_at", { ascending: false })
        .limit(40);

      if (state.filter === "ALL_OPEN") {
        q = q.in("status", ["DIAJUKAN", "MENUNGGU_TERIMA"]);
      } else {
        q = q.eq("status", state.filter);
      }

      q.then(function (res) {
        state.loading = false;
        if (res.error) {
          state.error = res.error.message;
          state.rows = [];
        } else {
          state.rows = res.data || [];
        }
        if (document.getElementById("pk-root")) render();
      });
    }

    function selectTransaction(trx) {
      state.selectedTrx = trx;
      state.detailItems = [];
      state.detailLoading = true;
      render();

      Supa.getClient()
        .from("transaksi_stok_detail")
        .select("id, barang_id, qty_diminta, qty_fisik, satuan, catatan_selisih, master_barang(sku, barcode_sku, nama_barang, stok_saat_ini)")
        .eq("transaksi_id", trx.id)
        .then(function (res) {
          if (!state.selectedTrx || state.selectedTrx.id !== trx.id) return;
          state.detailLoading = false;
          if (res.error) {
            UI.toast("Gagal memuat detail barang: " + res.error.message, "error");
            state.selectedTrx = null;
            render();
            return;
          }
          state.detailItems = (res.data || []).map(function (it) {
            const mb = Array.isArray(it.master_barang) ? it.master_barang[0] : it.master_barang;
            const diminta = Number(it.qty_diminta || 0);
            const fisik = it.qty_fisik !== null && it.qty_fisik !== undefined ? Number(it.qty_fisik) : diminta;
            return {
              id: it.id,
              barang_id: it.barang_id,
              sku: (mb && mb.sku) || "-",
              barcode_sku: (mb && mb.barcode_sku) || "",
              nama_barang: (mb && mb.nama_barang) || "Barang",
              stok_saat_ini: Number((mb && mb.stok_saat_ini) || 0),
              satuan: it.satuan || "pcs",
              qty_diminta: diminta,
              qty_fisik: String(fisik),
              catatan_selisih: it.catatan_selisih || ""
            };
          });
          if (document.getElementById("pk-root")) render();
        });
    }

    function generateHandoverQr() {
      if (state.submitting || state.opnameSaving || !state.selectedTrx) return;
      const itemsPayload = [];
      for (let i = 0; i < state.detailItems.length; i++) {
        const it = state.detailItems[i];
        const qf = parseNum(it.qty_fisik);
        if (!Number.isFinite(qf) || qf < 0) {
          UI.toast("Qty fisik untuk " + it.nama_barang + " harus angka >= 0.", "warning");
          const invalidEl = container.querySelector('[data-pk-qty="' + i + '"]');
          if (invalidEl) invalidEl.focus();
          return;
        }
        const normalized = String(qf);
        it.qty_fisik = normalized;
        const inpEl = container.querySelector('[data-pk-qty="' + i + '"]');
        if (inpEl && inpEl.value !== normalized) inpEl.value = normalized;
        itemsPayload.push({
          detail_id: it.id,
          qty_fisik: qf
        });
      }

      const trx = state.selectedTrx;
      const isExtend = trx.status === "MENUNGGU_TERIMA";
      UI.confirmModal({
        title: isExtend ? "Perpanjang / Buat Ulang QR?" : "Simpan Qty & Buat QR?",
        message: "Transaksi " + trx.nomor_bukti + " akan diproses melalui RPC aman untuk menyimpan qty fisik dan menerbitkan QR serta kode cadangan 6 digit.",
        confirmText: isExtend ? "Perpanjang QR" : "Simpan & Buat QR"
      }).then(function (yes) {
        if (!yes) return;
        state.submitting = true;
        render();

        Supa.getClient()
          .rpc("rpc_buat_atau_perpanjang_qr", {
            p_transaksi_id: trx.id,
            p_items_fisik: itemsPayload,
            p_durasi_detik: Number(state.durasiDetik) || 300
          })
          .then(function (rpcRes) {
            state.submitting = false;
            if (rpcRes.error) {
              UI.toast("Gagal membuat kode serah-terima: " + rpcRes.error.message, "error", 6000);
              render();
              return;
            }
            const row = unwrapRpcRow(rpcRes.data) || {};
            state.readyCard = {
              transaksi_id: trx.id,
              nomor_bukti: trx.nomor_bukti,
              token_mentah: row.token_mentah || "",
              kode_cadangan: row.kode_cadangan || "",
              expires_at: row.expires_at || null,
              diperpanjang_count: Number(row.diperpanjang_count || 0)
            };
            state.selectedTrx = null;
            UI.toast("QR serah-terima untuk " + trx.nomor_bukti + " siap di-scan!", "success", 3800);
            loadList();
          });
      });
    }

    function countShortItems() {
      let cnt = 0;
      for (let i = 0; i < state.detailItems.length; i++) {
        if (getItemShortage(state.detailItems[i]).isShort) cnt++;
      }
      return cnt;
    }

    function updateRowStockStatus(idx) {
      const it = state.detailItems[idx];
      if (!it) return;
      const sh = getItemShortage(it);

      const cardEl = container.querySelector('[data-pk-card="' + idx + '"]');
      if (cardEl) {
        cardEl.style.borderColor = sh.isShort ? "var(--rose-border)" : "var(--border-soft)";
        cardEl.style.background = sh.isShort ? "var(--rose-bg)" : "";
      }

      const stockLineEl = container.querySelector('[data-pk-stock-line="' + idx + '"]');
      if (stockLineEl) {
        stockLineEl.innerHTML =
          UI.escapeHtml(it.sku) + ' | Diminta: <strong>' + UI.escapeHtml(UI.formatNumber(it.qty_diminta)) + ' ' + UI.escapeHtml(it.satuan) + '</strong> | Stok: <strong style="color:' + (sh.isShort ? 'var(--rose-text)' : 'var(--emerald-900)') + ';">' + UI.escapeHtml(UI.formatNumber(it.stok_saat_ini)) + '</strong>';
      }

      const shortBoxEl = container.querySelector('[data-pk-short-box="' + idx + '"]');
      if (shortBoxEl) {
        shortBoxEl.hidden = !sh.isShort;
        shortBoxEl.style.display = sh.isShort ? "flex" : "none";
      }

      const shortTextEl = container.querySelector('[data-pk-short-text="' + idx + '"]');
      if (shortTextEl) {
        shortTextEl.textContent = "Stok kurang (kurang " + UI.formatNumber(sh.kurang) + " " + it.satuan + ")";
      }

      const summaryEl = document.getElementById("pk-shortage-summary");
      if (summaryEl) {
        const sc = countShortItems();
        summaryEl.textContent = " | " + sc + " stok kurang";
        summaryEl.style.display = sc > 0 ? "inline" : "none";
      }
    }

    function openQuickOpnameModal(idx) {
      if (state.opnameSaving || state.submitting || !state.selectedTrx) return;
      const canOpnameNow = Boolean(window.GudangAuth && window.GudangAuth.hasRole(["kepala_gudang", "owner"]));
      if (!canOpnameNow) {
        UI.toast("Hanya Kepala Gudang atau Owner yang dapat melakukan stok awal / opname.", "warning");
        return;
      }
      const item = state.detailItems[idx];
      if (!item) return;
      const root = document.getElementById("modal-root");
      if (!root) return;

      const trx = state.selectedTrx;
      const sh = getItemShortage(item);
      const currentStock = Number(item.stok_saat_ini || 0);
      const suggestedStock = Math.max(0, sh.target);
      let saving = false;

      root.hidden = false;
      root.innerHTML =
        '<div class="modal-card" role="dialog" aria-modal="true" style="max-width:430px;text-align:left;">' +
          '<h3 class="modal-title" style="margin-bottom:4px;">Stok Awal / Opname Cepat</h3>' +
          '<div class="text-sm" style="color:var(--slate-600);margin-bottom:12px;">Membuat penyesuaian resmi (<strong>PENYESUAIAN / OPNAME</strong>) melalui <code>rpc_mutasi_langsung</code> tanpa keluar dari layar Packing.</div>' +
          '<div style="background:var(--emerald-50);border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:10px 12px;margin-bottom:12px;">' +
            '<div style="font-weight:700;color:var(--emerald-900);">' + UI.escapeHtml(item.nama_barang) + '</div>' +
            '<div class="mono text-sm" style="color:var(--slate-600);margin-top:2px;">' + UI.escapeHtml(item.sku) + ' | PBK: ' + UI.escapeHtml(trx.nomor_bukti) + '</div>' +
            '<div class="text-sm mt-2" style="color:var(--slate-700);">' +
              'Stok sistem: <strong style="color:' + (sh.isShort ? 'var(--rose-text)' : 'var(--emerald-900)') + ';">' + UI.escapeHtml(UI.formatNumber(currentStock)) + ' ' + UI.escapeHtml(item.satuan) + '</strong>' +
              ' | Kebutuhan: <strong>' + UI.escapeHtml(UI.formatNumber(sh.target)) + ' ' + UI.escapeHtml(item.satuan) + '</strong>' +
            '</div>' +
          '</div>' +
          '<div style="margin-bottom:10px;">' +
            '<label class="form-label" for="pk-opn-qty">Stok Fisik Akhir Aktual (' + UI.escapeHtml(item.satuan) + ')</label>' +
            '<input type="text" inputmode="decimal" autocomplete="off" id="pk-opn-qty" class="form-control" value="' + UI.escapeHtml(String(suggestedStock)) + '" placeholder="Mis. 20">' +
            '<div class="flex flex-wrap gap-2 mt-2">' +
              '<button type="button" class="btn btn-outline btn-sm" id="pk-opn-fill-target">Isi sesuai kebutuhan (' + UI.escapeHtml(UI.formatNumber(suggestedStock)) + ')</button>' +
            '</div>' +
            '<div id="pk-opn-preview" class="text-sm mt-2" style="font-weight:600;color:var(--slate-700);"></div>' +
          '</div>' +
          '<div style="margin-bottom:10px;">' +
            '<label class="form-label" for="pk-opn-note">Catatan Tambahan (opsional)</label>' +
            '<input type="text" id="pk-opn-note" class="form-control" maxlength="160" placeholder="Mis. hitung fisik rak utama">' +
          '</div>' +
          '<div id="pk-opn-err" class="text-sm" hidden style="color:var(--rose-text);background:var(--rose-bg);border:1px solid var(--rose-border);border-radius:var(--radius-sm);padding:8px 10px;margin-bottom:10px;"></div>' +
          '<div class="modal-actions" style="justify-content:flex-end;margin-top:14px;">' +
            '<button type="button" class="btn btn-outline" id="pk-opn-cancel">Batal</button>' +
            '<button type="button" class="btn btn-primary" id="pk-opn-save"><span>Simpan Stok Awal</span></button>' +
          '</div>' +
        '</div>';

      const qtyEl = document.getElementById("pk-opn-qty");
      const noteEl = document.getElementById("pk-opn-note");
      const fillBtn = document.getElementById("pk-opn-fill-target");
      const previewEl = document.getElementById("pk-opn-preview");
      const errEl = document.getElementById("pk-opn-err");
      const cancelBtn = document.getElementById("pk-opn-cancel");
      const saveBtn = document.getElementById("pk-opn-save");

      function updatePreview() {
        const val = parseNum(qtyEl.value);
        if (!Number.isFinite(val) || val < 0) {
          previewEl.style.color = "var(--rose-text)";
          previewEl.textContent = "Masukkan angka stok fisik >= 0.";
          return;
        }
        const delta = Math.round((val - currentStock) * 10000) / 10000;
        if (delta === 0) {
          previewEl.style.color = "var(--slate-600)";
          previewEl.textContent = "Sama dengan stok sistem saat ini (" + UI.formatNumber(currentStock) + " " + item.satuan + "), tidak ada perubahan.";
          return;
        }
        previewEl.style.color = delta > 0 ? "var(--emerald-800)" : "var(--rose-text)";
        previewEl.textContent =
          "Perubahan: " + UI.formatNumber(currentStock) + " -> " + UI.formatNumber(val) +
          " (" + (delta > 0 ? "+" : "") + UI.formatNumber(delta) + " " + item.satuan + ")";
      }

      function onKeyDown(e) {
        if (e.key === "Escape") close(false);
      }

      function close(force) {
        if (saving && !force) return;
        document.removeEventListener("keydown", onKeyDown);
        if (root.querySelector("#pk-opn-save") === saveBtn) {
          root.onclick = null;
          root.hidden = true;
          root.innerHTML = "";
        }
      }

      function setBusy(isBusy) {
        saving = isBusy;
        state.opnameSaving = isBusy;
        if (saveBtn) {
          saveBtn.disabled = isBusy;
          saveBtn.innerHTML = isBusy
            ? '<span class="spinner spinner-sm"></span><span>Menyimpan...</span>'
            : '<span>Simpan Stok Awal</span>';
        }
        if (cancelBtn) cancelBtn.disabled = isBusy;
        if (fillBtn) fillBtn.disabled = isBusy;
        if (qtyEl) qtyEl.disabled = isBusy;
        if (noteEl) noteEl.disabled = isBusy;
      }

      function doSave() {
        if (saving) return;
        errEl.hidden = true;
        errEl.textContent = "";

        if (!Supa.isConfigured()) {
          errEl.textContent = "SUPABASE_ANON_KEY belum diisi pada js/config.js.";
          errEl.hidden = false;
          return;
        }
        const newStock = parseNum(qtyEl.value);
        if (!Number.isFinite(newStock) || newStock < 0) {
          errEl.textContent = "Stok fisik akhir harus berupa angka >= 0.";
          errEl.hidden = false;
          qtyEl.focus();
          return;
        }
        const delta = Math.round((newStock - currentStock) * 10000) / 10000;
        if (delta === 0) {
          errEl.textContent = "Stok fisik akhir sama dengan stok saat ini (tidak ada perubahan).";
          errEl.hidden = false;
          qtyEl.focus();
          return;
        }

        const baseCatatan = "Stok awal dari layar Packing (" + trx.nomor_bukti + ")";
        const userNote = String(noteEl.value || "").trim();
        const catatanHeader = userNote ? baseCatatan + " | " + userNote : baseCatatan;
        const catatanItem = userNote ? "Stok awal dari layar Packing - " + userNote : "Stok awal dari layar Packing";

        setBusy(true);
        Supa.getClient()
          .rpc("rpc_mutasi_langsung", {
            p_jenis: "PENYESUAIAN",
            p_tujuan_cabang: trx.cabang_asal || null,
            p_catatan: catatanHeader,
            p_items: [
              {
                barang_id: item.barang_id,
                qty: newStock,
                mode: "OPNAME",
                catatan_selisih: catatanItem
              }
            ],
            p_izin_stok_minus: false
          })
          .then(
            function (rpcRes) {
              setBusy(false);
              if (rpcRes.error) {
                errEl.textContent = "Gagal: " + rpcRes.error.message;
                errEl.hidden = false;
                UI.toast("Gagal menyimpan stok awal / opname: " + rpcRes.error.message, "error", 6000);
                return;
              }
              const row = unwrapRpcRow(rpcRes.data) || {};
              const bukti = row.nomor_bukti || "";
              if (state.selectedTrx && state.selectedTrx.id === trx.id) {
                state.detailItems.forEach(function (d, dIdx) {
                  if (d.barang_id === item.barang_id) {
                    d.stok_saat_ini = newStock;
                    if (document.getElementById("pk-root")) {
                      updateRowStockStatus(dIdx);
                    }
                  }
                });
              }
              close(true);
              UI.toast(
                "Stok " + item.nama_barang + " diperbarui ke " + UI.formatNumber(newStock) + " " + item.satuan + (bukti ? " (" + bukti + ")" : "") + ".",
                "success",
                4500
              );
            },
            function (err) {
              setBusy(false);
              const msg = (err && err.message) ? err.message : "Koneksi terputus.";
              errEl.textContent = "Gagal: " + msg;
              errEl.hidden = false;
              UI.toast("Gagal menyimpan stok awal / opname: " + msg, "error", 6000);
            }
          );
      }

      qtyEl.addEventListener("input", updatePreview);
      qtyEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          doSave();
        }
      });
      noteEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          doSave();
        }
      });
      fillBtn.addEventListener("click", function () {
        qtyEl.value = String(suggestedStock);
        updatePreview();
        qtyEl.focus();
      });
      cancelBtn.addEventListener("click", function () { close(false); });
      saveBtn.addEventListener("click", doSave);
      document.addEventListener("keydown", onKeyDown);
      root.onclick = function (e) {
        if (e.target === root) close(false);
      };

      updatePreview();
      setTimeout(function () {
        if (qtyEl && document.body.contains(qtyEl)) {
          qtyEl.focus();
          if (typeof qtyEl.select === "function") qtyEl.select();
        }
      }, 0);
    }

    function render() {
      const filters = [
        { k: "DIAJUKAN", label: "Diajukan" },
        { k: "MENUNGGU_TERIMA", label: "Menunggu Terima" },
        { k: "ALL_OPEN", label: "Semua Aktif" }
      ];

      const rc = state.readyCard;
      const qrPayload = rc ? (rc.token_mentah ? "GUDANG:TX:" + rc.token_mentah : rc.kode_cadangan) : "";
      const canScan = Boolean(window.GudangAuth && window.GudangAuth.hasRole(["staf", "owner"]));
      const canOpname = Boolean(window.GudangAuth && window.GudangAuth.hasRole(["kepala_gudang", "owner"]));
      const shortCount = countShortItems();

      container.innerHTML =
        '<div id="pk-root">' +
          (rc
            ? '<div class="card" style="border-color:var(--emerald-500);background:var(--emerald-50);margin-bottom:14px;">' +
                '<div class="flex items-center justify-between flex-wrap gap-2">' +
                  '<div>' +
                    '<div style="font-weight:800;color:var(--emerald-900);">QR &amp; Kode Serah-Terima Aktif (' + UI.escapeHtml(rc.nomor_bukti) + ')</div>' +
                    '<div class="text-sm" style="color:var(--emerald-800);margin-top:2px;">Berlaku sisa: <strong class="mono" id="pk-countdown">' + UI.escapeHtml(formatRemaining(rc.expires_at)) + '</strong>' +
                      (rc.expires_at ? ' (s.d. ' + UI.escapeHtml(UI.formatWitaDateTime(rc.expires_at)) + ')' : '') +
                      ' | Diperpanjang: ' + UI.escapeHtml(String(rc.diperpanjang_count)) + 'x</div>' +
                  '</div>' +
                  (canScan ? '<button type="button" class="btn btn-primary btn-sm" id="pk-go-scan">Buka Scan Serah-Terima</button>' : '') +
                '</div>' +
                '<div class="flex flex-wrap gap-3 mt-3" style="align-items:center;">' +
                  (qrPayload
                    ? '<div style="text-align:center;">' +
                        '<button type="button" id="pk-qr-box" title="Klik untuk memperbesar QR" style="background:#ffffff;padding:8px;border:1px solid var(--emerald-500);border-radius:10px;display:inline-flex;align-items:center;justify-content:center;width:208px;height:208px;cursor:zoom-in;">' +
                          renderQrSvg(qrPayload, 192) +
                        '</button>' +
                        '<div style="margin-top:6px;">' +
                          '<button type="button" class="btn btn-outline btn-sm" id="pk-zoom-qr">Perbesar QR</button>' +
                        '</div>' +
                      '</div>'
                    : '') +
                  '<div style="flex:1;min-width:220px;display:flex;flex-direction:column;gap:10px;">' +
                    (rc.kode_cadangan
                      ? '<div style="background:#fff;border:1px solid var(--emerald-500);border-radius:var(--radius-sm);padding:10px 12px;">' +
                          '<div class="text-sm" style="color:var(--slate-600);">Kode Cadangan (ketik oleh penerima)</div>' +
                          '<div class="flex items-center justify-between gap-2 mt-1">' +
                            '<span class="mono" style="font-size:22px;font-weight:800;letter-spacing:2px;color:var(--emerald-900);">' + UI.escapeHtml(rc.kode_cadangan) + '</span>' +
                            '<button type="button" class="btn btn-outline btn-sm" id="pk-copy-kode">Salin</button>' +
                          '</div>' +
                        '</div>'
                      : '') +
                    (rc.token_mentah
                      ? '<div style="background:#fff;border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:10px 12px;">' +
                          '<div class="text-sm" style="color:var(--slate-600);">Token QR (isi QR: GUDANG:TX:...)</div>' +
                          '<div class="flex items-center justify-between gap-2 mt-1">' +
                            '<span class="mono text-sm" style="word-break:break-all;color:var(--slate-800);">' + UI.escapeHtml(UI.shortenHex(rc.token_mentah, 12, 8)) + '</span>' +
                            '<button type="button" class="btn btn-outline btn-sm" id="pk-copy-token">Salin Token</button>' +
                          '</div>' +
                        '</div>'
                      : '') +
                    '<div class="text-sm" style="color:var(--slate-600);">Scan QR di samping dengan akun penerima (<strong>Staf</strong> / <strong>Owner</strong>) pada menu <strong>Scan Serah-Terima</strong>. Untuk memperpanjang nanti, buka tab <strong>Menunggu Terima</strong>.</div>' +
                  '</div>' +
                '</div>' +
              '</div>'
            : '') +
          (state.selectedTrx
            ? '<div class="card" style="margin-bottom:14px;border-color:var(--emerald-500);">' +
                '<div class="card-header">' +
                  '<div>' +
                    '<h3 class="card-title">Siapkan Barang: ' + UI.escapeHtml(state.selectedTrx.nomor_bukti) + '</h3>' +
                    '<p class="card-sub">Tujuan: ' + UI.escapeHtml(state.selectedTrx.tujuan_cabang) + ' | Validasi qty fisik sebelum menerbitkan QR</p>' +
                  '</div>' +
                  '<button type="button" class="btn btn-outline btn-sm" id="pk-back-list">Kembali</button>' +
                '</div>' +
                (state.detailLoading
                  ? UI.renderLoading("Memuat rincian barang...")
                  : '<div style="display:flex;flex-direction:column;gap:10px;">' +
                      state.detailItems.map(function (it, idx) {
                        const sh = getItemShortage(it);
                        return (
                          '<div data-pk-card="' + idx + '" style="border:1px solid ' + (sh.isShort ? 'var(--rose-border)' : 'var(--border-soft)') + ';border-radius:var(--radius-sm);padding:12px;' + (sh.isShort ? 'background:var(--rose-bg);' : '') + '">' +
                            '<div style="font-weight:700;">' + UI.escapeHtml(it.nama_barang) + '</div>' +
                            '<div class="mono text-sm" data-pk-stock-line="' + idx + '" style="color:var(--slate-500);">' + UI.escapeHtml(it.sku) + ' | Diminta: <strong>' + UI.escapeHtml(UI.formatNumber(it.qty_diminta)) + ' ' + UI.escapeHtml(it.satuan) + '</strong> | Stok: <strong style="color:' + (sh.isShort ? 'var(--rose-text)' : 'var(--emerald-900)') + ';">' + UI.escapeHtml(UI.formatNumber(it.stok_saat_ini)) + '</strong></div>' +
                            '<div data-pk-short-box="' + idx + '"' + (sh.isShort ? '' : ' hidden') + ' style="margin-top:8px;padding:8px 10px;border:1px solid var(--rose-border);border-radius:var(--radius-sm);background:#fff;display:' + (sh.isShort ? 'flex' : 'none') + ';align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
                              '<div class="text-sm" data-pk-short-text="' + idx + '" style="color:var(--rose-text);font-weight:600;">Stok kurang (kurang ' + UI.escapeHtml(UI.formatNumber(sh.kurang)) + ' ' + UI.escapeHtml(it.satuan) + ')</div>' +
                              (canOpname
                                ? '<button type="button" class="btn btn-outline btn-sm" data-pk-opname="' + idx + '" style="border-color:var(--rose-border);color:var(--rose-text);background:#fff;">Stok Awal / Opname Cepat</button>'
                                : '') +
                            '</div>' +
                            '<div class="flex flex-wrap gap-2 mt-2">' +
                              '<div style="min-width:120px;max-width:200px;flex:1;">' +
                                '<label class="form-label" style="font-size:11.5px;">Qty Fisik</label>' +
                                '<input type="text" inputmode="decimal" class="form-control" data-pk-qty="' + idx + '" value="' + UI.escapeHtml(it.qty_fisik) + '" style="min-height:38px;">' +
                              '</div>' +
                              '<div style="min-width:160px;max-width:220px;flex:1;">' +
                                '<label class="form-label" style="font-size:11.5px;">Masa Berlaku QR</label>' +
                                '<select id="pk-durasi" class="form-control" style="min-height:38px;">' +
                                  '<option value="180"' + (state.durasiDetik === 180 ? ' selected' : '') + '>3 Menit</option>' +
                                  '<option value="300"' + (state.durasiDetik === 300 ? ' selected' : '') + '>5 Menit</option>' +
                                  '<option value="600"' + (state.durasiDetik === 600 ? ' selected' : '') + '>10 Menit</option>' +
                                  '<option value="900"' + (state.durasiDetik === 900 ? ' selected' : '') + '>15 Menit</option>' +
                                  '<option value="1800"' + (state.durasiDetik === 1800 ? ' selected' : '') + '>30 Menit</option>' +
                                  '<option value="86400"' + (state.durasiDetik === 86400 ? ' selected' : '') + '>24 Jam</option>' +
                                '</select>' +
                              '</div>' +
                            '</div>' +
                          '</div>'
                        );
                      }).join("") +
                    '</div>' +
                    '<div class="floating-action-bar items-center justify-between flex-wrap">' +
                      '<div style="font-size:13px;font-weight:700;color:var(--emerald-900);">' + state.detailItems.length + ' jenis barang dicek<span id="pk-shortage-summary" class="text-sm" style="color:var(--rose-text);font-weight:700;display:' + (shortCount > 0 ? 'inline' : 'none') + ';"> | ' + shortCount + ' stok kurang</span></div>' +
                      '<button type="button" class="btn btn-primary" id="pk-btn-ready"' + (state.submitting ? ' disabled' : '') + '>' +
                        (state.submitting
                          ? '<span class="spinner spinner-sm"></span><span>Memproses RPC...</span>'
                          : UI.icon("check") + '<span>' + (state.selectedTrx.status === "DIAJUKAN" ? "Tandai Siap Diambil" : "Perpanjang / Buat Ulang QR") + '</span>') +
                      '</button>' +
                    '</div>') +
              '</div>'
            : '') +
          '<div class="card">' +
            '<div class="card-header">' +
              '<div><h3 class="card-title">Antrean Siapkan / Packing</h3><p class="card-sub">Pilih pengajuan untuk validasi fisik barang keluar</p></div>' +
              '<button type="button" class="btn btn-outline btn-sm" id="pk-refresh">' + UI.icon("refresh") + '<span>Muat Ulang</span></button>' +
            '</div>' +
            '<div class="flex flex-wrap gap-2" style="margin-bottom:12px;">' +
              filters.map(function (fl) {
                return '<button type="button" class="btn btn-sm ' + (state.filter === fl.k ? 'btn-primary' : 'btn-outline') + '" data-pk-filter="' + fl.k + '">' + UI.escapeHtml(fl.label) + '</button>';
              }).join("") +
            '</div>' +
            (state.error
              ? UI.renderErrorCard("Gagal memuat antrean", state.error)
              : state.loading
                ? UI.renderLoading("Memuat pengajuan...")
                : state.rows.length === 0
                  ? UI.renderEmpty("Antrean kosong", "Tidak ada pengajuan pada status ini.")
                  : '<div style="display:flex;flex-direction:column;gap:10px;">' +
                      state.rows.map(function (r, idx) {
                        return (
                          '<div style="border:1px solid var(--border-soft);border-radius:var(--radius-sm);padding:12px;background:#fff;">' +
                            '<div class="flex items-center justify-between flex-wrap gap-2">' +
                              '<div>' +
                                '<div class="mono" style="font-weight:800;font-size:13.5px;color:var(--emerald-900);">' + UI.escapeHtml(r.nomor_bukti) + '</div>' +
                                '<div class="text-sm" style="color:var(--slate-600);">Tujuan: <strong>' + UI.escapeHtml(r.tujuan_cabang) + '</strong> | ' + UI.escapeHtml(UI.formatWitaDateTime(r.diajukan_at || r.created_at)) + '</div>' +
                                (r.catatan ? '<div class="text-sm" style="color:var(--slate-700);margin-top:2px;">' + UI.escapeHtml(r.catatan) + '</div>' : '') +
                              '</div>' +
                              '<div class="flex items-center gap-2">' +
                                UI.renderStatusBadge(r.status) +
                                '<button type="button" class="btn btn-primary btn-sm" data-pk-open="' + idx + '">' + (r.status === "DIAJUKAN" ? "Siapkan" : "Perpanjang QR") + '</button>' +
                              '</div>' +
                            '</div>' +
                          '</div>'
                        );
                      }).join("") +
                    '</div>') +
          '</div>' +
        '</div>';

      const refreshBtn = document.getElementById("pk-refresh");
      if (refreshBtn) refreshBtn.addEventListener("click", loadList);

      const qrBoxBtn = document.getElementById("pk-qr-box");
      if (qrBoxBtn && rc && qrPayload) {
        qrBoxBtn.addEventListener("click", function () { openQrZoomModal(rc, qrPayload); });
      }
      const zoomBtn = document.getElementById("pk-zoom-qr");
      if (zoomBtn && rc && qrPayload) {
        zoomBtn.addEventListener("click", function () { openQrZoomModal(rc, qrPayload); });
      }

      const copyKodeBtn = document.getElementById("pk-copy-kode");
      if (copyKodeBtn && rc) {
        copyKodeBtn.addEventListener("click", function () { UI.copyText(rc.kode_cadangan); });
      }
      const copyTokenBtn = document.getElementById("pk-copy-token");
      if (copyTokenBtn && rc) {
        copyTokenBtn.addEventListener("click", function () { UI.copyText(rc.token_mentah); });
      }
      const goScanBtn = document.getElementById("pk-go-scan");
      if (goScanBtn && rc) {
        goScanBtn.addEventListener("click", function () {
          ctx.navigate("/serah-terima", { kode: rc.kode_cadangan || rc.token_mentah });
        });
      }

      const backBtn = document.getElementById("pk-back-list");
      if (backBtn) {
        backBtn.addEventListener("click", function () {
          state.selectedTrx = null;
          render();
        });
      }
      const durasiEl = document.getElementById("pk-durasi");
      if (durasiEl) {
        durasiEl.addEventListener("change", function () {
          state.durasiDetik = Number(durasiEl.value) || 300;
        });
      }
      const readyBtn = document.getElementById("pk-btn-ready");
      if (readyBtn) readyBtn.addEventListener("click", generateHandoverQr);

      container.querySelectorAll("[data-pk-qty]").forEach(function (inp) {
        const idx = Number(inp.getAttribute("data-pk-qty"));
        inp.addEventListener("input", function () {
          if (!state.detailItems[idx]) return;
          state.detailItems[idx].qty_fisik = inp.value;
        });
        inp.addEventListener("blur", function () {
          const item = state.detailItems[idx];
          if (!item) return;
          const raw = String(inp.value || "").trim();
          if (raw === "") {
            item.qty_fisik = "";
            inp.value = "";
            return;
          }
          const qf = parseNum(raw);
          if (!Number.isFinite(qf) || qf < 0) {
            item.qty_fisik = "";
            inp.value = "";
            UI.toast("Qty fisik untuk " + item.nama_barang + " harus angka >= 0.", "warning");
            return;
          }
          const normalized = String(qf);
          item.qty_fisik = normalized;
          inp.value = normalized;
        });
      });
      container.querySelectorAll("[data-pk-filter]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.filter = btn.getAttribute("data-pk-filter");
          state.selectedTrx = null;
          state.detailItems = [];
          state.detailLoading = false;
          loadList();
        });
      });
      container.querySelectorAll("[data-pk-open]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          selectTransaction(state.rows[Number(btn.getAttribute("data-pk-open"))]);
        });
      });
      container.querySelectorAll("[data-pk-opname]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          openQuickOpnameModal(Number(btn.getAttribute("data-pk-opname")));
        });
      });
      container.querySelectorAll("[data-pk-qty]").forEach(function (inp) {
        const idx = Number(inp.getAttribute("data-pk-qty"));
        inp.addEventListener("input", function () {
          updateRowStockStatus(idx);
        });
        inp.addEventListener("blur", function () {
          updateRowStockStatus(idx);
        });
      });

      startCountdown();
    }

    loadList();
  }

  window.addEventListener("hashchange", clearCountdown);

  if (window.GudangApp && typeof window.GudangApp.registerView === "function") {
    window.GudangApp.registerView("/packing", renderPackingView);
  }
})();