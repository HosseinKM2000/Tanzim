import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/shared/lib/infrastructure/storage/db";

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  requireWrite: vi.fn(),
}));

vi.mock("@/shared/access/access-state", () => ({
  accessState: {
    user: () => ({ id: 7, store_id: 11 }),
    requireWrite: mocks.requireWrite,
    requireCapability: vi.fn(),
    requireStorePermission: vi.fn(),
  },
}));
vi.mock("@/features/app/inventory/services/inventory.repository", () => ({
  inventoryRepository: { get: vi.fn() },
}));
vi.mock("@/shared/lib/infrastructure/sync/queue.service", () => ({
  queueService: { enqueue: mocks.enqueue },
}));
vi.mock("@/shared/lib/infrastructure/sync/team-command.service", () => ({
  isTeamMode: () => false,
  teamCommandService: { submit: vi.fn() },
}));

import { productSkuRepository } from "@/features/product-identification/product-sku.repository";
import { productSkuService } from "@/features/product-identification/product-sku.service";
import type { ProductSku } from "@/features/product-identification/types";

const activeSku = (): ProductSku => ({
  id: 101, product_id: 55, raw_value: "OLD-001", canonical_value: "OLD-001", source: "manual",
  status: "active", is_primary: true, external_system: null, external_reference: null,
  replaced_by_sku_id: null, version: 1, created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z", retired_at: null,
});

describe("product SKU replacement", () => {
  beforeEach(async () => {
    mocks.enqueue.mockReset();
    mocks.requireWrite.mockReset();
    await db.open();
    await Promise.all([db.productSkus.clear(), db.syncQueue.clear()]);
    await productSkuRepository.save(activeSku());
  });

  it("retires the old value and queues one atomic replacement command", async () => {
    mocks.enqueue.mockResolvedValue(undefined);
    const replacement = await productSkuService.replace(101, " new-002 ");
    const retired = await productSkuRepository.get(101);
    expect(retired).toMatchObject({ status: "retired", is_primary: false, replaced_by_sku_id: replacement.id, version: 2 });
    expect(replacement).toMatchObject({ canonical_value: "NEW-002", status: "active", product_id: 55 });
    expect(mocks.enqueue).toHaveBeenCalledWith("product_sku", 101, "UPDATE", expect.objectContaining({
      version: 1,
      replacement: expect.objectContaining({ id: replacement.id, canonical_value: "NEW-002" }),
    }));
  });

  it("rolls back both projections if the outbox write fails", async () => {
    mocks.enqueue.mockRejectedValue(new Error("OUTBOX_WRITE_FAILED"));
    await expect(productSkuService.replace(101, "NEW-003")).rejects.toThrow("OUTBOX_WRITE_FAILED");
    expect(await productSkuRepository.get(101)).toMatchObject({ status: "active", replaced_by_sku_id: null, version: 1 });
    expect((await productSkuRepository.forProduct(55))).toHaveLength(1);
  });
});
