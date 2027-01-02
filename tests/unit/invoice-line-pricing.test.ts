import { describe, expect, it } from "vitest";
import { convertPriceForUnit, productPackSize } from "@/features/invoices/invoice-line-pricing";
import { product } from "../helpers/product";

function packagedProduct(packSize: number | null) {
  const base = product();
  return product({
    catalog_product: {
      ...base.catalog_product!,
      is_packaged: true,
      pack_size: packSize,
    },
  });
}

describe("invoice line unit pricing", () => {
  it("resolves only valid packaged product pack sizes", () => {
    expect(productPackSize(packagedProduct(6))).toBe(6);
    expect(productPackSize(packagedProduct(1))).toBe(1);
    expect(productPackSize(packagedProduct(null))).toBeNull();
    expect(productPackSize(product())).toBeNull();
    expect(productPackSize(undefined)).toBeNull();
  });

  it("converts the per-unit price to a pack price when switching to pack", () => {
    expect(convertPriceForUnit("900", "unit", "pack", 6)).toBe("5400");
    expect(convertPriceForUnit("1,250,000", "unit", "pack", 12)).toBe("15000000");
    expect(convertPriceForUnit("۹۰۰", "unit", "pack", 6)).toBe("5400");
  });

  it("converts the pack price back to a unit price", () => {
    expect(convertPriceForUnit("5400", "pack", "unit", 6)).toBe("900");
    expect(convertPriceForUnit("5000", "pack", "unit", 6)).toBe("833");
  });

  it("leaves prices unchanged without a pack size or with invalid input", () => {
    expect(convertPriceForUnit("900", "unit", "pack", null)).toBe("900");
    expect(convertPriceForUnit("900", "unit", "pack", 0)).toBe("900");
    expect(convertPriceForUnit("", "unit", "pack", 6)).toBe("");
    expect(convertPriceForUnit("12.5", "unit", "pack", 6)).toBe("12.5");
    expect(convertPriceForUnit("900", "unit", "unit", 6)).toBe("900");
  });
});
