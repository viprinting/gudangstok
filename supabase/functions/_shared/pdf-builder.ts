import {
  PDFDocument,
  StandardFonts,
  rgb,
  degrees,
  type PDFPage,
  type PDFFont,
} from "npm:pdf-lib@1.17.1";
import QRCode from "npm:qrcode@1.5.4";
import {
  buildVerificationUrl,
  formatWitaDateTime,
  shortenHex,
  toNumber,
  type CanonicalItemInput,
  type SignatureMode,
} from "./canonical.ts";

export interface PdfPartyInfo {
  nama: string;
  roleLabel: string;
  waktuIso?: string | null;
}

export interface SignaturePlacement {
  pageIndex: number;
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BuildStockProofPdfInput {
  isDraft: boolean;
  companyName?: string;
  documentTitle?: string;
  noBukti: string;
  jenis: string;
  sumberTransaksi: string;
  statusTransaksi: string;
  cabangAsal: string;
  tujuanCabang: string;
  catatan?: string | null;
  waktuPengajuanIso?: string | null;
  waktuPenyiapanIso?: string | null;
  waktuTerimaIso?: string | null;
  waktuCetakIso?: string | null;
  pengaju: PdfPartyInfo;
  penyiap?: PdfPartyInfo | null;
  penerima?: PdfPartyInfo | null;
  items: CanonicalItemInput[];
  signatureMode: SignatureMode;
  psreProviderLabel?: string | null;
  payloadHmac?: string | null;
  verifyBaseUrl?: string | null;
}

export interface BuildStockProofPdfOutput {
  pdfBytes: Uint8Array;
  signaturePlacement: SignaturePlacement;
  pageCount: number;
  verificationUrl: string | null;
  hmacShort: string | null;
}

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 40;
const CONTENT_W = A4_WIDTH - MARGIN_X * 2; // 515.28
const TOP_START_Y = A4_HEIGHT - 30;
const FOOTER_SAFE_Y = 58;

const EMERALD_DARK = rgb(0.024, 0.373, 0.275); // #065F46
const EMERALD_MAIN = rgb(0.02, 0.588, 0.412); // #059669
const EMERALD_SOFT = rgb(0.925, 0.992, 0.961); // #ECFDF5
const EMERALD_LINE = rgb(0.655, 0.953, 0.816); // #A7F3D0
const SLATE_DARK = rgb(0.059, 0.09, 0.165); // #0F172A
const SLATE_MUTED = rgb(0.278, 0.333, 0.412); // #475569
const BORDER_GRAY = rgb(0.8, 0.835, 0.882); // #CBD5E1
const ROW_ALT = rgb(0.973, 0.98, 0.988); // #F8FAFC
const AMBER_BG = rgb(1, 0.976, 0.922); // #FFF9EB
const AMBER_BORDER = rgb(0.851, 0.467, 0.024); // #D97706
const AMBER_TEXT = rgb(0.573, 0.251, 0.055); // #92400E
const RED_DRAFT = rgb(0.745, 0.071, 0.235); // #BE123C
const WHITE = rgb(1, 1, 1);

function toPdfSafeText(input: string | null | undefined): string {
  const s = String(input ?? "");
  return s
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const safe = toPdfSafeText(text);
  if (!safe) return [""];
  const words = safe.split(" ");
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // Pecah kata yang lebih panjang dari lebar kolom
      if (font.widthOfTextAtSize(word, size) > maxWidth) {
        let chunk = "";
        for (const ch of word) {
          const next = chunk + ch;
          if (font.widthOfTextAtSize(next, size) <= maxWidth) {
            chunk = next;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
}

function formatQty(val: number | string | null | undefined): string {
  const n = toNumber(val);
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2).replace(/\.?0+$/, "");
}

function drawRightText(
  page: PDFPage,
  text: string,
  rightX: number,
  y: number,
  size: number,
  font: PDFFont,
  color = SLATE_DARK,
): void {
  const safe = toPdfSafeText(text);
  const w = font.widthOfTextAtSize(safe, size);
  page.drawText(safe, { x: rightX - w, y, size, font, color });
}

function drawDraftWatermark(page: PDFPage, fontBold: PDFFont): void {
  page.drawText("DRAFT - BELUM DITANDATANGANI", {
    x: 68,
    y: 255,
    size: 31,
    font: fontBold,
    color: RED_DRAFT,
    rotate: degrees(38),
    opacity: 0.12,
  });
  page.drawText("BUKAN BUKTI SAH SERAH-TERIMA", {
    x: 108,
    y: 218,
    size: 18,
    font: fontBold,
    color: RED_DRAFT,
    rotate: degrees(38),
    opacity: 0.12,
  });
}

function drawVectorQr(
  page: PDFPage,
  payload: string,
  boxX: number,
  boxY: number,
  boxSize: number,
): void {
  const qr = QRCode.create(payload, { errorCorrectionLevel: "M" });
  const count = qr.modules.size;
  const quiet = 2;
  const totalModules = count + quiet * 2;
  const modSize = boxSize / totalModules;

  page.drawRectangle({
    x: boxX,
    y: boxY,
    width: boxSize,
    height: boxSize,
    color: WHITE,
    borderColor: BORDER_GRAY,
    borderWidth: 0.75,
  });

  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.modules.get(r, c)) {
        const x = boxX + (quiet + c) * modSize;
        const y = boxY + boxSize - (quiet + r + 1) * modSize;
        page.drawRectangle({
          x,
          y,
          width: modSize + 0.05,
          height: modSize + 0.05,
          color: SLATE_DARK,
        });
      }
    }
  }
}

export async function buildStockProofPdf(
  input: BuildStockProofPdfInput,
): Promise<BuildStockProofPdfOutput> {
  const doc = await PDFDocument.create();
  const companyName = toPdfSafeText(
    input.companyName || Deno.env.get("GUDANG_COMPANY_NAME") || "MANAJEMEN STOK GUDANG",
  );
  const title = toPdfSafeText(
    input.documentTitle ||
      (input.isDraft ? "DRAFT PENGAJUAN BARANG KELUAR" : "BUKTI SERAH-TERIMA STOK GUDANG"),
  );
  const nowIso = input.waktuCetakIso || new Date().toISOString();
  const noBukti = toPdfSafeText(input.noBukti).toUpperCase();

  const isCertifiedMode = !input.isDraft && input.signatureMode === "PSRE_RESMI";
  const modeLabelShort = input.isDraft
    ? "DRAFT (TANPA TTD DIGITAL)"
    : isCertifiedMode
      ? "PSRE_RESMI"
      : "INTERNAL / BELUM TERSERTIFIKASI PSrE";

  const verificationUrl =
    !input.isDraft && input.payloadHmac
      ? buildVerificationUrl(
          input.verifyBaseUrl || Deno.env.get("PUBLIC_VERIFY_BASE_URL"),
          noBukti,
          input.payloadHmac,
        )
      : null;
  const hmacShort = !input.isDraft && input.payloadHmac ? shortenHex(input.payloadHmac, 14, 8) : null;

  // Metadata PDF (dilarang memasukkan pdf_sha256 karena bersifat melingkar)
  doc.setTitle(`${noBukti} - ${title}`);
  doc.setAuthor(companyName);
  doc.setSubject(
    input.isDraft
      ? "Draft Pengajuan Barang Keluar - Belum Ditandatangani"
      : `Bukti Stok Gudang Terverifikasi (${modeLabelShort})`,
  );
  doc.setCreator("Gudang Stok PWA Edge Builder");
  doc.setProducer("pdf-lib (pre-PAdES)");
  doc.setCreationDate(new Date(nowIso));
  doc.setModificationDate(new Date(nowIso));

  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await doc.embedFont(StandardFonts.Courier);

  const pages: PDFPage[] = [];
  let page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
  pages.push(page);
  let y = TOP_START_Y;

  const drawTopBanner = (target: PDFPage, isContinuation: boolean): number => {
    const h = isContinuation ? 42 : 66;
    target.drawRectangle({
      x: MARGIN_X,
      y: TOP_START_Y - h,
      width: CONTENT_W,
      height: h,
      color: input.isDraft ? RED_DRAFT : EMERALD_DARK,
    });
    target.drawRectangle({
      x: MARGIN_X,
      y: TOP_START_Y - h,
      width: 6,
      height: h,
      color: input.isDraft ? AMBER_BORDER : EMERALD_LINE,
    });

    if (isContinuation) {
      target.drawText(`${companyName}  |  ${noBukti} (Lanjutan)`, {
        x: MARGIN_X + 16,
        y: TOP_START_Y - 26,
        size: 11,
        font: fontBold,
        color: WHITE,
      });
    } else {
      target.drawText(companyName.toUpperCase(), {
        x: MARGIN_X + 16,
        y: TOP_START_Y - 22,
        size: 9.5,
        font: fontBold,
        color: EMERALD_LINE,
      });
      target.drawText(title, {
        x: MARGIN_X + 16,
        y: TOP_START_Y - 43,
        size: 15,
        font: fontBold,
        color: WHITE,
      });
      target.drawText(`No. Bukti: ${noBukti}`, {
        x: MARGIN_X + 16,
        y: TOP_START_Y - 57,
        size: 9,
        font: fontMono,
        color: WHITE,
      });

      // Badge status di kanan atas banner
      const badgeTxt = input.isDraft ? "DRAFT" : "TERVERIFIKASI";
      const badgeW = fontBold.widthOfTextAtSize(badgeTxt, 9) + 20;
      target.drawRectangle({
        x: MARGIN_X + CONTENT_W - badgeW - 14,
        y: TOP_START_Y - 38,
        width: badgeW,
        height: 22,
        color: input.isDraft ? AMBER_BG : EMERALD_SOFT,
        borderColor: WHITE,
        borderWidth: 0.75,
      });
      target.drawText(badgeTxt, {
        x: MARGIN_X + CONTENT_W - badgeW - 4,
        y: TOP_START_Y - 30.5,
        size: 9,
        font: fontBold,
        color: input.isDraft ? RED_DRAFT : EMERALD_DARK,
      });
    }
    return TOP_START_Y - h - 14;
  };

  y = drawTopBanner(page, false);

  // Banner peringatan tegas bila DRAFT atau mode DEMO internal
  if (input.isDraft || !isCertifiedMode) {
    const warnH = 26;
    page.drawRectangle({
      x: MARGIN_X,
      y: y - warnH,
      width: CONTENT_W,
      height: warnH,
      color: AMBER_BG,
      borderColor: AMBER_BORDER,
      borderWidth: 0.9,
    });
    const warnText = input.isDraft
      ? "PERINGATAN: Dokumen DRAFT ini belum disiapkan/diserahkan dan BELUM ditandatangani secara digital."
      : "PERINGATAN: MODE INTERNAL / BELUM TERSERTIFIKASI PSrE - Dokumen ini bukan tanda tangan elektronik sah secara hukum.";
    page.drawText(toPdfSafeText(warnText), {
      x: MARGIN_X + 10,
      y: y - 16.5,
      size: 7.5,
      font: fontBold,
      color: AMBER_TEXT,
    });
    y -= warnH + 10;
  }

  // Blok metadata transaksi (2 kolom rapi)
  const metaH = 74;
  page.drawRectangle({
    x: MARGIN_X,
    y: y - metaH,
    width: CONTENT_W,
    height: metaH,
    color: ROW_ALT,
    borderColor: BORDER_GRAY,
    borderWidth: 0.75,
  });

  const leftColX = MARGIN_X + 10;
  const leftValX = MARGIN_X + 108;
  const rightColX = MARGIN_X + 270;
  const rightValX = MARGIN_X + 368;

  const metaRowsLeft: Array<[string, string]> = [
    ["No. Bukti", noBukti],
    ["Jenis / Sumber", `${input.jenis} / ${input.sumberTransaksi}`],
    ["Cabang Asal", input.cabangAsal],
    ["Tujuan / Cabang", input.tujuanCabang],
  ];
  const metaRowsRight: Array<[string, string]> = [
    ["Status Transaksi", input.statusTransaksi],
    ["Waktu Pengajuan", formatWitaDateTime(input.waktuPengajuanIso)],
    ["Waktu Penyiapan", formatWitaDateTime(input.waktuPenyiapanIso)],
    ["Waktu Penerimaan", formatWitaDateTime(input.waktuTerimaIso)],
  ];

  for (let i = 0; i < 4; i++) {
    const ry = y - 16 - i * 16;
    page.drawText(metaRowsLeft[i][0], { x: leftColX, y: ry, size: 8, font: fontRegular, color: SLATE_MUTED });
    page.drawText(": " + toPdfSafeText(metaRowsLeft[i][1]), {
      x: leftValX,
      y: ry,
      size: 8,
      font: fontBold,
      color: SLATE_DARK,
    });
    page.drawText(metaRowsRight[i][0], { x: rightColX, y: ry, size: 8, font: fontRegular, color: SLATE_MUTED });
    page.drawText(": " + toPdfSafeText(metaRowsRight[i][1]), {
      x: rightValX,
      y: ry,
      size: 8,
      font: fontBold,
      color: SLATE_DARK,
    });
  }
  y -= metaH + 12;

  // Blok identitas 3 pihak (Pengaju, Penyiap/Kepala Gudang, Penerima)
  const partyGap = 8;
  const partyW = (CONTENT_W - partyGap * 2) / 3;
  const partyH = 48;
  const partyList: PdfPartyInfo[] = [
    input.pengaju,
    input.penyiap || { nama: "-", roleLabel: "Kepala Gudang (Penyiap)", waktuIso: null },
    input.penerima || { nama: "-", roleLabel: "Staf Penerima", waktuIso: null },
  ];

  for (let i = 0; i < partyList.length; i++) {
    const p = partyList[i];
    const px = MARGIN_X + i * (partyW + partyGap);
    page.drawRectangle({
      x: px,
      y: y - partyH,
      width: partyW,
      height: partyH,
      color: WHITE,
      borderColor: EMERALD_LINE,
      borderWidth: 0.85,
    });
    page.drawRectangle({
      x: px,
      y: y - 14,
      width: partyW,
      height: 14,
      color: EMERALD_SOFT,
    });
    page.drawText(toPdfSafeText(p.roleLabel), {
      x: px + 7,
      y: y - 10,
      size: 7.2,
      font: fontBold,
      color: EMERALD_DARK,
    });
    page.drawText(toPdfSafeText(p.nama || "-"), {
      x: px + 7,
      y: y - 27,
      size: 8.8,
      font: fontBold,
      color: SLATE_DARK,
    });
    page.drawText(p.waktuIso ? formatWitaDateTime(p.waktuIso) : "-", {
      x: px + 7,
      y: y - 40,
      size: 6.7,
      font: fontRegular,
      color: SLATE_MUTED,
    });
  }
  y -= partyH + 14;

  // Judul tabel
  page.drawText("RINCIAN BARANG SERAH-TERIMA", {
    x: MARGIN_X,
    y,
    size: 9,
    font: fontBold,
    color: EMERALD_DARK,
  });
  y -= 8;

  // Kolom tabel: total lebar = 515.28
  const cols = [
    { key: "no", label: "No", w: 24 },
    { key: "sku", label: "SKU", w: 66 },
    { key: "nama", label: "Nama Barang", w: 140 },
    { key: "diminta", label: "Diminta", w: 46 },
    { key: "fisik", label: "Fisik", w: 46 },
    { key: "terima", label: "Terima", w: 46 },
    { key: "sat", label: "Satuan", w: 42 },
    { key: "ket", label: "Catatan Selisih", w: 105.28 },
  ];

  const drawTableHeader = (target: PDFPage, topY: number): number => {
    const hh = 21;
    target.drawRectangle({
      x: MARGIN_X,
      y: topY - hh,
      width: CONTENT_W,
      height: hh,
      color: EMERALD_MAIN,
    });
    let cx = MARGIN_X;
    for (const c of cols) {
      target.drawText(c.label, {
        x: cx + 4,
        y: topY - 13.5,
        size: 7.5,
        font: fontBold,
        color: WHITE,
      });
      cx += c.w;
    }
    return topY - hh;
  };

  y = drawTableHeader(page, y);

  let sumDiminta = 0;
  let sumFisik = 0;
  let sumTerima = 0;

  for (let idx = 0; idx < input.items.length; idx++) {
    const it = input.items[idx];
    sumDiminta += toNumber(it.qty_diminta);
    sumFisik += toNumber(it.qty_fisik);
    sumTerima += toNumber(it.qty_diterima);

    const namaLines = wrapText(it.nama_barang, fontRegular, 7.6, cols[2].w - 8);
    const ketText = it.catatan_selisih || (
      toNumber(it.qty_diminta) !== toNumber(it.qty_diterima) && !input.isDraft
        ? `Selisih ${formatQty(toNumber(it.qty_diterima) - toNumber(it.qty_diminta))}`
        : "-"
    );
    const ketLines = wrapText(ketText, fontRegular, 7.2, cols[7].w - 8);
    const skuLines = wrapText(it.sku, fontMono, 7.0, cols[1].w - 8);
    const maxLines = Math.max(1, namaLines.length, ketLines.length, skuLines.length);
    const rowH = Math.max(19, maxLines * 10 + 8);

    if (y - rowH < FOOTER_SAFE_Y + 24) {
      page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
      pages.push(page);
      y = drawTopBanner(page, true);
      y = drawTableHeader(page, y);
    }

    const bg = idx % 2 === 1 ? ROW_ALT : WHITE;
    page.drawRectangle({
      x: MARGIN_X,
      y: y - rowH,
      width: CONTENT_W,
      height: rowH,
      color: bg,
      borderColor: BORDER_GRAY,
      borderWidth: 0.45,
    });

    let cx = MARGIN_X;
    const textBaseY = y - 12;

    page.drawText(String(idx + 1), { x: cx + 5, y: textBaseY, size: 7.5, font: fontRegular, color: SLATE_MUTED });
    cx += cols[0].w;

    skuLines.forEach((line, li) => {
      page.drawText(line, { x: cx + 4, y: textBaseY - li * 9.5, size: 7.0, font: fontMono, color: SLATE_DARK });
    });
    cx += cols[1].w;

    namaLines.forEach((line, li) => {
      page.drawText(line, { x: cx + 4, y: textBaseY - li * 10, size: 7.6, font: fontRegular, color: SLATE_DARK });
    });
    cx += cols[2].w;

    drawRightText(page, formatQty(it.qty_diminta), cx + cols[3].w - 5, textBaseY, 7.6, fontRegular, SLATE_DARK);
    cx += cols[3].w;

    drawRightText(page, formatQty(it.qty_fisik), cx + cols[4].w - 5, textBaseY, 7.6, fontRegular, SLATE_DARK);
    cx += cols[4].w;

    drawRightText(
      page,
      input.isDraft ? "-" : formatQty(it.qty_diterima),
      cx + cols[5].w - 5,
      textBaseY,
      7.6,
      fontBold,
      EMERALD_DARK,
    );
    cx += cols[5].w;

    page.drawText(toPdfSafeText(it.satuan), { x: cx + 4, y: textBaseY, size: 7.4, font: fontRegular, color: SLATE_MUTED });
    cx += cols[6].w;

    ketLines.forEach((line, li) => {
      page.drawText(line, { x: cx + 4, y: textBaseY - li * 9.5, size: 7.1, font: fontRegular, color: SLATE_MUTED });
    });

    y -= rowH;
  }

  // Baris Total
  const totalRowH = 22;
  if (y - totalRowH < FOOTER_SAFE_Y + 20) {
    page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
    pages.push(page);
    y = drawTopBanner(page, true);
  }
  page.drawRectangle({
    x: MARGIN_X,
    y: y - totalRowH,
    width: CONTENT_W,
    height: totalRowH,
    color: EMERALD_SOFT,
    borderColor: EMERALD_MAIN,
    borderWidth: 0.8,
  });
  page.drawText(`TOTAL (${input.items.length} jenis barang)`, {
    x: MARGIN_X + 8,
    y: y - 14.2,
    size: 8,
    font: fontBold,
    color: EMERALD_DARK,
  });
  const xDimRight = MARGIN_X + cols[0].w + cols[1].w + cols[2].w + cols[3].w;
  const xFisRight = xDimRight + cols[4].w;
  const xTerRight = xFisRight + cols[5].w;
  drawRightText(page, formatQty(sumDiminta), xDimRight - 5, y - 14.2, 8, fontBold, EMERALD_DARK);
  drawRightText(page, formatQty(sumFisik), xFisRight - 5, y - 14.2, 8, fontBold, EMERALD_DARK);
  drawRightText(page, input.isDraft ? "-" : formatQty(sumTerima), xTerRight - 5, y - 14.2, 8, fontBold, EMERALD_DARK);
  y -= totalRowH + 12;

  // Catatan umum transaksi (bila ada)
  if (input.catatan && toPdfSafeText(input.catatan)) {
    const noteLines = wrapText(`Catatan: ${input.catatan}`, fontRegular, 7.8, CONTENT_W - 18);
    const noteH = noteLines.length * 10.5 + 12;
    if (y - noteH < FOOTER_SAFE_Y + 12) {
      page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
      pages.push(page);
      y = drawTopBanner(page, true);
    }
    page.drawRectangle({
      x: MARGIN_X,
      y: y - noteH,
      width: CONTENT_W,
      height: noteH,
      color: ROW_ALT,
      borderColor: BORDER_GRAY,
      borderWidth: 0.6,
    });
    noteLines.forEach((line, li) => {
      page.drawText(line, {
        x: MARGIN_X + 9,
        y: y - 13 - li * 10.5,
        size: 7.8,
        font: fontRegular,
        color: SLATE_DARK,
      });
    });
    y -= noteH + 14;
  }

  // Blok tanda tangan digital PAdES + QR verifikasi (tidak boleh terpotong antar halaman)
  const securityBlockH = 144;
  if (y - securityBlockH < FOOTER_SAFE_Y + 10) {
    page = doc.addPage([A4_WIDTH, A4_HEIGHT]);
    pages.push(page);
    y = drawTopBanner(page, true);
  }

  const blockTopY = y;
  const sigBoxW = 228;
  const sigBoxH = 112;
  const sigBoxX = MARGIN_X;
  const sigBoxY = blockTopY - 22 - sigBoxH;

  page.drawText(
    input.isDraft ? "AREA PENGESAHAN (BELUM AKTIF)" : "SEGEL / TANDA TANGAN ELEKTRONIK (PAdES)",
    {
      x: MARGIN_X,
      y: blockTopY - 12,
      size: 8.2,
      font: fontBold,
      color: EMERALD_DARK,
    },
  );

  // Kotak area signature appearance PAdES (bukan gambar PNG tanda tangan)
  page.drawRectangle({
    x: sigBoxX,
    y: sigBoxY,
    width: sigBoxW,
    height: sigBoxH,
    color: input.isDraft ? ROW_ALT : isCertifiedMode ? EMERALD_SOFT : AMBER_BG,
    borderColor: input.isDraft ? BORDER_GRAY : isCertifiedMode ? EMERALD_MAIN : AMBER_BORDER,
    borderWidth: 1,
    borderDashArray: [4, 3],
  });

  if (input.isDraft) {
    page.drawText("DRAFT - BELUM DITANDATANGANI", {
      x: sigBoxX + 34,
      y: sigBoxY + 60,
      size: 8.5,
      font: fontBold,
      color: RED_DRAFT,
    });
    page.drawText("Tidak memanggil API PSrE pada tahap draft.", {
      x: sigBoxX + 30,
      y: sigBoxY + 45,
      size: 7.2,
      font: fontRegular,
      color: SLATE_MUTED,
    });
  } else if (isCertifiedMode) {
    const prov = toPdfSafeText(input.psreProviderLabel || "PSrE Resmi Terdaftar Komdigi");
    page.drawText("ZONA SEGEL ELEKTRONIK PAdES / X.509", {
      x: sigBoxX + 18,
      y: sigBoxY + 86,
      size: 7.8,
      font: fontBold,
      color: EMERALD_DARK,
    });
    page.drawText("Penampilan visual tanda tangan digital kriptografis", {
      x: sigBoxX + 14,
      y: sigBoxY + 64,
      size: 7.0,
      font: fontRegular,
      color: SLATE_MUTED,
    });
    page.drawText(`Penyedia: ${prov}`, {
      x: sigBoxX + 14,
      y: sigBoxY + 50,
      size: 7.0,
      font: fontBold,
      color: SLATE_DARK,
    });
    page.drawText("Dilindungi ByteRange + RFC 3161 TSA + LTV", {
      x: sigBoxX + 14,
      y: sigBoxY + 36,
      size: 6.8,
      font: fontRegular,
      color: EMERALD_DARK,
    });
    page.drawText("Cek mandiri: tte.komdigi.go.id/verifyPDF", {
      x: sigBoxX + 14,
      y: sigBoxY + 16,
      size: 6.8,
      font: fontMono,
      color: SLATE_MUTED,
    });
  } else {
    page.drawText("INTERNAL / BELUM TERSERTIFIKASI PSrE", {
      x: sigBoxX + 18,
      y: sigBoxY + 82,
      size: 8.0,
      font: fontBold,
      color: AMBER_TEXT,
    });
    page.drawText("Mode pengembangan/internal (SELF_SIGNED_DEMO).", {
      x: sigBoxX + 14,
      y: sigBoxY + 60,
      size: 7.0,
      font: fontRegular,
      color: SLATE_DARK,
    });
    page.drawText("Tidak diklaim sebagai TTE tersertifikasi untuk", {
      x: sigBoxX + 14,
      y: sigBoxY + 46,
      size: 7.0,
      font: fontRegular,
      color: AMBER_TEXT,
    });
    page.drawText("pembuktian hukum pihak ketiga.", {
      x: sigBoxX + 14,
      y: sigBoxY + 34,
      size: 7.0,
      font: fontRegular,
      color: AMBER_TEXT,
    });
  }

  // Kotak Verifikasi QR Code di kanan
  const qrBoxX = MARGIN_X + sigBoxW + 14;
  const qrBoxW = CONTENT_W - sigBoxW - 14;
  const qrBoxY = sigBoxY;
  const qrBoxH = sigBoxH;

  page.drawText("VERIFIKASI KEASLIAN DOKUMEN", {
    x: qrBoxX,
    y: blockTopY - 12,
    size: 8.2,
    font: fontBold,
    color: EMERALD_DARK,
  });

  page.drawRectangle({
    x: qrBoxX,
    y: qrBoxY,
    width: qrBoxW,
    height: qrBoxH,
    color: WHITE,
    borderColor: BORDER_GRAY,
    borderWidth: 0.85,
  });

  if (verificationUrl) {
    const qrSize = 90;
    drawVectorQr(page, verificationUrl, qrBoxX + 10, qrBoxY + 11, qrSize);

    const tx = qrBoxX + 10 + qrSize + 10;
    const tw = qrBoxW - qrSize - 26;
    page.drawText("Pindai QR untuk cek", { x: tx, y: qrBoxY + 90, size: 7.4, font: fontBold, color: SLATE_DARK });
    page.drawText("keaslian di halaman", { x: tx, y: qrBoxY + 79, size: 7.4, font: fontBold, color: SLATE_DARK });
    page.drawText("verifikasi publik:", { x: tx, y: qrBoxY + 68, size: 7.4, font: fontBold, color: SLATE_DARK });

    page.drawText(`No: ${noBukti}`, { x: tx, y: qrBoxY + 51, size: 6.7, font: fontMono, color: EMERALD_DARK });
    page.drawText(`Sig: ${hmacShort || "-"}`, { x: tx, y: qrBoxY + 39, size: 6.2, font: fontMono, color: SLATE_MUTED });

    const modeWrap = wrapText(`Mode: ${modeLabelShort}`, fontBold, 6.4, tw);
    modeWrap.slice(0, 2).forEach((line, li) => {
      page.drawText(line, { x: tx, y: qrBoxY + 25 - li * 8.5, size: 6.4, font: fontBold, color: isCertifiedMode ? EMERALD_DARK : AMBER_TEXT });
    });
  } else {
    page.drawText("QR verifikasi hanya diterbitkan", { x: qrBoxX + 22, y: qrBoxY + 64, size: 8, font: fontBold, color: SLATE_MUTED });
    page.drawText("setelah barang selesai diterima", { x: qrBoxX + 22, y: qrBoxY + 50, size: 8, font: fontRegular, color: SLATE_MUTED });
    page.drawText("dan dokumen difinalisasi.", { x: qrBoxX + 22, y: qrBoxY + 36, size: 8, font: fontRegular, color: SLATE_MUTED });
  }

  const signaturePlacement: SignaturePlacement = {
    pageIndex: pages.length - 1,
    pageNumber: pages.length,
    x: Math.round(sigBoxX),
    y: Math.round(sigBoxY),
    width: Math.round(sigBoxW),
    height: Math.round(sigBoxH),
  };

  // Pasang watermark DRAFT (bila draft) + Footer keamanan di SETIAP halaman
  const totalPages = pages.length;
  const cetakWita = formatWitaDateTime(nowIso);
  for (let i = 0; i < totalPages; i++) {
    const p = pages[i];
    if (input.isDraft) {
      drawDraftWatermark(p, fontBold);
    }

    p.drawLine({
      x: MARGIN_X,
      y: 44,
      width: CONTENT_W,
      height: 0.75,
      color: input.isDraft ? RED_DRAFT : EMERALD_MAIN,
    });

    const footerLeft = input.isDraft
      ? `DRAFT | ${noBukti} | Dicetak: ${cetakWita}`
      : `${noBukti} | HMAC: ${hmacShort || "-"} | ${modeLabelShort}`;
    p.drawText(toPdfSafeText(footerLeft), {
      x: MARGIN_X,
      y: 31,
      size: 6.7,
      font: fontMono,
      color: SLATE_MUTED,
    });

    p.drawText(
      "Hash SHA-256 file PDF final dicatat pasca-penandatanganan (tidak ditanam di dalam PDF).",
      {
        x: MARGIN_X,
        y: 20,
        size: 6.3,
        font: fontRegular,
        color: SLATE_MUTED,
      },
    );

    drawRightText(
      p,
      `Hal. ${i + 1} / ${totalPages}`,
      MARGIN_X + CONTENT_W,
      31,
      7.2,
      fontBold,
      EMERALD_DARK,
    );
    drawRightText(p, cetakWita, MARGIN_X + CONTENT_W, 20, 6.3, fontRegular, SLATE_MUTED);
  }

  const pdfBytes = await doc.save({ useObjectStreams: false });
  return {
    pdfBytes,
    signaturePlacement,
    pageCount: totalPages,
    verificationUrl,
    hmacShort,
  };
}