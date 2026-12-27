import { describe, expect, it } from "vitest";
import {
  buildBulkProductIntent,
  calculatePercentagePrice,
  normalizeOptionalPercentage,
  normalizePercentageInput,
} from "@/features/app/inventory/services/bulk-edit-intent";

describe("TZM-PRELAUNCH-FIX-007 bulk percentage price increase", () => {
  it("calculates exact 20% increase across all reference examples without float drift", () => {
    expect(calculatePercentagePrice(100_000, 20)).toBe(120_000);
    expect(calculatePercentagePrice(250_000, 20)).toBe(300_000);
    expect(calculatePercentagePrice(750_000, 20)).toBe(900_000);
    expect(calculatePercentagePrice(1_500_000, 20)).toBe(1_800_000);
  });

  it("supports Persian and decimal percentages such as ۲٫۵%", () => {
    expect(normalizePercentageInput("۲٫۵")).toBe("2.5");
    expect(normalizeOptionalPercentage("۲٫۵")).toBe(2.5);
    expect(calculatePercentagePrice(100_000, 2.5)).toBe(102_500);
  });

  it("returns null for missing or zero price so no fabricated price is created", () => {
    expect(calculatePercentagePrice(0, 20, false)).toBeNull();
    expect(calculatePercentagePrice(null, 20, false)).toBeNull();
    expect(calculatePercentagePrice(100_000, 20, true)).toBeNull();
  });

  it("builds BulkProductIntent with priceIncreasePercent", () => {
    const intent = buildBulkProductIntent({
      category: "unchanged",
      priceIncreasePercent: "۱۵",
      alert: "unchanged",
      threshold: "",
    });
    expect(intent.priceIncreasePercent).toBe(15);
  });
});
