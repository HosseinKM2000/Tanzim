import { isProductEligible } from "@/features/app/inventory/domain/product-eligibility";
import type { Product } from "@/features/app/inventory/types";
import type { Category, Label } from "@/features/setting/types";
import type { SyncQueueItem } from "@/shared/lib/infrastructure/storage/types";
import { DashboardFilters, type DashboardFilter } from "../types";

export type RankedProductValue = { product: Product; value: number };
export type RankedCategoryValue = {
  categoryId: number;
  name: string;
  productCount: number;
  pricedProductCount: number;
  missingPriceCount: number;
  quantity: number;
  value: number;
};

export type ClassificationResult = {
  withoutCategory: Product[];
  withoutLabel: Product[];
  distinctCount: number;
};

export type DashboardAction = {
  kind: "out-of-stock" | "urgent-purchase" | "no-price" | "below-cost" | "classification";
  title: string;
  count: number;
  to:
    | "/dashboard/products/out-of-stock"
    | "/dashboard/products/urgent-purchase"
    | "/dashboard/products/no-price"
    | "/dashboard/products/below-cost"
    | "/dashboard/products/unclassified";
};

export type TodayActions = {
  sync: { count: number; to: "/tools/recovery" } | null;
  inventory: DashboardAction[];
};

export function selectEligibleProducts(
  products: readonly Product[],
  hideCatalogProducts: boolean,
): Product[] {
  return products.filter((product) =>
    isProductEligible(product, { hideCatalogProducts }),
  );
}

export function hasMissingPrice(product: Product): boolean {
  return product.price_missing === true || !Number.isFinite(product.price);
}

export function isSellingBelowCost(product: Product): boolean {
  if (hasMissingPrice(product)) return false;
  const purchase = product.purchase_price;
  if (purchase == null || !Number.isFinite(purchase) || purchase <= 0) return false;
  const sale = product.sale_price ?? product.price;
  if (!Number.isFinite(sale) || sale <= 0) return false;
  return sale < purchase;
}

export function needsUrgentPurchase(product: Product) {
  return product.low_stock_alert && product.quantity <= product.low_stock_threshold;
}

export function selectProductsForDashboardFilter(
  products: readonly Product[],
  filter: DashboardFilter,
  now = new Date(),
): Product[] {
  switch (filter) {
    case DashboardFilters.ALL:
    case DashboardFilters.INVENTORY_VALUE:
      return [...products];
    case DashboardFilters.TODAY:
      return products.filter((product) => {
        const created = new Date(product.created_at);
        return !Number.isNaN(created.getTime()) && created.getFullYear() === now.getFullYear() && created.getMonth() === now.getMonth() && created.getDate() === now.getDate();
      });
    case DashboardFilters.LOW_STOCK:
      return products.filter((product) => product.status === "low_stock");
    case DashboardFilters.OUT_OF_STOCK:
      return products.filter((product) => product.status === "out_of_stock");
    case DashboardFilters.NO_IMAGE:
      return products.filter((product) => !product.image_url?.trim() && !product.catalog_product?.image_url?.trim());
    case DashboardFilters.NO_PRICE:
      return products.filter(hasMissingPrice);
    case DashboardFilters.URGENT_PURCHASE:
      return products.filter(needsUrgentPurchase);
    case DashboardFilters.BELOW_COST:
      return products.filter(isSellingBelowCost);
    default:
      return [];
  }
}

export function inventoryValue(product: Product): number | null {
  if (hasMissingPrice(product)) return null;
  if (!Number.isSafeInteger(product.quantity) || product.quantity < 0) return null;
  if (!Number.isSafeInteger(product.price) || product.price < 0) return null;
  const value = product.quantity * product.price;
  return Number.isSafeInteger(value) ? value : null;
}

export function rankProductsByInventoryValue(
  products: readonly Product[],
  limit = 10,
): RankedProductValue[] {
  return products
    .flatMap((product) => {
      const value = inventoryValue(product);
      return value !== null ? [{ product, value }] : [];
    })
    .sort((left, right) => right.value - left.value || left.product.id - right.product.id)
    .slice(0, limit);
}

export function aggregateCategoriesByInventoryValue(
  products: readonly Product[],
  categories: readonly Category[],
  limit = 10,
) {
  const validCategories = new Map(categories.map((category) => [category.id, category]));
  const aggregates = new Map<number, RankedCategoryValue>();
  let excludedUncategorizedValue = 0;
  let missingPriceCount = 0;

  for (const product of products) {
    const category = product.category_id == null
      ? undefined
      : validCategories.get(product.category_id);
    const value = inventoryValue(product);
    if (hasMissingPrice(product)) missingPriceCount += 1;

    if (!category) {
      if (value !== null) excludedUncategorizedValue += value;
      continue;
    }

    const current = aggregates.get(category.id) ?? {
      categoryId: category.id,
      name: category.name,
      productCount: 0,
      pricedProductCount: 0,
      missingPriceCount: 0,
      quantity: 0,
      value: 0,
    };
    current.productCount += 1;
    if (value === null) current.missingPriceCount += 1;
    else {
      current.pricedProductCount += 1;
      current.quantity += product.quantity;
      current.value += value;
    }
    aggregates.set(category.id, current);
  }

  return {
    categories: [...aggregates.values()]
      .filter((item) => item.pricedProductCount > 0)
      .sort((left, right) => right.value - left.value || left.categoryId - right.categoryId)
      .slice(0, limit),
    excludedUncategorizedValue,
    missingPriceCount,
  };
}

export function classifyProducts(
  products: readonly Product[],
  categories: readonly Category[],
  labels: readonly Label[],
): ClassificationResult {
  const categoryIds = new Set(categories.map((category) => category.id));
  const labelIds = new Set(labels.map((label) => label.id));
  const withoutCategory: Product[] = [];
  const withoutLabel: Product[] = [];
  const distinct = new Set<number>();

  for (const product of products) {
    const missingCategory =
      product.category_id == null || !categoryIds.has(product.category_id);
    const missingLabel =
      !product.label_ids?.some((labelId) => labelIds.has(labelId));
    if (missingCategory) {
      withoutCategory.push(product);
      distinct.add(product.id);
    }
    if (missingLabel) {
      withoutLabel.push(product);
      distinct.add(product.id);
    }
  }

  return { withoutCategory, withoutLabel, distinctCount: distinct.size };
}

export function buildTodayActions(
  products: readonly Product[],
  classification: ClassificationResult,
  queue: readonly SyncQueueItem[],
): TodayActions {
  const problematic = queue.filter((item) =>
    item.status === "conflict" ||
    item.status === "fatal_error" ||
    item.status === "dead_letter",
  );
  const outOfStock = products.filter((product) => product.status === "out_of_stock").length;
  const urgentPurchase = products.filter(needsUrgentPurchase).length;
  const noPrice = products.filter(hasMissingPrice).length;
  const belowCost = products.filter(isSellingBelowCost).length;
  const inventory: DashboardAction[] = [];

  if (belowCost > 0) inventory.push({
    kind: "below-cost", title: "نیازمند بررسی: فروش زیر قیمت خرید",
    count: belowCost, to: "/dashboard/products/below-cost",
  });
  if (outOfStock > 0) inventory.push({
    kind: "out-of-stock", title: "تکمیل موجودی کالاهای ناموجود",
    count: outOfStock, to: "/dashboard/products/out-of-stock",
  });
  if (urgentPurchase > 0) inventory.push({
    kind: "urgent-purchase", title: "بررسی نیازهای فوری خرید",
    count: urgentPurchase, to: "/dashboard/products/urgent-purchase",
  });
  if (noPrice > 0) inventory.push({
    kind: "no-price", title: "ثبت قیمت‌های ناقص",
    count: noPrice, to: "/dashboard/products/no-price",
  });
  if (classification.distinctCount > 0) inventory.push({
    kind: "classification", title: "تکمیل دسته‌بندی یا برچسب",
    count: classification.distinctCount, to: "/dashboard/products/unclassified",
  });

  return {
    sync: problematic.length > 0
      ? { count: problematic.length, to: "/tools/recovery" }
      : null,
    inventory,
  };
}
