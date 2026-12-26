import { beforeEach, describe, expect, it } from "vitest";
import { accessState } from "@/shared/access/access-state";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { normalizeCategoryName } from "@/features/setting/services/default-category.service";
import type { User } from "@/features/auth/types";

function makeUser(): User {
  return {
    id: 1,
    store_id: 1,
    is_store_owner: true,
    first_name: "Test",
    last_name: "Owner",
    username: "owner",
    email: null,
    phone: "09123677177",
    industry_id: 1,
    plan: "pro",
    is_active: true,
    is_admin: false,
    role: "USER",
    is_system_admin: false,
    subscription_started_at: null,
    subscription_expires_at: null,
    created_at: "2026-12-01T00:00:00Z",
  };
}

describe("queue recovery and duplicate guards", () => {
  beforeEach(async () => {
    accessState.clear();
    accessState.saveUser(makeUser());
    await db.open();
    await db.syncQueue.clear();
  });

  it("cancels CREATE(rejected) + DELETE immediately on enqueue", async () => {
    await db.syncQueue.put({
      id: "1:product-900",
      ownerUserId: 1,
      storeId: 1,
      operationId: "op-create-900",
      attemptState: "attempted",
      resourceKey: "product:900",
      entity: "product",
      entityId: 900,
      action: "CREATE",
      payload: { custom_label: "کالای ردشده" },
      createdAt: 1,
      updatedAt: 1,
      retryCount: 1,
      status: "conflict",
      nextAttemptAt: Number.MAX_SAFE_INTEGER,
      lastError: "CATALOG_PRODUCT_NOT_AVAILABLE",
    });

    await queueService.enqueue("product", 900, "DELETE", null);
    expect(await queueService.getAll()).toEqual([]);
  });

  it("clears pre-existing rejected CREATE + pending DELETE pairs without touching unrelated conflicts", async () => {
    await db.syncQueue.bulkPut([
      {
        id: "1:product-100",
        ownerUserId: 1,
        storeId: 1,
        operationId: "op-100-c",
        attemptState: "attempted",
        resourceKey: "product:100",
        entity: "product",
        entityId: 100,
        action: "CREATE",
        payload: { custom_label: "دسته راهنما" },
        createdAt: 1,
        updatedAt: 1,
        retryCount: 1,
        status: "conflict",
        nextAttemptAt: Number.MAX_SAFE_INTEGER,
        lastError: "CATALOG_PRODUCT_NOT_AVAILABLE",
      },
      {
        id: "1:product-100:del",
        ownerUserId: 1,
        storeId: 1,
        operationId: "op-100-d",
        attemptState: "never",
        resourceKey: "product:100",
        entity: "product",
        entityId: 100,
        action: "DELETE",
        payload: null,
        createdAt: 2,
        updatedAt: 2,
        retryCount: 0,
        status: "pending",
        nextAttemptAt: 0,
      },
      {
        id: "1:product-200",
        ownerUserId: 1,
        storeId: 1,
        operationId: "op-200-c",
        attemptState: "attempted",
        resourceKey: "product:200",
        entity: "product",
        entityId: 200,
        action: "CREATE",
        payload: { custom_label: "کالای حفظ‌شده" },
        createdAt: 3,
        updatedAt: 3,
        retryCount: 1,
        status: "conflict",
        nextAttemptAt: Number.MAX_SAFE_INTEGER,
        lastError: "CATALOG_ALREADY_ADOPTED",
      },
    ]);

    const cleared = await queueService.clearCancelledCreateDeletePairs();
    expect(cleared).toEqual({ pairCount: 1, removedRows: 2 });
    const remaining = await queueService.getAll();
    expect(remaining.map((item) => item.id)).toEqual(["1:product-200"]);
  });

  it("reconciles CATEGORY_NAME_EXISTS against normalized server category names", async () => {
    expect(normalizeCategoryName("انواع\u200cلامپ")).toBe(normalizeCategoryName("انواع   لامپ"));
    expect(normalizeCategoryName("سس هاي  تند")).toBe(normalizeCategoryName("سس های تند"));

    await db.syncQueue.bulkPut([
      {
        id: "1:category-10",
        ownerUserId: 1,
        storeId: 1,
        operationId: "op-cat-10",
        attemptState: "attempted",
        resourceKey: "category:10",
        entity: "category",
        entityId: 10,
        action: "CREATE",
        payload: { name: "انواع\u200cلامپ" },
        createdAt: 1,
        updatedAt: 1,
        retryCount: 1,
        status: "fatal_error",
        nextAttemptAt: 0,
        lastError: "CATEGORY_NAME_EXISTS",
      },
      {
        id: "1:category-11",
        ownerUserId: 1,
        storeId: 1,
        operationId: "op-cat-11",
        attemptState: "attempted",
        resourceKey: "category:11",
        entity: "category",
        entityId: 11,
        action: "CREATE",
        payload: { name: "دسته ناموجود" },
        createdAt: 2,
        updatedAt: 2,
        retryCount: 1,
        status: "fatal_error",
        nextAttemptAt: 0,
        lastError: "CATEGORY_NAME_EXISTS",
      },
    ]);

    const res = await queueService.reconcileDuplicateCategoriesWithServer([
      { name: "انواع لامپ" },
    ]);
    expect(res).toEqual({ matchedCount: 1, remainingCount: 1 });
    expect((await queueService.getAll()).map((i) => i.id)).toEqual(["1:category-11"]);
  });

  it("re-queues INVOICE_ALREADY_CANCELLED conflicts for idempotent sync", async () => {
    await db.syncQueue.put({
      id: "1:invoice-55",
      ownerUserId: 1,
      storeId: 1,
      operationId: "op-inv-55",
      attemptState: "attempted",
      resourceKey: "invoice:55",
      entity: "invoice",
      entityId: 55,
      action: "UPDATE",
      payload: { action: "cancel" },
      createdAt: 1,
      updatedAt: 1,
      retryCount: 1,
      status: "conflict",
      nextAttemptAt: Number.MAX_SAFE_INTEGER,
      lastError: "INVOICE_ALREADY_CANCELLED",
    });

    const count = await queueService.retryIdempotentInvoiceCancelConflicts();
    expect(count).toBe(1);
    const updated = (await queueService.getAll())[0];
    expect(updated.status).toBe("pending");
    expect(updated.lastError).toBeUndefined();
  });
});
