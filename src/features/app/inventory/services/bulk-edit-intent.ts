import type { BulkProductIntent } from "./inventory-service";
import { normalizeOptionalInteger } from "./localized-integer";

export type BulkCategoryChoice = "unchanged" | "remove" | `${number}`;
export type BulkAlertChoice = "unchanged" | "enable" | "disable";

export type BulkEditValues = {
  category: BulkCategoryChoice;
  priceIncreasePercent: string;
  alert: BulkAlertChoice;
  threshold: string;
};

export { normalizeOptionalInteger } from "./localized-integer";

const PERSIAN_DIGITS: Record<string, string> = {
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
};

export function normalizePercentageInput(raw: string): string {
  const mapped = raw
    .replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_DIGITS[ch] ?? ch)
    .replace(/[٫,،]/g, ".");
  let seenDot = false;
  let out = "";
  for (const ch of mapped) {
    if (ch >= "0" && ch <= "9") {
      out += ch;
    } else if (ch === "." && !seenDot) {
      seenDot = true;
      out += out.length === 0 ? "0." : ".";
    }
  }
  return out;
}

export function normalizeOptionalPercentage(raw: string): number | undefined {
  const cleaned = normalizePercentageInput(raw).trim();
  if (!cleaned) return undefined;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) return Number.NaN;
  return Math.round(parsed * 100) / 100;
}

/**
 * Computes new integer price from currentPrice * (1 + percent / 100) without floating-point drift.
 * Products with missing or zero price return null so no fabricated price is assigned.
 */
export function calculatePercentagePrice(
  currentPrice: number | null | undefined,
  percent: number,
  priceMissing = false,
): number | null {
  if (priceMissing || currentPrice == null || !Number.isFinite(currentPrice) || currentPrice <= 0) {
    return null;
  }
  const basisPoints = Math.round(percent * 100);
  const next = Math.round((currentPrice * (10000 + basisPoints)) / 10000);
  return Number.isSafeInteger(next) && next >= 0 ? next : null;
}

export function buildBulkProductIntent(values: BulkEditValues): BulkProductIntent {
  const priceIncreasePercent = normalizeOptionalPercentage(values.priceIncreasePercent);
  const lowStockThreshold = normalizeOptionalInteger(values.threshold);

  return {
    ...(values.category === "remove"
      ? { categoryId: null }
      : values.category !== "unchanged"
        ? { categoryId: Number(values.category) }
        : {}),
    ...(priceIncreasePercent !== undefined && Number.isFinite(priceIncreasePercent) && priceIncreasePercent > 0
      ? { priceIncreasePercent }
      : {}),
    ...(values.alert !== "unchanged" ? { lowStockAlert: values.alert === "enable" } : {}),
    ...(lowStockThreshold !== undefined ? { lowStockThreshold } : {}),
  };
}

export function hasBulkProductChanges(intent: BulkProductIntent) {
  return Object.keys(intent).length > 0;
}
