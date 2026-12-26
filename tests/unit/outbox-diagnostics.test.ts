import { describe, expect, it } from "vitest";
import type { SyncQueueItem } from "@/shared/lib/infrastructure/storage/types";
import { summarizeOutbox } from "@/shared/lib/infrastructure/sync/outbox-diagnostics";

function item(partial: Partial<SyncQueueItem> & Pick<SyncQueueItem, "id" | "status">): SyncQueueItem {
  return {
    ownerUserId: 1,
    operationId: partial.operationId ?? partial.id,
    entity: partial.entity ?? "product",
    entityId: partial.entityId ?? 1,
    action: partial.action ?? "UPDATE",
    payload: partial.payload ?? { name: "x" },
    createdAt: 1,
    updatedAt: 1,
    retryCount: partial.retryCount ?? 0,
    nextAttemptAt: partial.nextAttemptAt ?? 0,
    lastError: partial.lastError,
    ...partial,
  };
}

describe("summarizeOutbox", () => {
  it("separates due work from backoff and terminal failures", () => {
    const now = 1_000_000;
    const summary = summarizeOutbox(
      [
        item({ id: "due", status: "pending", nextAttemptAt: now - 1 }),
        item({
          id: "backoff",
          status: "retryable_error",
          nextAttemptAt: now + 60_000,
          lastError: "NETWORK_TIMEOUT",
          retryCount: 2,
        }),
        item({
          id: "fatal",
          status: "fatal_error",
          nextAttemptAt: now - 1,
          lastError: "CAPABILITY_REQUIRED:sync",
          retryCount: 5,
        }),
        item({
          id: "media",
          status: "pending",
          nextAttemptAt: now - 1,
          payload: { media_transfer_id: "mt-1" },
        }),
      ],
      now,
    );

    expect(summary.total).toBe(4);
    expect(summary.dueNow).toBe(2);
    expect(summary.dueSendable).toBe(1);
    expect(summary.waitingBackoff).toBe(1);
    expect(summary.mediaBlocked).toBe(1);
    expect(summary.byStatus).toEqual({
      pending: 2,
      retryable_error: 1,
      fatal_error: 1,
    });
    expect(summary.topErrors[0]).toEqual({ error: "NETWORK_TIMEOUT", count: 1 });
    expect(summary.sampleItems).toHaveLength(4);
  });

  it("counts due items blocked behind a non-due resource head as headBlocked", () => {
    const now = 1_000_000;
    const summary = summarizeOutbox(
      [
        item({
          id: "head-conflict",
          entity: "product",
          entityId: 42,
          action: "CREATE",
          status: "conflict",
          nextAttemptAt: now + 999_999,
          lastError: "CATALOG_PRODUCT_NOT_AVAILABLE",
        }),
        item({
          id: "blocked-update",
          entity: "product",
          entityId: 42,
          action: "UPDATE",
          status: "pending",
          nextAttemptAt: now - 1,
        }),
        item({
          id: "sendable-head",
          entity: "product",
          entityId: 99,
          action: "UPDATE",
          status: "pending",
          nextAttemptAt: now - 1,
        }),
      ],
      now,
    );

    expect(summary.total).toBe(3);
    expect(summary.dueNow).toBe(2);
    expect(summary.headBlocked).toBe(1);
    expect(summary.dueSendable).toBe(1);
  });
});
