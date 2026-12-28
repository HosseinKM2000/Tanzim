import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { IMPORT_HEADERS, normalizePersianText, parseNonNegativeInt, validateInventoryRow } from "./processor.mjs";

let cachedXlsxMods = null;

async function loadXlsxModules(repoRoot) {
  if (cachedXlsxMods) return cachedXlsxMods;
  const distDir = path.join(repoRoot, "node_modules", "@office-kit", "xlsx", "dist");
  if (fs.existsSync(path.join(distDir, "io.mjs"))) {
    const [io, wb, ws] = await Promise.all([
      import(pathToFileURL(path.join(distDir, "io.mjs")).href),
      import(pathToFileURL(path.join(distDir, "workbook.mjs")).href),
      import(pathToFileURL(path.join(distDir, "worksheet.mjs")).href),
    ]);
    cachedXlsxMods = { io, wb, ws };
    return cachedXlsxMods;
  }
  const [io, wb, ws] = await Promise.all([
    import("@office-kit/xlsx/io"),
    import("@office-kit/xlsx/workbook"),
    import("@office-kit/xlsx/worksheet"),
  ]);
  cachedXlsxMods = { io, wb, ws };
  return cachedXlsxMods;
}

export async function exportTanzimXlsxBytes(items, repoRoot) {
  const { io, wb, ws } = await loadXlsxModules(repoRoot);
  const workbook = wb.createWorkbook();
  const sheet = wb.addWorksheet(workbook, "محصولات");

  const widths = [34, 16, 12, 16, 16, 22, 26, 18];
  IMPORT_HEADERS.forEach((header, idx) => {
    ws.setCell(sheet, 1, idx + 1, header);
    ws.setColumnWidth(sheet, idx + 1, widths[idx]);
  });
  ws.setFreezePanes(sheet, { rows: 1, cols: 0 });

  items.forEach((item, idx) => {
    const rowNum = idx + 2;
    const name = normalizePersianText(item.name);
    const sku = normalizePersianText(item.sku || "");
    const qty = parseNonNegativeInt(item.quantity) ?? 0;
    const salePrice = parseNonNegativeInt(item.salePrice);
    const purchasePrice = parseNonNegativeInt(item.purchasePrice);
    const description = normalizePersianText(item.description || "");
    const note = normalizePersianText(item.note || "");
    const barcode = normalizePersianText(item.barcode || "");

    ws.setCell(sheet, rowNum, 1, name);
    if (sku) ws.setCell(sheet, rowNum, 2, sku);
    ws.setCell(sheet, rowNum, 3, qty);
    if (salePrice !== null) ws.setCell(sheet, rowNum, 4, salePrice);
    if (purchasePrice !== null) ws.setCell(sheet, rowNum, 5, purchasePrice);
    if (description) ws.setCell(sheet, rowNum, 6, description);
    if (note) ws.setCell(sheet, rowNum, 7, note);
    if (barcode) ws.setCell(sheet, rowNum, 8, barcode);
  });

  const bytes = await io.workbookToBytes(workbook);
  return Buffer.from(bytes);
}

export async function parseTanzimXlsxBuffer(buffer, repoRoot) {
  const { io, wb, ws } = await loadXlsxModules(repoRoot);
  const loaded = await io.loadWorkbook(io.fromBlob(new Blob([buffer])));
  const sheet = wb.getSheetByIndex(loaded, 0);
  if (!sheet) throw new Error("فایل اکسل فاقد برگه معتبر است.");

  const headers = Array.from({ length: IMPORT_HEADERS.length + 2 }, (_, idx) => {
    const cell = ws.getCell(sheet, 1, idx + 1);
    return cell ? String(cell.value ?? "").trim() : "";
  }).filter(Boolean);

  const pos = new Map(headers.map((h, i) => [h, i]));
  if (!pos.has("نام محصول") || !pos.has("تعداد")) {
    throw new Error("ستون‌های الزامی «نام محصول» و «تعداد» در فایل اکسل یافت نشد.");
  }

  const maxRow = ws.getMaxRow(sheet);
  const rows = [];
  for (let r = 2; r <= maxRow; r += 1) {
    const cellText = (header) => {
      const idx = pos.get(header);
      if (idx == null) return "";
      const c = ws.getCell(sheet, r, idx + 1);
      return c ? String(c.value ?? "").trim() : "";
    };
    const name = normalizePersianText(cellText("نام محصول"));
    if (!name) continue;
    const desc = normalizePersianText(cellText("توضیحات"));
    const unitMatch = desc.match(/واحد\s*[:؛]?\s*(\S+)/);
    const entry = {
      id: `xlsx_${r}`,
      name,
      sku: normalizePersianText(cellText("SKU")),
      quantity: parseNonNegativeInt(cellText("تعداد")) ?? 0,
      unit: unitMatch ? unitMatch[1] : "عدد",
      salePrice: parseNonNegativeInt(cellText("قیمت فروش") || cellText("قیمت")),
      purchasePrice: parseNonNegativeInt(cellText("قیمت خرید")),
      description: desc,
      note: normalizePersianText(cellText("یادداشت")),
      barcode: normalizePersianText(cellText("بارکد اصلی")),
      sources: [],
      transcripts: [],
      needsReview: false,
      reviewReasons: [],
      errors: [],
    };
    entry.errors = validateInventoryRow(entry);
    rows.push(entry);
  }
  return rows;
}

export function buildTanzimCsvString(items) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    IMPORT_HEADERS.map(esc).join(","),
    ...items.map((item) =>
      [
        normalizePersianText(item.name),
        normalizePersianText(item.sku || ""),
        parseNonNegativeInt(item.quantity) ?? 0,
        item.salePrice ?? "",
        item.purchasePrice ?? "",
        normalizePersianText(item.description || ""),
        normalizePersianText(item.note || ""),
        normalizePersianText(item.barcode || ""),
      ]
        .map(esc)
        .join(","),
    ),
  ];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
