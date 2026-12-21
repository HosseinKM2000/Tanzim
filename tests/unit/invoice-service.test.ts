import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/features/auth/types";
import { product } from "../helpers/product";
import { accessState, type Entitlement } from "@/shared/access/access-state";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { inventoryStorage } from "@/shared/lib/infrastructure/storage/inventory-storage";
import { invoiceService } from "@/features/invoices/invoice-service";
import { invoiceRepository } from "@/features/invoices/invoice-repository";
import { teamCommandService } from "@/shared/lib/infrastructure/sync/team-command.service";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";

const baseUser: User = {
  id: 606, first_name: "Invoice", last_name: "Owner", username: "invoice-owner",
  email: null, phone: "09120000606", industry_id: 1, plan: "free", is_active: true,
  is_admin: false, is_store_owner: true, role: "USER", is_system_admin: false,
  store_id: 706, membership_id: 806, store_operating_mode: "solo", store_policy_version: 1,
  subscription_started_at: null, subscription_expires_at: null, created_at: "2026-01-01T00:00:00Z",
};

function entitlement(user: User, extraCapabilities: Record<string, boolean> = {}): Entitlement {
  return {
    user_id: user.id, store_id: user.store_id, plan: "free", label: "Synthetic invoice policy",
    status: "active", account_status: "active", started_at: null, expires_at: null,
    server_time: "2026-11-04T08:00:00Z", synced_at: "2026-11-04T08:00:00Z",
    capabilities: { "inventory.read": true, "inventory.write": true, "invoices.purchase": true, "invoices.sale": true, ...extraCapabilities },
    limits: { inventory_items: null },
  };
}

async function authenticate(user = baseUser) {
  accessState.saveUser(user);
  accessState.saveEntitlement(entitlement(user));
  accessState.useOfflineSnapshot();
  await inventoryStorage.save(product({ id: 91, quantity: 5, sale_price: 900, purchase_price: 600, custom_label: "کالای فاکتور" }));
}

describe("atomic local invoices", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    accessState.clear();
    await db.open();
    await Promise.all([db.inventoryItems.clear(), db.invoices.clear(), db.syncQueue.clear()]);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  });

  it("consolidates duplicate rows and commits invoice, stock and one immutable command together", async () => {
    await authenticate();
    const invoice = await invoiceService.post({ invoice_type: "sale", title: "فروش نقدی", lines: [
      { product_id: 91, quantity: 1, unit: "unit", pack_size: null, unit_price: 0 },
      { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 0 },
    ] });
    expect(invoice.lines).toHaveLength(1);
    expect(invoice.lines[0]).toMatchObject({ quantity: 3, before_quantity: 5, after_quantity: 2, unit_price: 0 });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 2, sale_price: 900, purchase_price: 600 });
    const queued = await db.syncQueue.toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ entity: "invoice", action: "CREATE", operationId: invoice.post_operation_id, attemptState: "never" });
  });

  it("converts a quote exactly once and serializes concurrent stock changes", async () => {
    await authenticate();
    const input = { invoice_type: "sale" as const, title: "پیش‌فاکتور", lines: [
      { product_id: 91, quantity: 2, unit: "unit" as const, pack_size: null, unit_price: 10 },
    ] };
    const quote = await invoiceService.post(input, { proforma: true });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    expect(await db.syncQueue.count()).toBe(0);
    const attempts = await Promise.allSettled([invoiceService.post(input, { quoteId: quote.id }), invoiceService.post(input, { quoteId: quote.id })]);
    expect(attempts.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });
    const sales = await Promise.allSettled([invoiceService.post(input), invoiceService.post(input)]);
    expect(sales.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 1 });
  });

  it("rejects missing prices and insufficient sales without partial local effects", async () => {
    await authenticate();
    await expect(invoiceService.post({ invoice_type: "sale", title: "بدون قیمت", lines: [
      { product_id: 91, quantity: 1, unit: "unit", pack_size: null, unit_price: Number.NaN },
    ] })).rejects.toThrow("قیمت معامله");
    await expect(invoiceService.post({ invoice_type: "sale", title: "بیش از موجودی", lines: [
      { product_id: 91, quantity: 6, unit: "unit", pack_size: null, unit_price: 100 },
    ] })).rejects.toThrow("موجودی");
    expect(await invoiceRepository.getAll()).toEqual([]);
    expect(await db.syncQueue.count()).toBe(0);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
  });

  it("converts packaged quantities to base stock while totaling the entered pack price", async () => {
    await authenticate();
    const stored = await inventoryStorage.get(91);
    await inventoryStorage.save({ ...stored!, quantity: 15, catalog_product: {
      ...stored!.catalog_product!, is_packaged: true, pack_size: 6,
    } });
    const invoice = await invoiceService.post({ invoice_type: "sale", title: "فروش بسته", lines: [
      { product_id: 91, quantity: 2, unit: "pack", pack_size: 6, unit_price: 500 },
    ] });
    expect(invoice).toMatchObject({ total_amount: 1000, lines: [{ quantity: 2, base_quantity: 12, after_quantity: 3 }] });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3, sale_price: 900, purchase_price: 600 });
  });

  it("compensates a purchase once and keeps the posted snapshots immutable", async () => {
    await authenticate();
    const invoice = await invoiceService.post({ invoice_type: "purchase", title: "خرید", lines: [
      { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 500 },
    ] });
    const cancellations = await Promise.allSettled([invoiceService.cancel(invoice.id), invoiceService.cancel(invoice.id)]);
    expect(cancellations.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    expect(await invoiceRepository.get(invoice.id)).toMatchObject({ status: "cancelled", lines: [{ product_name: "کالای فاکتور", before_quantity: 5, after_quantity: 7 }] });
    await expect(invoiceService.cancel(invoice.id)).rejects.toThrow("قبلاً لغو");
    expect(await db.syncQueue.count()).toBe(2);
  });

  it("returns selected sale quantities once and completes the invoice after the remainder", async () => {
    await authenticate();
    const invoice = await invoiceService.post({ invoice_type: "sale", title: "فروش مرجوعی", lines: [
      { product_id: 91, quantity: 3, unit: "unit", pack_size: null, unit_price: 500 },
    ] });
    await invoiceService.returnItems(invoice.id, [{ product_id: 91, quantity: 1 }]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });
    expect(await invoiceRepository.get(invoice.id)).toMatchObject({
      status: "accepted", lines: [{ returned_base_quantity: 1 }],
    });
    await expect(invoiceService.returnItems(invoice.id, [{ product_id: 91, quantity: 3 }])).rejects.toThrow("بیشتر از مقدار باقی‌مانده");
  });

  it("does not create a Team draft or command while offline", async () => {
    const team = { ...baseUser, store_operating_mode: "team" as const };
    await authenticate(team);
    Object.defineProperty(navigator, "locks", { configurable: true, value: {
      request: vi.fn(async (_name: string, callback: () => unknown) => callback()),
    } });
    window.dispatchEvent(new Event("offline"));
    await expect(invoiceService.post({ invoice_type: "sale", title: "تیم آفلاین", lines: [
      { product_id: 91, quantity: 1, unit: "unit", pack_size: null, unit_price: 100 },
    ] })).rejects.toThrow("TEAM_ONLINE_REQUIRED");
    expect(await invoiceRepository.getAll()).toEqual([]);
    expect(await db.syncQueue.count()).toBe(0);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
  });

  it("persists one Team command before dispatch without an optimistic invoice or stock projection", async () => {
    const team = { ...baseUser, store_operating_mode: "team" as const };
    await authenticate(team);
    Object.defineProperty(navigator, "locks", { configurable: true, value: {
      request: vi.fn(async (_name: string, callback: () => unknown) => callback()),
    } });
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    window.dispatchEvent(new Event("online"));
    const dispatch = vi.spyOn(teamCommandService, "submit").mockResolvedValue("00000000-0000-4000-8000-000000000001");

    await invoiceService.post({ invoice_type: "sale", title: "تیم آنلاین", lines: [
      { product_id: 91, quantity: 1, unit: "unit", pack_size: null, unit_price: 100 },
    ] });

    expect(dispatch).toHaveBeenCalledOnce();
    expect(await invoiceRepository.getAll()).toEqual([]);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    expect(await db.syncQueue.toArray()).toEqual([
      expect.objectContaining({ entity: "invoice", action: "CREATE", executionMode: "team", attemptState: "never" }),
    ]);
  });
});

describe("invoice returns and cancellations", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    accessState.clear();
    await db.open();
    await Promise.all([db.inventoryItems.clear(), db.invoices.clear(), db.syncQueue.clear()]);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  });

  it("cancels a not_applied local invoice with a zero-effect void document and no queue entry", async () => {
    await authenticate();
    const quote = await invoiceService.post({
      invoice_type: "sale", title: "پیش‌فاکتور لغو", lines: [
        { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 10 },
      ],
    }, { proforma: true });
    const outcome = await invoiceService.cancel(quote.id, { reason: "انصراف مشتری", operationId: "void-op-1" });
    expect(outcome.returnDocument).toMatchObject({
      kind: "void", status: "applied", operation_id: "void-op-1", reason: "انصراف مشتری",
      document_code: `VOID-${quote.id}-1`,
      lines: [{ product_id: 91, quantity: 2, before_quantity: 0, after_quantity: 0, delta: 0 }],
    });
    expect(outcome.invoice).toMatchObject({ status: "cancelled", inventory_effect: "not_applied" });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    expect(await db.syncQueue.count()).toBe(0);
    const replay = await invoiceService.cancel(quote.id, { operationId: "void-op-1" });
    expect(replay.returnDocument.operation_id).toBe("void-op-1");
    await expect(invoiceService.cancel(quote.id)).rejects.toThrow("قبلاً لغو");
    const voided = await invoiceRepository.get(quote.id);
    expect(voided?.returns).toHaveLength(1);
  });

  it("returns partial sale quantities idempotently, caps remainders, and cancels the rest", async () => {
    await authenticate();
    const sale = await invoiceService.post({
      invoice_type: "sale", title: "فروش مرجوعی", lines: [
        { product_id: 91, quantity: 4, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 1 });
    const first = await invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 1 }], {
      reason: "کالای معیوب", note: "بررسی شد", operationId: "ret-op-1",
    });
    expect(first.returnDocument).toMatchObject({
      kind: "partial", status: "pending", operation_id: "ret-op-1", reason: "کالای معیوب", note: "بررسی شد",
      document_code: `RTN-${sale.id}-1`, actor_user_id: 606, actor_membership_id: 806,
      lines: [{ product_id: 91, product_name: "کالای فاکتور", quantity: 1, before_quantity: 1, after_quantity: 2, delta: 1 }],
    });
    expect(first.invoice).toMatchObject({ status: "accepted", inventory_effect: "partially_reversed", lines: [{ returned_base_quantity: 1 }] });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 2 });

    const replay = await invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 1 }], { operationId: "ret-op-1" });
    expect(replay.returnDocument.operation_id).toBe("ret-op-1");
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 2 });
    await expect(invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 4 }], { reason: "زیاد" }))
      .rejects.toThrow("بیشتر از مقدار باقی‌مانده");

    const cancelled = await invoiceService.cancel(sale.id, { reason: "لغو ادامه", operationId: "cancel-op-2" });
    expect(cancelled.returnDocument).toMatchObject({
      kind: "full", status: "pending", operation_id: "cancel-op-2", document_code: `RTN-${sale.id}-2`,
      lines: [{ product_id: 91, quantity: 3, before_quantity: 2, after_quantity: 5, delta: 3 }],
    });
    expect(cancelled.invoice).toMatchObject({ status: "cancelled", inventory_effect: "fully_reversed" });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const queued = await queueService.getAll();
    expect(queued).toHaveLength(3);
    expect(queued[0]).toMatchObject({ action: "CREATE", operationId: sale.post_operation_id });
    expect(queued[1]).toMatchObject({ action: "UPDATE", operationId: "ret-op-1", payload: { action: "return", items: [{ product_id: 91, base_quantity: 1 }], reason: "کالای معیوب", note: "بررسی شد" } });
    expect(queued[2]).toMatchObject({ action: "UPDATE", operationId: "cancel-op-2", payload: { action: "cancel", reason: "لغو ادامه", note: null } });
    await expect(invoiceService.cancel(sale.id, { reason: "دوباره" })).rejects.toThrow("قبلاً لغو");
    await expect(invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 1 }], { reason: "دوباره" })).rejects.toThrow("قبلاً لغو");
  });

  it("decreases stock for purchase returns and stops cleanly when stock is insufficient", async () => {
    await authenticate();
    const purchase = await invoiceService.post({
      invoice_type: "purchase", title: "خرید مرجوعی", lines: [
        { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 500 },
      ],
    });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 7 });
    const current = await inventoryStorage.get(91);
    await inventoryStorage.save({ ...current!, quantity: 1, status: "low_stock" });
    await expect(invoiceService.returnItems(purchase.id, [{ product_id: 91, base_quantity: 2 }], { reason: "خرابی" }))
      .rejects.toThrow("برای مرجوعی فاکتور خرید کافی نیست");
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 1 });
    const unchanged = await invoiceRepository.get(purchase.id);
    expect(unchanged?.returns ?? []).toHaveLength(0);
    expect(unchanged?.lines[0].returned_base_quantity ?? 0).toBe(0);
    expect(unchanged?.inventory_effect).toBe("applied");

    const partial = await invoiceService.returnItems(purchase.id, [{ product_id: 91, base_quantity: 1 }], { reason: "خرابی جزئی" });
    expect(partial.returnDocument.lines[0]).toMatchObject({ quantity: 1, before_quantity: 1, after_quantity: 0, delta: -1 });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 0, status: "out_of_stock" });
    expect(partial.invoice.inventory_effect).toBe("partially_reversed");
  });

  it("enforces separate return and cancel permissions for non-owner members", async () => {
    await authenticate();
    const sale = await invoiceService.post({
      invoice_type: "sale", title: "فروش مجوز", lines: [
        { product_id: 91, quantity: 1, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    accessState.saveUser({ ...baseUser, is_store_owner: false, store_permissions: ["invoices.view", "invoices.post", "invoices.cancel"] });
    accessState.saveEntitlement(entitlement(baseUser));
    await expect(invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 1 }], { reason: "بدون مجوز" }))
      .rejects.toThrow("PERMISSION_REQUIRED:invoices.return");
    const cancelled = await invoiceService.cancel(sale.id, { reason: "لغو مجاز" });
    expect(cancelled.invoice).toMatchObject({ status: "cancelled", inventory_effect: "fully_reversed" });

    accessState.saveUser({ ...baseUser, is_store_owner: true });
    const secondSale = await invoiceService.post({
      invoice_type: "sale", title: "فروش مجوز دوم", lines: [
        { product_id: 91, quantity: 1, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    accessState.saveUser({ ...baseUser, is_store_owner: false, store_permissions: ["invoices.view", "invoices.post", "invoices.return"] });
    accessState.saveEntitlement(entitlement(baseUser));
    await expect(invoiceService.cancel(secondSale.id, { reason: "بدون مجوز لغو" }))
      .rejects.toThrow("PERMISSION_REQUIRED:invoices.cancel");
    const returned = await invoiceService.returnItems(secondSale.id, [{ product_id: 91, base_quantity: 1 }], { reason: "مرجوعی مجاز" });
    expect(returned.invoice).toMatchObject({ status: "cancelled", inventory_effect: "fully_reversed" });
  });

  it("validates return quantities, reasons, and notes without partial effects", async () => {
    await authenticate();
    const sale = await invoiceService.post({
      invoice_type: "sale", title: "اعتبارسنجی مرجوعی", lines: [
        { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    await expect(invoiceService.returnItems(sale.id, [], { reason: "دلیل" })).rejects.toThrow("حداقل یک قلم");
    await expect(invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 0 }], { reason: "دلیل" })).rejects.toThrow("عدد صحیح مثبت");
    await expect(invoiceService.returnItems(sale.id, [{ product_id: 999, base_quantity: 1 }], { reason: "دلیل" })).rejects.toThrow("در فاکتور وجود ندارد");
    await expect(invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 1 }], { reason: "x".repeat(501) })).rejects.toThrow("حداکثر ۵۰۰");
    await expect(invoiceService.returnItems(sale.id, [{ product_id: 91, base_quantity: 1 }], { reason: "معتبر", note: "y".repeat(1001) })).rejects.toThrow("حداکثر ۱۰۰۰");
    const stored = await invoiceRepository.get(sale.id);
    expect(stored?.inventory_effect).toBe("applied");
    expect(stored?.returns ?? []).toHaveLength(0);
    expect(stored?.lines[0].returned_base_quantity ?? 0).toBe(0);
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 3 });
  });

  it("marks a queued full cancellation as cancel_pending while keeping the local stock projection", async () => {
    await authenticate();
    accessState.saveEntitlement(entitlement(baseUser, { sync: true }));
    const sale = await invoiceService.post({
      invoice_type: "sale", title: "فروش با صف", lines: [
        { product_id: 91, quantity: 2, unit: "unit", pack_size: null, unit_price: 100 },
      ],
    });
    const outcome = await invoiceService.cancel(sale.id, { reason: "لغو با صف", operationId: "queued-cancel" });
    expect(outcome.invoice).toMatchObject({ status: "cancel_pending", inventory_effect: "fully_reversed" });
    expect(outcome.returnDocument).toMatchObject({ kind: "full", status: "pending", operation_id: "queued-cancel" });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const queued = await queueService.getAll();
    expect(queued).toHaveLength(2);
    expect(queued[0]).toMatchObject({ action: "CREATE", operationId: sale.post_operation_id });
    expect(queued[1]).toMatchObject({ action: "UPDATE", operationId: "queued-cancel", attemptState: "never", payload: { action: "cancel", reason: "لغو با صف", note: null } });
  });

  it("dispatches Team returns with the shared operation id and without optimistic stock changes", async () => {
    const team = { ...baseUser, store_operating_mode: "team" as const };
    await authenticate(team);
    Object.defineProperty(navigator, "locks", { configurable: true, value: {
      request: vi.fn(async (_name: string, callback: () => unknown) => callback()),
    } });
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    window.dispatchEvent(new Event("online"));
    await invoiceRepository.save({
      id: 5001, invoice_type: "sale", title: "فاکتور تیمی", counterparty: null,
      status: "accepted", inventory_effect: "applied", total_amount: 1000,
      actor_user_id: team.id, actor_membership_id: team.membership_id ?? null,
      post_operation_id: "team-post", posted_at: new Date().toISOString(),
      lines: [{ id: 1, product_id: 91, product_name: "کالای فاکتور", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 500, line_total: 1000, before_quantity: 5, after_quantity: 3, returned_base_quantity: 0 }],
      returns: [],
    });
    const dispatch = vi.spyOn(teamCommandService, "submit").mockResolvedValue("00000000-0000-4000-8000-000000000002");
    const outcome = await invoiceService.returnItems(5001, [{ product_id: 91, base_quantity: 1 }], { reason: "مرجوعی تیمی", operationId: "team-return-1" });
    expect(dispatch).toHaveBeenCalledWith("invoice", 5001, "UPDATE", {
      action: "return", items: [{ product_id: 91, base_quantity: 1 }], reason: "مرجوعی تیمی", note: null,
    }, "team-return-1");
    expect(outcome.invoice).toMatchObject({ status: "accepted", inventory_effect: "partially_reversed", lines: [{ returned_base_quantity: 1 }] });
    expect(outcome.returnDocument).toMatchObject({ operation_id: "team-return-1", status: "pending", kind: "partial", document_code: "RTN-5001-1" });
    expect(await inventoryStorage.get(91)).toMatchObject({ quantity: 5 });
    const queued = await db.syncQueue.toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ entity: "invoice", action: "UPDATE", executionMode: "team", operationId: "team-return-1", attemptState: "never", payload: { action: "return" } });
  });
});
