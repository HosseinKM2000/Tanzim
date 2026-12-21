import { describe, expect, it } from "vitest";
import {
  buildTodayActions,
  isSellingBelowCost,
  selectProductsForDashboardFilter,
} from "@/features/app/dashboard/services/dashboard-selectors";
import { DashboardFilters } from "@/features/app/dashboard/types";
import { notificationService } from "@/features/notifications/services/notification.service";
import type { Product } from "@/features/app/inventory/types";

function makeProduct(overrides: Partial<Product>): Product {
  return {
    id: 1,
    custom_label: "کالای تست",
    quantity: 5,
    price: 100_000,
    sale_price: 100_000,
    purchase_price: 80_000,
    price_missing: false,
    category_id: null,
    label_ids: [],
    low_stock_alert: false,
    low_stock_threshold: 0,
    is_hidden: false,
    is_catalog_backed: false,
    catalog_product: {
      id: 1,
      name: "کالای تست",
      brand: null,
      description: null,
      image_url: null,
      is_packaged: false,
      pack_size: null,
    },
    image_url: null,
    note: null,
    status: "in_stock",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    deleted_at: null,
    ...overrides,
  } as Product;
}

describe("below-cost review warnings", () => {
  it("flags only priced products with positive purchase_price > sale_price", () => {
    expect(isSellingBelowCost(makeProduct({ sale_price: 90_000, price: 90_000, purchase_price: 120_000 }))).toBe(true);
    expect(isSellingBelowCost(makeProduct({ sale_price: 120_000, price: 120_000, purchase_price: 120_000 }))).toBe(false);
    expect(isSellingBelowCost(makeProduct({ sale_price: 150_000, price: 150_000, purchase_price: 120_000 }))).toBe(false);
    expect(isSellingBelowCost(makeProduct({ sale_price: 0, price: 0, purchase_price: 120_000, price_missing: true }))).toBe(false);
    expect(isSellingBelowCost(makeProduct({ sale_price: 90_000, price: 90_000, purchase_price: null }))).toBe(false);
    expect(isSellingBelowCost(makeProduct({ sale_price: 90_000, price: 90_000, purchase_price: 0 }))).toBe(false);
  });

  it("includes below-cost products in dashboard filter and today actions", () => {
    const belowCost = makeProduct({ id: 10, custom_label: "لنت ترمز", sale_price: 70_000, price: 70_000, purchase_price: 100_000 });
    const normal = makeProduct({ id: 11, custom_label: "فیلتر روغن", sale_price: 150_000, price: 150_000, purchase_price: 100_000 });

    const filtered = selectProductsForDashboardFilter([belowCost, normal], DashboardFilters.BELOW_COST);
    expect(filtered.map((item) => item.id)).toEqual([10]);

    const actions = buildTodayActions(
      [belowCost, normal],
      { withoutCategory: [], withoutLabel: [], distinctCount: 0 },
      [],
    );
    expect(actions.inventory).toContainEqual({
      kind: "below-cost",
      title: "نیازمند بررسی: فروش زیر قیمت خرید",
      count: 1,
      to: "/dashboard/products/below-cost",
    });
  });

  it("derives a single grouped warning notification excluding hidden and deleted items", () => {
    const items = [
      makeProduct({ id: 1, custom_label: "کالای اول", sale_price: 50_000, price: 50_000, purchase_price: 80_000 }),
      makeProduct({ id: 2, custom_label: "کالای دوم", sale_price: 60_000, price: 60_000, purchase_price: 90_000 }),
      makeProduct({ id: 3, custom_label: "مخفی", sale_price: 10_000, price: 10_000, purchase_price: 90_000, is_hidden: true }),
      makeProduct({ id: 4, custom_label: "حذف‌شده", sale_price: 10_000, price: 10_000, purchase_price: 90_000, deleted_at: "2026-12-02T00:00:00Z" }),
    ];

    const notifications = notificationService.deriveBelowCost(items);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].kind).toBe("below_cost_review");
    expect(notifications[0].severity).toBe("warning");
    expect(notifications[0].count).toBe(2);
    expect(notifications[0].title).toContain("نیازمند بررسی");
    expect(notifications[0].description).toContain("کالای اول");
    expect(notifications[0].description).toContain("کالای دوم");
    expect(notifications[0].description).not.toContain("مخفی");
    expect(notifications[0].description).not.toContain("حذف‌شده");
  });
});
