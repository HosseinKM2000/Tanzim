import { beforeEach, describe, expect, it, vi } from "vitest";
import { product } from "../helpers/product";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { categoryStorage } from "@/shared/lib/infrastructure/storage/category-storage";

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(), get: vi.fn(), save: vi.fn(), remove: vi.fn(), getAllStored: vi.fn(),
  enqueue: vi.fn(), repairRejectedCatalogCreateCategory: vi.fn(), requireWrite: vi.fn(), requireInventoryCapacity: vi.fn(), removeImage: vi.fn(),
  removeOrphans: vi.fn(), listLocalImagePaths: vi.fn(),
  getLabels: vi.fn(), user: vi.fn(),
  isTeamMode: vi.fn(), submitTeam: vi.fn(),
  stageMedia: vi.fn(), persistMedia: vi.fn(),
}));

vi.mock("@/features/app/inventory/services/inventory.repository", () => ({
  inventoryRepository: {
    getAll: mocks.getAll,
    getAllStored: mocks.getAllStored,
    get: mocks.get,
    save: mocks.save,
    remove: mocks.remove,
  },
}));
vi.mock("@/shared/lib/infrastructure/sync/queue.service", () => ({ queueService: {
  enqueue: mocks.enqueue,
  repairRejectedCatalogCreateCategory: mocks.repairRejectedCatalogCreateCategory,
} }));
vi.mock("@/shared/lib/infrastructure/sync/team-command.service", () => ({
  isTeamMode: mocks.isTeamMode,
  teamCommandService: { submit: mocks.submitTeam },
}));
vi.mock("@/shared/access/access-state", () => ({
  accessState: {
    user: mocks.user,
    requireWrite: mocks.requireWrite,
    requireInventoryCapacity: mocks.requireInventoryCapacity,
    requireCatalogCapacity: vi.fn(),
  },
}));
vi.mock("@/shared/lib/infrastructure/media/image.service", () => ({
  imageService: { remove: mocks.removeImage, removeOrphans: mocks.removeOrphans },
  isLocalImage: (path: unknown) => typeof path === "string" && path.startsWith("local://"),
}));
vi.mock("@/shared/lib/drafts/form-draft-service", () => ({
  formDraftService: { listLocalImagePaths: mocks.listLocalImagePaths },
}));
vi.mock("@/shared/lib/infrastructure/media/media-transfer.service", () => ({
  mediaTransferService: {
    stage: mocks.stageMedia,
    persist: mocks.persistMedia,
  },
}));
vi.mock("@/shared/lib/infrastructure/storage/label-storage", () => ({
  labelStorage: { getAll: mocks.getLabels },
}));

import { inventoryService } from "@/features/app/inventory/services/inventory-service";

describe("local-first inventory service", () => {
  beforeEach(async () => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.getLabels.mockResolvedValue([]);
    mocks.user.mockReturnValue({ id: 7, store_id: 7 });
    mocks.isTeamMode.mockReturnValue(false);
    await db.open();
    await Promise.all([db.barcodes.clear(), db.productSkus.clear(), db.categories.clear(), db.syncMetadata.clear()]);
  });

  it("commits an external barcode with its Solo product and embeds one immutable server command", async () => {
    const record = product({ id: 91, category_id: null, version: undefined });
    mocks.getAll.mockResolvedValue([]);
    mocks.get.mockResolvedValue(record);
    mocks.save.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);

    await inventoryService.create(record, [{ value: "001AbC", source: "manufacturer", meaning: "unit", scanQuantity: 1 }]);

    const [barcode] = await db.barcodes.toArray();
    expect(barcode).toMatchObject({ product_id: 91, value: "001AbC", source: "manufacturer", lifecycle_status: "active" });
    expect(mocks.enqueue).toHaveBeenCalledOnce();
    expect(mocks.enqueue).toHaveBeenCalledWith("product", 91, "CREATE", expect.objectContaining({
      external_barcodes: [expect.objectContaining({ id: barcode.id, value: "001AbC" })],
    }));
  });

  it("commits an initial SKU with its Solo product and embeds it in the atomic product command", async () => {
    const record = product({ id: 94, category_id: null, version: undefined });
    mocks.getAll.mockResolvedValue([]);
    mocks.get.mockResolvedValue(record);
    mocks.save.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);

    await inventoryService.create(record, [], { value: " 00ab-94 ", source: "manual" });

    const [sku] = await db.productSkus.toArray();
    expect(sku).toMatchObject({ product_id: 94, raw_value: " 00ab-94 ", canonical_value: "00AB-94", source: "manual" });
    expect(mocks.enqueue).toHaveBeenCalledOnce();
    expect(mocks.enqueue).toHaveBeenCalledWith("product", 94, "CREATE", expect.objectContaining({
      initial_sku: expect.objectContaining({ id: sku.id, value: " 00ab-94 ", source: "manual" }),
    }));
  });

  it("rolls back the initial SKU when the product outbox command cannot be persisted", async () => {
    const record = product({ id: 95, category_id: null, version: undefined });
    mocks.getAll.mockResolvedValue([]);
    mocks.get.mockResolvedValue(record);
    mocks.save.mockResolvedValue(undefined);
    mocks.enqueue.mockRejectedValue(new Error("OUTBOX_WRITE_FAILED"));

    await expect(inventoryService.create(record, [], { value: "SKU-95", source: "manual" }))
      .rejects.toThrow("OUTBOX_WRITE_FAILED");
    expect(await db.productSkus.count()).toBe(0);
  });

  it("stores an automatic SKU as pending allocation without generating a device-local sequence", async () => {
    const record = product({ id: 96, category_id: null, version: undefined });
    mocks.getAll.mockResolvedValue([]);
    mocks.get.mockResolvedValue(record);
    mocks.save.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);

    await inventoryService.create(record, [], { source: "generated" });

    const [sku] = await db.productSkus.toArray();
    expect(sku).toMatchObject({ product_id: 96, source: "generated", status: "pending_allocation" });
    expect(sku.raw_value).toBe(`PENDING:${record.id}`);
    expect(mocks.enqueue).toHaveBeenCalledWith("product", 96, "CREATE", expect.objectContaining({
      initial_sku: { id: sku.id, source: "generated" },
    }));
  });

  it("returns the existing local catalog adoption without consuming capacity or queuing a duplicate", async () => {
    const existing = product({ id: 42, catalog_product_id: 9, is_catalog_backed: true, quantity: 3 });
    const duplicate = product({ id: 99, catalog_product_id: 9, is_catalog_backed: true, quantity: 8 });
    mocks.getAll.mockResolvedValue([existing]);

    await expect(inventoryService.create(duplicate)).resolves.toMatchObject({ id: 42, quantity: 3 });
    expect(mocks.requireInventoryCapacity).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("bulk catalog adoption ignores existing and repeated catalog products", async () => {
    const existing = product({ id: 42, catalog_product_id: 9, is_catalog_backed: true });
    const duplicateExisting = product({ id: 90, catalog_product_id: 9, is_catalog_backed: true });
    const first = product({ id: 91, catalog_product_id: 10, is_catalog_backed: true });
    const repeated = product({ id: 92, catalog_product_id: 10, is_catalog_backed: true });
    mocks.getAll.mockResolvedValue([existing]);
    mocks.save.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);

    await expect(inventoryService.createMany([duplicateExisting, first, repeated])).resolves.toEqual([
      expect.objectContaining({ id: first.id, catalog_product_id: 10 }),
    ]);
    expect(mocks.requireInventoryCapacity).toHaveBeenCalledWith(1, 1);
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.enqueue).toHaveBeenCalledOnce();
  });

  it("commits imported SKUs atomically with bulk-created products", async () => {
    const first = product({ id: 97, is_catalog_backed: false, version: undefined });
    const second = product({ id: 98, is_catalog_backed: false, version: undefined });
    mocks.getAll.mockResolvedValue([]);
    mocks.save.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);

    await inventoryService.createMany([first, second], [[], []], [
      { value: "001-IMP", source: "imported" },
      { value: "002-IMP", source: "imported" },
    ]);

    const skus = await db.productSkus.orderBy("product_id").toArray();
    expect(skus.map((sku) => [sku.product_id, sku.canonical_value, sku.source])).toEqual([
      [97, "001-IMP", "imported"], [98, "002-IMP", "imported"],
    ]);
    expect(mocks.enqueue).toHaveBeenCalledTimes(2);
    expect(mocks.enqueue).toHaveBeenCalledWith("product", 97, "CREATE", expect.objectContaining({
      initial_sku: expect.objectContaining({ value: "001-IMP", source: "imported" }),
    }));
  });

  it("repairs rejected catalog creates after the user selects a destination category", async () => {
    const existing = product({
      id: 42, catalog_product_id: 9, is_catalog_backed: true,
      category_id: null, version: undefined,
    });
    const draft = product({
      id: 99, catalog_product_id: 9, is_catalog_backed: true,
      category_id: 7, version: undefined,
    });
    mocks.getAll.mockResolvedValue([existing]);
    mocks.save.mockResolvedValue(undefined);
    mocks.repairRejectedCatalogCreateCategory.mockResolvedValue(true);

    await expect(inventoryService.adoptCatalogFamily([draft])).resolves.toEqual([
      expect.objectContaining({ id: 42, category_id: 7 }),
    ]);
    expect(mocks.repairRejectedCatalogCreateCategory).toHaveBeenCalledWith(42, 7);
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ id: 42, category_id: 7 }));
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("does not queue a catalog family without a destination category", async () => {
    await expect(inventoryService.adoptCatalogFamily([
      product({ id: 99, catalog_product_id: 9, is_catalog_backed: true, category_id: null }),
    ])).rejects.toThrow("CATEGORY_REQUIRED_AFTER_ADOPTION");
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("durably chooses the internal barcode before dispatch for an adopted Solo category", async () => {
    await categoryStorage.save({
      id: 7, name: "سیستم", description: "", code: "03", sector_code: "01", origin: "system",
      approval_status: "approved", is_active: true, reference_key: "sector-01-category-03",
      taxonomy_version: "scb-2026-11-14-v1", version: 1, created_at: "2026-01-01", updated_at: "2026-01-01",
    });
    const record = product({ id: 92, category_id: 7, version: undefined });
    mocks.getAll.mockResolvedValue([]);
    mocks.get.mockResolvedValue(record);
    mocks.save.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);

    await inventoryService.create(record);

    const [barcode] = await db.barcodes.toArray();
    expect(barcode.value).toMatch(/^TZ1-01-03-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(barcode.symbology).toBe("datamatrix");
    expect(mocks.enqueue).toHaveBeenCalledWith("product", 92, "CREATE", expect.objectContaining({
      internal_barcode: expect.objectContaining({ id: barcode.id, value: barcode.value, source: "tanzim", symbology: "datamatrix" }),
    }));
  });

  it("does not project a Team barcode before the combined product command is accepted", async () => {
    const record = product({ id: 93, category_id: null, version: undefined });
    const confirmed = product({ ...record, version: 1 });
    mocks.isTeamMode.mockReturnValue(true);
    mocks.getAll.mockResolvedValue([]);
    mocks.get.mockResolvedValue(confirmed);
    mocks.submitTeam.mockResolvedValue("team-product-create");

    await expect(inventoryService.create(record, [{ value: "TEAM-001", source: "manufacturer", meaning: "unit", scanQuantity: 1 }]))
      .resolves.toEqual(confirmed);

    expect(await db.barcodes.count()).toBe(0);
    expect(mocks.submitTeam).toHaveBeenCalledWith("product", 93, "CREATE", expect.objectContaining({
      external_barcodes: [expect.objectContaining({ value: "TEAM-001" })],
    }));
  });

  it("sanitizes corrupted values and derives boundary stock status", async () => {
    mocks.getAll.mockResolvedValue([
      product({ id: 1, quantity: -4, price: Number.NaN, low_stock_threshold: -2 }),
      product({ id: 2, quantity: 5, low_stock_threshold: 5, status: "in_stock" }),
    ]);
    const records = await inventoryService.getAll();
    expect(records[0]).toMatchObject({ id: 2, quantity: 5, status: "low_stock" });
    expect(records[1]).toMatchObject({ id: 1, quantity: 0, price: 0, low_stock_threshold: 0, status: "out_of_stock" });
  });

  it("does not project a team update before the server command is accepted", async () => {
    const current = product({ id: 9, version: 3, quantity: 4 });
    const confirmed = product({ id: 9, version: 4, quantity: 7 });
    mocks.isTeamMode.mockReturnValue(true);
    mocks.get.mockResolvedValueOnce(current).mockResolvedValueOnce(confirmed);
    mocks.submitTeam.mockResolvedValue("team-operation");

    await expect(inventoryService.update(9, { quantity: 7 })).resolves.toEqual(confirmed);
    expect(mocks.submitTeam).toHaveBeenCalledWith(
      "product", 9, "UPDATE", { id: 9, version: 3, quantity: 7 },
    );
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("persists team image transfer before submitting the association and projects only the accepted result", async () => {
    const current = product({ id: 9, version: 3, image_url: null });
    const confirmed = product({
      id: 9,
      version: 4,
      image_url: "/api/media/asset-9/detail",
      media_asset_id: "asset-9",
    });
    const mediaJob = {
      id: "7:7:transfer-9",
      actorId: 7,
      storeId: 7,
      productId: 9,
      transferId: "transfer-9",
      localPath: "local://new.webp",
      sha256: "a".repeat(64),
      mimeType: "image/webp",
      sizeBytes: 42,
      status: "pending",
      attemptState: "never",
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.isTeamMode.mockReturnValue(true);
    mocks.get.mockResolvedValueOnce(current).mockResolvedValueOnce(confirmed);
    mocks.stageMedia.mockResolvedValue(mediaJob);
    mocks.persistMedia.mockResolvedValue(undefined);
    mocks.submitTeam.mockResolvedValue("team-operation");

    await expect(inventoryService.update(9, { image_url: "local://new.webp" } as never))
      .resolves.toMatchObject({
        id: 9,
        version: 4,
        image_url: "local://new.webp",
        server_image_url: "/api/media/asset-9/detail",
      });

    expect(mocks.stageMedia).toHaveBeenCalledWith("local://new.webp", 9);
    expect(mocks.persistMedia).toHaveBeenCalledWith(mediaJob);
    expect(mocks.persistMedia.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.submitTeam.mock.invocationCallOrder[0]);
    expect(mocks.submitTeam).toHaveBeenCalledWith("product", 9, "UPDATE", {
      id: 9,
      version: 3,
      media_transfer_id: "transfer-9",
    });
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("filters ineligible records without deleting hidden data and preserves valid zero prices", async () => {
    mocks.getAll.mockResolvedValue([
      product({ id: 1, price: 0 }),
      product({ id: 2, deleted_at: "2026-09-03T00:00:00Z" }),
      product({ id: 3, is_catalog_backed: true, catalog_product: undefined }),
      product({ id: 4, is_catalog_backed: true, catalog_product: { ...product().catalog_product!, is_active: false } }),
      product({ id: 5, is_hidden: true }),
      product({ id: 6, price: undefined as never }),
    ]);

    const visible = await inventoryService.getAll({ include_hidden: false });
    expect(visible.map((item) => item.id)).toEqual([6, 1]);
    expect(visible.find((item) => item.id === 1)).toMatchObject({ price: 0, price_missing: false });
    expect(visible.find((item) => item.id === 6)).toMatchObject({ price: 0, price_missing: true });
    await expect(inventoryService.getAll({ include_hidden: true })).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 5 })]),
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("adjusts the latest persisted quantity and rejects invalid or negative results", async () => {
    const current = product({ id: 1, quantity: 10, version: 1 });
    mocks.get.mockResolvedValueOnce(current).mockResolvedValueOnce(current).mockResolvedValueOnce(product({ id: 1, quantity: 15, version: 1 }));
    mocks.save.mockResolvedValue(undefined);
    await expect(inventoryService.adjustQuantity(1, 5)).resolves.toMatchObject({ quantity: 15 });
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ quantity: 15 }));
    expect(mocks.enqueue).toHaveBeenCalledWith("product", 1, "UPDATE", expect.objectContaining({ quantity: 15 }));

    mocks.get.mockResolvedValueOnce(current);
    await expect(inventoryService.adjustQuantity(1, -11)).rejects.toThrow();
    await expect(inventoryService.adjustQuantity(1, 0)).rejects.toThrow();
  });

  it("rejects product quantities above the operational ceiling", async () => {
    const current = product({ id: 1, quantity: 1_000_000_000, version: 1 });
    mocks.get.mockResolvedValue(current);

    await expect(inventoryService.update(1, { quantity: 1_000_000_001 }))
      .rejects.toThrow("موجودی هر محصول نمی‌تواند بیشتر از ۱٬۰۰۰٬۰۰۰٬۰۰۰ عدد باشد");
    await expect(inventoryService.adjustQuantity(1, 1))
      .rejects.toThrow("موجودی هر محصول نمی‌تواند بیشتر از ۱٬۰۰۰٬۰۰۰٬۰۰۰ عدد باشد");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("searches associated label names locally without duplicating products", async () => {
    mocks.getAll.mockResolvedValue([
      product({ id: 1, custom_label: "چای", label_ids: [7, 8] }),
      product({ id: 2, custom_label: "قهوه", label_ids: [] }),
    ]);
    mocks.getLabels.mockResolvedValue([
      { id: 7, name: "  ویژه فروش  " },
      { id: 8, name: "ویژه فروش" },
    ]);
    const result = await inventoryService.getAll({ search: "ویژه   فروش" });
    expect(result.map((item) => item.id)).toEqual([1]);
  });

  it("searches active store-scoped SKUs locally", async () => {
    const first = product({ id: 41, custom_label: "محصول اول" });
    const second = product({ id: 42, custom_label: "محصول دوم" });
    mocks.getAll.mockResolvedValue([first, second]);
    await db.productSkus.put({
      local_key: "7:7:501", local_user_id: 7, local_store_id: 7, store_id: 7,
      id: 501, product_id: 42, raw_value: "SKU-0007", canonical_value: "SKU-0007",
      source: "manual", status: "active", is_primary: true, external_system: null,
      external_reference: null, replaced_by_sku_id: null, version: 1,
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", retired_at: null,
    });

    const result = await inventoryService.getAll({ search: "sku-0007" });
    expect(result.map((item) => item.id)).toEqual([42]);
  });

  it("matches any selected label and combines the label filter with search and category", async () => {
    mocks.getAll.mockResolvedValue([
      product({ id: 1, custom_label: "چای سبز", category_id: 4, label_ids: [7] }),
      product({ id: 2, custom_label: "چای سیاه", category_id: 4, label_ids: [8] }),
      product({ id: 3, custom_label: "قهوه", category_id: 4, label_ids: [9] }),
      product({ id: 4, custom_label: "چای کیسه‌ای", category_id: 5, label_ids: [7] }),
    ]);
    const byLabels = await inventoryService.getAll({ label_ids: [7, 8] });
    expect(new Set(byLabels.map((item) => item.id))).toEqual(new Set([1, 2, 4]));

    const combined = await inventoryService.getAll({
      label_ids: [7, 8], search: "چای", category_id: 4,
    });
    expect(new Set(combined.map((item) => item.id))).toEqual(new Set([1, 2]));
  });

  it("removes a replaced local image after the record is safely saved", async () => {
    const current = product({ image_url: "local://old.webp" });
    const updated = product({ image_url: "local://new.webp" });
    mocks.get.mockResolvedValueOnce(current).mockResolvedValueOnce(updated);
    await inventoryService.update(1, { image: null } as never);
    expect(mocks.removeImage).toHaveBeenCalledWith("local://old.webp");
    expect(mocks.enqueue).toHaveBeenCalledOnce();
  });

  it("updates and clears sale price without erasing purchase price", async () => {
    const current = product({ id: 9, version: 3, price: 120, sale_price: 120, purchase_price: 80 });
    const cleared = product({ ...current, price: 0, sale_price: null, price_missing: true });
    mocks.get.mockResolvedValueOnce(current).mockResolvedValueOnce(cleared);
    mocks.save.mockResolvedValue(undefined);

    await expect(inventoryService.update(9, { sale_price: null })).resolves.toMatchObject({ sale_price: null, purchase_price: 80 });
    expect(mocks.enqueue).toHaveBeenCalledWith("product", 9, "UPDATE", {
      id: 9, version: 3, sale_price: null, price: 0, price_missing: true,
    });
  });

  it("prevents local deletion of catalog-backed inventory", async () => {
    mocks.get.mockResolvedValue(product({ is_catalog_backed: true }));
    await expect(inventoryService.remove(1)).rejects.toThrow();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("bulk deletes unique selected products and queues every deletion", async () => {
    const first = product({ id: 11, image_url: "local://11.webp" });
    const second = product({ id: 22, image_url: null });
    mocks.get.mockImplementation((id: number) => Promise.resolve(id === 11 ? first : second));
    mocks.remove.mockResolvedValue(undefined);
    mocks.enqueue.mockResolvedValue(undefined);
    mocks.removeImage.mockResolvedValue(undefined);

    await expect(inventoryService.bulkRemove([11, 22, 11])).resolves.toEqual([11, 22]);

    expect(mocks.remove).toHaveBeenCalledTimes(2);
    expect(mocks.enqueue).toHaveBeenNthCalledWith(1, "product", 11, "DELETE", null);
    expect(mocks.enqueue).toHaveBeenNthCalledWith(2, "product", 22, "DELETE", null);
  });

  it("rejects the entire bulk deletion when a catalog product is selected", async () => {
    mocks.get
      .mockResolvedValueOnce(product({ id: 11 }))
      .mockResolvedValueOnce(product({ id: 22, is_catalog_backed: true }));

    await expect(inventoryService.bulkRemove([11, 22])).rejects.toThrow(
      "محصولات کاتالوگی قابل حذف نیستند",
    );
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("applies only requested bulk fields and queues absolute prices once", async () => {
    const first = product({ id: 1, version: 1, price: 100, sale_price: 100, purchase_price: 60, category_id: 4, low_stock_alert: true, low_stock_threshold: 7, label_ids: [9] });
    const second = product({ id: 2, version: 1, price: 250, category_id: null, low_stock_alert: false, low_stock_threshold: 3, label_ids: [8] });
    mocks.get.mockImplementation((id: number) => Promise.resolve(id === 1 ? first : second));
    mocks.save.mockResolvedValue(undefined);
    const updated = await inventoryService.bulkUpdate([1, 2, 2], { priceIncreasePercent: 50, lowStockAlert: false });
    expect(updated).toHaveLength(2);
    expect(updated[0]).toMatchObject({ price: 150, sale_price: 150, purchase_price: 60, category_id: 4, low_stock_alert: false, low_stock_threshold: 7, label_ids: [9] });
    expect(updated[1]).toMatchObject({ price: 375, category_id: null, low_stock_alert: false, low_stock_threshold: 3, label_ids: [8] });
    expect(mocks.enqueue).toHaveBeenCalledTimes(2);
    expect(mocks.enqueue).toHaveBeenNthCalledWith(1, "product", 1, "UPDATE", expect.objectContaining({ price: 150 }));
  });

  it("queues a local-only product as CREATE so bulk editing cannot produce PRODUCT_NOT_FOUND", async () => {
    const localOnly = product({ id: 3486749451280639, version: undefined, price: 100 });
    mocks.get.mockResolvedValue(localOnly);
    mocks.save.mockResolvedValue(undefined);

    await inventoryService.bulkUpdate([localOnly.id], { priceIncreasePercent: 25 });

    expect(mocks.enqueue).toHaveBeenCalledWith(
      "product",
      localOnly.id,
      "CREATE",
      expect.objectContaining({ id: localOnly.id, price: 125 }),
    );
  });

  it("updates category and alert threshold independently without erasing labels or alert state", async () => {
    const current = product({
      id: 3, category_id: 4, price: 900, low_stock_alert: false,
      low_stock_threshold: 2, label_ids: [7, 8],
    });
    mocks.get.mockResolvedValue(current);
    mocks.save.mockResolvedValue(undefined);
    const [updated] = await inventoryService.bulkUpdate([3], {
      categoryId: null,
      lowStockThreshold: 12,
    });
    expect(updated).toMatchObject({
      category_id: null, price: 900, low_stock_alert: false,
      low_stock_threshold: 12, label_ids: [7, 8],
    });
  });

  it("keeps the product visible after unrelated bulk edits and excludes it only after an intentional category change", async () => {
    let stored = product({
      id: 6, category_id: 4, price: 500, quantity: 9, label_ids: [7],
      image_url: "local://product.webp", is_hidden: false,
    });
    mocks.get.mockImplementation(() => Promise.resolve(stored));
    mocks.getAll.mockImplementation(() => Promise.resolve([stored]));
    mocks.save.mockImplementation((next) => { stored = next; return Promise.resolve(); });

    await inventoryService.bulkUpdate([6], { priceIncreasePercent: 20, lowStockThreshold: 0 });
    await expect(inventoryService.getAll({ category_id: 4 })).resolves.toHaveLength(1);
    expect(stored).toMatchObject({
      id: 6, category_id: 4, price: 600, quantity: 9, label_ids: [7],
      image_url: "local://product.webp", is_hidden: false,
    });

    await inventoryService.bulkUpdate([6], { categoryId: 5 });
    await expect(inventoryService.getAll({ category_id: 4 })).resolves.toEqual([]);
    await expect(inventoryService.get(6)).resolves.toMatchObject({ id: 6, category_id: 5 });
  });

  it("rejects empty and unsafe bulk changes without writing", async () => {
    await expect(inventoryService.bulkUpdate([1], { priceIncreasePercent: 0 })).rejects.toThrow();
    await expect(inventoryService.bulkUpdate([1], { priceIncreasePercent: Number.MAX_SAFE_INTEGER + 1 })).rejects.toThrow();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keeps local images referenced by unsaved form drafts during orphan cleanup", async () => {
    const saved = product({ id: 1, image_url: "local://product-saved.webp" });
    mocks.getAllStored.mockResolvedValue([saved]);
    mocks.listLocalImagePaths.mockResolvedValue(new Set(["local://product-draft.webp"]));
    mocks.removeOrphans.mockResolvedValue([]);

    await expect(inventoryService.cleanupImages()).resolves.toEqual([]);

    expect(mocks.removeOrphans).toHaveBeenCalledOnce();
    expect(mocks.removeOrphans).toHaveBeenCalledWith(
      expect.arrayContaining(["local://product-saved.webp", "local://product-draft.webp"]),
      { purpose: "product" },
    );
  });

  it("skips orphan image cleanup when persisted drafts cannot be read", async () => {
    mocks.getAllStored.mockResolvedValue([product({ id: 1, image_url: "local://product-saved.webp" })]);
    mocks.listLocalImagePaths.mockResolvedValue(null);

    await expect(inventoryService.cleanupImages()).resolves.toEqual([]);
    expect(mocks.removeOrphans).not.toHaveBeenCalled();
  });
});
