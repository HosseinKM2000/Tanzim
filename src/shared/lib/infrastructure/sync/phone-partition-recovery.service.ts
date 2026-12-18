import type { User } from "@/features/auth/types";
import type { LocalInventoryItem } from "@/features/app/inventory/storage/types";
import type { ProductBarcode } from "@/features/barcode/types";
import type { Category, Label } from "@/features/setting/types";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { createLocalEntityId } from "@/shared/lib/infrastructure/storage/local-entity-id";
import { storage } from "@/shared/lib/infrastructure/storage/local-storage";
import { syncResourceKey, type SyncQueueItem } from "@/shared/lib/infrastructure/storage/types";

const PHONE_PARTITIONS_KEY = "tanzim-phone-partitions-v1";
const MAX_HISTORY_PER_PHONE = 5;

export type StoredPhonePartition = {
  userId: number;
  storeId: number;
  isStoreOwner: boolean;
  updatedAt: number;
};

type PhonePartitionMap = Record<string, StoredPhonePartition[]>;

export type PhonePartitionRecoveryResult = {
  recovered: boolean;
  source?: { userId: number; storeId: number };
  counts: {
    labels: number;
    categories: number;
    products: number;
    barcodes: number;
  };
};

const PERSIAN_ARABIC_DIGITS: Record<string, string> = {
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
};

export function normalizeRecoveryPhone(phone?: string | null): string | null {
  if (!phone || typeof phone !== "string") return null;
  const ascii = phone
    .trim()
    .replace(/[۰-۹٠-٩]/g, (ch) => PERSIAN_ARABIC_DIGITS[ch] ?? ch)
    .replace(/[\s\-()]/g, "");
  if (!ascii) return null;
  let normalized = ascii;
  if (normalized.startsWith("+98")) normalized = `0${normalized.slice(3)}`;
  else if (normalized.startsWith("0098")) normalized = `0${normalized.slice(4)}`;
  else if (normalized.startsWith("98") && normalized.length === 12) normalized = `0${normalized.slice(2)}`;
  else if (normalized.startsWith("9") && normalized.length === 10) normalized = `0${normalized}`;
  return /^09\d{9}$/.test(normalized) ? normalized : null;
}

function readPartitionMap(): PhonePartitionMap {
  const raw = storage.get<PhonePartitionMap>(PHONE_PARTITIONS_KEY);
  return raw && typeof raw === "object" ? raw : {};
}

function writePartitionMap(map: PhonePartitionMap) {
  storage.set(PHONE_PARTITIONS_KEY, map);
}

/**
 * Records non-secret phone -> (userId, storeId) history on this device so that
 * if the server database is reset and the same store owner re-authenticates
 * with a new userId/storeId, their local IndexedDB cache can be safely recovered.
 */
export function recordPhonePartition(user: Pick<User, "id" | "store_id" | "phone" | "is_store_owner"> | null | undefined) {
  if (!user) return;
  const phone = normalizeRecoveryPhone(user.phone);
  if (!phone) return;
  const storeId = user.store_id ?? user.id;
  if (!Number.isSafeInteger(user.id) || !Number.isSafeInteger(storeId)) return;

  const map = readPartitionMap();
  const existing = Array.isArray(map[phone]) ? map[phone] : [];
  const filtered = existing.filter(
    (entry) => !(entry.userId === user.id && entry.storeId === storeId),
  );
  const nextEntry: StoredPhonePartition = {
    userId: user.id,
    storeId,
    isStoreOwner: user.is_store_owner !== false,
    updatedAt: Date.now(),
  };
  map[phone] = [nextEntry, ...filtered].slice(0, MAX_HISTORY_PER_PHONE);
  writePartitionMap(map);
}

function recoveryMarkerKey(oldUserId: number, oldStoreId: number, newUserId: number, newStoreId: number) {
  return `phone-partition-recovered:${oldUserId}:${oldStoreId}->${newUserId}:${newStoreId}`;
}

function buildCreateQueueItem(
  ownerUserId: number,
  storeId: number,
  entity: string,
  entityId: number,
  payload: unknown,
  createdAt: number,
): SyncQueueItem {
  const base: SyncQueueItem = {
    id: `${ownerUserId}:${entity}-${entityId}`,
    ownerUserId,
    storeId,
    operationId: crypto.randomUUID(),
    attemptState: "never",
    entity,
    entityId,
    action: "CREATE",
    payload,
    createdAt,
    updatedAt: createdAt,
    retryCount: 0,
    status: "pending",
    nextAttemptAt: createdAt,
  };
  base.resourceKey = syncResourceKey(base);
  return base;
}

/**
 * Safely migrates local IndexedDB business data (labels, custom categories,
 * products, and barcodes) from an older partition belonging to the EXACT same
 * authenticated store owner's phone number into the newly assigned
 * (userId, storeId) partition and enqueues them as CREATE operations in outbox.
 *
 * Invariants:
 * - Only runs for active store owners (never personnel/staff).
 * - Never crosses different phone numbers.
 * - Never restores tokens, roles, memberships, or subscriptions.
 * - Never overwrites a non-empty target partition.
 * - Idempotent via syncMetadata marker.
 */
export async function recoverPhonePartitionIfNeeded(
  user: User,
  previousUser?: User | null,
): Promise<PhonePartitionRecoveryResult> {
  const empty: PhonePartitionRecoveryResult = {
    recovered: false,
    counts: { labels: 0, categories: 0, products: 0, barcodes: 0 },
  };

  if (user.is_active === false || user.is_store_owner !== true) {
    return empty;
  }

  const normalizedPhone = normalizeRecoveryPhone(user.phone);
  if (!normalizedPhone) return empty;

  const newUserId = user.id;
  const newStoreId = user.store_id ?? user.id;

  // Gather candidate prior partitions for this exact phone number (newest first)
  const candidates: Array<{ userId: number; storeId: number }> = [];
  const seen = new Set<string>();
  const addCandidate = (userId: number, storeId: number, isStoreOwner: boolean) => {
    if (!isStoreOwner) return;
    if (userId === newUserId && storeId === newStoreId) return;
    const key = `${userId}:${storeId}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ userId, storeId });
  };

  if (previousUser && normalizeRecoveryPhone(previousUser.phone) === normalizedPhone) {
    addCandidate(
      previousUser.id,
      previousUser.store_id ?? previousUser.id,
      previousUser.is_store_owner !== false,
    );
  }

  const history = readPartitionMap()[normalizedPhone] ?? [];
  for (const entry of history) {
    addCandidate(entry.userId, entry.storeId, entry.isStoreOwner);
  }

  if (candidates.length === 0) return empty;

  // Target partition must be empty so we never overwrite or duplicate data
  const [targetProducts, targetLabels, targetCategories, targetQueue] = await Promise.all([
    db.inventoryItems.where("[local_user_id+local_store_id]").equals([newUserId, newStoreId]).count(),
    db.labels.where("[local_user_id+local_store_id]").equals([newUserId, newStoreId]).count(),
    db.categories.where("[local_user_id+local_store_id]").equals([newUserId, newStoreId]).toArray(),
    db.syncQueue.where("ownerUserId").equals(newUserId).filter((q) => q.storeId == null || q.storeId === newStoreId).count(),
  ]);
  const targetCustomCategories = targetCategories.filter((c) => c.origin !== "system" && c.is_active !== false);
  if (targetProducts > 0 || targetLabels > 0 || targetCustomCategories.length > 0 || targetQueue > 0) {
    return empty;
  }

  // Pick the most recent candidate partition that has recoverable data and has not been migrated yet
  let chosen: {
    userId: number;
    storeId: number;
    labels: Label[];
    categories: Category[];
    products: LocalInventoryItem[];
    barcodes: ProductBarcode[];
  } | null = null;

  for (const candidate of candidates) {
    const marker = await db.syncMetadata.get(
      recoveryMarkerKey(candidate.userId, candidate.storeId, newUserId, newStoreId),
    );
    if (marker?.value === "1") continue;

    const [oldLabels, oldCategories, oldProducts, oldBarcodes] = await Promise.all([
      db.labels.where("[local_user_id+local_store_id]").equals([candidate.userId, candidate.storeId]).toArray(),
      db.categories.where("[local_user_id+local_store_id]").equals([candidate.userId, candidate.storeId]).toArray(),
      db.inventoryItems.where("[local_user_id+local_store_id]").equals([candidate.userId, candidate.storeId]).toArray(),
      db.barcodes.where("[local_user_id+local_store_id]").equals([candidate.userId, candidate.storeId]).toArray(),
    ]);
    const customCategories = oldCategories.filter((c) => c.origin !== "system" && c.is_active !== false);

    if (oldProducts.length > 0 || customCategories.length > 0 || oldLabels.length > 0) {
      chosen = {
        userId: candidate.userId,
        storeId: candidate.storeId,
        labels: oldLabels,
        categories: customCategories,
        products: oldProducts,
        barcodes: oldBarcodes.filter((b) => b.is_active !== false),
      };
      break;
    }
  }

  if (!chosen) return empty;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const labelIdMap = new Map<number, number>();
  const categoryIdMap = new Map<number, number>();
  const productIdMap = new Map<number, number>();

  const newLabels: Label[] = [];
  const newCategories: Category[] = [];
  const newProducts: LocalInventoryItem[] = [];
  const newBarcodes: ProductBarcode[] = [];
  const queueItems: SyncQueueItem[] = [];
  let seq = 0;

  for (const oldLabel of chosen.labels) {
    const newId = createLocalEntityId();
    labelIdMap.set(oldLabel.id, newId);
    const migrated: Label = {
      ...oldLabel,
      id: newId,
      local_user_id: newUserId,
      local_store_id: newStoreId,
      local_key: `${newUserId}:${newStoreId}:${newId}`,
      updated_at: nowIso,
    };
    newLabels.push(migrated);
    queueItems.push(buildCreateQueueItem(newUserId, newStoreId, "label", newId, migrated, nowMs + seq++));
  }

  for (const oldCat of chosen.categories) {
    const newId = createLocalEntityId();
    categoryIdMap.set(oldCat.id, newId);
    const migrated: Category = {
      ...oldCat,
      id: newId,
      version: 1,
      is_active: true,
      local_user_id: newUserId,
      local_store_id: newStoreId,
      local_key: `${newUserId}:${newStoreId}:${newId}`,
      updated_at: nowIso,
    };
    newCategories.push(migrated);
    queueItems.push(buildCreateQueueItem(newUserId, newStoreId, "category", newId, migrated, nowMs + seq++));
  }

  for (const oldProduct of chosen.products) {
    const newId = createLocalEntityId();
    productIdMap.set(oldProduct.id, newId);
    const remappedCategoryId =
      oldProduct.category_id != null && categoryIdMap.has(oldProduct.category_id)
        ? categoryIdMap.get(oldProduct.category_id)!
        : null;
    const remappedLabelIds = Array.isArray(oldProduct.label_ids)
      ? oldProduct.label_ids
          .map((id) => labelIdMap.get(id))
          .filter((id): id is number => id != null)
      : [];

    const migrated: LocalInventoryItem = {
      ...oldProduct,
      id: newId,
      category_id: remappedCategoryId,
      label_ids: remappedLabelIds,
      version: undefined,
      server_image_url: null,
      local_user_id: newUserId,
      local_store_id: newStoreId,
      local_key: `${newUserId}:${newStoreId}:${newId}`,
      updated_at: nowIso,
    };
    newProducts.push(migrated);
    queueItems.push(buildCreateQueueItem(newUserId, newStoreId, "product", newId, migrated, nowMs + seq++));
  }

  for (const oldBarcode of chosen.barcodes) {
    const remappedProductId = productIdMap.get(oldBarcode.product_id);
    if (remappedProductId == null) continue;
    const newId = createLocalEntityId();
    const migrated: ProductBarcode = {
      ...oldBarcode,
      id: newId,
      product_id: remappedProductId,
      local_user_id: newUserId,
      local_store_id: newStoreId,
      local_key: `${newUserId}:${newStoreId}:${newId}`,
      updated_at: nowIso,
    };
    newBarcodes.push(migrated);
    queueItems.push(buildCreateQueueItem(newUserId, newStoreId, "barcode", newId, migrated, nowMs + seq++));
  }

  await db.transaction(
    "rw",
    [db.labels, db.categories, db.inventoryItems, db.barcodes, db.syncQueue, db.syncMetadata],
    async () => {
      if (newLabels.length > 0) await db.labels.bulkPut(newLabels);
      if (newCategories.length > 0) await db.categories.bulkPut(newCategories);
      if (newProducts.length > 0) await db.inventoryItems.bulkPut(newProducts);
      if (newBarcodes.length > 0) await db.barcodes.bulkPut(newBarcodes);
      if (queueItems.length > 0) await db.syncQueue.bulkPut(queueItems);
      await db.syncMetadata.put({
        key: recoveryMarkerKey(chosen!.userId, chosen!.storeId, newUserId, newStoreId),
        value: "1",
        updatedAt: nowMs,
      });
    },
  );

  return {
    recovered: true,
    source: { userId: chosen.userId, storeId: chosen.storeId },
    counts: {
      labels: newLabels.length,
      categories: newCategories.length,
      products: newProducts.length,
      barcodes: newBarcodes.length,
    },
  };
}
