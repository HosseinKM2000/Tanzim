import { afterEach, describe, expect, it, vi } from "vitest";
import type { PriceDisplayUnit } from "@/shared/lib/money/money";

const currentUser = vi.hoisted(() => vi.fn<() => { price_display_unit?: PriceDisplayUnit } | null>(() => null));
vi.mock("@/shared/access/access-state", () => ({ accessState: { user: currentUser } }));

import { createProductInitialValues } from "@/features/app/inventory/form/product-form.initial";
import { MAX_PRODUCT_PRICE } from "@/features/app/inventory/domain/product-validation";
import { productSchema } from "@/features/app/inventory/schema/product.schema";
import { parseInvoicePrice, validateInvoiceLine } from "@/features/invoices/invoice-validation";

describe("RIAL display-unit validation", () => {
  afterEach(() => currentUser.mockReturnValue(null));

  it("converts RIAL invoice prices to canonical toman and rejects non-multiples of 10", () => {
    currentUser.mockReturnValue({ price_display_unit: "RIAL" });
    expect(parseInvoicePrice("125000", "RIAL")).toBe(12_500);
    expect(parseInvoicePrice("125000", "TOMAN")).toBe(125_000);
    expect(Number.isNaN(parseInvoicePrice("125001", "RIAL"))).toBe(true);

    const line = { productId: "", scannedName: "ردیف تست", quantity: "1", price: "125001", unit: "unit" as const };
    const result = validateInvoiceLine(line, { products: [], type: "sale", mode: "archive" });
    expect(result.errors.price).toBe("قیمت به ریال باید عدد صحیح، نامنفی و مضربی از ۱۰ باشد.");
    expect(validateInvoiceLine({ ...line, price: "125000" }, { products: [], type: "sale", mode: "archive" }).errors).toEqual({});
  });

  it("reports product schema price errors in RIAL", () => {
    currentUser.mockReturnValue({ price_display_unit: "RIAL" });
    const base = createProductInitialValues();
    const nan = productSchema.safeParse({ ...base, custom_label: "کالا", sale_price: Number.NaN });
    expect(nan.success).toBe(false);
    if (!nan.success) {
      expect(nan.error.issues.find((issue) => issue.path.join(".") === "sale_price")?.message).toBe("قیمت فروش باید عدد صحیح و نامنفی باشد");
    }

    const over = productSchema.safeParse({ ...base, custom_label: "کالا", sale_price: MAX_PRODUCT_PRICE + 1 });
    expect(over.success).toBe(false);
    if (!over.success) {
      expect(over.error.issues.find((issue) => issue.path.join(".") === "sale_price")?.message).toContain("ریال");
    }
  });
});
