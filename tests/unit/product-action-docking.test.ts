import { describe, expect, it } from "vitest";

import { shouldFloatProductAction } from "@/features/app/inventory/components/product-action-docking";

describe("product primary action docking", () => {
  it("keeps the primary action floating on mobile across route and scroll restoration states", () => {
    expect(shouldFloatProductAction(true, { top: 400, bottom: 448 }, { top: 56, bottom: 700 })).toBe(true);
  });

  it("docks on desktop only when the form action anchor is fully visible", () => {
    const viewport = { top: 56, bottom: 900 };
    expect(shouldFloatProductAction(false, { top: 700, bottom: 748 }, viewport)).toBe(false);
    expect(shouldFloatProductAction(false, { top: 940, bottom: 988 }, viewport)).toBe(true);
  });
});
