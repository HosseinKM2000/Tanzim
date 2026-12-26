import { canonicalToDisplay, priceDisplayUnit } from "@/shared/lib/money/money";
import { parseInvoicePrice } from "./invoice-validation";

/**
 * Converts saved draft line prices from the unit they were entered in to the
 * currently selected display unit. Drafts saved before the price-unit selector
 * existed stored canonical toman values, so a missing unit means TOMAN.
 */
export function draftLinesForCurrentUnit<T extends { price: string }>(lines: T[], savedUnit: unknown): T[] {
  const saved = savedUnit === "RIAL" ? "RIAL" : "TOMAN";
  const currentUnit = priceDisplayUnit();
  if (saved === currentUnit) return lines;
  return lines.map((line) => {
    if (!line.price?.trim()) return line;
    const canonical = parseInvoicePrice(line.price, saved);
    if (canonical == null || Number.isNaN(canonical)) return line;
    try {
      return { ...line, price: String(canonicalToDisplay(canonical, currentUnit)) };
    } catch {
      return line;
    }
  });
}
