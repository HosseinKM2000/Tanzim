import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { User } from "@/features/auth/types";
import type { LocalInventoryItem } from "@/features/app/inventory/storage/types";
import type { ProductBarcode } from "@/features/barcode/types";
import type { Category, Label } from "@/features/setting/types";
import { db } from "@/shared/lib/infrastructure/storage/db";
import {
  normalizeRecoveryPhone,
  recordPhonePartition,
  recoverPhonePartitionIfNeeded,
} from "@/shared/lib/infrastructure/sync/phone-partition-recovery.service";

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 10,
    store_id: 10,
    first_name: "عباس",
    last_name: "کمری",
    username: "abbas-kamari",
    email: null,
    phone: "09121234567",
    role: "USER",
    is_active: true,
    is_admin: false,
    is_system_admin: false,
    is_store_owner: true,
    plan: "free",
    industry_id: 1,
    subscription_started_at: null,
    subscription_expires_at: null,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("phone-partition-recovery.service", () => {
  beforeEach(async () => {
    localStorage.clear();
    await db.open();
    await Promise.all([
      db.labels.clear(),
      db.categories.clear(),
      db.inventoryItems.clear(),
      db.barcodes.clear(),
      db.syncQueue.clear(),
      db.syncMetadata.clear(),
    ]);
  });

  afterEach(async () => {
    localStorage.clear();
  });

  it("normalizes Iranian phone numbers consistently", () => {
    expect(normalizeRecoveryPhone("0912-123 4567")).toBe("09121234567");
    expect(normalizeRecoveryPhone("+989121234567")).toBe("09121234567");
    expect(normalizeRecoveryPhone("۰۹۱۲۱۲۳۴۵۶۷")).toBe("09121234567");
    expect(normalizeRecoveryPhone("invalid")).toBeNull();
  });

  it("migrates labels, custom categories, products, and barcodes for the same phone and enqueues CREATEs", async () => {
    const oldUser = makeUser({ id: 18, store_id: 18, phone: "09121234567" });
    const newUser = makeUser({ id: 6, store_id: 6, phone: "+989121234567" });
    recordPhonePartition(oldUser);

    const now = new Date().toISOString();
    const oldLabel: Label = {
      id: 101,
      name: "پرفروش",
      normalized_name: "پرفروش",
      created_at: now,
      updated_at: now,
      local_user_id: 18,
      local_store_id: 18,
      local_key: "18:18:101",
    };
    const oldCustomCategory: Category = {
      id: 201,
      name: "تجهیزات ویژه",
      description: "",
      origin: "custom",
      is_active: true,
      version: 2,
      created_at: now,
      updated_at: now,
      local_user_id: 18,
      local_store_id: 18,
      local_key: "18:18:201",
    };
    const oldSystemCategory: Category = {
      id: 202,
      name: "سایر دسته‌بندی‌ها",
      description: "",
      origin: "system",
      reference_key: "category:system:other",
      is_active: true,
      version: 1,
      created_at: now,
      updated_at: now,
      local_user_id: 18,
      local_store_id: 18,
      local_key: "18:18:202",
    };
    const oldProduct: LocalInventoryItem = {
      id: 301,
      catalog_product_id: 0,
      custom_label: "کابل افشان",
      note: null,
      deleted_at: null,
      quantity: 25,
      price: 150000,
      sale_price: 150000,
      purchase_price: 100000,
      price_missing: false,
      low_stock_threshold: 5,
      low_stock_alert: true,
      is_hidden: false,
      is_catalog_backed: false,
      status: "in_stock",
      category_id: 201,
      label_ids: [101],
      version: 4,
      image_url: null,
      created_at: now,
      updated_at: now,
      local_user_id: 18,
      local_store_id: 18,
      local_key: "18:18:301",
    };
    const oldBarcode: ProductBarcode = {
      id: 401,
      product_id: 301,
      value: "6261234567890",
      source: "manufacturer",
      symbology: "ean13",
      meaning: "unit",
      scan_quantity: 1,
      is_active: true,
      is_default: true,
      lifecycle_status: "active",
      reservation_id: null,
      category_reference_key: null,
      created_at: now,
      updated_at: now,
      local_user_id: 18,
      local_store_id: 18,
      local_key: "18:18:401",
    };

    await db.labels.put(oldLabel);
    await db.categories.bulkPut([oldCustomCategory, oldSystemCategory]);
    await db.inventoryItems.put(oldProduct);
    await db.barcodes.put(oldBarcode);

    const result = await recoverPhonePartitionIfNeeded(newUser);
    expect(result.recovered).toBe(true);
    expect(result.counts).toEqual({
      labels: 1,
      categories: 1, // system category skipped
      products: 1,
      barcodes: 1,
    });

    const migratedLabels = await db.labels.where("[local_user_id+local_store_id]").equals([6, 6]).toArray();
    const migratedCategories = await db.categories.where("[local_user_id+local_store_id]").equals([6, 6]).toArray();
    const migratedProducts = await db.inventoryItems.where("[local_user_id+local_store_id]").equals([6, 6]).toArray();
    const migratedBarcodes = await db.barcodes.where("[local_user_id+local_store_id]").equals([6, 6]).toArray();
    const queue = await db.syncQueue.where("ownerUserId").equals(6).toArray();

    expect(migratedLabels).toHaveLength(1);
    expect(migratedCategories).toHaveLength(1);
    expect(migratedProducts).toHaveLength(1);
    expect(migratedBarcodes).toHaveLength(1);

    // Foreign keys remapped to fresh IDs and version cleared for CREATE
    expect(migratedProducts[0].id).not.toBe(301);
    expect(migratedProducts[0].category_id).toBe(migratedCategories[0].id);
    expect(migratedProducts[0].label_ids).toEqual([migratedLabels[0].id]);
    expect(migratedProducts[0].version).toBeUndefined();
    expect(migratedBarcodes[0].product_id).toBe(migratedProducts[0].id);

    // Outbox contains 4 pending CREATE operations scoped to new (6, 6)
    expect(queue).toHaveLength(4);
    expect(queue.every((q) => q.action === "CREATE" && q.status === "pending" && q.storeId === 6)).toBe(true);

    // Idempotent: second run does nothing
    const second = await recoverPhonePartitionIfNeeded(newUser);
    expect(second.recovered).toBe(false);
  });

  it("never migrates data across different phone numbers", async () => {
    const userA = makeUser({ id: 18, store_id: 18, phone: "09121111111" });
    const userB = makeUser({ id: 6, store_id: 6, phone: "09122222222" });
    recordPhonePartition(userA);

    const now = new Date().toISOString();
    await db.inventoryItems.put({
      id: 301,
      catalog_product_id: 0,
      custom_label: "کالای محرمانه",
      note: null,
      deleted_at: null,
      quantity: 10,
      price: 50000,
      sale_price: 50000,
      purchase_price: null,
      price_missing: false,
      low_stock_threshold: 0,
      low_stock_alert: false,
      is_hidden: false,
      is_catalog_backed: false,
      status: "in_stock",
      category_id: null,
      label_ids: [],
      image_url: null,
      created_at: now,
      updated_at: now,
      local_user_id: 18,
      local_store_id: 18,
      local_key: "18:18:301",
    });

    const result = await recoverPhonePartitionIfNeeded(userB, userA);
    expect(result.recovered).toBe(false);
    expect(await db.inventoryItems.where("[local_user_id+local_store_id]").equals([6, 6]).count()).toBe(0);
  });

  it("never migrates data for personnel (non-owner) accounts", async () => {
    const oldOwner = makeUser({ id: 18, store_id: 18, phone: "09121234567", is_store_owner: true });
    const staffUser = makeUser({ id: 6, store_id: 2, phone: "09121234567", is_store_owner: false });
    recordPhonePartition(oldOwner);

    const now = new Date().toISOString();
    await db.inventoryItems.put({
      id: 301,
      catalog_product_id: 0,
      custom_label: "کالا",
      note: null,
      deleted_at: null,
      quantity: 10,
      price: 50000,
      sale_price: 50000,
      purchase_price: null,
      price_missing: false,
      low_stock_threshold: 0,
      low_stock_alert: false,
      is_hidden: false,
      is_catalog_backed: false,
      status: "in_stock",
      category_id: null,
      label_ids: [],
      image_url: null,
      created_at: now,
      updated_at: now,
      local_user_id: 18,
      local_store_id: 18,
      local_key: "18:18:301",
    });

    const result = await recoverPhonePartitionIfNeeded(staffUser, oldOwner);
    expect(result.recovered).toBe(false);
  });
});
