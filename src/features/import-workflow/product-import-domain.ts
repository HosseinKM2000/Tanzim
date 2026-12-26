import type { Product } from "@/features/app/inventory/types";
import { MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_MESSAGE } from "@/features/app/inventory/domain/inventory-quantity";
import { productNameError, productPriceError } from "@/features/app/inventory/domain/product-validation";
import { displayToCanonical, priceDisplayUnit, type PriceDisplayUnit } from "@/shared/lib/money/money";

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

function parsePrice(value: string, label: string, unit: PriceDisplayUnit, errors: string[]) {
  const display = parseInteger(value, label, false, errors);
  if (display == null) return null;
  try {
    return displayToCanonical(display, unit);
  } catch (error) {
    const multipleOfTen = unit === "RIAL" && error instanceof Error && error.message === "RIAL_PRICE_MUST_BE_MULTIPLE_OF_10";
    errors.push(multipleOfTen ? `${label} به ریال باید مضربی از ۱۰ باشد` : `${label} باید عدد صحیح و نامنفی باشد`);
    return null;
  }
}

export function buildReviewRows(extracted: ExtractedRow[], products: Product[], excludedIds: ReadonlySet<string> = new Set()): ReviewRow[] {
  const priceUnit = priceDisplayUnit();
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
    const salePriceValue = parsePrice(row.salePrice, "قیمت فروش", priceUnit, errors);
    const purchasePriceValue = parsePrice(row.purchasePrice, "قیمت خرید", priceUnit, errors);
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

export function summarizeReview(rows: ReviewRow[]) {
  return rows.reduce((summary, row) => {
    summary[row.excluded ? "EXCLUDED" : row.state] += 1;
    return summary;
  }, { MATCHED: 0, AMBIGUOUS: 0, NEW: 0, INVALID: 0, EXCLUDED: 0 });
}
