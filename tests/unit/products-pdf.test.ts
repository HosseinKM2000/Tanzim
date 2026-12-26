import { describe, expect, it } from "vitest";
import {
  buildCustomerSafeProductRows,
  buildProductsPdfFilename,
} from "@/features/app/inventory/services/products-pdf";
import type { Product } from "@/features/app/inventory/types";

describe("TZM-PRELAUNCH-FIX-004 customer-safe products PDF", () => {
  it("excludes confidential fields like purchase_price and private notes", () => {
    const products = [
      {
        id: 1,
        custom_label: "فیلتر روغن پژو",
        category_id: 10,
        quantity: 4,
        price: 180000,
        sale_price: 210000,
        purchase_price: 120000,
        note: "یادداشت محرمانه خرید",
      } as Product,
    ];
    const categories = new Map([[10, "لوازم مصرفی"]]);

    const rows = buildCustomerSafeProductRows(products, categories);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("فیلتر روغن پژو");
    expect(rows[0].category).toBe("لوازم مصرفی");
    expect(rows[0].salePriceText).toContain("۲۱۰٬۰۰۰");
    const serialized = JSON.stringify(rows[0]);
    expect(serialized).not.toContain("120000");
    expect(serialized).not.toContain("۱۲۰");
    expect(serialized).not.toContain("محرمانه");
  });

  it("formats standard filename with store name, title, and Jalali date", () => {
    const name = buildProductsPdfFilename("فروشگاه علی", "2026-12-03T12:00:00Z");
    expect(name.startsWith("فروشگاه-علی-فهرست-محصولات-")).toBe(true);
    expect(name.endsWith(".pdf")).toBe(true);
  });
});
