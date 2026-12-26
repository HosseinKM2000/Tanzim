import { accessState } from "@/shared/access/access-state";

export type PriceDisplayUnit = "TOMAN" | "RIAL";

export const CANONICAL_PRICE_UNIT = "TOMAN" as const;

export function priceDisplayUnit(): PriceDisplayUnit {
  // Some isolated renderers/tests provide a capability-only access facade.
  // Missing identity context must retain the migration-safe toman default.
  const user = typeof accessState.user === "function" ? accessState.user() : null;
  if (user?.price_display_unit === "RIAL" || user?.store_currency_unit === "rial") return "RIAL";
  return "TOMAN";
}

export function priceUnitLabel(unit: PriceDisplayUnit = priceDisplayUnit()) {
  return unit === "RIAL" ? "ریال" : "تومان";
}

export function canonicalToDisplay(value: number, unit: PriceDisplayUnit = priceDisplayUnit()) {
  if (!Number.isSafeInteger(value)) throw new Error("PRICE_NOT_SAFE_INTEGER");
  const result = unit === "RIAL" ? value * 10 : value;
  if (!Number.isSafeInteger(result)) throw new Error("PRICE_DISPLAY_OVERFLOW");
  return result;
}

export function displayToCanonical(value: number, unit: PriceDisplayUnit = priceDisplayUnit()) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("PRICE_INVALID");
  if (unit === "RIAL" && value % 10 !== 0) throw new Error("RIAL_PRICE_MUST_BE_MULTIPLE_OF_10");
  return unit === "RIAL" ? value / 10 : value;
}

export function formatMoney(value: number | bigint | null | undefined, unit: PriceDisplayUnit = priceDisplayUnit()) {
  if (value == null) return "نامشخص";
  const displayed = typeof value === "bigint"
    ? (unit === "RIAL" ? value * 10n : value)
    : canonicalToDisplay(value, unit);
  return `${displayed.toLocaleString("fa-IR")} ${priceUnitLabel(unit)}`;
}
