import { packagingOf } from "@/features/app/inventory/domain/packaging";
import type { Product } from "@/features/app/inventory/types";

export type InvoiceLineUnit = "unit" | "pack";

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function productPackSize(product: Product | null | undefined): number | null {
  const packaging = packagingOf(product?.catalog_product);
  return packaging.isPackaged ? packaging.packSize : null;
}

function parseDisplayPrice(value: string): number | null {
  const latin = value.trim()
    .replace(/[۰-۹]/g, (digit) => String(PERSIAN_DIGITS.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)))
    .replace(/[,٬\s]/g, "");
  if (!/^\d+$/.test(latin)) return null;
  const parsed = Number(latin);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * A line price is always the price of one selected invoice unit. Switching
 * between "unit" and "pack" therefore scales the displayed price by the
 * product's pack size so the line total (quantity × price) stays meaningful.
 */
export function convertPriceForUnit(
  price: string,
  from: InvoiceLineUnit,
  to: InvoiceLineUnit,
  packSize: number | null,
): string {
  if (from === to || !price.trim()) return price;
  if (packSize == null || !Number.isSafeInteger(packSize) || packSize < 1) return price;
  const value = parseDisplayPrice(price);
  if (value == null) return price;
  const converted = to === "pack" ? value * packSize : Math.round(value / packSize);
  if (!Number.isSafeInteger(converted)) return price;
  return String(converted);
}
