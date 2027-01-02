import { describe, expect, it } from "vitest";

import { normalizeSku } from "@/features/product-identification/product-sku.service";

describe("product SKU domain", () => {
  it("preserves leading zeroes and mirrors backend normalization", () => {
    expect(normalizeSku(" 00ab-01 ")).toEqual({ raw: " 00ab-01 ", canonical: "00AB-01" });
    expect(normalizeSku("ab\u2003  001").canonical).toBe("AB 001");
  });

  it("rejects invisible control characters", () => {
    expect(() => normalizeSku("A\nB")).toThrow("SKU_CONTROL_CHARACTER_INVALID");
    expect(() => normalizeSku("   ")).toThrow("SKU_EMPTY");
  });
});
