import { useSyncExternalStore } from "react";
import { accessState } from "@/shared/access/access-state";
import {
  canonicalToDisplay,
  priceDisplayUnit,
  priceUnitLabel,
  type PriceDisplayUnit,
} from "@/shared/lib/money/money";

export type StoreCurrencyUnit = "toman" | "rial";

export const STORE_CURRENCY_OPTIONS: Array<{ value: StoreCurrencyUnit; label: string }> = [
  { value: "toman", label: "تومان (پیش‌فرض)" },
  { value: "rial", label: "ریال" },
];

export function normalizeStoreCurrencyUnit(value?: string | null): StoreCurrencyUnit {
  return value === "rial" || value === "RIAL" ? "rial" : "toman";
}

function toDisplayUnit(unit: StoreCurrencyUnit): PriceDisplayUnit {
  return unit === "rial" ? "RIAL" : "TOMAN";
}

export function getStoreCurrencyUnit(): StoreCurrencyUnit {
  return priceDisplayUnit() === "RIAL" ? "rial" : "toman";
}

export function currencyUnitLabel(unit: StoreCurrencyUnit = getStoreCurrencyUnit()): string {
  return priceUnitLabel(toDisplayUnit(unit));
}

export function formatMoney(
  value: number,
  unit: StoreCurrencyUnit = getStoreCurrencyUnit(),
  locale: string = "fa-IR",
): string {
  const displayUnit = toDisplayUnit(unit);
  return `${canonicalToDisplay(value, displayUnit).toLocaleString(locale)} ${priceUnitLabel(displayUnit)}`;
}

export function useStoreCurrencyUnit(): StoreCurrencyUnit {
  useSyncExternalStore(accessState.subscribe, accessState.revision, accessState.revision);
  return getStoreCurrencyUnit();
}

export function useCurrencyLabel(): string {
  return currencyUnitLabel(useStoreCurrencyUnit());
}
