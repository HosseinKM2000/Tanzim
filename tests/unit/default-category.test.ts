import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { accessState } from "@/shared/access/access-state";
import { categoryStorage } from "@/shared/lib/infrastructure/storage/category-storage";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";
import { categoryService } from "@/features/setting/services/category.service";
import {
  ensureSystemDefaultCategory,
  findSystemDefaultCategory,
  SYSTEM_DEFAULT_CATEGORY_CODE,
  SYSTEM_DEFAULT_CATEGORY_NAME,
  SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY,
} from "@/features/setting/services/default-category.service";
import { inventoryService } from "@/features/app/inventory/services/inventory-service";
import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import type { Product } from "@/features/app/inventory/types";

function makeProduct(overrides: Partial<Product> = {}): Product {
  const now = "2026-12-04T00:00:00.000Z";
  return {
    id: 5001,
    catalog_product_id: 0,
    is_catalog_backed: false,
    category_id: null,
    label_ids: [],
    quantity: 3,
    price: 150000,
    sale_price: 150000,
    purchase_price: null,
    price_missing: false,
    custom_label: "محصول آزمایشی",
    note: null,
    low_stock_threshold: 0,
    low_stock_alert: false,
    is_hidden: false,
    image_url: null,
    deleted_at: null,
    status: "in_stock",
    created_at: now,
    updated_at: now,
    catalog_product: {
      id: 0,
      industry_id: 1,
      is_active: true,
      name: "محصول آزمایشی",
      description: null,
      brand: null,
      image_url: null,
      is_packaged: false,
      pack_size: null,
      created_at: now,
    },
    ...overrides,
  };
}

describe("System default category (TZM-PRELAUNCH-FIX-008)", () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    vi.spyOn(accessState, "user").mockReturnValue({
      id: 1,
      store_id: 10,
      username: "owner",
      full_name: "Owner",
      role: "owner",
      is_active: true,
    } as never);
    vi.spyOn(accessState, "requireWrite").mockImplementation(() => {});
    vi.spyOn(accessState, "requireInventoryCapacity").mockImplementation(() => {});
    vi.spyOn(accessState, "requireTool").mockImplementation(() => {});
    vi.spyOn(accessState, "requireStorePermission").mockImplementation(() => {});
    await syncMetadataStorage.set("taxonomy-version", "scb-2026-11-14-v1");
    await syncMetadataStorage.set("taxonomy-sector-code", "01");
    await syncMetadataStorage.set("taxonomy-custom-categories", "1");
  });

  it("creates a single idempotent system default category offline and reuses it by reference_key", async () => {
    const first = await ensureSystemDefaultCategory();
    const second = await ensureSystemDefaultCategory();

    expect(first.id).toBe(second.id);
    expect(first.name).toBe(SYSTEM_DEFAULT_CATEGORY_NAME);
    expect(first.origin).toBe("system");
    expect(first.code).toBe(SYSTEM_DEFAULT_CATEGORY_CODE);
    expect(first.reference_key).toBe(SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY);
    expect(await categoryStorage.getAll()).toHaveLength(1);
  });

  it("prefers existing category with reference_key over name fallback", () => {
    const found = findSystemDefaultCategory([
      {
        id: 1,
        name: "سایر دسته‌بندی‌ها",
        description: "",
        origin: "legacy",
        is_active: true,
        created_at: "2026-01-01",
        updated_at: "2026-01-01",
      },
      {
        id: 2,
        name: "سایر دسته‌بندی‌ها",
        description: "",
        origin: "system",
        reference_key: SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY,
        is_active: true,
        created_at: "2026-01-01",
        updated_at: "2026-01-01",
      },
    ]);
    expect(found?.id).toBe(2);
  });

  it("prevents creating duplicate or deleting/editing the system default category", async () => {
    const def = await ensureSystemDefaultCategory();

    await expect(categoryService.create({ name: "سایر دسته‌بندی‌ها" })).rejects.toThrow();
    await expect(categoryService.update(def.id, { name: "تغییر نام" })).rejects.toThrow();
    await expect(categoryService.remove(def.id)).rejects.toThrow();
  });

  it("auto-assigns default category on product create before internal barcode generation", async () => {
    const created = await inventoryService.create(makeProduct({ id: 7001, category_id: null }));
    const def = await ensureSystemDefaultCategory();

    expect(created.category_id).toBe(def.id);
    const barcodes = await db.barcodes.toArray();
    expect(barcodes).toHaveLength(1);
    expect(barcodes[0].value).toMatch(/^TZ1-01-99-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(barcodes[0].category_reference_key).toBe(SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY);
  });

  it("preserves explicit category_id on create and does not overwrite category on update", async () => {
    await categoryStorage.save({
      id: 77,
      name: "ترمز و لنت",
      description: "",
      code: "05",
      sector_code: "01",
      origin: "system",
      approval_status: "approved",
      is_active: true,
      reference_key: "category:01:05",
      taxonomy_version: "scb-2026-11-14-v1",
      version: 1,
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    });

    const created = await inventoryService.create(makeProduct({ id: 7002, category_id: 77 }));
    expect(created.category_id).toBe(77);

    // Legacy product with null category_id edited without changing category keeps null
    await inventoryRepository.save(makeProduct({ id: 7003, category_id: null, version: 1 }));
    const updated = await inventoryService.update(7003, { custom_label: "نام جدید" });
    expect(updated.category_id).toBeNull();
  });

  it("auto-assigns default category in bulk createMany when category_id is null", async () => {
    const created = await inventoryService.createMany([
      makeProduct({ id: 7010, category_id: null }),
      makeProduct({ id: 7011, category_id: null }),
    ]);
    const def = await ensureSystemDefaultCategory();

    expect(created).toHaveLength(2);
    expect(created.every((item) => item.category_id === def.id)).toBe(true);
  });
});
