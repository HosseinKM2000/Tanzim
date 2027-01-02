import { afterEach, describe, expect, it, vi } from "vitest";
import { workbookToBytes } from "@office-kit/xlsx/io";
import { addWorksheet, createWorkbook } from "@office-kit/xlsx/workbook";
import { setCell } from "@office-kit/xlsx/worksheet";
import { makeFormula } from "@office-kit/xlsx/cell";
import { IMPORT_HEADERS, IMPORT_MAX_BYTES, parseProductWorkbook, partitionImportRows, type ImportRow } from "@/features/app/inventory/services/excel-import.service";
import type { PriceDisplayUnit } from "@/shared/lib/money/money";

const entitlement = vi.hoisted(() => vi.fn<() => { limits: { import_rows_per_file?: number | null } }>(
  () => ({ limits: { import_rows_per_file: 5000 } }),
));
const currentUser = vi.hoisted(() => vi.fn<() => { price_display_unit?: PriceDisplayUnit } | null>(() => null));

vi.mock("@/shared/access/access-state", () => ({
  accessState: { entitlement, user: currentUser },
}));

async function workbookFile(row: unknown[]) {
  const workbook = createWorkbook();
  const sheet = addWorksheet(workbook, "محصولات");
  IMPORT_HEADERS.forEach((header, index) => setCell(sheet, 1, index + 1, header));
  const withEmptySku = [row[0], "", ...row.slice(1)];
  withEmptySku.forEach((value, index) => setCell(sheet, 2, index + 1, value as never));
  const bytes = await workbookToBytes(workbook);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new File([data], "products.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

async function workbookWithHeaders(headers: string[], row: unknown[]) {
  const workbook = createWorkbook();
  const sheet = addWorksheet(workbook, "محصولات");
  headers.forEach((header, index) => setCell(sheet, 1, index + 1, header));
  row.forEach((value, index) => setCell(sheet, 2, index + 1, value as never));
  const bytes = await workbookToBytes(workbook);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new File([data], "products.xlsx");
}

describe("Excel product import", () => {
  afterEach(() => currentUser.mockReturnValue(null));

  it("uses Excel wording in the unsupported-file message", async () => {
    await expect(parseProductWorkbook(new File([], "products.csv"))).rejects.toThrow("فقط فایل اکسل پذیرفته می‌شود");
  });

  it("normalizes Persian digits and validates a normal row locally", async () => {
    const rows = await parseProductWorkbook(await workbookFile(["محصول تست", "۱۲", "۲۵۰٬۰۰۰", "", "شرح", "یادداشت"]));
    expect(rows).toEqual([expect.objectContaining({ name: "محصول تست", quantity: 12, price: 250_000, errors: [] })]);
  });

  it("preserves text SKUs with leading zeroes and rejects numeric SKU cells", async () => {
    const [textSku] = await parseProductWorkbook(await workbookWithHeaders(
      ["نام محصول", "SKU", "تعداد"], ["محصول SKU", "00123", 1],
    ));
    expect(textSku).toMatchObject({ sku: "00123", errors: [] });
    const [numericSku] = await parseProductWorkbook(await workbookWithHeaders(
      ["نام محصول", "SKU", "تعداد"], ["محصول عددی", 123, 1],
    ));
    expect(numericSku.errors).toContain("SKU باید به‌صورت متن وارد شود تا صفرهای ابتدایی حفظ شوند");
  });

  it("keeps empty prices unknown and accepts explicit zero", async () => {
    const [unknown] = await parseProductWorkbook(await workbookFile(["بدون قیمت", 1, "", ""]));
    const [free] = await parseProductWorkbook(await workbookFile(["رایگان", 1, 0, 0]));
    expect(unknown).toMatchObject({ salePrice: null, purchasePrice: null });
    expect(free).toMatchObject({ salePrice: 0, purchasePrice: 0, errors: [] });
  });

  it("converts RIAL workbook prices to canonical toman before saving", async () => {
    currentUser.mockReturnValue({ price_display_unit: "RIAL" });
    const [row] = await parseProductWorkbook(await workbookFile(["کالای ریالی", "۳", "۱۲۵٬۰۰۰", "۸۰٬۰۰۰"]));
    expect(row).toMatchObject({
      name: "کالای ریالی",
      quantity: 3,
      price: 12_500,
      priceDisplay: 125_000,
      salePrice: 12_500,
      purchasePrice: 8_000,
      errors: [],
    });
  });

  it("maps the legacy price column to sale price and accepts omitted price columns", async () => {
    const [legacy] = await parseProductWorkbook(await workbookWithHeaders(["نام محصول", "تعداد", "قیمت"], ["قدیمی", 2, 90]));
    const [unknown] = await parseProductWorkbook(await workbookWithHeaders(["نام محصول", "تعداد"], ["نامشخص", 1]));
    expect(legacy).toMatchObject({ salePrice: 90, purchasePrice: null });
    expect(unknown).toMatchObject({ salePrice: null, purchasePrice: null });
  });

  it("rejects conflicting legacy and canonical sale columns", async () => {
    await expect(parseProductWorkbook(await workbookWithHeaders(["نام محصول", "تعداد", "قیمت", "قیمت فروش"], ["تکراری", 1, 10, 11]))).rejects.toThrow("هم‌زمان");
  });

  it("rejects RIAL prices that are not multiples of 10 while preserving the entered display value", async () => {
    currentUser.mockReturnValue({ price_display_unit: "RIAL" });
    const [invalid] = await parseProductWorkbook(await workbookFile(["نامعتبر", 1, "125001", "80000"]));
    expect(invalid).toMatchObject({
      salePrice: null,
      purchasePrice: 8_000,
      price: 0,
      priceDisplay: 125_001,
    });
    expect(invalid.errors).toContain("قیمت فروش به ریال باید مضربی از ۱۰ باشد");
  });

  it("reports the RIAL ceiling in the active display unit", async () => {
    currentUser.mockReturnValue({ price_display_unit: "RIAL" });
    const [over] = await parseProductWorkbook(await workbookFile(["گران", 1, 10_000_000_000_000, ""]));
    expect(over.errors).toContain("قیمت فروش نمی‌تواند بیشتر از ۹٬۹۹۹٬۹۹۹٬۹۹۹٬۹۹۰ ریال باشد");
  });

  it("rejects formulas instead of evaluating imported workbook content", async () => {
    const rows = await parseProductWorkbook(await workbookFile(["محصول", makeFormula("1+1", { cachedValue: 2 })]));
    expect(rows[0].errors).toContain("فرمول، پیوند و مقدار پیچیده مجاز نیست");
  });

  it("rejects files above the shared 20MB cap and denies an unknown row ceiling", async () => {
    const file = await workbookFile(["کالا", 1, 10, ""]);
    Object.defineProperty(file, "size", { value: IMPORT_MAX_BYTES + 1 });
    await expect(parseProductWorkbook(file)).rejects.toThrow("۲۰ مگابایت");
    entitlement.mockReturnValueOnce({ limits: {} });
    await expect(parseProductWorkbook(await workbookFile(["کالا", 1, 10, ""]))).rejects.toThrow("مشخص نیست");
  });

  it("applies the plan row ceiling and reports duplicate names before create", async () => {
    entitlement.mockReturnValueOnce({ limits: { import_rows_per_file: 1 } });
    const workbook = createWorkbook();
    const sheet = addWorksheet(workbook, "محصولات");
    IMPORT_HEADERS.forEach((header, index) => setCell(sheet, 1, index + 1, header));
    setCell(sheet, 2, 1, "اول"); setCell(sheet, 2, 3, 1);
    setCell(sheet, 3, 1, "دوم"); setCell(sheet, 3, 3, 1);
    const bytes = await workbookToBytes(workbook);
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    await expect(parseProductWorkbook(new File([data], "products.xlsx"))).rejects.toThrow("حداکثر");

    const row = (name: string): ImportRow => ({ row: 2, name, sku: "", quantity: 1, price: 1, salePrice: 1, purchasePrice: null, description: "", note: "", barcode: "", errors: [] });
    expect(partitionImportRows([row("کالا"), row("کالا"), row("نو")], ["کالا"])).toMatchObject({ duplicate: 2, fresh: [expect.objectContaining({ name: "نو" })] });
  });

  it("parses the supported 1,000-row ceiling within the performance budget", async () => {
    const workbook = createWorkbook();
    const sheet = addWorksheet(workbook, "محصولات");
    IMPORT_HEADERS.forEach((header, index) => setCell(sheet, 1, index + 1, header));
    for (let row = 2; row <= 1001; row++) {
      setCell(sheet, row, 1, `محصول ${row - 1}`);
      setCell(sheet, row, 3, row);
      setCell(sheet, row, 4, row * 1000);
    }
    const bytes = await workbookToBytes(workbook);
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const file = new File([data], "products.xlsx");
    const started = performance.now();
    const rows = await parseProductWorkbook(file);
    expect(rows).toHaveLength(1000);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
