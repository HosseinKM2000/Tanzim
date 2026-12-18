import type { Product } from "@/features/app/inventory/types";
import { MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_MESSAGE } from "@/features/app/inventory/domain/inventory-quantity";
import { productNameError, productPriceError } from "@/features/app/inventory/domain/product-validation";

export type MockOcrScenario = "valid" | "missing" | "persian-digits" | "ambiguous" | "duplicates" | "multiple" | "invalid-price" | "failure";
export type ImportRowState = "MATCHED" | "AMBIGUOUS" | "NEW" | "INVALID" | "EXCLUDED";
export type StockDirection = "increase" | "decrease";

export type ExtractedRow = {
  sourceId: string;
  name: string;
  quantity: string;
  salePrice: string;
  purchasePrice: string;
  productId?: number;
  confidence?: number;
  needsReview?: boolean;
  reviewReasons?: string[];
};

export type ReviewRow = ExtractedRow & {
  state: ImportRowState;
  quantityValue: number | null;
  salePriceValue: number | null;
  purchasePriceValue: number | null;
  matchedProductId: number | null;
  candidateIds: number[];
  errors: string[];
  excluded: boolean;
};

const persianDigits = "۰۱۲۳۴۵۶۷۸۹";
const arabicDigits = "٠١٢٣٤٥٦٧٨٩";

export function normalizeImportText(value: string) {
  return value.normalize("NFC").replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/\s+/g, " ").trim();
}

export function normalizeImportDigits(value: string) {
  return value
    .replace(/[۰-۹]/g, (digit) => String(persianDigits.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String(arabicDigits.indexOf(digit)));
}

function parseInteger(value: string, label: string, required: boolean, errors: string[]) {
  const normalized = normalizeImportDigits(value).replace(/[٬,\s]/g, "");
  if (!normalized) {
    if (required) errors.push(`${label} الزامی است`);
    return null;
  }
  const number = Number(normalized);
  if (!/^\d+$/.test(normalized) || !Number.isSafeInteger(number)) {
    errors.push(`${label} باید عدد صحیح و نامنفی باشد`);
    return null;
  }
  return number;
}

export function buildReviewRows(extracted: ExtractedRow[], products: Product[], excludedIds: ReadonlySet<string> = new Set()): ReviewRow[] {
  const normalizedProducts = products.map((product) => ({
    id: product.id,
    name: normalizeImportText(product.custom_label || product.catalog_product?.name || "").toLocaleLowerCase("fa"),
  }));
  const seen = new Set<string>();
  return extracted.map((row) => {
    const errors: string[] = [];
    const name = normalizeImportText(row.name);
    const nameError = productNameError(name);
    if (nameError) errors.push(nameError);
    const quantityValue = parseInteger(row.quantity, "تعداد", false, errors);
    const salePriceValue = parseInteger(row.salePrice, "قیمت فروش", false, errors);
    const purchasePriceValue = parseInteger(row.purchasePrice, "قیمت خرید", false, errors);
    if (quantityValue != null && quantityValue > MAX_PRODUCT_QUANTITY) errors.push(PRODUCT_QUANTITY_LIMIT_MESSAGE);
    for (const priceError of [productPriceError(salePriceValue, "قیمت فروش"), productPriceError(purchasePriceValue, "قیمت خرید")]) {
      if (priceError) errors.push(priceError);
    }
    const exactId = row.productId && products.some((product) => product.id === row.productId) ? row.productId : null;
    const candidates = exactId ? [exactId] : normalizedProducts.filter((product) => product.name === name.toLocaleLowerCase("fa")).map((product) => product.id);
    const duplicateKey = candidates.length === 1 ? `id:${candidates[0]}` : `name:${name.toLocaleLowerCase("fa")}`;
    const excluded = excludedIds.has(row.sourceId);
    if (!excluded && seen.has(duplicateKey)) errors.push("ردیف تکراری است؛ یکی را کنار بگذارید یا اصلاح کنید");
    if (!excluded) seen.add(duplicateKey);
    const state: ImportRowState = errors.length ? "INVALID" : candidates.length === 1 ? "MATCHED" : candidates.length > 1 ? "AMBIGUOUS" : "NEW";
    return { ...row, name, quantityValue, salePriceValue, purchasePriceValue, matchedProductId: candidates.length === 1 ? candidates[0] : null, candidateIds: candidates, errors, state, excluded };
  });
}

const scenarios: Record<Exclude<MockOcrScenario, "failure">, ExtractedRow[]> = {
  valid: [{ sourceId: "mock-valid-1", name: "فیلتر روغن", quantity: "4", salePrice: "850000", purchasePrice: "620000" }],
  missing: [{ sourceId: "mock-missing-1", name: "", quantity: "2", salePrice: "", purchasePrice: "" }],
  "persian-digits": [{ sourceId: "mock-fa-1", name: "لنت ترمز", quantity: "۱۲", salePrice: "۱٬۲۵۰٬۰۰۰", purchasePrice: "۹۸۰۰۰۰" }],
  ambiguous: [{ sourceId: "mock-ambiguous-1", name: "روغن موتور", quantity: "2", salePrice: "900000", purchasePrice: "" }],
  duplicates: [
    { sourceId: "mock-duplicate-1", name: "شمع موتور", quantity: "4", salePrice: "500000", purchasePrice: "350000" },
    { sourceId: "mock-duplicate-2", name: "شمع موتور", quantity: "4", salePrice: "500000", purchasePrice: "350000" },
  ],
  multiple: [
    { sourceId: "mock-multiple-1", name: "فیلتر هوا", quantity: "3", salePrice: "700000", purchasePrice: "480000" },
    { sourceId: "mock-multiple-2", name: "تسمه دینام", quantity: "2", salePrice: "1400000", purchasePrice: "1100000" },
    { sourceId: "mock-multiple-3", name: "ضدیخ", quantity: "6", salePrice: "420000", purchasePrice: "310000" },
  ],
  "invalid-price": [{ sourceId: "mock-price-1", name: "باتری خودرو", quantity: "1", salePrice: "توافقی", purchasePrice: "-20" }],
};

export async function extractMockRows(scenario: MockOcrScenario): Promise<ExtractedRow[]> {
  await Promise.resolve();
  if (scenario === "failure") throw new Error("استخراج آزمایشی انجام نشد؛ تصویر را جایگزین و دوباره تلاش کنید");
  return scenarios[scenario].map((row) => ({ ...row }));
}

export function summarizeReview(rows: ReviewRow[]) {
  return rows.reduce((summary, row) => {
    summary[row.excluded ? "EXCLUDED" : row.state] += 1;
    return summary;
  }, { MATCHED: 0, AMBIGUOUS: 0, NEW: 0, INVALID: 0, EXCLUDED: 0 });
}
