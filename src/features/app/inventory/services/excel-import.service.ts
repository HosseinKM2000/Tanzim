import { barcodeLookupCandidates, inferSymbology, validateBarcode } from "@/features/barcode/domain/barcode";
import { barcodeRepository } from "@/features/barcode/services/barcode-repository";
import { accessState } from "@/shared/access/access-state";
import { displayToCanonical, formatMoney, priceDisplayUnit, type PriceDisplayUnit } from "@/shared/lib/money/money";
import type { Product } from "../types";
import { createProductInitialValues } from "../form/product-form.initial";
import { inventoryRepository } from "./inventory.repository";
import { inventoryService } from "./inventory-service";
import { MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_MESSAGE } from "../domain/inventory-quantity";
import {
  MAX_PRODUCT_NAME_LENGTH,
  MAX_PRODUCT_NOTE_LENGTH,
  MAX_PRODUCT_PRICE,
} from "../domain/product-validation";
import { normalizeSku } from "@/features/product-identification/product-sku.service";
import { productSkuRepository } from "@/features/product-identification/product-sku.repository";
import { getIdentificationSettingsForProductForm } from "@/features/product-identification/identification-settings.api";

export const IMPORT_HEADERS = ["نام محصول", "SKU", "تعداد", "قیمت فروش", "قیمت خرید", "توضیحات", "یادداشت", "بارکد اصلی"] as const;
const LEGACY_PRICE_HEADER = "قیمت";
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
const CHUNK_SIZE = 50;
const LAST_IMPORT_FINGERPRINT_KEY = "excelImport:v1:lastFingerprint";

export type ImportProgress = { done: number; total: number; batch: number; batches: number };
export type ImportCommitResult = { created: number; updated: number; duplicate: number; batches: number };

export function importRowLimit(): number | null {
  const limit = accessState.entitlement()?.limits.import_rows_per_file;
  if (typeof limit !== "number" && limit !== null) {
    throw new Error("سقف ورود گروهی برای طرح شما مشخص نیست. اتصال را بررسی کنید و دوباره تلاش کنید.");
  }
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new Error("سقف ورود گروهی برای طرح شما مشخص نیست. اتصال را بررسی کنید و دوباره تلاش کنید.");
  }
  return limit;
}

export function importNameKey(value: string) {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("fa");
}

export function partitionImportRows(rows: ImportRow[], existingNames: Iterable<string>) {
  const known = new Set(Array.from(existingNames, importNameKey).filter(Boolean));
  const fresh: ImportRow[] = [];
  let duplicate = 0;
  for (const row of rows) {
    const key = importNameKey(row.name);
    if (!key || known.has(key)) {
      duplicate += 1;
      continue;
    }
    known.add(key);
    fresh.push(row);
  }
  return { fresh, duplicate };
}

export type ImportRow = { row: number; name: string; sku: string; quantity: number; price: number; priceDisplay?: number | null; salePrice: number | null; purchasePrice: number | null; description: string; note: string; barcode: string; errors: string[] };

function normalizeDigits(value: string) {
  return value.replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit))).replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
}

function ungroupedNumber(value: unknown) {
  return normalizeDigits(String(value)).replace(/[,٬\s]/g, "");
}

function quantityValue(value: unknown, errors: string[]) {
  if (value == null || value === "") return 0;
  const raw = ungroupedNumber(value);
  const number = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(number) || number < 0) errors.push("تعداد باید عدد صحیح و نامنفی باشد");
  else if (number > MAX_PRODUCT_QUANTITY) errors.push(PRODUCT_QUANTITY_LIMIT_MESSAGE);
  return number;
}

function priceValue(value: unknown, field: string, unit: PriceDisplayUnit, errors: string[]) {
  if (value == null || value === "") return { canonical: null, display: null };
  const raw = ungroupedNumber(value);
  const display = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(display)) {
    errors.push(`${field} باید عدد صحیح و نامنفی باشد`);
    return { canonical: null, display: null };
  }
  let canonical: number;
  try {
    canonical = displayToCanonical(display, unit);
  } catch (error) {
    const isMultipleOfTen = unit === "RIAL" && error instanceof Error && error.message === "RIAL_PRICE_MUST_BE_MULTIPLE_OF_10";
    errors.push(isMultipleOfTen ? `${field} به ریال باید مضربی از ۱۰ باشد` : `${field} باید عدد صحیح و نامنفی باشد`);
    return { canonical: null, display };
  }
  if (canonical > MAX_PRODUCT_PRICE) {
    errors.push(`${field} نمی‌تواند بیشتر از ${formatMoney(MAX_PRODUCT_PRICE, unit)} باشد`);
  }
  return { canonical, display };
}

function textValue(cell: { value: unknown; hyperlinkId?: number } | undefined, errors: string[]) {
  if (!cell) return "";
  if (cell.hyperlinkId || (typeof cell.value === "object" && cell.value !== null)) {
    errors.push("فرمول، پیوند و مقدار پیچیده مجاز نیست");
    return "";
  }
  return String(cell.value ?? "").trim();
}

export async function parseProductWorkbook(file: File): Promise<ImportRow[]> {
  if (!file.name.toLowerCase().endsWith(".xlsx")) throw new Error("فقط فایل اکسل پذیرفته می‌شود");
  if (file.size > IMPORT_MAX_BYTES) throw new Error("حجم فایل نباید بیشتر از ۲۰ مگابایت باشد");
  const [{ fromBlob, loadWorkbook }, { getSheetByIndex }, { getCell, getMaxRow }] = await Promise.all([
    import("@office-kit/xlsx/io"), import("@office-kit/xlsx/workbook"), import("@office-kit/xlsx/worksheet"),
  ]);
  const workbook = await loadWorkbook(fromBlob(file));
  const sheet = getSheetByIndex(workbook, 0);
  if (!sheet) throw new Error("فایل باید حداقل یک برگه داشته باشد");
  const headers = Array.from({ length: IMPORT_HEADERS.length + 1 }, (_, index) => textValue(getCell(sheet, 1, index + 1), [])).filter(Boolean);
  const positions = new Map(headers.map((header, index) => [header, index]));
  if (positions.has(LEGACY_PRICE_HEADER) && positions.has(IMPORT_HEADERS[3])) throw new Error("ستون قیمت و قیمت فروش هم‌زمان مجاز نیستند");
  const saleHeader = positions.has(IMPORT_HEADERS[3]) ? IMPORT_HEADERS[3] : positions.has(LEGACY_PRICE_HEADER) ? LEGACY_PRICE_HEADER : null;
  if (!positions.has(IMPORT_HEADERS[0]) || !positions.has(IMPORT_HEADERS[2])) throw new Error("ستون‌های نام محصول و تعداد الزامی هستند");
  const allowed = new Set<string>([...IMPORT_HEADERS, LEGACY_PRICE_HEADER]);
  if (headers.some((header) => !allowed.has(header)) || new Set(headers).size !== headers.length) throw new Error("ستون‌های فایل تکراری یا ناشناخته هستند");
  const maxRow = getMaxRow(sheet);
  const rowLimit = importRowLimit();
  const rowCount = Math.max(0, maxRow - 1);
  if (rowLimit !== null && rowCount > rowLimit) {
    throw new Error(`حداکثر ${rowLimit.toLocaleString("fa-IR")} ردیف در هر فایل برای طرح شما قابل ورود است`);
  }
  const rows: ImportRow[] = [];
  const priceUnit = priceDisplayUnit();
  for (let row = 2; row <= maxRow; row += 1) {
    const errors: string[] = [];
    const values = headers.map((_, col) => textValue(getCell(sheet, row, col + 1), errors));
    if (values.every((value) => !value)) continue;
    const value = (header: string) => values[positions.get(header) ?? -1] ?? "";
    const name = value(IMPORT_HEADERS[0]).normalize("NFC").trim();
    if (!name) errors.push("نام محصول الزامی است");
    if (name.length > MAX_PRODUCT_NAME_LENGTH) errors.push("نام محصول بیش از ۲۰۰ نویسه است");
    const sku = value(IMPORT_HEADERS[1]);
    const skuColumn = positions.get(IMPORT_HEADERS[1]);
    const skuCell = skuColumn == null ? undefined : getCell(sheet, row, skuColumn + 1);
    if (sku && typeof skuCell?.value === "number") errors.push("SKU باید به‌صورت متن وارد شود تا صفرهای ابتدایی حفظ شوند");
    if (sku) {
      try { normalizeSku(sku); } catch { errors.push("SKU معتبر نیست"); }
    }
    const description = value(IMPORT_HEADERS[5]);
    const note = value(IMPORT_HEADERS[6]);
    if (description.length > MAX_PRODUCT_NOTE_LENGTH) errors.push("توضیحات بیش از ۵٬۰۰۰ کاراکتر است");
    if (note.length > MAX_PRODUCT_NOTE_LENGTH) errors.push("یادداشت بیش از ۵٬۰۰۰ کاراکتر است");
    const barcode = value(IMPORT_HEADERS[7]);
    if (barcode) {
      const validation = validateBarcode(barcode, inferSymbology(barcode));
      if (!validation.valid) errors.push(validation.error ?? "بارکد نامعتبر است");
    }
    const sale = priceValue(saleHeader ? value(saleHeader) : "", "قیمت فروش", priceUnit, errors);
    const purchase = priceValue(value(IMPORT_HEADERS[4]), "قیمت خرید", priceUnit, errors);
    rows.push({ row, name, sku, quantity: quantityValue(value(IMPORT_HEADERS[2]), errors), price: sale.canonical ?? 0, priceDisplay: sale.display, salePrice: sale.canonical, purchasePrice: purchase.canonical, description, note, barcode, errors });
  }
  return rows;
}

export async function downloadImportTemplate() {
  const [{ workbookToBytes }, { createWorkbook, addWorksheet }, { setCell, setColumnWidth, setFreezePanes }] = await Promise.all([
    import("@office-kit/xlsx/io"), import("@office-kit/xlsx/workbook"), import("@office-kit/xlsx/worksheet"),
  ]);
  const workbook = createWorkbook();
  const sheet = addWorksheet(workbook, "محصولات");
  IMPORT_HEADERS.forEach((header, index) => { setCell(sheet, 1, index + 1, header); setColumnWidth(sheet, index + 1, index === 0 ? 28 : 18); });
  setFreezePanes(sheet, { rows: 1, cols: 0 });
  const bytes = await workbookToBytes(workbook);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const url = URL.createObjectURL(new Blob([data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const link = document.createElement("a"); link.href = url; link.download = "tanzim-products-template.xlsx"; link.click();
  URL.revokeObjectURL(url);
}

function toProduct(row: ImportRow): Product {
  const product = createProductInitialValues();
  return { ...product, custom_label: row.name, quantity: row.quantity, price: row.price, sale_price: row.salePrice, purchase_price: row.purchasePrice, price_missing: row.salePrice == null, note: row.note || null, catalog_product: { ...product.catalog_product, name: row.name, description: row.description || null } };
}

async function validateBarcodeBatch(rows: ImportRow[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.barcode) continue;
    accessState.requireCapability("barcode.manage");
    accessState.requireStorePermission("barcodes.manage");
    const candidates = barcodeLookupCandidates(row.barcode, inferSymbology(row.barcode));
    if (candidates.some((candidate) => seen.has(candidate))) throw new Error(`بارکد تکراری در ردیف ${row.row.toLocaleString("fa-IR")}`);
    const existing = (await Promise.all(candidates.map((candidate) => barcodeRepository.findByValue(candidate)))).flat().some((item) => item.is_active);
    if (existing) throw new Error(`بارکد ردیف ${row.row.toLocaleString("fa-IR")} قبلاً ثبت شده است`);
    candidates.forEach((candidate) => seen.add(candidate));
  }
}

async function validateSkuBatch(rows: ImportRow[]) {
  const withSku = rows.filter((row) => row.sku);
  if (withSku.length === 0) return;
  const policy = await getIdentificationSettingsForProductForm();
  if (policy.sku_mode !== "imported" && policy.sku_mode !== "hybrid") {
    throw new Error("سیاست فعلی مجموعه اجازه ورود SKU از فایل را نمی‌دهد");
  }
  const seen = new Set<string>();
  for (const row of withSku) {
    const { canonical } = normalizeSku(row.sku);
    if (seen.has(canonical)) throw new Error(`SKU تکراری در ردیف ${row.row.toLocaleString("fa-IR")}`);
    if ((await productSkuRepository.findCanonical(canonical)).length) {
      throw new Error(`SKU ردیف ${row.row.toLocaleString("fa-IR")} قبلاً ثبت یا رزرو شده است`);
    }
    seen.add(canonical);
  }
}

export async function fingerprintImportFile(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function lastImportedFingerprint() {
  try {
    return sessionStorage.getItem(LAST_IMPORT_FINGERPRINT_KEY);
  } catch {
    return null;
  }
}

export function rememberImportedFingerprint(fingerprint: string) {
  try {
    sessionStorage.setItem(LAST_IMPORT_FINGERPRINT_KEY, fingerprint);
  } catch {
    // Private browsing can reject sessionStorage. The in-page warning still covers this session.
  }
}

export async function importProductRows(rows: ImportRow[], onProgress?: (progress: ImportProgress) => void): Promise<ImportCommitResult> {
  accessState.requireTool("import");
  const existing = await inventoryRepository.getAll();
  const { fresh, duplicate } = partitionImportRows(rows, existing.filter((product) => !product.deleted_at).map((product) => product.custom_label || product.catalog_product?.name || ""));
  await validateBarcodeBatch(fresh);
  await validateSkuBatch(fresh);
  const batches = fresh.length === 0 ? 0 : Math.ceil(fresh.length / CHUNK_SIZE);
  let created = 0;
  let batch = 0;
  for (let offset = 0; offset < fresh.length; offset += CHUNK_SIZE) {
    const sourceRows = fresh.slice(offset, offset + CHUNK_SIZE);
    batch += 1;
    const saved = await inventoryService.createMany(
      sourceRows.map(toProduct),
      sourceRows.map((row) => row.barcode
        ? [{ value: row.barcode, source: "manufacturer" as const, meaning: "unit" as const, scanQuantity: 1 }]
        : []),
      sourceRows.map((row) => row.sku ? { value: row.sku, source: "imported" as const } : null),
    );
    created += saved.length;
    onProgress?.({ done: created + duplicate, total: rows.length, batch, batches });
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  if (fresh.length === 0) onProgress?.({ done: duplicate, total: rows.length, batch: 0, batches: 0 });
  return { created, updated: 0, duplicate, batches };
}
