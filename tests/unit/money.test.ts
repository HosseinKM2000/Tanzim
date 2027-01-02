import { describe, expect, it } from "vitest";
import { canonicalToDisplay, displayToCanonical, formatMoney } from "@/shared/lib/money/money";

describe("store price display units", () => {
  it("keeps toman canonical and converts rial only at the boundary", () => {
    expect(canonicalToDisplay(12_500, "TOMAN")).toBe(12_500);
    expect(canonicalToDisplay(12_500, "RIAL")).toBe(125_000);
    expect(displayToCanonical(125_000, "RIAL")).toBe(12_500);
    expect(formatMoney(12_500, "RIAL")).toContain("ریال");
  });

  it("rejects rial values that cannot round-trip without loss", () => {
    expect(() => displayToCanonical(125_001, "RIAL")).toThrow("RIAL_PRICE_MUST_BE_MULTIPLE_OF_10");
  });
});
