import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/features/auth/types";
import { product } from "../helpers/product";
import { accessState, type Entitlement } from "@/shared/access/access-state";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { inventoryStorage } from "@/shared/lib/infrastructure/storage/inventory-storage";
import { invoiceService } from "@/features/invoices/invoice-service";
import { invoiceRepository } from "@/features/invoices/invoice-repository";
import { handleInvoicePush } from "@/features/invoices/invoice-sync";
import { pushJsonBatch } from "@/features/app/inventory/api/sync.api";
import type { SyncQueueItem } from "@/shared/lib/infrastructure/storage/types";
import type { Invoice, InvoiceReturn } from "@/features/invoices/types";

vi.mock("@/features/app/inventory/api/sync.api", () => ({
  pushJsonBatch: vi.fn(),
}));

const mockedPush = vi.mocked(pushJsonBatch);

const baseUser: User = {
  id: 616, first_name: "Sync", last_name: "Owner", username: "sync-owner",
  email: null, phone: "09120000616", industry_id: 1, plan: "free", is_active: true,
  is_admin: false, is_store_owner: true, role: "USER", is_system_admin: false,
  store_id: 716, membership_id: 816, store_operating_mode: "solo", store_policy_version: 1,
  subscription_started_at: null, subscription_expires_at: null, created_at: "2026-01-01T00:00:00Z",
};

function entitlement(user: User): Entitlement {
  return {
    user_id: user.id, store_id: user.store_id, plan: "free", label: "Synthetic invoice sync policy",
    status: "active", account_status: "active", started_at: null, expires_at: null,
    server_time: "2026-11-04T08:00:00Z", synced_at: "2026-11-04T08:00:00Z",
    capabilities: { "inventory.read": true, "inventory.write": true, "invoices.purchase": true, "invoices.sale": true },
    limits: { inventory_items: null },
  };
}

async function authenticate() {
  accessState.saveUser(baseUser);
  accessState.saveEntitlement(entitlement(baseUser));
  accessState.useOfflineSnapshot();
  await inventoryStorage.save(product({ id: 91, quantity: 5, sale_price: 900, purchase_price: 600, custom_label: "کالای فاکتور" }));
}

async function queuedItem(operationId: string): Promise<SyncQueueItem> {
  const item = (await db.syncQueue.toArray()).find((entry) => entry.operationId === operationId);
  if (!item) throw new Error(`Queue item ${operationId} not found`);
  return item;
}

function serverInvoice(invoice: Invoice, returns: InvoiceReturn[], overrides: Partial<Invoice> = {}) {
  const returned = returns.reduce((sum, document) => sum + document.lines.reduce((lineSum, line) => lineSum + line.quantity, 0), 0);
  const fullyReturned = returned >= invoice.lines.reduce((sum, line) => sum + line.base_quantity, 0);
  return {
    id: invoice.id,
    invoice_type: invoice.invoice_type,
    title: invoice.title,
    counterparty: invoice.counterparty,
    counterparty_id: invoice.counterparty_id ?? null,
    status: fullyReturned ? "cancelled" : "posted",
    inventory_effect: fullyReturned ? "fully_reversed" : returned > 0 ? "partially_reversed" : "applied",
    total_amount: invoice.total_amount,
    invoice_date: invoice.invoice_date ?? null,
    invoice_number: invoice.invoice_number ?? null,
    document_code: invoice.document_code ?? null,
    actor_user_id: invoice.actor_user_id,
    actor_membership_id: invoice.actor_membership_id,
    post_operation_id: invoice.post_operation_id,
    cancel_operation_id: fullyReturned ? returns[returns.length - 1]?.operation_id ?? null : null,
    posted_at: invoice.posted_at,
    cancelled_at: fullyReturned ? "2026-01-03T00:00:00Z" : null,
    lines: invoice.lines.map((line, index) => ({
      ...line,
      id: 900 + index,
      returned_base_quantity: returns.reduce((sum, document) => sum + document.lines
        .filter((returnLine) => returnLine.product_id === line.product_id)
        .reduce((lineSum, returnLine) => lineSum + returnLine.quantity, 0), 0),
    })),
    returns,
    ...overrides,
  };
}

describe("invoice sync handler", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    accessState.clear();
    await db.open();
    await Promise.all([db.inventoryItems.clear(), db.invoices.clear(), db.syncQueue.clear()]);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  });

  it("merges the authoritative applied return response and drops the pending projection", async () => {
    await authenticate();
    const invoice = await invoiceService.post({
      invoice_type: "sale", title: "فروش همگام", lines: [
        { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });
    const outcome = await invoiceService.cancel(invoice.id, { reason: "لغو کامل", operationId: "cancel-sync-1" });
    expect(outcome.invoice).toMatchObject({ status: "cancelled", inventory_effect: "fully_reversed" });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });

    const item = await queuedItem("cancel-sync-1");
    const appliedDocument: InvoiceReturn = {
      ...outcome.returnDocument,
      id: 901,
      status: "applied",
      document_code: `RTN-${invoice.id}-1`,
      lines: [{ ...outcome.returnDocument.lines[0], id: 31, invoice_line_id: 900 }],
      previous_status: undefined,
      previous_inventory_effect: undefined,
    };
    const record = serverInvoice(outcome.invoice, [appliedDocument]);
    mockedPush.mockResolvedValue({
      results: [{
        operation_id: "cancel-sync-1",
        status: "applied",
        entity_id: invoice.id,
        record: { invoice: record, products: [{ id: 91, quantity: 5 }], return: appliedDocument },
        error: null,
      }],
      cursor: 0,
    });

    const results = await handleInvoicePush([item]);
    expect(results).toEqual([{ itemId: item.id, status: "applied" }]);
    const stored = await invoiceRepository.get(invoice.id);
    expect(stored).toMatchObject({
      status: "cancelled",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "cancel-sync-1",
      lines: [{ returned_base_quantity: 2 }],
      returns: [{ operation_id: "cancel-sync-1", status: "applied", document_code: `RTN-${invoice.id}-1` }],
    });
    expect(stored?.returns).toHaveLength(1);
    expect(stored?.returns?.[0].previous_status).toBeUndefined();
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
  });

  it("reverts stock and the optimistic projection when a return conflicts", async () => {
    await authenticate();
    const invoice = await invoiceService.post({
      invoice_type: "sale", title: "فروش تعارض", lines: [
        { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    const outcome = await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 2 }], {
      reason: "مرجوعی", operationId: "return-conflict-1",
    });
    expect(outcome.invoice).toMatchObject({ status: "cancelled", inventory_effect: "fully_reversed" });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const item = await queuedItem("return-conflict-1");
    mockedPush.mockResolvedValue({
      results: [{
        operation_id: "return-conflict-1",
        status: "conflict",
        entity_id: invoice.id,
        record: null,
        error: "INVOICE_RETURN_QUANTITY_EXCEEDED",
      }],
      cursor: 0,
    });

    const results = await handleInvoicePush([item]);
    expect(results).toEqual([{ itemId: item.id, status: "conflict", error: "INVOICE_RETURN_QUANTITY_EXCEEDED" }]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });
    const stored = await invoiceRepository.get(invoice.id);
    expect(stored).toMatchObject({
      status: "pending",
      inventory_effect: "applied",
      cancel_operation_id: null,
      lines: [{ returned_base_quantity: 0 }],
      returns: [{ operation_id: "return-conflict-1", status: "rejected", error: "INVOICE_RETURN_QUANTITY_EXCEEDED" }],
    });
  });

  it("rolls back CREATE stock along with nested pending returns when the invoice is rejected", async () => {
    await authenticate();
    const invoice = await invoiceService.post({
      invoice_type: "sale", title: "فروش ردشده", lines: [
        { product_id: 91, quantity: 3, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 2 });
    await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "مرجوعی پیش از رد", operationId: "nested-return-1",
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });
    const createItem = await queuedItem(invoice.post_operation_id);
    mockedPush.mockResolvedValue({
      results: [{
        operation_id: invoice.post_operation_id,
        status: "conflict",
        entity_id: invoice.id,
        record: null,
        error: "INVENTORY_INSUFFICIENT",
      }],
      cursor: 0,
    });

    const results = await handleInvoicePush([createItem]);
    expect(results).toEqual([{ itemId: createItem.id, status: "conflict", error: "INVENTORY_INSUFFICIENT" }]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const stored = await invoiceRepository.get(invoice.id);
    expect(stored).toMatchObject({
      status: "conflict",
      inventory_effect: "not_applied",
      lines: [{ returned_base_quantity: 0 }],
      returns: [{ operation_id: "nested-return-1", status: "rejected" }],
    });
  });

  it("keeps the stock effect of a second pending return while the first is acknowledged", async () => {
    await authenticate();
    const invoice = await invoiceService.post({
      invoice_type: "sale", title: "فروش دو مرجوعی", lines: [
        { product_id: 91, quantity: 3, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 2 });
    const first = await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "مرجوعی اول", operationId: "multi-return-1",
    });
    const second = await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "مرجوعی دوم", operationId: "multi-return-2",
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 4 });

    const firstServer = serverInvoice(first.invoice, [{
      ...first.returnDocument,
      id: 901,
      status: "applied",
      document_code: `RTN-${invoice.id}-1`,
      lines: first.returnDocument.lines.map((line, index) => ({ ...line, id: 31 + index, invoice_line_id: 900 })),
      previous_status: undefined,
      previous_inventory_effect: undefined,
      stock_applied: undefined,
    }]);
    mockedPush.mockResolvedValueOnce({
      results: [{
        operation_id: "multi-return-1",
        status: "applied",
        entity_id: invoice.id,
        record: { invoice: firstServer, products: [{ id: 91, quantity: 3 }] },
        error: null,
      }],
      cursor: 0,
    });

    const firstResult = await handleInvoicePush([await queuedItem("multi-return-1")]);
    expect(firstResult[0]).toMatchObject({ status: "applied" });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 4 });
    const mid = await invoiceRepository.get(invoice.id);
    expect(mid).toMatchObject({
      status: "accepted",
      inventory_effect: "partially_reversed",
      lines: [{ returned_base_quantity: 2 }],
    });
    expect(mid?.returns?.map((item) => [item.operation_id, item.status])).toEqual([
      ["multi-return-1", "applied"],
      ["multi-return-2", "pending"],
    ]);

    const secondServer = serverInvoice(second.invoice, [
      mid!.returns![0],
      {
        ...second.returnDocument,
        id: 902,
        status: "applied",
        document_code: `RTN-${invoice.id}-2`,
        lines: second.returnDocument.lines.map((line, index) => ({ ...line, id: 41 + index, invoice_line_id: 900 })),
        previous_status: undefined,
        previous_inventory_effect: undefined,
        stock_applied: undefined,
      },
    ]);
    mockedPush.mockResolvedValueOnce({
      results: [{
        operation_id: "multi-return-2",
        status: "applied",
        entity_id: invoice.id,
        record: { invoice: secondServer, products: [{ id: 91, quantity: 4 }] },
        error: null,
      }],
      cursor: 0,
    });

    await handleInvoicePush([await queuedItem("multi-return-2")]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 4 });
    const settled = await invoiceRepository.get(invoice.id);
    expect(settled?.returns?.map((item) => item.status)).toEqual(["applied", "applied"]);
    expect(settled?.lines[0].returned_base_quantity).toBe(2);
    expect(settled?.inventory_effect).toBe("partially_reversed");
  });

  it("rolls back each rejected return's own signed delta regardless of rejection order", async () => {
    await authenticate();
    const invoice = await invoiceService.post({
      invoice_type: "sale", title: "فروش دو مرجوعی ردشده", lines: [
        { product_id: 91, quantity: 3, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "مرجوعی اول", operationId: "reject-return-1",
    });
    await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "مرجوعی دوم", operationId: "reject-return-2",
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 4 });

    mockedPush.mockResolvedValueOnce({
      results: [{
        operation_id: "reject-return-1",
        status: "conflict",
        entity_id: invoice.id,
        record: null,
        error: "INVOICE_RETURN_QUANTITY_EXCEEDED",
      }],
      cursor: 0,
    });
    await handleInvoicePush([await queuedItem("reject-return-1")]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });
    const mid = await invoiceRepository.get(invoice.id);
    expect(mid).toMatchObject({
      inventory_effect: "partially_reversed",
      lines: [{ returned_base_quantity: 1 }],
    });
    expect(mid?.returns?.map((item) => [item.operation_id, item.status])).toEqual([
      ["reject-return-1", "rejected"],
      ["reject-return-2", "pending"],
    ]);

    mockedPush.mockResolvedValueOnce({
      results: [{
        operation_id: "reject-return-2",
        status: "conflict",
        entity_id: invoice.id,
        record: null,
        error: "INVOICE_RETURN_QUANTITY_EXCEEDED",
      }],
      cursor: 0,
    });
    await handleInvoicePush([await queuedItem("reject-return-2")]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 2 });
    const rejected = await invoiceRepository.get(invoice.id);
    expect(rejected).toMatchObject({
      status: "accepted",
      inventory_effect: "applied",
      lines: [{ returned_base_quantity: 0 }],
    });
    expect(rejected?.returns?.map((item) => item.status)).toEqual(["rejected", "rejected"]);
  });

  it("preserves a newer acknowledged return and its stock delta on a stale applied replay", async () => {
    await authenticate();
    const invoice = await invoiceService.post({
      invoice_type: "sale", title: "فروش پاسخ کهنه", lines: [
        { product_id: 91, quantity: 3, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    const first = await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "مرجوعی اول", operationId: "stale-return-1",
    });
    const second = await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 2 }], {
      reason: "مرجوعی دوم", operationId: "stale-return-2",
    });
    const firstApplied: InvoiceReturn = {
      ...first.returnDocument,
      id: 901,
      status: "applied",
      document_code: `RTN-${invoice.id}-1`,
      lines: first.returnDocument.lines.map((line, index) => ({ ...line, id: 31 + index, invoice_line_id: 900 })),
      previous_status: undefined,
      previous_inventory_effect: undefined,
      stock_applied: undefined,
    };
    const secondApplied: InvoiceReturn = {
      ...second.returnDocument,
      id: 902,
      status: "applied",
      document_code: `RTN-${invoice.id}-2`,
      lines: second.returnDocument.lines.map((line, index) => ({ ...line, id: 41 + index, invoice_line_id: 900 })),
      previous_status: undefined,
      previous_inventory_effect: undefined,
      stock_applied: undefined,
    };
    const firstServer = serverInvoice(first.invoice, [firstApplied]);
    const secondServer = serverInvoice(second.invoice, [firstApplied, secondApplied]);
    mockedPush
      .mockResolvedValueOnce({
        results: [{
          operation_id: "stale-return-1",
          status: "applied",
          entity_id: invoice.id,
          record: { invoice: firstServer, products: [{ id: 91, quantity: 3 }] },
          error: null,
        }],
        cursor: 0,
      })
      .mockResolvedValueOnce({
        results: [{
          operation_id: "stale-return-2",
          status: "applied",
          entity_id: invoice.id,
          record: { invoice: secondServer, products: [{ id: 91, quantity: 5 }] },
          error: null,
        }],
        cursor: 0,
      });

    await handleInvoicePush([await queuedItem("stale-return-1")]);
    await handleInvoicePush([await queuedItem("stale-return-2")]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const acknowledged = await invoiceRepository.get(invoice.id);
    expect(acknowledged?.returns?.map((item) => [item.operation_id, item.status])).toEqual([
      ["stale-return-1", "applied"],
      ["stale-return-2", "applied"],
    ]);

    // A late replay of the first return carries only the first return's snapshot.
    mockedPush.mockResolvedValueOnce({
      results: [{
        operation_id: "stale-return-1",
        status: "applied",
        entity_id: invoice.id,
        record: { invoice: firstServer, products: [{ id: 91, quantity: 3 }] },
        error: null,
      }],
      cursor: 0,
    });
    await handleInvoicePush([await queuedItem("stale-return-1")]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const replayed = await invoiceRepository.get(invoice.id);
    expect(replayed).toMatchObject({
      status: "cancelled",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "stale-return-2",
      lines: [{ returned_base_quantity: 3 }],
    });
    expect(replayed?.returns?.map((item) => [item.operation_id, item.status])).toEqual([
      ["stale-return-1", "applied"],
      ["stale-return-2", "applied"],
    ]);
  });

  it("drops a pending local cancel when the server applied it as an idempotent no-op", async () => {
    await authenticate();
    const invoice = await invoiceService.post({
      invoice_type: "sale", title: "فروش لغو همزمان", lines: [
        { product_id: 91, quantity: 3, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    const first = await invoiceService.returnItems(invoice.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "مرجوعی", operationId: "noop-return-1",
    });
    const firstApplied: InvoiceReturn = {
      ...first.returnDocument,
      id: 901,
      status: "applied",
      document_code: `RTN-${invoice.id}-1`,
      lines: first.returnDocument.lines.map((line, index) => ({ ...line, id: 31 + index, invoice_line_id: 900 })),
      previous_status: undefined,
      previous_inventory_effect: undefined,
      stock_applied: undefined,
    };
    const firstServer = serverInvoice(first.invoice, [firstApplied]);
    mockedPush.mockResolvedValueOnce({
      results: [{
        operation_id: "noop-return-1",
        status: "applied",
        entity_id: invoice.id,
        record: { invoice: firstServer, products: [{ id: 91, quantity: 3 }], return: firstApplied },
        error: null,
      }],
      cursor: 0,
    });
    await handleInvoicePush([await queuedItem("noop-return-1")]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });

    const cancel = await invoiceService.cancel(invoice.id, {
      reason: "لغو کامل", operationId: "noop-cancel-1",
    });
    expect(cancel.invoice).toMatchObject({
      status: "cancelled",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "noop-cancel-1",
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });

    const serverFull: InvoiceReturn = {
      id: 777,
      invoice_id: invoice.id,
      operation_id: "other-device-cancel",
      document_code: `RTN-${invoice.id}-9`,
      kind: "full",
      status: "applied",
      reason: "لغو از دستگاه دیگر",
      note: null,
      actor_user_id: baseUser.id,
      actor_membership_id: baseUser.membership_id ?? null,
      client_occurred_at: "2026-01-02T00:00:00Z",
      created_at: "2026-01-02T00:00:00Z",
      lines: [{ id: 71, invoice_line_id: 900, product_id: 91, product_name: "کالای فاکتور", quantity: 2, before_quantity: 3, after_quantity: 5, delta: 2 }],
    };
    const serverRecord = serverInvoice(cancel.invoice, [firstApplied, serverFull], {
      status: "cancelled",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "other-device-cancel",
      cancelled_at: "2026-01-02T00:00:00Z",
      returns: [firstApplied, serverFull],
    });
    mockedPush.mockResolvedValueOnce({
      results: [{
        operation_id: "noop-cancel-1",
        status: "applied",
        entity_id: invoice.id,
        record: { invoice: serverRecord, products: [{ id: 91, quantity: 5 }], return: null },
        error: null,
      }],
      cursor: 0,
    });

    const cancelItem = await queuedItem("noop-cancel-1");
    const results = await handleInvoicePush([cancelItem]);
    expect(results).toEqual([{ itemId: cancelItem.id, status: "applied" }]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const stored = await invoiceRepository.get(invoice.id);
    expect(stored).toMatchObject({
      status: "cancelled",
      inventory_effect: "fully_reversed",
      cancel_operation_id: "other-device-cancel",
      lines: [{ returned_base_quantity: 3 }],
    });
    expect(stored?.returns?.map((item) => [item.operation_id, item.status])).toEqual([
      ["noop-return-1", "applied"],
      ["other-device-cancel", "applied"],
    ]);
    expect(stored?.returns?.[1].stock_applied).toBeUndefined();
  });
});
