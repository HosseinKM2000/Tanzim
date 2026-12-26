import { mediaOperationBlocked } from "../media/media-transfer.service";
import { syncResourceKey, type SyncQueueItem } from "../storage/types";
import { MAX_RETRIES } from "./queue.service";

const TOP_ERROR_LIMIT = 8;
const SAMPLE_ITEM_LIMIT = 12;

export type OutboxStatusCounts = Record<string, number>;
export type OutboxEntityCounts = Record<string, number>;

export type OutboxDiagnostics = {
  total: number;
  dueNow: number;
  /** Due items that sync will actually attempt (head of resource queue, not media-gated). */
  dueSendable: number;
  /** Due items trapped behind an earlier non-due item (e.g. conflict/fatal_error) for the same resource key. */
  headBlocked: number;
  waitingBackoff: number;
  mediaBlocked: number;
  byStatus: OutboxStatusCounts;
  byEntity: OutboxEntityCounts;
  topErrors: Array<{ error: string; count: number }>;
  sampleItems: Array<{
    entity: string;
    action: string;
    status: string;
    retryCount: number;
    nextAttemptInMs: number | null;
    lastError: string | null;
    mediaBlocked: boolean;
  }>;
};

function bump(map: Record<string, number>, key: string) {
  map[key] = (map[key] ?? 0) + 1;
}

/**
 * Snapshot of durable outbox state after a sync drain attempt.
 * `pending` in UI/Telegram is historically `total` (all remaining rows),
 * including conflicts, fatal/dead-letter, and items waiting on backoff —
 * not only work that is still due to send.
 */
export function summarizeOutbox(
  items: SyncQueueItem[],
  now = Date.now(),
): OutboxDiagnostics {
  const byStatus: OutboxStatusCounts = {};
  const byEntity: OutboxEntityCounts = {};
  const errorCounts = new Map<string, number>();
  let dueNow = 0;
  let dueSendable = 0;
  let headBlocked = 0;
  let waitingBackoff = 0;
  let mediaBlocked = 0;
  const sampleItems: OutboxDiagnostics["sampleItems"] = [];
  const headByResource = new Map<string, SyncQueueItem>();
  for (const item of items) {
    const key = syncResourceKey(item);
    if (!headByResource.has(key)) headByResource.set(key, item);
  }

  for (const item of items) {
    bump(byStatus, item.status);
    bump(byEntity, item.entity);
    const blocked = mediaOperationBlocked(item);
    if (blocked) mediaBlocked += 1;

    const head = headByResource.get(syncResourceKey(item));
    const isHead = !head || head.id === item.id;

    const due =
      (item.status === "pending" ||
        item.status === "retryable_error" ||
        (item.status === "in_flight" && item.nextAttemptAt <= now)) &&
      item.retryCount < MAX_RETRIES &&
      item.nextAttemptAt <= now;

    if (due) {
      dueNow += 1;
      if (!isHead) headBlocked += 1;
      else if (!blocked) dueSendable += 1;
    } else if (
      (item.status === "pending" || item.status === "retryable_error" || item.status === "in_flight") &&
      item.retryCount < MAX_RETRIES &&
      item.nextAttemptAt > now
    ) {
      waitingBackoff += 1;
    }

    if (item.lastError) {
      const key = item.lastError.slice(0, 160);
      errorCounts.set(key, (errorCounts.get(key) ?? 0) + 1);
    }

    if (sampleItems.length < SAMPLE_ITEM_LIMIT) {
      sampleItems.push({
        entity: item.entity,
        action: item.action,
        status: item.status,
        retryCount: item.retryCount,
        nextAttemptInMs: item.nextAttemptAt > now ? item.nextAttemptAt - now : null,
        lastError: item.lastError ? item.lastError.slice(0, 160) : null,
        mediaBlocked: blocked,
      });
    }
  }

  const topErrors = [...errorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_ERROR_LIMIT)
    .map(([error, count]) => ({ error, count }));

  return {
    total: items.length,
    dueNow,
    dueSendable,
    headBlocked,
    waitingBackoff,
    mediaBlocked,
    byStatus,
    byEntity,
    topErrors,
    sampleItems,
  };
}
