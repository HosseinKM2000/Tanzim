import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/features/auth/types";
import { accessState, type Entitlement } from "@/shared/access/access-state";
import { db } from "@/shared/lib/infrastructure/storage/db";
import { inventoryStorage } from "@/shared/lib/infrastructure/storage/inventory-storage";
import { lookupInvoiceBarcode } from "@/features/invoices/invoice-barcode-selection";
import { buildInvoiceDocument } from "@/features/invoices/invoice-document";
import { archiveInvoice, saveInvoiceDraft, standaloneInvoice } from "@/features/invoices/invoice-standalone";
import { invoiceService } from "@/features/invoices/invoice-service";
import { invoiceRepository } from "@/features/invoices/invoice-repository";
import { product } from "../helpers/product";
import type { Invoice } from "@/features/invoices/types";

const user: User = {
  id: 607, first_name: "Invoice", last_name: "Owner", username: "invoice-output", email: null, phone: "09120000607",
  industry_id: 1, plan: "free", is_active: true, is_admin: false, is_store_owner: true, role: "USER", is_system_admin: false,
  store_id: 707, membership_id: 807, store_operating_mode: "solo", store_policy_version: 1,
  store_name: "فروشگاه تنظیم",
  subscription_started_at: null, subscription_expires_at: null, created_at: "2026-01-01T00:00:00Z",
};
const policy: Entitlement = {
  user_id: 607, store_id: 707, plan: "free", label: "Synthetic", status: "active", account_status: "active",
  started_at: null, expires_at: null, server_time: "2026-11-05T08:00:00Z", synced_at: "2026-11-05T08:00:00Z",
  capabilities: { "inventory.read": true, "inventory.write": true, "barcode.lookup": true, "invoices.purchase": true, "invoices.sale": true }, limits: {},
};

function invoice(status: Invoice["status"] = "accepted"): Invoice {
  return { local_key: "607:707:1", local_user_id: 607, local_store_id: 707, id: 1, invoice_type: "sale", title: "عنوان ذخیره‌شده", counterparty: "مشتری",
    status, total_amount: 1200, actor_user_id: 607, actor_membership_id: 807, post_operation_id: "stable-reference", posted_at: "2026-11-05T08:00:00Z",
    lines: [{ product_id: 91, product_name: "نام ذخیره‌شده", quantity: 2, unit: "عدد", pack_size: null, base_quantity: 2, unit_price: 600, line_total: 1200, before_quantity: 5, after_quantity: 3 }] };
}

describe("invoice barcode selection and immutable output", () => {
  beforeEach(async () => {
    vi.restoreAllMocks(); accessState.clear(); accessState.saveUser(user); accessState.saveEntitlement(policy); accessState.useOfflineSnapshot();
    await db.open(); await Promise.all([db.inventoryItems.clear(), db.barcodes.clear(), db.invoices.clear(), db.syncQueue.clear(), db.inventoryMovements.clear()]);
    await inventoryStorage.save(product({ id: 91, custom_label: "نام جاری", sale_price: 900, purchase_price: 500 }));
  });

  it("finds one authorized barcode without creating stock, movement, invoice, or outbox effects", async () => {
    await db.barcodes.put({ local_key: "607:707:1", local_user_id: 607, local_store_id: 707, store_id: 707, id: 1, product_id: 91, value: "626123", source: "manufacturer", symbology: "unknown", meaning: "package", scan_quantity: 12, is_active: true, is_default: true, created_at: "2026-01-01", updated_at: "2026-01-01" });
    const products = await inventoryStorage.getAll();
    await expect(lookupInvoiceBarcode("626123", products, "sale")).resolves.toMatchObject({ kind: "unique", product: { id: 91 } });
    expect(await db.inventoryMovements.count()).toBe(0); expect(await db.invoices.count()).toBe(0); expect(await db.syncQueue.count()).toBe(0);
    expect(await inventoryStorage.get(91)).toMatchObject({ sale_price: 900, purchase_price: 500 });
  });

  it("does not let the general barcode entitlement bypass paid invoice access", async () => {
    accessState.saveEntitlement({
      ...policy,
      capabilities: { ...policy.capabilities, "invoices.purchase": false, "invoices.sale": false },
    });
    await expect(lookupInvoiceBarcode("626123", await inventoryStorage.getAll(), "sale"))
      .rejects.toThrow("CAPABILITY_REQUIRED:invoices.sale");
  });

  it("fails closed for unknown, ambiguous, and a late result after account change", async () => {
    const products = await inventoryStorage.getAll();
    await expect(lookupInvoiceBarcode("missing", products, "sale")).resolves.toEqual({ kind: "unknown" });
    await db.barcodes.bulkPut([1, 2].map((id) => ({ local_key: `607:707:${id}`, local_user_id: 607, local_store_id: 707, store_id: 707, id, product_id: 90 + id, value: "same", source: "manufacturer" as const, symbology: "unknown" as const, meaning: "unit" as const, scan_quantity: 1, is_active: true, is_default: true, created_at: "2026-01-01", updated_at: "2026-01-01" })));
    await expect(lookupInvoiceBarcode("same", products, "sale")).resolves.toEqual({ kind: "ambiguous" });
    const get = vi.spyOn(db.barcodes, "where");
    const pending = lookupInvoiceBarcode("same", products, "sale"); accessState.saveUser({ ...user, id: 608, store_id: 708 });
    await expect(pending).rejects.toThrow("SYNC_ACCOUNT_CHANGED"); get.mockRestore();
  });

  it("keeps exact external values and never selects a retired code", async () => {
    const products = await inventoryStorage.getAll();
    await db.barcodes.bulkPut([
      { local_key: "607:707:11", local_user_id: 607, local_store_id: 707, store_id: 707, id: 11, product_id: 91, value: " 001AbC ", source: "manufacturer", symbology: "code128", meaning: "unit", scan_quantity: 1, is_active: true, is_default: true, lifecycle_status: "active", created_at: "2026-01-01", updated_at: "2026-01-01" },
      { local_key: "607:707:12", local_user_id: 607, local_store_id: 707, store_id: 707, id: 12, product_id: 91, value: "OLD-001", source: "tanzim", symbology: "code128", meaning: "unit", scan_quantity: 1, is_active: false, is_default: false, lifecycle_status: "retired", created_at: "2026-01-01", updated_at: "2026-01-01" },
    ]);
    await expect(lookupInvoiceBarcode(" 001AbC ", products, "sale")).resolves.toMatchObject({ kind: "unique", product: { id: 91 } });
    await expect(lookupInvoiceBarcode("001AbC", products, "sale")).resolves.toEqual({ kind: "unknown" });
    await expect(lookupInvoiceBarcode("OLD-001", products, "sale")).resolves.toEqual({ kind: "retired" });
    expect(await db.inventoryMovements.count()).toBe(0);
    expect(await db.syncQueue.count()).toBe(0);
  });

  it("builds only from immutable snapshots, labels Solo pending, and refuses unknown or cross-account output", () => {
    const source = invoice(); const document = buildInvoiceDocument(source);
    expect(document).toMatchObject({ storeName: "فروشگاه تنظیم", title: "عنوان ذخیره‌شده", total: 1200, lines: [{ product: "نام ذخیره‌شده", unitPrice: 600 }] });
    expect(document.invoiceDate).toMatch(/^۱۴۰۵\//);
    expect(document.serialDisplay).toBe("۱۴۰۵-ف-ق۱");
    expect(document.totalInWords).toBe("یک هزار و دویست تومان");
    expect(buildInvoiceDocument(invoice("pending")).localOnly).toBe(true);
    expect(() => buildInvoiceDocument(invoice("conflict"))).toThrow("سند نهایی");
    expect(() => buildInvoiceDocument({ ...source, local_store_id: 999 })).toThrow("INVOICE_SCOPE_MISMATCH");
  });

  it("assigns sequential sale and archive serials with the chosen Jalali date", async () => {
    const input = {
      invoice_type: "sale" as const, title: "شماره‌گذاری", counterparty: null, invoice_date: "2025-03-21",
      lines: [{ product_id: 91, product_name: "کالای فاکتور", quantity: 1, unit: "unit" as const, pack_size: null, unit_price: 100 }],
    };
    const first = await invoiceService.post(input);
    expect(first).toMatchObject({ invoice_date: "2025-03-21", invoice_number: "1404-ف-0001" });
    const second = await invoiceService.post(input);
    expect(second.invoice_number).toBe("1404-ف-0002");
    const purchase = await invoiceService.post({ ...input, invoice_type: "purchase" });
    expect(purchase.invoice_number).toBe("1404-خ-0001");
    const documentInput = { ...input, lines: input.lines.map((line) => ({ ...line, unit: "عدد" as const })) };
    const archived = await archiveInvoice(documentInput);
    expect(archived).toMatchObject({ status: "archived", invoice_date: "2025-03-21", invoice_number: "1404-ف-0003" });
    expect(buildInvoiceDocument(archived).serialDisplay).toBe("۱۴۰۴-ف-۰۰۰۳");
    const draft = standaloneInvoice(documentInput, "draft");
    expect(buildInvoiceDocument(draft).serialDisplay).toContain("پیش‌نویس");
  });

  it("exports and archives a text-only invoice without creating stock or sync effects", async () => {
    const source = invoice();
    const input = {
      invoice_type: source.invoice_type, title: source.title, counterparty: null,
      lines: [{ ...source.lines[0], product_id: null }],
    };
    const draft = standaloneInvoice(input, "draft");
    expect(buildInvoiceDocument(draft)).toMatchObject({ typeLabel: "فاکتور فروش", statusNote: "پیش‌نویس" });
    const proforma = { ...source, status: "proforma" as const };
    expect(buildInvoiceDocument(proforma)).toMatchObject({ typeLabel: "فاکتور فروش", statusNote: "پیش‌فاکتور" });
    expect(await db.invoices.count()).toBe(0);
    const archived = await archiveInvoice(input);
    expect(archived.status).toBe("archived");
    expect(buildInvoiceDocument(archived).lines[0].product).toBe(source.lines[0].product_name);
    expect(await db.invoices.count()).toBe(1);
    expect(await db.inventoryMovements.count()).toBe(0);
    expect(await db.syncQueue.count()).toBe(0);
  });

  it("saves a continue-later invoice in history with an explicit draft status", async () => {
    const source = invoice();
    const saved = await saveInvoiceDraft({
      invoice_type: source.invoice_type,
      title: source.title,
      counterparty: source.counterparty,
      lines: [{ ...source.lines[0], product_id: null }],
    });
    expect(saved.status).toBe("draft");
    expect(buildInvoiceDocument(saved).statusNote).toBe("پیش‌نویس");
    expect(await invoiceRepository.get(saved.id)).toMatchObject({ status: "draft", title: source.title });
    expect(await db.inventoryMovements.count()).toBe(0);
    expect(await db.syncQueue.count()).toBe(0);
  });

  it("deletes only unregistered draft invoices", async () => {
    const source = invoice();
    const saved = await saveInvoiceDraft({
      invoice_type: source.invoice_type,
      title: source.title,
      counterparty: source.counterparty,
      lines: [{ ...source.lines[0], product_id: null }],
    });
    await invoiceRepository.deleteDraft(saved.id);
    expect(await invoiceRepository.get(saved.id)).toBeUndefined();

    await invoiceRepository.save(source);
    await expect(invoiceRepository.deleteDraft(source.id)).rejects.toThrow("فقط فاکتور ثبت‌نشده");
    expect(await invoiceRepository.get(source.id)).toMatchObject({ status: "accepted" });
  });

  it("only updates stock once when an archived document is applied to inventory", async () => {
    const source = invoice();
    const archived = await archiveInvoice({
      invoice_type: "purchase", title: source.title, counterparty: null,
      lines: [{ ...source.lines[0], product_id: null }],
    });
    const before = (await inventoryStorage.get(91))!.quantity;
    const command = {
      invoice_type: "purchase" as const, title: archived.title,
      lines: [{ product_id: 91, product_name: source.lines[0].product_name, quantity: 2, unit: "unit" as const, pack_size: null, unit_price: 600 }],
    };
    const posted = await invoiceService.post(command, { quoteId: archived.id });
    expect(posted.id).toBe(archived.id);
    expect(posted.lines[0].product_name).toBe(source.lines[0].product_name);
    await expect(invoiceService.post(command, { quoteId: archived.id })).rejects.toThrow();
    expect((await inventoryStorage.get(91))!.quantity).toBe(before + 2);
    expect(await db.syncQueue.count()).toBe(1);
  });
});
