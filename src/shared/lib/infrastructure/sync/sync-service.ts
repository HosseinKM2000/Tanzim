import { ApiError } from "@/shared/api/api-error";
import { apiFetch } from "@/shared/api/client";
import { isAuthenticated } from "@/shared/api/token-store";

import { networkService } from "../network/network-service";
import type { SyncQueueItem } from "../storage/types";
import { isAccessDeniedOutcomeUnresolved, queueService } from "./queue.service";
import { syncStatusStore } from "./sync-status";
import { accessState } from "@/shared/access/access-state";
import { entitlementService } from "@/shared/access/entitlement-service";
import {
  assertSyncAccountCurrent,
  captureSyncAccountContext,
  isSyncAccountCurrent,
} from "./sync-account-context";
import { mediaOperationBlocked, mediaTransferService } from "../media/media-transfer.service";
import { recordDiagnostic } from "@/shared/lib/diagnostics/diagnostic-buffer";
import { logAppOperation } from "@/shared/lib/diagnostics/remote-logger";
import { summarizeOutbox } from "./outbox-diagnostics";
import { isDue, preferenceKey, readPreference, savePreference } from "./sync-preference";
import { fetchRecordedOperationResult } from "./sync-operation-resolution";

export type SyncHandlerResult = {
  itemId: string;
  status: "applied" | "conflict" | "fatal_error";
  error?: string | null;
};

export type SyncHandler = (
  items: SyncQueueItem[],
) => Promise<SyncHandlerResult[]>;

export type InboundSyncHandler = () => Promise<void>;

const handlers = new Map<string, SyncHandler>();
const inboundHandlers = new Map<string, InboundSyncHandler>();
const BATCH_SIZE = 100;
const ENTITY_ORDER = ["label", "category", "product", "product_sku", "barcode", "inventory_movement", "invoice"];

let running: Promise<void> | null = null;
let onSettled: (() => void) | null = null;
let lastReportedStuckFingerprint: string | null = null;
let lastUploadedSnapshotFingerprint: string | null = null;

async function uploadOutboxDiagnosticSnapshot(
  queued: SyncQueueItem[],
  outbox: ReturnType<typeof summarizeOutbox>,
  actionablePending: number,
  fingerprint: string,
) {
  if (queued.length === 0 || !isAuthenticated() || networkService.isOffline()) return;
  const sessionKey = `tanzim:outbox-snap:${fingerprint}`;
  try {
    if (typeof sessionStorage !== "undefined" && sessionStorage.getItem(sessionKey) === "1") {
      return;
    }
  } catch {
    // ignore storage access errors
  }
  if (lastUploadedSnapshotFingerprint === fingerprint) return;
  lastUploadedSnapshotFingerprint = fingerprint;

  try {
    await apiFetch("/sync/diagnostics/outbox-snapshot", {
      method: "POST",
      json: {
        total: outbox.total,
        actionable_pending: actionablePending,
        head_blocked: outbox.headBlocked,
        by_status: outbox.byStatus,
        by_entity: outbox.byEntity,
        top_errors: outbox.topErrors,
        app_version: import.meta.env.VITE_APP_VERSION ?? null,
        build_id: import.meta.env.VITE_BUILD_ID ?? null,
        platform: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 220) : null,
        items: queued.slice(0, 1000).map((item) => ({
          id: item.id,
          operationId: item.operationId,
          resourceKey: item.resourceKey ?? null,
          entity: item.entity,
          entityId: item.entityId,
          action: item.action,
          status: item.status,
          attemptState: item.attemptState ?? null,
          retryCount: item.retryCount,
          nextAttemptAt: item.nextAttemptAt,
          lastError: item.lastError ?? null,
          executionMode: item.executionMode ?? null,
          policyVersion: item.policyVersion ?? null,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          payload: item.payload ?? null,
        })),
      },
    });
    try {
      if (typeof sessionStorage !== "undefined") sessionStorage.setItem(sessionKey, "1");
    } catch {
      // ignore
    }
  } catch {
    // Diagnostic-only upload: never affect sync state or mutate pending items.
    lastUploadedSnapshotFingerprint = null;
  }
}

export function registerSyncHandler(entity: string, handler: SyncHandler) {
  handlers.set(entity, handler);
}

export function registerInboundSyncHandler(
  entity: string,
  handler: InboundSyncHandler,
) {
  inboundHandlers.set(entity, handler);
}

export function onSyncSettled(listener: () => void) {
  onSettled = listener;
}

function isFatalRequest(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 423 &&
    error.status !== 408 &&
    error.status !== 409 &&
    error.status !== 429
  );
}

async function processGroup(entity: string, items: SyncQueueItem[]) {
  const handler = handlers.get(entity);
  if (!handler) return { changed: false, error: null as string | null };
  const account = captureSyncAccountContext();

  const active: SyncQueueItem[] = [];
  const possiblePriorAttempts = new Set<string>();
  for (const item of items) {
    if (item.attemptState !== "never") possiblePriorAttempts.add(item.id);
    assertSyncAccountCurrent(account);
    const claimed = await queueService.markInFlight(item);
    assertSyncAccountCurrent(account);
    if (claimed) active.push(claimed);
  }
  if (active.length === 0) return { changed: false, error: null };

  try {
    const results = await handler(active);
    assertSyncAccountCurrent(account);
    const byId = new Map(results.map((result) => [result.itemId, result]));
    let lastError: string | null = null;

    for (const item of active) {
      assertSyncAccountCurrent(account);
      const result = byId.get(item.id);

      if (!result) {
        const error = new Error("Sync server omitted an operation result");
        await queueService.markFailed(item, error);
        lastError = error.message;
        recordDiagnostic({ kind: "sync_failure", summary: "SYNC_RESULT_MISSING", operationId: item.operationId });
      } else if (result.status === "applied") {
        await queueService.removeIfUnchanged(item);
      } else if (result.status === "conflict") {
        const error = result.error ?? "Sync conflict";
        await queueService.markConflict(item, error);
        lastError = error;
        recordDiagnostic({ kind: "sync_failure", summary: /^[A-Z][A-Z0-9_.:-]+$/.test(error) ? error : "SYNC_CONFLICT", operationId: item.operationId });
      } else {
        const error = new Error(result.error ?? "Server rejected the operation");
        await queueService.markFailed(item, error, true);
        lastError = error.message;
        recordDiagnostic({ kind: "sync_failure", summary: /^[A-Z][A-Z0-9_.:-]+$/.test(error.message) ? error.message : "SYNC_REJECTED", operationId: item.operationId });
      }
    }

    return { changed: true, error: lastError };
  } catch (error) {
    if (!isSyncAccountCurrent(account)) {
      return { changed: false, error: "SYNC_ACCOUNT_CHANGED" };
    }
    for (const item of active) {
      if (error instanceof ApiError && error.status === 401) {
        await queueService.releaseAfterAuthFailure(item, error);
      } else if (
        error instanceof ApiError &&
        error.status === 403 &&
        possiblePriorAttempts.has(item.id)
      ) {
        await queueService.markAccessDeniedUnresolved(item, error);
      } else {
        await queueService.markFailed(item, error, isFatalRequest(error));
      }
      recordDiagnostic({
        kind: "sync_failure",
        summary: error instanceof ApiError && /^[A-Z][A-Z0-9_.:-]+$/.test(error.message) ? error.message : "SYNC_REQUEST_FAILED",
        requestId: error instanceof ApiError ? error.requestId : undefined,
        operationId: item.operationId,
        httpStatus: error instanceof ApiError ? error.status : undefined,
      });
    }

    return {
      changed: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runSync(manual = false) {
  if (syncService.isPaused()) {
    syncStatusStore.set({ state: "idle", pending: await queueService.count(), error: "SYNC_PAUSED_FOR_RESTORE" });
    return;
  }
  if (networkService.isOffline() || !isAuthenticated()) {
    syncStatusStore.set({ state: "idle", pending: await queueService.count() });
    return;
  }

  const account = captureSyncAccountContext();
  const key = preferenceKey();
  if (!manual && !isDue(readPreference(key))) {
    await syncService.refreshPending();
    return;
  }
  if (!accessState.canAccess()) {
    syncStatusStore.set({
      state: "failed",
      pending: await queueService.count(),
      error: "ACCOUNT_DISABLED",
    });
    return;
  }

  try {
    await entitlementService.ensureVerified();
  } catch (error) {
    syncStatusStore.set({
      state: "failed",
      pending: await queueService.count(),
      error: error instanceof Error ? error.message : String(error),
    });
    return;
  }

  // Free/local plans keep the durable outbox as upgrade-safe local history,
  // but never send operational data to the server.
  if (!accessState.canUse("sync")) {
    syncStatusStore.set({ state: "idle", pending: await queueService.count(), error: null });
    return;
  }

  const pendingAtStart = await queueService.count();
  assertSyncAccountCurrent(account);
  const preference = readPreference(key);
  if (syncService.isPaused() || key !== preferenceKey() || (!manual && !isDue(preference))) return;
  if (key && typeof preference.mode === "number") savePreference(key, preference.mode);
  // A mode change stops the next batch without abandoning in-flight acknowledgements.
  const canContinue = () => {
    assertSyncAccountCurrent(account);
    return !syncService.isPaused() && key === preferenceKey() &&
      (manual || readPreference(key).mode === preference.mode);
  };
  syncStatusStore.set({ state: "syncing", pending: pendingAtStart, error: null });

  let changed = false;
  let lastError: string | null = null;
  let claimedThisRun = 0;
  let mediaSkippedThisRun = 0;
  let groupsProcessed = 0;

  const attemptedThisRun = new Set<string>();
  // Durable work predates the freshly verified entitlement snapshot. Submit it
  // under its original identity so the server can either resolve a committed
  // replay or persist a terminal current-policy rejection. Holding it locally
  // until a later renewal would silently replay stale intent under a new
  // commercial state.
  while (networkService.isOnline() && canContinue()) {
    // Binary transfer has its own retry lifecycle. Its failure never prevents
    // unrelated operational records from draining.
    await mediaTransferService.processDue().catch(() => undefined);
    await mediaTransferService.recoverBlockedOperations?.().catch(() => undefined);
    if (!canContinue()) break;
    const items = (await queueService.getDue(Date.now(), manual)).filter(
      (item) => !attemptedThisRun.has(item.operationId),
    );
    if (items.length === 0) break;
    items.forEach((item) => attemptedThisRun.add(item.operationId));

    const groups = new Map<string, SyncQueueItem[]>();
    for (const item of items) {
      if (mediaOperationBlocked(item)) {
        mediaSkippedThisRun += 1;
        continue;
      }
      groups.set(item.entity, [...(groups.get(item.entity) ?? []), item]);
    }

    const orderedGroups = [...groups.entries()].sort(
      ([a], [b]) => (ENTITY_ORDER.indexOf(a) < 0 ? 99 : ENTITY_ORDER.indexOf(a)) -
        (ENTITY_ORDER.indexOf(b) < 0 ? 99 : ENTITY_ORDER.indexOf(b)),
    );
    for (const [entity, group] of orderedGroups) {
      for (let offset = 0; offset < group.length; offset += BATCH_SIZE) {
        if (!canContinue()) break;
        const batch = group.slice(offset, offset + BATCH_SIZE);
        claimedThisRun += batch.length;
        groupsProcessed += 1;
        const result = await processGroup(entity, batch);
        changed ||= result.changed;
        lastError = result.error ?? lastError;
        if (networkService.isOffline()) break;
      }
      if (networkService.isOffline()) break;
    }
  }

  if (networkService.isOnline() && canContinue()) {
    for (const handler of inboundHandlers.values()) {
      try {
        await handler();
        changed = true;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        if (networkService.isOffline()) break;
      }
    }
  }

  assertSyncAccountCurrent(account);
  const queued = await queueService.getAll();
  if (!canContinue()) {
    syncStatusStore.set({ state: "idle", pending: queued.length });
    return;
  }
  const outbox = summarizeOutbox(queued);
  const terminal = queued.find(
    (item) => item.status === "fatal_error" || item.status === "dead_letter",
  );
  const conflict = queued.find((item) => item.status === "conflict");

  syncStatusStore.set({
    state: conflict ? "conflict" : lastError || terminal ? "failed" : "synced",
    pending: queued.length,
    error: conflict?.lastError ?? lastError ?? terminal?.lastError ?? null,
    lastSyncedAt: lastError ? syncStatusStore.get().lastSyncedAt : Date.now(),
  });

  if (changed || pendingAtStart > 0 || outbox.total > 0) {
    const user = accessState.user?.();
    const drained = Math.max(0, pendingAtStart - outbox.total);
    const stuck =
      outbox.total > 0 &&
      outbox.dueSendable === 0 &&
      (outbox.headBlocked > 0 ||
        outbox.waitingBackoff > 0 ||
        mediaSkippedThisRun > 0 ||
        (outbox.byStatus.conflict ?? 0) > 0 ||
        (outbox.byStatus.fatal_error ?? 0) > 0 ||
        (outbox.byStatus.dead_letter ?? 0) > 0);
    const title = outbox.total === 0
      ? "همگام‌سازی موفق اطلاعات با سرور ابری"
      : stuck
        ? "همگام‌سازی جزئی؛ صف محلی هنوز خالی نشده"
        : "همگام‌سازی اجرا شد؛ بخشی از صف باقی مانده";
    const byStatusSummary = Object.entries(outbox.byStatus)
      .map(([status, count]) => `${status}:${count}`)
      .join(",");
    const byEntitySummary = Object.entries(outbox.byEntity)
      .map(([entity, count]) => `${entity}:${count}`)
      .join(",");
    const topError = outbox.topErrors[0]?.error ?? lastError ?? null;
    const actionablePending = outbox.dueSendable + outbox.waitingBackoff;
    const recoveryItems = Math.max(0, outbox.total - actionablePending);
    const stuckFingerprint = `${outbox.total}|${outbox.headBlocked}|${byStatusSummary}|${byEntitySummary}|${topError ?? ""}`;
    const shouldEmitOutboxLog =
      outbox.total === 0 ||
      changed ||
      drained > 0 ||
      claimedThisRun > 0 ||
      actionablePending > 0 ||
      stuckFingerprint !== lastReportedStuckFingerprint;

    if (outbox.total === 0) {
      lastReportedStuckFingerprint = null;
      lastUploadedSnapshotFingerprint = null;
    } else {
      if (shouldEmitOutboxLog) {
        lastReportedStuckFingerprint = stuckFingerprint;
      }
      // Fire-and-forget read-only snapshot of all remaining outbox items so root cause
      // can be inspected server-side while every item remains untouched in IndexedDB.
      void uploadOutboxDiagnosticSnapshot(queued, outbox, actionablePending, stuckFingerprint);
    }

    if (shouldEmitOutboxLog) {
      // Flat scalars first so Telegram batch formatting surfaces the useful fields.
      const details = {
        pending: outbox.total,
        actionablePending,
        recoveryItems,
        pendingAtStart,
        drained,
        dueNow: outbox.dueNow,
        dueSendable: outbox.dueSendable,
        headBlocked: outbox.headBlocked,
        waitingBackoff: outbox.waitingBackoff,
        mediaBlocked: outbox.mediaBlocked,
        mediaSkippedThisRun,
        claimedThisRun,
        groupsProcessed,
        attemptedOps: attemptedThisRun.size,
        byStatusSummary,
        byEntitySummary,
        topError,
        byStatus: outbox.byStatus,
        byEntity: outbox.byEntity,
        topErrors: outbox.topErrors,
        sampleItems: outbox.sampleItems,
        lastError,
        platform: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 180) : null,
      };
      logAppOperation(
        outbox.total === 0 ? "sync_completed" : "sync_outbox_remaining",
        title,
        details,
        "sync",
        user?.store_id ?? user?.id,
        user?.phone,
        outbox.total > 0 ? "warn" : "info",
      );
    }
    if (changed) onSettled?.();
  }
}

function startSync(run: () => Promise<void>) {
  if (running) return running;
  running = run()
    .catch((error) => {
      syncStatusStore.set({
        state: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      running = null;
    });
  return running;
}

export const syncService = {
  pause(reason = "manual", accountId?: number) {
    const userId = accountId ?? accessState.user?.()?.id;
    if (!userId) return;
    localStorage.setItem(`tanzim:${userId}:sync-paused`, reason);
  },

  resume(accountId?: number) {
    const userId = accountId ?? accessState.user?.()?.id;
    if (!userId) return;
    localStorage.removeItem(`tanzim:${userId}:sync-paused`);
    syncStatusStore.set({ error: null });
  },

  isPaused(accountId?: number) {
    const userId = accountId ?? accessState.user?.()?.id;
    if (!userId) return false;
    return localStorage.getItem(`tanzim:${userId}:sync-paused`) != null;
  },

  async sync(manual = false) {
    const requestedBy = accessState.user()?.id ? captureSyncAccountContext() : null;
    if (manual && !requestedBy) return;
    const execute = async () => {
      if (requestedBy && !isSyncAccountCurrent(requestedBy)) return;
      await runSync(manual);
    };
    const coordinatedRun = async () => {
      if (!navigator.locks) return execute();
      if (manual) return navigator.locks.request("tanzim-outbox-sync", execute);
      await navigator.locks.request(
        "tanzim-outbox-sync",
        { ifAvailable: true },
        async (lock) => { if (lock) await execute(); },
      );
    };
    if (manual && running) await running;
    return startSync(coordinatedRun);
  },

  /** Runs only when the caller already owns the global outbox Web Lock. */
  async syncWithinOutboxLock() {
    return startSync(runSync);
  },

  schedule() {
    window.setTimeout(() => { void this.sync(); }, 150);
  },

  async retry() {
    // Only bypass retryable backoff. Never resurrect terminal/rejected work.
    return this.sync(true);
  },

  async resolveAccessDeniedOutcome(item: SyncQueueItem) {
    if (!isAccessDeniedOutcomeUnresolved(item)) {
      throw new Error("SYNC_OPERATION_RESOLUTION_NOT_ALLOWED");
    }
    const account = captureSyncAccountContext();
    try {
      const result = await fetchRecordedOperationResult(item.operationId);
      assertSyncAccountCurrent(account);
      if (result.status === "applied") {
        await queueService.removeIfUnchanged(item);
      } else if (result.status === "conflict") {
        await queueService.markConflict(item, result.error ?? "SYNC_CONFLICT");
      } else {
        await queueService.markFailed(item, new Error(result.error ?? "SYNC_REJECTED"), true);
      }
      await this.sync();
      return result.status;
    } catch (error) {
      assertSyncAccountCurrent(account);
      if (error instanceof ApiError && error.status === 404) {
        await queueService.markFailed(item, new Error("SYNC_OPERATION_NOT_RECORDED"), true);
        return "not_recorded" as const;
      }
      throw error;
    }
  },

  async refreshPending() {
    syncStatusStore.set({ pending: await queueService.count() });
  },
};
