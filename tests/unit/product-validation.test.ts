import { describe, expect, it } from "vitest";
import { createProductInitialValues } from "@/features/app/inventory/form/product-form.initial";
import { productSchema } from "@/features/app/inventory/schema/product.schema";
import {
  lowStockThresholdError,
  MAX_PRODUCT_NAME_LENGTH,
  MAX_PRODUCT_NOTE_LENGTH,
  MAX_PRODUCT_PRICE,
  productNameError,
  productNoteError,
  productBelowCostLoss,
  productPriceError,
  productPriceMarginDetail,
  productPriceMarginWarning,
} from "@/features/app/inventory/domain/product-validation";
import { MAX_PRODUCT_QUANTITY } from "@/features/app/inventory/domain/inventory-quantity";

describe("Product validation audit (TZM-PRELAUNCH-FIX-009)", () => {
  it("treats purchase_price > sale_price as a non-blocking warning, not a schema error", () => {
    expect(productPriceMarginWarning(100_000, 150_000)).toBe("قیمت فروش کمتر از قیمت خرید است");
    expect(productPriceMarginWarning(100_000, 100_000)).toBeNull();
    expect(productPriceMarginWarning(150_000, 100_000)).toBeNull();
    expect(productPriceMarginWarning(null, 100_000)).toBeNull();
    expect(productPriceMarginWarning(0, 100_000)).toBe("قیمت فروش کمتر از قیمت خرید است");
    expect(productBelowCostLoss(100_000, 150_000)).toBe(50_000);
    expect(productBelowCostLoss(150_000, 100_000)).toBeNull();
    expect(productBelowCostLoss(100_000, 0)).toBeNull();
    expect(productPriceMarginDetail(100_000, 150_000)).toContain("۵۰٬۰۰۰");

    const base = createProductInitialValues();
    const result = productSchema.safeParse({
      ...base,
      custom_label: "لنت ترمز جلو",
      sale_price: 100_000,
      price: 100_000,
      purchase_price: 150_000,
    });
    expect(result.success).toBe(true);
  });

  it("distinguishes unregistered price (null) from zero price (0) and blocks negative or oversized prices", () => {
    expect(productPriceError(null)).toBeNull();
    expect(productPriceError(0)).toBeNull();
    expect(productPriceError(MAX_PRODUCT_PRICE)).toBeNull();
    expect(productPriceError(-1, "قیمت فروش")).toContain("نامنفی");
    expect(productPriceError(12.5, "قیمت فروش")).toContain("صحیح");
    expect(productPriceError(MAX_PRODUCT_PRICE + 1, "قیمت فروش")).toContain("بیشتر");
  });

  it("rejects empty or whitespace-only product names for custom products and allows optional label for catalog products", () => {
    expect(productNameError("", { required: true })).toContain("خالی");
    expect(productNameError("   ", { required: true })).toContain("خالی");
    expect(productNameError("تسمه تایم پژو 405 - کد A12", { required: true })).toBeNull();
    expect(productNameError("a".repeat(MAX_PRODUCT_NAME_LENGTH + 1), { required: true })).toContain("۲۰۰");

    const base = createProductInitialValues();
    expect(
      productSchema.safeParse({ ...base, custom_label: "   ", is_catalog_backed: false }).success,
    ).toBe(false);
    expect(
      productSchema.safeParse({
        ...base,
        custom_label: null,
        is_catalog_backed: true,
        catalog_product: { ...base.catalog_product, name: "محصول کاتالوگ" },
      }).success,
    ).toBe(true);
  });

  it("validates quantity, zero stock, low_stock_threshold, and note length", () => {
    const base = createProductInitialValues();
    expect(
      productSchema.safeParse({
        ...base,
        custom_label: "شمع خودرو",
        quantity: 0,
        category_id: null,
        low_stock_threshold: 0,
      }).success,
    ).toBe(true);

    expect(
      productSchema.safeParse({
        ...base,
        custom_label: "شمع خودرو",
        quantity: 1.5,
      }).success,
    ).toBe(false);

    expect(
      productSchema.safeParse({
        ...base,
        custom_label: "شمع خودرو",
        low_stock_threshold: 1.5,
      }).success,
    ).toBe(false);

    expect(lowStockThresholdError(MAX_PRODUCT_QUANTITY)).toBeNull();
    expect(lowStockThresholdError(MAX_PRODUCT_QUANTITY + 1)).toBeTruthy();
    expect(productNoteError("a".repeat(MAX_PRODUCT_NOTE_LENGTH))).toBeNull();
    expect(productNoteError("a".repeat(MAX_PRODUCT_NOTE_LENGTH + 1))).toContain("۵٬۰۰۰");
  });
});
