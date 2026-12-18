import { useSyncExternalStore } from "react";
import { accessState } from "@/shared/access/access-state";

export type StoreCurrencyUnit = "toman" | "rial";

export const STORE_CURRENCY_OPTIONS: Array<{ value: StoreCurrencyUnit; label: string }> = [
  { value: "toman", label: "تومان (پیش‌فرض)" },
  { value: "rial", label: "ریال" },
];

export function normalizeStoreCurrencyUnit(value?: string | null): StoreCurrencyUnit {
  return value === "rial" ? "rial" : "toman";
}

export function getStoreCurrencyUnit(): StoreCurrencyUnit {
  return normalizeStoreCurrencyUnit(accessState.user()?.store_currency_unit);
}

export function currencyUnitLabel(unit: StoreCurrencyUnit = getStoreCurrencyUnit()): string {
  return unit === "rial" ? "ریال" : "تومان";
}

export function formatMoney(
  value: number,
  unit: StoreCurrencyUnit = getStoreCurrencyUnit(),
  locale: string = "fa-IR",
): string {
  return `${value.toLocaleString(locale)} ${currencyUnitLabel(unit)}`;
}

export function useStoreCurrencyUnit(): StoreCurrencyUnit {
  useSyncExternalStore(accessState.subscribe, accessState.revision, accessState.revision);
  return getStoreCurrencyUnit();
}

export function useCurrencyLabel(): string {
  return currencyUnitLabel(useStoreCurrencyUnit());
}
