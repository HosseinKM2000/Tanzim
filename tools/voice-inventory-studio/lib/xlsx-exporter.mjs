import { fromBlob, loadWorkbook, workbookToBytes } from "@office-kit/xlsx/io";
import { addWorksheet, createWorkbook, getSheetByIndex } from "@office-kit/xlsx/workbook";
import { getCell, getMaxRow, setCell, setColumnWidth, setFreezePanes } from "@office-kit/xlsx/worksheet";
import { IMPORT_HEADERS, normalizePersianText, parseNonNegativeInt, validateInventoryRow } from "./processor.mjs";

export async function exportTanzimXlsxBytes(items) {
  const workbook = createWorkbook();
  const sheet = addWorksheet(workbook, "محصولات");

  const widths = [34, 16, 12, 16, 16, 22, 26, 18];
  IMPORT_HEADERS.forEach((header, idx) => {
    setCell(sheet, 1, idx + 1, header);
    setColumnWidth(sheet, idx + 1, widths[idx]);
  });
  setFreezePanes(sheet, { rows: 1, cols: 0 });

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

    setCell(sheet, rowNum, 1, name);
    if (sku) setCell(sheet, rowNum, 2, sku);
    setCell(sheet, rowNum, 3, qty);
    if (salePrice !== null) setCell(sheet, rowNum, 4, salePrice);
    if (purchasePrice !== null) setCell(sheet, rowNum, 5, purchasePrice);
    if (description) setCell(sheet, rowNum, 6, description);
    if (note) setCell(sheet, rowNum, 7, note);
    if (barcode) setCell(sheet, rowNum, 8, barcode);
  });

  const bytes = await workbookToBytes(workbook);
  return Buffer.from(bytes);
}

export async function parseTanzimXlsxBuffer(buffer) {
  const loaded = await loadWorkbook(fromBlob(new Blob([buffer])));
  const sheet = getSheetByIndex(loaded, 0);
  if (!sheet) throw new Error("فایل اکسل فاقد برگه معتبر است.");

  const headers = Array.from({ length: IMPORT_HEADERS.length + 2 }, (_, idx) => {
    const cell = getCell(sheet, 1, idx + 1);
    return cell ? String(cell.value ?? "").trim() : "";
  }).filter(Boolean);

  const pos = new Map(headers.map((h, i) => [h, i]));
  if (!pos.has("نام محصول") || !pos.has("تعداد")) {
    throw new Error("ستون‌های الزامی «نام محصول» و «تعداد» در فایل اکسل یافت نشد.");
  }

  const maxRow = getMaxRow(sheet);
  const rows = [];
  for (let r = 2; r <= maxRow; r += 1) {
    const cellText = (header) => {
      const idx = pos.get(header);
      if (idx == null) return "";
      const c = getCell(sheet, r, idx + 1);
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
