import { describe, expect, it } from "vitest";
import {
  invoiceDateError,
  invoiceTitleError,
  parseInvoicePrice,
  parseInvoiceQuantity,
  validateInvoiceDraft,
  validateInvoiceLine,
  type InvoiceDraft,
  type InvoiceLineDraft,
} from "@/features/invoices/invoice-validation";
import type { Product } from "@/features/app/inventory/types";

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 501,
    catalog_product_id: 1,
    is_catalog_backed: true,
    category_id: null,
    quantity: 5,
    price: 900,
    sale_price: 900,
    purchase_price: 600,
    custom_label: "کالای تست",
    note: null,
    low_stock_threshold: 1,
    low_stock_alert: false,
    is_hidden: false,
    image_url: null,
    deleted_at: null,
    status: "in_stock",
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
    catalog_product: {
      id: 1,
      industry_id: 1,
      is_active: true,
      name: "کالای تست",
      description: null,
      brand: null,
      image_url: null,
      is_packaged: false,
      pack_size: null,
      created_at: "2026-01-01",
    },
    ...overrides,
  };
}

const validLine = (overrides: Partial<InvoiceLineDraft> = {}): InvoiceLineDraft => ({
  productId: "501",
  quantity: "2",
  price: "900",
  unit: "unit",
  ...overrides,
});

const validDraft: InvoiceDraft = {
  title: "فروش تست",
  invoiceDate: "۱۴۰۴/۱۲/۲۹",
  lines: [validLine()],
};

const context = (overrides: Partial<Parameters<typeof validateInvoiceDraft>[1]> = {}) => ({
  products: [product()],
  type: "sale" as const,
  mode: "archive" as const,
  ...overrides,
});

describe("invoice field validation", () => {
  it("requires a non-empty title and a valid Jalali date", () => {
    expect(invoiceTitleError("")).toContain("عنوان");
    expect(invoiceTitleError("   ")).toContain("عنوان");
    expect(invoiceTitleError("x".repeat(201))).toContain("۲۰۰");
    expect(invoiceTitleError("فروش روزانه")).toBeNull();

    expect(invoiceDateError("")).toContain("تاریخ");
    expect(invoiceDateError("۱۴۰۳/۱۳/۰۱")).toBe("تاریخ را به شکل ۱۴۰۳/۱۲/۰۱ وارد کنید.");
    expect(invoiceDateError("۱۴۰۴/۱۲/۲۹")).toBeNull();
  });

  it("parses Persian digits and grouped prices while rejecting invalid input", () => {
    expect(parseInvoicePrice("")).toBeNull();
    expect(parseInvoicePrice("۱٬۲۵۰٬۰۰۰")).toBe(1250000);
    expect(parseInvoicePrice("1,225,000")).toBe(1225000);
    expect(Number.isNaN(parseInvoicePrice("12.5"))).toBe(true);
    expect(Number.isNaN(parseInvoicePrice("abc"))).toBe(true);
    expect(parseInvoiceQuantity("۲")).toBe(2);
    expect(parseInvoiceQuantity("")).toBeNull();
    expect(parseInvoiceQuantity("2.5")).toBe(2.5);
    expect(Number.isNaN(parseInvoiceQuantity("abc"))).toBe(true);
  });

  it("blocks missing product/description, quantity and price with field-level messages", () => {
    const empty = validateInvoiceLine(
      { productId: "", quantity: "1", price: "", unit: "unit" },
      context(),
    );
    expect(empty.errors.product).toContain("کالا یا شرح کالا");
    expect(empty.errors.price).toContain("قیمت");
    expect(empty.warnings).toEqual({});

    expect(validateInvoiceLine(validLine({ quantity: "" }), context()).errors.quantity).toContain("تعداد");
    expect(validateInvoiceLine(validLine({ quantity: "0" }), context()).errors.quantity).toContain("مثبت");
    expect(validateInvoiceLine(validLine({ quantity: "2.5" }), context()).errors.quantity).toContain("صحیح");
    expect(validateInvoiceLine(validLine({ quantity: "1000000001" }), context()).errors.quantity).toContain("بیشتر");
    expect(validateInvoiceLine(validLine({ price: "0" }), context()).errors).toEqual({});
    expect(validateInvoiceLine(validLine({ price: "-5" }), context()).errors.price).toContain("قیمت");
    expect(validateInvoiceLine(validLine({ price: "900.5" }), context()).errors.price).toContain("قیمت");
    expect(validateInvoiceLine(validLine({ productId: "999" }), context()).errors.product).toContain("پیدا نشد");
  });

  it("allows text-only archive rows but requires a stock product when posting", () => {
    const textOnly = validLine({ productId: "", scannedName: "قطعه جدید" });
    expect(validateInvoiceLine(textOnly, context({ mode: "archive" })).errors.product).toBeUndefined();
    expect(validateInvoiceLine(textOnly, context({ mode: "draft" })).errors.product).toBeUndefined();
    expect(validateInvoiceLine(textOnly, context({ mode: "post" })).errors.product).toContain("کالای انبار");
    expect(validateInvoiceDraft({ ...validDraft, lines: [textOnly] }, context({ mode: "archive" })).valid).toBe(true);
    expect(validateInvoiceDraft({ ...validDraft, lines: [textOnly] }, context({ mode: "post" })).valid).toBe(false);
  });

  it("rejects pack units without valid packaging when posting", () => {
    const unpackaged = validateInvoiceLine(validLine({ unit: "pack" }), context({ mode: "post" }));
    expect(unpackaged.errors.unit).toContain("بسته‌بندی");
    const packaged = product({
      catalog_product: {
        ...product().catalog_product!,
        is_packaged: true,
        pack_size: 6,
      },
    });
    const valid = validateInvoiceLine(validLine({ unit: "pack", quantity: "1" }), context({ mode: "post", products: [packaged] }));
    expect(valid.errors).toEqual({});
  });

  it("warns without blocking on zero price, below-cost sale price and insufficient stock", () => {
    const zero = validateInvoiceLine(validLine({ price: "0" }), context());
    expect(zero.errors).toEqual({});
    expect(zero.warnings.price).toContain("صفر");
    expect(validateInvoiceDraft({ ...validDraft, lines: [validLine({ price: "0" })] }, context()).valid).toBe(true);

    const belowCost = validateInvoiceLine(validLine({ price: "500" }), context());
    expect(belowCost.warnings.price).toBe("قیمت فروش کمتر از قیمت خرید است");
    expect(validateInvoiceLine(validLine({ price: "500" }), context({ type: "purchase" })).warnings.price).toBeUndefined();

    const lowStock = validateInvoiceLine(validLine({ quantity: "6" }), context());
    expect(lowStock.errors).toEqual({});
    expect(lowStock.warnings.quantity).toContain("موجودی کالا کافی نیست");
    expect(validateInvoiceLine(validLine({ quantity: "6" }), context({ type: "purchase" })).warnings.quantity).toBeUndefined();
  });

  it("reports document issues in visual order and flags the first invalid field", () => {
    const empty = validateInvoiceDraft({ title: "", invoiceDate: "۱۴۰۴/۱۲/۲۹", lines: [] }, context({ mode: "post" }));
    expect(empty.valid).toBe(false);
    expect(empty.issues.map((issue) => issue.key)).toEqual(["title", "lines-empty"]);

    const invalidLine = validateInvoiceDraft(
      { ...validDraft, lines: [validLine({ productId: "", scannedName: "", quantity: "", price: "" })] },
      context({ mode: "post" }),
    );
    expect(invalidLine.issues.map((issue) => issue.key)).toEqual([
      "line-0-product",
      "line-0-quantity",
      "line-0-price",
    ]);

    const tooMany = validateInvoiceDraft(
      { ...validDraft, lines: Array.from({ length: 101 }, () => validLine()) },
      context(),
    );
    expect(tooMany.issues[0]).toMatchObject({ key: "lines-limit" });

    expect(validateInvoiceDraft(validDraft, context()).valid).toBe(true);
    expect(validateInvoiceDraft(validDraft, context({ mode: "post" })).valid).toBe(true);
  });
});
