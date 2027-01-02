import { describe, expect, it } from "vitest";
import {
  canEditInventoryLocally,
  computedInventoryEffect,
  inventoryEffectLabel,
  invoiceInventoryEffect,
  isInventoryApplied,
  lineRemainingBase,
  lineReturnedBase,
  mergeServerInvoice,
  nextLocalReturnDocumentCode,
  pendingStockDocuments,
  returnLineStockDelta,
  rollbackReturnProjection,
  unconfirmedStockDocuments,
} from "@/features/invoices/invoice-return-projection";
import type { Invoice, InvoiceLine, InvoiceReturn } from "@/features/invoices/types";

function line(overrides: Partial<InvoiceLine> = {}): InvoiceLine {
  return {
    id: 1,
    product_id: 91,
    product_name: "کالای تست",
    quantity: 3,
    unit: "عدد",
    pack_size: null,
    base_quantity: 3,
    unit_price: 500,
    line_total: 1500,
    before_quantity: 5,
    after_quantity: 2,
    returned_base_quantity: 0,
    ...overrides,
  };
}

function returnDocument(overrides: Partial<InvoiceReturn> = {}): InvoiceReturn {
  return {
    id: 1,
    invoice_id: 10,
    operation_id: "op-1",
    document_code: "RTN-10-1",
    kind: "partial",
    status: "pending",
    reason: "مرجوعی",
    note: null,
    actor_user_id: 606,
    actor_membership_id: 806,
    client_occurred_at: "2026-01-02T00:00:00Z",
    created_at: "2026-01-02T00:00:00Z",
    lines: [{ product_id: 91, product_name: "کالای تست", quantity: 1, before_quantity: 2, after_quantity: 3, delta: 1 }],
    ...overrides,
  };
}

function invoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 10,
    invoice_type: "sale",
    title: "فروش تست",
    counterparty: null,
    status: "accepted",
    inventory_effect: "applied",
    total_amount: 1500,
    actor_user_id: 606,
    actor_membership_id: 806,
    post_operation_id: "post-1",
    posted_at: "2026-01-01T00:00:00Z",
    lines: [line()],
    returns: [],
    ...overrides,
  };
}

describe("invoice return projection", () => {
  it("clamps returned counters and computes remaining base quantities", () => {
    expect(lineReturnedBase({ base_quantity: 3, returned_base_quantity: 5 })).toBe(3);
    expect(lineReturnedBase({ base_quantity: 3, returned_base_quantity: -2 })).toBe(0);
    expect(lineReturnedBase({ base_quantity: 3, returned_base_quantity: Number.NaN })).toBe(0);
    expect(lineRemainingBase({ base_quantity: 3, returned_base_quantity: 2 })).toBe(1);
    expect(lineRemainingBase({ base_quantity: 3, returned_base_quantity: 9 })).toBe(0);
  });

  it("derives the inventory effect from line counters", () => {
    expect(computedInventoryEffect([])).toBeNull();
    expect(computedInventoryEffect([line({ returned_base_quantity: 0 })])).toBe("applied");
    expect(computedInventoryEffect([line({ returned_base_quantity: 1 })])).toBe("partially_reversed");
    expect(computedInventoryEffect([
      line({ product_id: 91, returned_base_quantity: 3 }),
      line({ product_id: 92, base_quantity: 2, returned_base_quantity: 1 }),
    ])).toBe("partially_reversed");
    expect(computedInventoryEffect([
      line({ product_id: 91, returned_base_quantity: 3 }),
      line({ product_id: 92, base_quantity: 2, returned_base_quantity: 2 }),
    ])).toBe("fully_reversed");
  });

  it("keeps archive and inventory application independent", () => {
    expect(invoiceInventoryEffect(invoice({ status: "archived", inventory_effect: "not_applied" }))).toBe("not_applied");
    expect(invoiceInventoryEffect(invoice({ status: "archived", inventory_effect: "applied" }))).toBe("applied");
    expect(invoiceInventoryEffect(invoice({ status: "proforma", inventory_effect: undefined }))).toBe("not_applied");
    expect(invoiceInventoryEffect(invoice({ status: "draft", inventory_effect: undefined }))).toBe("not_applied");
    expect(invoiceInventoryEffect(invoice({ status: "cancelled", inventory_effect: undefined, lines: [line()] }))).toBe("fully_reversed");
    expect(isInventoryApplied(invoice({ inventory_effect: "not_applied" }))).toBe(false);
    expect(isInventoryApplied(invoice({ inventory_effect: "partially_reversed" }))).toBe(true);
    expect(canEditInventoryLocally(invoice({ status: "archived", inventory_effect: "not_applied" }))).toBe(true);
    expect(canEditInventoryLocally(invoice({ status: "accepted", inventory_effect: "applied" }))).toBe(false);
  });

  it("labels every effect explicitly", () => {
    expect(inventoryEffectLabel("not_applied")).toContain("اعمال‌نشده");
    expect(inventoryEffectLabel("applied")).toContain("اعمال‌شده");
    expect(inventoryEffectLabel("partially_reversed")).toContain("جزئی");
    expect(inventoryEffectLabel("fully_reversed")).toContain("کاملاً");
  });

  it("generates unique local return and void document codes", () => {
    expect(nextLocalReturnDocumentCode(invoice({ returns: [] }), "partial")).toBe("RTN-10-1");
    expect(nextLocalReturnDocumentCode(invoice({
      returns: [returnDocument({ document_code: "RTN-10-1", status: "applied" }), returnDocument({ id: 2, operation_id: "op-2", document_code: "RTN-10-2", status: "rejected" })],
    }), "partial")).toBe("RTN-10-3");
    expect(nextLocalReturnDocumentCode(invoice({ returns: [] }), "void")).toBe("VOID-10-1");
    expect(nextLocalReturnDocumentCode(invoice({ returns: [returnDocument({ kind: "void", document_code: "VOID-10-1", status: "applied" })] }), "void")).toBe("VOID-10-2");
  });

  it("merges server state with pending local returns without dropping unsynced documents", () => {
    const local = invoice({
      status: "accepted",
      inventory_effect: "partially_reversed",
      lines: [line({ returned_base_quantity: 2 })],
      returns: [
        returnDocument({ operation_id: "server-op", status: "applied", document_code: "RTN-10-1" }),
        returnDocument({ id: 2, operation_id: "local-op", status: "pending", document_code: "RTN-10-2", client_occurred_at: "2026-01-03T00:00:00Z" }),
        returnDocument({ id: 3, operation_id: "rejected-op", status: "rejected", document_code: "RTN-10-3" }),
      ],
    });
    const server = {
      ...invoice(),
      status: "posted" as const,
      inventory_effect: "partially_reversed" as const,
      lines: [line({ returned_base_quantity: 1 })],
      returns: [returnDocument({ operation_id: "server-op", status: "applied" as const, document_code: "RTN-10-1" })],
      local_key: "unrelated",
      local_user_id: 1,
      local_store_id: 2,
    };
    const merged = mergeServerInvoice(server, local);
    expect(merged.status).toBe("accepted");
    expect(merged.inventory_effect).toBe("partially_reversed");
    expect(merged.lines[0].returned_base_quantity).toBe(2);
    expect(merged.returns?.map((item) => item.operation_id)).toEqual(["server-op", "local-op", "rejected-op"]);
    expect(merged.returns?.find((item) => item.operation_id === "local-op")?.status).toBe("pending");
    expect(merged.local_key).toBe(local.local_key);
    expect(merged.local_user_id).toBe(local.local_user_id);
  });

  it("promotes a fully returned pending merge to cancel_pending and settles when the server acknowledges", () => {
    const pendingFull = returnDocument({
      operation_id: "cancel-op",
      kind: "full",
      document_code: "RTN-10-2",
      status: "pending",
      lines: [{ product_id: 91, product_name: "کالای تست", quantity: 2, before_quantity: 3, after_quantity: 5, delta: 2 }],
    });
    const local = invoice({ lines: [line({ returned_base_quantity: 3 })], returns: [pendingFull], inventory_effect: "fully_reversed", status: "cancel_pending" });
    const serverPartial = {
      ...invoice(),
      status: "posted" as const,
      inventory_effect: "partially_reversed" as const,
      lines: [line({ returned_base_quantity: 1 })],
      returns: [returnDocument({ operation_id: "server-op", status: "applied" as const })],
    };
    const mergedPending = mergeServerInvoice(serverPartial, local);
    expect(mergedPending.status).toBe("cancel_pending");
    expect(mergedPending.inventory_effect).toBe("fully_reversed");
    expect(mergedPending.cancel_operation_id).toBe("cancel-op");

    const serverSettled = {
      ...invoice(),
      status: "cancelled" as const,
      inventory_effect: "fully_reversed" as const,
      lines: [line({ returned_base_quantity: 3 })],
      returns: [
        returnDocument({ operation_id: "server-op", status: "applied" as const }),
        returnDocument({ id: 2, operation_id: "cancel-op", kind: "full" as const, document_code: "RTN-10-2", status: "applied" as const }),
      ],
    };
    const mergedSettled = mergeServerInvoice(serverSettled, mergedPending);
    expect(mergedSettled.status).toBe("cancelled");
    expect(mergedSettled.inventory_effect).toBe("fully_reversed");
    expect(mergedSettled.returns).toHaveLength(2);
    expect(mergedSettled.returns?.every((item) => item.status === "applied")).toBe(true);
    expect(mergedSettled.lines[0].returned_base_quantity).toBe(3);
  });

  it("keeps an acknowledged local return missing from a stale server snapshot", () => {
    const serverPartial = returnDocument({
      id: 1,
      operation_id: "server-op",
      document_code: "RTN-10-1",
      status: "applied",
      lines: [{ product_id: 91, product_name: "کالای تست", quantity: 1, before_quantity: 3, after_quantity: 4, delta: 1 }],
    });
    const localFull = returnDocument({
      id: 2,
      operation_id: "local-full-op",
      kind: "full",
      document_code: "RTN-10-2",
      status: "applied",
      stock_applied: true,
      client_occurred_at: "2026-01-03T00:00:00Z",
      lines: [{ product_id: 91, product_name: "کالای تست", quantity: 2, before_quantity: 4, after_quantity: 6, delta: 2 }],
    });
    const local = invoice({
      status: "cancelled",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "local-full-op",
      cancelled_at: "2026-01-03T00:00:00Z",
      lines: [line({ returned_base_quantity: 3 })],
      returns: [serverPartial, localFull],
    });
    const staleServer = {
      ...invoice(),
      status: "posted" as const,
      inventory_effect: "partially_reversed" as const,
      lines: [line({ returned_base_quantity: 1 })],
      returns: [serverPartial],
    };
    const merged = mergeServerInvoice(staleServer, local);
    expect(merged.status).toBe("cancelled");
    expect(merged.inventory_effect).toBe("fully_reversed");
    expect(merged.lines[0].returned_base_quantity).toBe(3);
    expect(merged.cancel_operation_id).toBe("local-full-op");
    expect(merged.cancelled_at).toBe("2026-01-03T00:00:00Z");
    expect(merged.returns?.map((item) => [item.operation_id, item.status])).toEqual([
      ["server-op", "applied"],
      ["local-full-op", "applied"],
    ]);
    const unconfirmed = unconfirmedStockDocuments(merged, new Set(["server-op"]));
    expect(unconfirmed.map((item) => item.operation_id)).toEqual(["local-full-op"]);
    const repeated = mergeServerInvoice(staleServer, merged);
    expect(repeated.lines[0].returned_base_quantity).toBe(3);
    expect(repeated.returns).toHaveLength(2);
  });

  it("drops a local pending operation applied by the server as an idempotent no-op", () => {
    const serverFullReturn = returnDocument({
      id: 1,
      operation_id: "other-device-op",
      kind: "full",
      document_code: "RTN-10-1",
      status: "applied",
      lines: [{ product_id: 91, product_name: "کالای تست", quantity: 3, before_quantity: 2, after_quantity: 5, delta: 3 }],
    });
    const localPendingCancel = returnDocument({
      id: 2,
      operation_id: "local-cancel-op",
      kind: "full",
      document_code: "RTN-10-2",
      status: "pending",
      stock_applied: true,
      created_at: "2026-01-03T00:00:00Z",
      lines: [{ product_id: 91, product_name: "کالای تست", quantity: 3, before_quantity: 2, after_quantity: 5, delta: 3 }],
    });
    const local = invoice({
      status: "cancel_pending",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "local-cancel-op",
      lines: [line({ returned_base_quantity: 3 })],
      returns: [localPendingCancel],
    });
    const server = {
      ...invoice(),
      status: "cancelled" as const,
      inventory_effect: "fully_reversed" as const,
      cancel_operation_id: "other-device-op",
      cancelled_at: "2026-01-03T00:00:05Z",
      lines: [line({ returned_base_quantity: 3 })],
      returns: [serverFullReturn],
    };
    const merged = mergeServerInvoice(server, local, { discardLocalOperationIds: ["local-cancel-op"] });
    expect(merged.status).toBe("cancelled");
    expect(merged.inventory_effect).toBe("fully_reversed");
    expect(merged.cancel_operation_id).toBe("other-device-op");
    expect(merged.returns?.map((item) => item.operation_id)).toEqual(["other-device-op"]);
    expect(merged.lines[0].returned_base_quantity).toBe(3);
  });

  it("keeps rejected history and void documents without re-applying their stock effect", () => {
    const rejected = returnDocument({ id: 2, operation_id: "rejected-op", status: "rejected", stock_applied: true, error: "x" });
    const voided = returnDocument({
      id: 3, operation_id: "void-op", kind: "void", status: "applied", document_code: "VOID-10-1",
      lines: [{ product_id: 91, product_name: "کالای تست", quantity: 3, before_quantity: 0, after_quantity: 0, delta: 0 }],
    });
    const local = invoice({ status: "cancelled", inventory_effect: "not_applied", returns: [rejected, voided] });
    const server = {
      ...invoice(),
      status: "posted" as const,
      inventory_effect: "partially_reversed" as const,
      lines: [line({ returned_base_quantity: 1 })],
      returns: [returnDocument({ operation_id: "server-op", status: "applied" as const })],
    };
    const merged = mergeServerInvoice(server, local);
    expect(merged.inventory_effect).toBe("partially_reversed");
    expect(merged.lines[0].returned_base_quantity).toBe(1);
    expect(merged.returns?.map((item) => item.status)).toEqual(["applied", "rejected", "applied"]);
    expect(unconfirmedStockDocuments(merged, new Set(["server-op"]))).toEqual([]);
    expect(pendingStockDocuments(local)).toEqual([]);
  });

  it("computes signed stock deltas and identifies pending optimistic stock documents", () => {
    expect(returnLineStockDelta({ delta: 2, before_quantity: 3, after_quantity: 5 })).toBe(2);
    expect(returnLineStockDelta({ delta: -2, before_quantity: 5, after_quantity: 3 })).toBe(-2);
    expect(returnLineStockDelta({ before_quantity: 3, after_quantity: 5 })).toBe(2);
    const first = returnDocument({ id: 1, operation_id: "pending-1", status: "pending", stock_applied: true });
    const second = returnDocument({ id: 2, operation_id: "pending-2", status: "pending", stock_applied: false });
    const appliedExtra = returnDocument({ id: 3, operation_id: "applied-extra", status: "applied", stock_applied: true });
    const local = invoice({ returns: [first, second, appliedExtra] });
    expect(unconfirmedStockDocuments(local, new Set()).map((item) => item.operation_id)).toEqual([
      "pending-1", "applied-extra",
    ]);
    expect(pendingStockDocuments(local).map((item) => item.operation_id)).toEqual(["pending-1"]);
  });

  it("normalizes legacy cancelled server invoices as fully reversed", () => {
    const server = {
      ...invoice(),
      status: "cancelled" as const,
      inventory_effect: undefined,
      lines: [line({ returned_base_quantity: undefined }), line({ id: 2, product_id: 92, base_quantity: 2, returned_base_quantity: undefined })],
      returns: undefined,
    };
    const merged = mergeServerInvoice(server);
    expect(merged.status).toBe("cancelled");
    expect(merged.inventory_effect).toBe("fully_reversed");
    expect(merged.lines.map((item) => item.returned_base_quantity)).toEqual([3, 2]);
    expect(merged.returns).toEqual([]);
  });

  it("rolls back a rejected partial return to the previous projection", () => {
    const document = returnDocument({
      previous_status: "accepted",
      previous_inventory_effect: "applied",
    });
    const pending = invoice({
      status: "accepted",
      inventory_effect: "partially_reversed",
      lines: [line({ returned_base_quantity: 1 })],
      returns: [document],
    });
    const rolledBack = rollbackReturnProjection(pending, "op-1", "INVOICE_RETURN_QUANTITY_EXCEEDED");
    expect(rolledBack.inventory_effect).toBe("applied");
    expect(rolledBack.status).toBe("accepted");
    expect(rolledBack.lines[0].returned_base_quantity).toBe(0);
    expect(rolledBack.returns?.[0]).toMatchObject({ status: "rejected", error: "INVOICE_RETURN_QUANTITY_EXCEEDED" });
    expect(rollbackReturnProjection(rolledBack, "op-1", "again")).toBe(rolledBack);
  });

  it("rolls back a rejected full cancel and keeps other pending returns projected", () => {
    const cancelDoc = returnDocument({
      id: 2,
      operation_id: "cancel-op",
      kind: "full",
      document_code: "RTN-10-2",
      lines: [{ product_id: 91, product_name: "کالای تست", quantity: 3, before_quantity: 2, after_quantity: 5, delta: 3 }],
      previous_status: "accepted",
      previous_inventory_effect: "applied",
    });
    const pendingCancel = invoice({
      status: "cancel_pending",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "cancel-op",
      cancelled_at: "2026-01-02T00:00:00Z",
      lines: [line({ returned_base_quantity: 3 })],
      returns: [cancelDoc],
    });
    const cancelledRollback = rollbackReturnProjection(pendingCancel, "cancel-op", new Error("rejected by server"));
    expect(cancelledRollback).toMatchObject({
      status: "accepted",
      inventory_effect: "applied",
      cancel_operation_id: null,
      cancelled_at: null,
      lines: [{ returned_base_quantity: 0 }],
      returns: [{ status: "rejected", error: "rejected by server" }],
    });

    const earlierPartial = returnDocument({
      id: 1,
      operation_id: "partial-op",
      document_code: "RTN-10-1",
      previous_status: "accepted",
      previous_inventory_effect: "applied",
    });
    const twoPending = invoice({
      status: "cancel_pending",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "cancel-op",
      lines: [line({ returned_base_quantity: 3 })],
      returns: [earlierPartial, {
        ...cancelDoc,
        lines: [{ product_id: 91, product_name: "کالای تست", quantity: 2, before_quantity: 3, after_quantity: 5, delta: 2 }],
      }],
    });
    const rollbackPartial = rollbackReturnProjection(twoPending, "partial-op", "partial rejected");
    expect(rollbackPartial.status).toBe("accepted");
    expect(rollbackPartial.inventory_effect).toBe("partially_reversed");
    expect(rollbackPartial.lines[0].returned_base_quantity).toBe(2);
    expect(rollbackPartial.cancel_operation_id).toBeNull();
    expect(rollbackPartial.returns?.map((item) => item.status)).toEqual(["rejected", "pending"]);
  });
});
