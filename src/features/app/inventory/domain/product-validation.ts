import { MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_MESSAGE } from "./inventory-quantity";
import { currencyUnitLabel } from "@/shared/lib/currency";

export const MAX_PRODUCT_NAME_LENGTH = 200;
export const MAX_PRODUCT_NOTE_LENGTH = 5000;
export const MAX_PRODUCT_PRICE = 999_999_999_999;

export const MAX_PRODUCT_PRICE_LABEL = MAX_PRODUCT_PRICE.toLocaleString("fa-IR");

export function productNameError(
  value: string | null | undefined,
  options: { required: boolean; label?: string } = { required: true },
): string | null {
  const label = options.label ?? "نام محصول";
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    return options.required ? `${label} نمی‌تواند خالی باشد` : null;
  }
  if (trimmed.length > MAX_PRODUCT_NAME_LENGTH) {
    return `${label} نباید بیشتر از ${MAX_PRODUCT_NAME_LENGTH.toLocaleString("fa-IR")} کاراکتر باشد`;
  }
  return null;
}

export function productPriceError(
  value: number | null | undefined,
  label = "قیمت",
): string | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return `${label} باید عدد صحیح و نامنفی باشد`;
  }
  if (value > MAX_PRODUCT_PRICE) {
    return `${label} نمی‌تواند بیشتر از ${MAX_PRODUCT_PRICE_LABEL} ${currencyUnitLabel()} باشد`;
  }
  return null;
}

export function productPriceMarginWarning(
  salePrice: number | null | undefined,
  purchasePrice: number | null | undefined,
): string | null {
  if (salePrice == null || purchasePrice == null) return null;
  if (!Number.isFinite(salePrice) || !Number.isFinite(purchasePrice)) return null;
  if (purchasePrice > salePrice) {
    return "قیمت فروش کمتر از قیمت خرید است";
  }
  return null;
}

export function productBelowCostLoss(
  salePrice: number | null | undefined,
  purchasePrice: number | null | undefined,
): number | null {
  if (salePrice == null || purchasePrice == null) return null;
  if (!Number.isFinite(salePrice) || !Number.isFinite(purchasePrice)) return null;
  if (purchasePrice <= 0 || salePrice < 0 || purchasePrice <= salePrice) return null;
  const loss = purchasePrice - salePrice;
  return Number.isFinite(loss) && loss > 0 ? loss : null;
}

export function productPriceMarginDetail(
  salePrice: number | null | undefined,
  purchasePrice: number | null | undefined,
): string | null {
  const warning = productPriceMarginWarning(salePrice, purchasePrice);
  if (!warning) return null;
  const loss = productBelowCostLoss(salePrice, purchasePrice);
  if (loss == null) return warning;
  return `${warning} (زیان ${loss.toLocaleString("fa-IR")} ${currencyUnitLabel()} به ازای هر واحد)`;
}

export function productNoteError(
  value: string | null | undefined,
  label = "توضیحات",
): string | null {
  if (value == null) return null;
  if (value.length > MAX_PRODUCT_NOTE_LENGTH) {
    return `${label} نباید بیشتر از ${MAX_PRODUCT_NOTE_LENGTH.toLocaleString("fa-IR")} کاراکتر باشد`;
  }
  return null;
}

export function lowStockThresholdError(value: number): string | null {
  if (!Number.isSafeInteger(value) || value < 0) {
    return "آستانه هشدار موجودی باید عدد صحیح و نامنفی باشد";
  }
  return value > MAX_PRODUCT_QUANTITY ? PRODUCT_QUANTITY_LIMIT_MESSAGE : null;
}
