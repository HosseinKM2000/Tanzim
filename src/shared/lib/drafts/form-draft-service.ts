import { accessState } from "@/shared/access/access-state";
import { db, type FormDraftRecord } from "@/shared/lib/infrastructure/storage/db";
import { notifyToast } from "@/shared/lib/notifications/toast";

const SENSITIVE_KEYS = new Set([
  "password",
  "current_password",
  "new_password",
  "confirm_password",
  "otp",
  "code",
  "token",
  "access_token",
  "refresh_token",
]);

const CHANNEL_NAME = "tanzim-form-drafts-v1";
const LOCAL_IMAGE_PREFIX = "local://";

function collectLocalImagePaths(value: unknown, paths: Set<string>): void {
  if (typeof value === "string") {
    if (value.startsWith(LOCAL_IMAGE_PREFIX)) paths.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLocalImagePaths(item, paths);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectLocalImagePaths(item, paths);
    }
  }
}

export type DraftScope = {
  userId: number;
  storeId: number;
  formType: string;
  recordId: string;
};

export function makeDraftKey(scope: DraftScope): string {
  return `${scope.userId}:${scope.storeId}:${scope.formType}:${scope.recordId}`;
}

export function currentDraftScope(formType: string, recordId = "new"): DraftScope | null {
  const user = accessState.user();
  if (!user) return null;
  return {
    userId: user.id,
    storeId: user.store_id ?? user.id,
    formType,
    recordId,
  };
}

/**
 * Strips authentication/security fields before persisting any draft locally.
 */
export function sanitizeDraftPayload<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDraftPayload(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) continue;
      out[k] = sanitizeDraftPayload(v);
    }
    return out as T;
  }
  return value;
}

type DraftBroadcastEvent = {
  type: "saved" | "cleared";
  draftKey: string;
  updatedAt: number;
};

function broadcastDraftEvent(event: DraftBroadcastEvent): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.postMessage(event);
    channel.close();
  } catch {
    // Ignore broadcast channel errors in restricted contexts.
  }
}

export const formDraftService = {
  async load<T>(scope: DraftScope): Promise<FormDraftRecord<T> | undefined> {
    try {
      const key = makeDraftKey(scope);
      return (await db.formDrafts.get(key)) as FormDraftRecord<T> | undefined;
    } catch {
      return undefined;
    }
  },

  async save<T>(
    scope: DraftScope,
    schemaVersion: number,
    payload: T,
    minUpdatedAt?: number,
  ): Promise<number | null> {
    const key = makeDraftKey(scope);
    const now = Date.now();
    try {
      const existing = await db.formDrafts.get(key);
      if (existing && minUpdatedAt && existing.updatedAt > minUpdatedAt) {
        return existing.updatedAt;
      }

      const record: FormDraftRecord<T> = {
        draftKey: key,
        userId: scope.userId,
        storeId: scope.storeId,
        formType: scope.formType,
        recordId: scope.recordId,
        schemaVersion,
        payload: sanitizeDraftPayload(payload),
        updatedAt: now,
      };
      await db.formDrafts.put(record);
      broadcastDraftEvent({ type: "saved", draftKey: key, updatedAt: now });
      return now;
    } catch {
      notifyToast.warning("فضای ذخیره محلی برای پیش‌نویس محدود است؛ لطفاً از اطلاعات خود نسخه پشتیبان بگیرید.");
      return null;
    }
  },

  async clear(scope: DraftScope): Promise<void> {
    const key = makeDraftKey(scope);
    try {
      await db.formDrafts.delete(key);
      broadcastDraftEvent({ type: "cleared", draftKey: key, updatedAt: Date.now() });
    } catch {
      // Non-fatal cleanup error.
    }
  },

  /**
   * Collects every local:// image path referenced by any persisted draft so
   * orphan cleanup does not delete files that unsaved forms still depend on.
   * Returns null when drafts cannot be read; callers must then skip deletion.
   */
  async listLocalImagePaths(): Promise<Set<string> | null> {
    try {
      const drafts = await db.formDrafts.toArray();
      const paths = new Set<string>();
      for (const draft of drafts) {
        collectLocalImagePaths(draft.payload, paths);
      }
      return paths;
    } catch {
      return null;
    }
  },

  subscribeCrossTab(draftKey: string, onRemoteChange: (event: DraftBroadcastEvent) => void): () => void {
    if (typeof BroadcastChannel === "undefined") return () => {};
    try {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (msg: MessageEvent<DraftBroadcastEvent>) => {
        if (msg.data?.draftKey === draftKey) {
          onRemoteChange(msg.data);
        }
      };
      return () => channel.close();
    } catch {
      return () => {};
    }
  },
};
