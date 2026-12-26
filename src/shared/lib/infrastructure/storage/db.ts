import Dexie, { type EntityTable } from "dexie";

import type {
  SyncMetadataItem,
  MediaTransferItem,
  SyncQueueItem,
} from "./types";
import { syncResourceKey } from "./types";
import type { LocalInventoryItem } from "@/features/app/inventory/storage/types";
import type { Category } from "@/features/setting/types";
import type { Label } from "@/features/setting/types";
import type { BackupSettings, RecoveryReviewItem, RecoverySession } from "@/features/backup/types";
import type { InventoryMovement, ProductBarcode } from "@/features/barcode/types";
import type { Invoice } from "@/features/invoices/types";
import type { ProductSku } from "@/features/product-identification/types";

export type FormDraftRecord<T = unknown> = {
  draftKey: string;
  userId: number;
  storeId: number;
  formType: string;
  recordId: string;
  schemaVersion: number;
  payload: T;
  updatedAt: number;
};

export function migrateLegacyProductPricing(item: LocalInventoryItem) {
  if (item.sale_price === undefined) item.sale_price = item.price_missing ? null : item.price;
  item.purchase_price ??= null;
  item.price = item.sale_price ?? 0;
  item.price_missing = item.sale_price == null;
  return item;
}

export function migrateLegacyQueuedPricing(item: SyncQueueItem) {
  if (item.entity !== "product" || !item.payload || typeof item.payload !== "object") return item;
  const payload = item.payload as Record<string, unknown>;
  if (!("sale_price" in payload) && "price" in payload) payload.sale_price = payload.price_missing === true ? null : payload.price;
  return item;
}


export class AppDatabase extends Dexie {

  inventoryItems!: EntityTable<
    LocalInventoryItem,
    "local_key"
  >;

  syncQueue!: EntityTable<
    SyncQueueItem,
    "id"
  >;

  syncMetadata!: EntityTable<SyncMetadataItem, "key">;

  categories!: EntityTable<Category, "local_key">;
  labels!: EntityTable<Label, "local_key">;

  backupSettings!: EntityTable<BackupSettings, "userId">;
  barcodes!: EntityTable<ProductBarcode, "local_key">;
  inventoryMovements!: EntityTable<InventoryMovement, "local_key">;
  recoverySessions!: EntityTable<RecoverySession, "id">;
  recoveryItems!: EntityTable<RecoveryReviewItem, "id">;
  mediaTransfers!: EntityTable<MediaTransferItem, "id">;
  invoices!: EntityTable<Invoice, "local_key">;
  formDrafts!: EntityTable<FormDraftRecord, "draftKey">;
  productSkus!: EntityTable<ProductSku, "local_key">;


  constructor(name = "tanzim-db-v2") {

    super(name);

    if (name === "tanzim-db-v2" && typeof indexedDB !== "undefined") {
      void Dexie.delete("inventory-db").catch(() => {});
    }


    this.version(1).stores({

      inventoryItems:
        "local_key, id, catalog_product_id, updated_at",

      syncQueue:
        "id, entity, entityId, updatedAt",

    });


    this.version(2)
      .stores({

        inventoryItems:
          "local_key, id, catalog_product_id, updated_at",

        syncQueue:
          "id, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",

      })
      .upgrade(async (transaction) => {

        await transaction
          .table<SyncQueueItem>("syncQueue")
          .toCollection()
          .modify((item) => {

            const legacyAction = item.action as string;

            item.action =
              legacyAction === "UPSERT" ? "UPDATE" : item.action;

            item.createdAt = item.createdAt ?? item.updatedAt ?? Date.now();

            item.retryCount = item.retryCount ?? 0;

            item.status = item.status ?? "pending";

            item.nextAttemptAt = item.nextAttemptAt ?? 0;

          });

      });

    this.version(3)
      .stores({
        inventoryItems: "local_key, id, catalog_product_id, updated_at",
        syncQueue:
          "id, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
        syncMetadata: "key, updatedAt",
      })
      .upgrade(async (transaction) => {
        await transaction
          .table<SyncQueueItem>("syncQueue")
          .toCollection()
          .modify((item) => {
            item.operationId = item.operationId ?? crypto.randomUUID();

            const legacyStatus = item.status as string;
            item.status =
              legacyStatus === "failed"
                ? "retryable_error"
                : legacyStatus === "processing" || legacyStatus === "in_flight"
                  ? "pending"
                  : item.status;
          });
      });

    this.version(4).stores({
      inventoryItems: "local_key, id, catalog_product_id, category_id, updated_at",
      syncQueue:
        "id, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, name, updated_at",
    });

    this.version(5)
      .stores({
        inventoryItems: "local_key, id, local_user_id, catalog_product_id, category_id, updated_at",
        syncQueue:
          "id, ownerUserId, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
        syncMetadata: "key, updatedAt",
        categories: "local_key, id, local_user_id, name, updated_at",
      })
      .upgrade(async (transaction) => {
        let lastUserId: number | undefined;
        try {
          const stored = JSON.parse(localStorage.getItem("inventory-last-user") ?? "null") as { id?: number } | null;
          lastUserId = stored?.id;
        } catch {
          lastUserId = undefined;
        }

        if (!lastUserId) return;

        await transaction
          .table<LocalInventoryItem>("inventoryItems")
          .toCollection()
          .modify((item) => {
            item.local_user_id ??= lastUserId;
          });
        await transaction
          .table<SyncQueueItem>("syncQueue")
          .toCollection()
          .modify((item) => {
            item.ownerUserId ??= lastUserId;
          });
        await transaction
          .table<Category>("categories")
          .toCollection()
          .modify((item) => {
            item.local_user_id ??= lastUserId;
          });
      });

    this.version(6).stores({
      inventoryItems: "local_key, id, local_user_id, catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, local_user_id, name, updated_at",
      labels: "local_key, id, local_user_id, normalized_name, updated_at",
    });

    this.version(7).stores({
      inventoryItems: "local_key, id, local_user_id, catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, local_user_id, name, updated_at",
      labels: "local_key, id, local_user_id, normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
    });

    this.version(8).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
    }).upgrade(async (transaction) => {
      let cached: { id?: number; store_id?: number } | null = null;
      try { cached = JSON.parse(localStorage.getItem("inventory-last-user") ?? "null"); } catch { cached = null; }
      for (const tableName of ["inventoryItems", "categories", "labels"]) {
        await transaction.table(tableName).toCollection().modify((item) => {
          const actor = item.local_user_id ?? cached?.id;
          const store = item.local_store_id ?? (actor === cached?.id ? cached?.store_id : undefined);
          item.local_user_id = actor;
          item.local_store_id = store;
          item.local_key = `${actor ?? "legacy"}:${store ?? "legacy"}:${item.id}`;
        });
      }
      await transaction.table<SyncQueueItem>("syncQueue").toCollection().modify((item) => {
        if (item.ownerUserId === cached?.id) item.storeId ??= cached?.store_id;
      });
    });

    this.version(9).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
    });

    this.version(10).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
    }).upgrade(async (transaction) => {
      await transaction.table<LocalInventoryItem>("inventoryItems").toCollection().modify((item) => {
        migrateLegacyProductPricing(item);
      });
      await transaction.table<SyncQueueItem>("syncQueue").toCollection().modify((item) => {
        migrateLegacyQueuedPricing(item);
      });
    });

    this.version(11).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, resourceKey, attemptState, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
    }).upgrade(async (transaction) => {
      await transaction.table<SyncQueueItem>("syncQueue").toCollection().modify((item) => {
        item.attemptState ??= "uncertain";
        item.resourceKey ??= syncResourceKey(item);
      });
    });

    this.version(12).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, resourceKey, attemptState, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
      recoverySessions: "id, ownerUserId, storeId, status, updatedAt",
      recoveryItems: "id, sessionId, [ownerUserId+storeId], classification, decision, entity, entityId, updatedAt",
    });

    this.version(13).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, resourceKey, attemptState, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
      recoverySessions: "id, ownerUserId, storeId, status, updatedAt",
      recoveryItems: "id, sessionId, [ownerUserId+storeId], classification, decision, entity, entityId, updatedAt",
      mediaTransfers: "id, transferId, [ownerUserId+storeId], productId, localPath, status, nextAttemptAt, updatedAt",
    });

    this.version(14).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, resourceKey, attemptState, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
      recoverySessions: "id, ownerUserId, storeId, status, updatedAt",
      recoveryItems: "id, sessionId, [ownerUserId+storeId], classification, decision, entity, entityId, updatedAt",
      mediaTransfers: "id, transferId, [ownerUserId+storeId], productId, localPath, status, nextAttemptAt, updatedAt",
      invoices: "local_key, id, [local_user_id+local_store_id], status, posted_at",
    });

    this.version(15).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, resourceKey, attemptState, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
      recoverySessions: "id, ownerUserId, storeId, status, updatedAt",
      recoveryItems: "id, sessionId, [ownerUserId+storeId], classification, decision, entity, entityId, updatedAt",
      mediaTransfers: "id, transferId, [ownerUserId+storeId], productId, localPath, status, nextAttemptAt, updatedAt",
      invoices: "local_key, id, [local_user_id+local_store_id], status, posted_at",
      formDrafts: "draftKey, formType, [userId+storeId], recordId, updatedAt",
    });

    this.version(16).stores({
      inventoryItems: "local_key, id, [local_user_id+local_store_id], catalog_product_id, category_id, updated_at",
      syncQueue: "id, ownerUserId, storeId, operationId, resourceKey, attemptState, entity, entityId, status, nextAttemptAt, createdAt, updatedAt",
      syncMetadata: "key, updatedAt",
      categories: "local_key, id, [local_user_id+local_store_id], name, updated_at",
      labels: "local_key, id, [local_user_id+local_store_id], normalized_name, updated_at",
      backupSettings: "userId, mode, nextAttemptAt",
      barcodes: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+value], product_id, value, updated_at",
      inventoryMovements: "local_key, id, [local_user_id+local_store_id], operation_id, product_id, reverses_operation_id, created_at",
      recoverySessions: "id, ownerUserId, storeId, status, updatedAt",
      recoveryItems: "id, sessionId, [ownerUserId+storeId], classification, decision, entity, entityId, updatedAt",
      mediaTransfers: "id, transferId, [ownerUserId+storeId], productId, localPath, status, nextAttemptAt, updatedAt",
      invoices: "local_key, id, [local_user_id+local_store_id], status, posted_at",
      formDrafts: "draftKey, formType, [userId+storeId], recordId, updatedAt",
      productSkus: "local_key, id, [local_user_id+local_store_id], [local_user_id+local_store_id+canonical_value], product_id, status, updated_at",
    });

    const ensureLocalKey = (_primaryKey: unknown, item: { id: number; local_user_id?: number; local_store_id?: number; local_key?: string }) => {
      const actor = item.local_user_id;
      const store = item.local_store_id ?? actor;
      item.local_store_id ??= store;
      item.local_key ??= `${actor ?? "legacy"}:${store ?? "legacy"}:${item.id}`;
    };
    this.inventoryItems.hook("creating", ensureLocalKey);
    this.categories.hook("creating", ensureLocalKey);
    this.labels.hook("creating", ensureLocalKey);
    this.barcodes.hook("creating", ensureLocalKey);
    this.inventoryMovements.hook("creating", ensureLocalKey);
    this.invoices.hook("creating", ensureLocalKey);
    this.productSkus.hook("creating", ensureLocalKey);
  }
}


export const db = new AppDatabase();

const TRANSIENT_IDB_MSG =
  /without an in-progress transaction|database connection is closing|connection was lost|backing store|internal error/i;

export function isTransientIdbConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: unknown; message?: unknown; inner?: unknown };
  const name = typeof err.name === "string" ? err.name : "";
  const message = typeof err.message === "string" ? err.message : "";
  if (
    name === "DatabaseClosedError" ||
    name === "TransactionInactiveError" ||
    name === "InvalidStateError"
  ) {
    return true;
  }
  if ((name === "UnknownError" || name === "AbortError") && (!message || TRANSIENT_IDB_MSG.test(message))) {
    return true;
  }
  if (TRANSIENT_IDB_MSG.test(message)) {
    return true;
  }
  if (err.inner) {
    return isTransientIdbConnectionError(err.inner);
  }
  return false;
}

let reopenInFlight: Promise<void> | null = null;

export function reopenAppDatabase(target: AppDatabase = db): Promise<void> {
  if (reopenInFlight) return reopenInFlight;
  reopenInFlight = (async () => {
    try {
      if (target.isOpen()) {
        target.close();
      }
      await target.open();
    } finally {
      reopenInFlight = null;
    }
  })();
  return reopenInFlight;
}

export async function withIdbRetry<T>(
  operation: () => Promise<T>,
  target: AppDatabase = db,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isTransientIdbConnectionError(error)) {
      throw error;
    }
    await reopenAppDatabase(target);
    return await operation();
  }
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  const ensureOpenOnResume = () => {
    if (document.visibilityState === "hidden") return;
    if (!db.isOpen()) {
      void reopenAppDatabase(db).catch(() => {
        // Next storage call will retry cleanly when WebKit settles.
      });
    }
  };
  document.addEventListener("visibilitychange", ensureOpenOnResume);
  window.addEventListener("pageshow", ensureOpenOnResume);
}
