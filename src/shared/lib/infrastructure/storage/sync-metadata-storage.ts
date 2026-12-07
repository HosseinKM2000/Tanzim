import { db } from "./db";
import { accessState } from "@/shared/access/access-state";

function scopedKey(key: string) {
  const user = accessState.user();
  return user ? `${user.id}:${user.store_id ?? "legacy"}:${key}` : `anonymous:${key}`;
}

async function runIdb<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    if (!db.isOpen()) await db.open();
    return await fn();
  } catch (err) {
    // Retry once on transient Safari/WebView transaction error ("without an in-progress transaction")
    if (err instanceof Error && /transaction|closing|closed/i.test(err.message)) {
      try {
        if (!db.isOpen()) await db.open();
        return await fn();
      } catch {
        return fallback;
      }
    }
    throw err;
  }
}

export const syncMetadataStorage = {
  async getNumber(key: string, fallback = 0) {
    const item = await runIdb(() => db.syncMetadata.get(scopedKey(key)), undefined);
    return typeof item?.value === "number" ? item.value : fallback;
  },

  async getString(key: string, fallback: string | null = null) {
    const item = await runIdb(() => db.syncMetadata.get(scopedKey(key)), undefined);
    return typeof item?.value === "string" ? item.value : fallback;
  },

  async set(key: string, value: number | string | null) {
    const storageKey = scopedKey(key);
    await runIdb(() => db.syncMetadata.put({ key: storageKey, value, updatedAt: Date.now() }), undefined);
  },
};
