import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import { accessState } from "@/shared/access/access-state";
import { createLocalEntityId } from "@/shared/lib/infrastructure/storage/local-entity-id";
import { localMutationStorage } from "@/shared/lib/infrastructure/storage/local-mutation-storage";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { isTeamMode, teamCommandService } from "@/shared/lib/infrastructure/sync/team-command.service";
import { invoiceRepository } from "./invoice-repository";
import { nextInvoiceNumber, todayInvoiceDate, validInvoiceIsoDate } from "./invoice-number";
import type {
  Invoice,
  InvoiceCommandLine,
  InvoiceInventoryEffect,
  InvoiceLine,
  InvoiceReturn,
  InvoiceReturnKind,
  InvoiceReturnLine,
  InvoiceStatus,
} from "./types";
import { assertProductQuantity } from "@/features/app/inventory/domain/inventory-quantity";
import {
  invoiceInventoryEffect,
  invoiceReturns,
  lineRemainingBase,
  lineReturnedBase,
  nextLocalReturnDocumentCode,
} from "./invoice-return-projection";

export const INVOICE_ENTITY = "invoice";
export const RETURN_REASON_MAX_LENGTH = 500;
export const RETURN_NOTE_MAX_LENGTH = 1000;
export const DEFAULT_RETURN_REASON = "مرجوعی اقلام فاکتور";
export const DEFAULT_CANCEL_REASON = "لغو کامل فاکتور";

export type InvoiceReturnItemInput = {
  product_id: number;
  /** Preferred: quantity in base units (unit = 1). */
  base_quantity?: number;
  /** Legacy unit quantity, multiplied by the invoice line pack size. */
  quantity?: number;
};

export type InvoiceReturnOptions = {
  reason?: string;
  note?: string | null;
  operationId?: string;
  clientOccurredAt?: string;
};

export type InvoiceReturnOutcome = {
  invoice: Invoice;
  returnDocument: InvoiceReturn;
};

function stockStatus(quantity: number, threshold: number) {
  return quantity <= 0 ? "out_of_stock" as const : threshold > 0 && quantity <= threshold ? "low_stock" as const : "in_stock" as const;
}

function validateLines(lines: InvoiceCommandLine[]) {
  if (!lines.length || lines.length > 100) throw new Error("حداقل یک ردیف معتبر لازم است.");
  const consolidated = new Map<number, InvoiceCommandLine>();
  for (const line of lines) {
    if (!Number.isSafeInteger(line.product_id)) throw new Error("محصول نامعتبر است.");
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) throw new Error("تعداد باید عدد صحیح مثبت باشد.");
    if (!Number.isSafeInteger(line.unit_price) || line.unit_price < 0) throw new Error("قیمت معامله الزامی و باید نامنفی باشد.");
    if (line.unit === "pack" && (!Number.isSafeInteger(line.pack_size) || (line.pack_size ?? 0) <= 0)) throw new Error("اندازه بسته نامعتبر است.");
    const previous = consolidated.get(line.product_id);
    if (previous) {
      if (previous.unit !== line.unit || previous.unit_price !== line.unit_price || previous.pack_size !== line.pack_size) throw new Error("ردیف تکراری محصول ناسازگار است.");
      previous.quantity += line.quantity;
    } else consolidated.set(line.product_id, { ...line });
  }
  return [...consolidated.values()].sort((a, b) => a.product_id - b.product_id);
}

function cleanReason(value: string | undefined | null, fallback: string) {
  const text = (value ?? "").trim() || fallback;
  if (text.length > RETURN_REASON_MAX_LENGTH) throw new Error("دلیل مرجوعی یا لغو حداکثر ۵۰۰ نویسه است.");
  return text;
}

function cleanNote(value: string | null | undefined) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > RETURN_NOTE_MAX_LENGTH) throw new Error("یادداشت مرجوعی حداکثر ۱۰۰۰ نویسه است.");
  return text;
}

function resolveRequestedItems(invoice: Invoice, items: InvoiceReturnItemInput[]) {
  if (!Array.isArray(items) || items.length === 0) throw new Error("حداقل یک قلم برای مرجوعی انتخاب کنید.");
  if (items.length > 100) throw new Error("تعداد اقلام مرجوعی بیش از حد مجاز است.");
  const requested = new Map<number, { line: InvoiceLine & { product_id: number }; base_quantity: number }>();
  for (const item of items) {
    if (!item || !Number.isSafeInteger(item.product_id)) throw new Error("محصول نامعتبر است.");
    const line = invoice.lines.find((value) => value.product_id === item.product_id);
    if (!line || line.product_id == null) throw new Error("قلم انتخاب‌شده در فاکتور وجود ندارد.");
    if (requested.has(line.product_id)) throw new Error("قلم تکراری در درخواست مرجوعی وجود دارد.");
    const remaining = lineRemainingBase(line);
    if (remaining <= 0) throw new Error(`«${line.product_name}» کامل مرجوع شده است.`);
    const base = item.base_quantity != null
      ? item.base_quantity
      : Number.isSafeInteger(item.quantity)
        ? (item.quantity as number) * (line.pack_size ?? 1)
        : Number.NaN;
    if (!Number.isSafeInteger(base) || base <= 0) throw new Error("تعداد مرجوعی باید عدد صحیح مثبت باشد.");
    if (base > remaining) throw new Error(`تعداد مرجوعی «${line.product_name}» بیشتر از مقدار باقی‌مانده فاکتور است.`);
    requested.set(line.product_id, { line: line as InvoiceLine & { product_id: number }, base_quantity: base });
  }
  return [...requested.values()].sort((first, second) => first.line.product_id - second.line.product_id);
}

type CommittedReturn = {
  invoice: Invoice;
  returnDocument: InvoiceReturn;
  payload: Record<string, unknown> | null;
};

async function commitLocalReturn(input: {
  invoice: Invoice;
  requested: Array<{ line: InvoiceLine & { product_id: number }; base_quantity: number }>;
  reason: string;
  note: string | null;
  operationId: string;
  clientOccurredAt: string;
  mode: "return" | "cancel";
  team: boolean;
  queued: boolean;
  now: string;
}): Promise<CommittedReturn> {
  const { invoice, requested, reason, note, operationId, clientOccurredAt, mode, team, queued, now } = input;
  const user = accessState.user();
  if (!user) throw new Error("وارد حساب شوید.");
  const previousEffect = invoiceInventoryEffect(invoice);
  const currentReturns = invoiceReturns(invoice);
  const returnLines: InvoiceReturnLine[] = [];
  const stockUpdates: Array<{ product: NonNullable<Awaited<ReturnType<typeof inventoryRepository.get>>>; after: number }> = [];

  for (const { line, base_quantity: baseQuantity } of requested) {
    const product = await inventoryRepository.get(line.product_id);
    if (!product || product.deleted_at) throw new Error(`محصول «${line.product_name}» در دسترس نیست.`);
    const delta = invoice.invoice_type === "purchase" ? -baseQuantity : baseQuantity;
    const before = product.quantity;
    const after = before + delta;
    if (after < 0) {
      throw new Error(`موجودی «${line.product_name}» برای مرجوعی فاکتور خرید کافی نیست. ابتدا موجودی کالا را بررسی کنید.`);
    }
    assertProductQuantity(after);
    returnLines.push({
      invoice_line_id: line.id,
      product_id: line.product_id,
      product_name: line.product_name,
      quantity: baseQuantity,
      before_quantity: before,
      after_quantity: after,
      delta,
    });
    stockUpdates.push({ product, after });
  }

  const returnedByProduct = new Map(requested.map((item) => [item.line.product_id, item.base_quantity]));
  const nextLines: InvoiceLine[] = invoice.lines.map((line) => {
    if (line.product_id == null) return line;
    const added = returnedByProduct.get(line.product_id);
    if (!added) return line;
    return { ...line, returned_base_quantity: lineReturnedBase(line) + added };
  });
  const fullyReturned = nextLines.every((line) => lineRemainingBase(line) === 0);
  const kind: InvoiceReturnKind = fullyReturned ? "full" : "partial";
  const nextEffect: InvoiceInventoryEffect = fullyReturned ? "fully_reversed" : "partially_reversed";
  const returnDocument: InvoiceReturn = {
    id: createLocalEntityId(),
    invoice_id: invoice.id,
    operation_id: operationId,
    document_code: nextLocalReturnDocumentCode(invoice, kind),
    kind,
    status: "pending",
    reason,
    note,
    actor_user_id: user.id,
    actor_membership_id: user.membership_id ?? null,
    client_occurred_at: clientOccurredAt,
    created_at: now,
    lines: returnLines,
    error: null,
    previous_status: invoice.status,
    previous_inventory_effect: previousEffect,
    stock_applied: !team,
  };

  if (!team) {
    for (const update of stockUpdates) {
      await inventoryRepository.save({
        ...update.product,
        quantity: update.after,
        status: stockStatus(update.after, update.product.low_stock_threshold),
        updated_at: now,
      });
    }
  }

  let nextStatus: InvoiceStatus;
  if (fullyReturned) nextStatus = queued ? "cancel_pending" : "cancelled";
  else if (invoice.status === "pending" && !queued) nextStatus = "accepted";
  else nextStatus = invoice.status;

  const nextInvoice: Invoice = {
    ...invoice,
    status: nextStatus,
    inventory_effect: nextEffect,
    lines: nextLines,
    returns: [...currentReturns, returnDocument],
    cancel_operation_id: fullyReturned ? operationId : invoice.cancel_operation_id ?? null,
    cancelled_at: fullyReturned ? now : invoice.cancelled_at ?? null,
  };
  await invoiceRepository.save(nextInvoice);

  const payload = mode === "cancel"
    ? { action: "cancel", reason, note }
    : {
      action: "return",
      items: requested.map((item) => ({ product_id: item.line.product_id, base_quantity: item.base_quantity })),
      reason,
      note,
    };
  await queueService.enqueue(INVOICE_ENTITY, invoice.id, "UPDATE", payload, {
    operationId,
    forceNew: true,
    ...(team ? { executionMode: "team" as const, policyVersion: user.store_policy_version ?? undefined } : {}),
  });
  return { invoice: nextInvoice, returnDocument, payload };
}

async function finalizeQueuedReturn(account: ReturnType<typeof captureSyncAccountContext>, invoiceId: number, operationId: string, committed: CommittedReturn, team: boolean): Promise<InvoiceReturnOutcome> {
  if (committed.payload && team) {
    assertSyncAccountCurrent(account);
    await teamCommandService.submit(INVOICE_ENTITY, invoiceId, "UPDATE", committed.payload, operationId);
    assertSyncAccountCurrent(account);
    const current = (await invoiceRepository.get(invoiceId)) ?? committed.invoice;
    return {
      invoice: current,
      returnDocument: invoiceReturns(current).find((item) => item.operation_id === operationId) ?? committed.returnDocument,
    };
  }
  return { invoice: committed.invoice, returnDocument: committed.returnDocument };
}

export const invoiceService = {
  async post(input: { invoice_type: "purchase" | "sale"; title: string; counterparty_id?: number | null; counterparty?: string | null; invoice_date?: string | null; invoice_number?: string | null; document_code?: string | null; lines: InvoiceCommandLine[] }, options: { proforma?: boolean; quoteId?: number } = {}) {
    const user = accessState.user();
    if (!user) throw new Error("برای ثبت فاکتور وارد حساب شوید.");
    accessState.requireCapability(`invoices.${input.invoice_type}`);
    accessState.requireStorePermission("invoices.post");
    if (input.invoice_type === "purchase") accessState.requireStorePermission("products.purchase_price.view");
    const title = input.title.trim();
    if (!title || title.length > 200) throw new Error("عنوان فاکتور الزامی است.");
    const lines = validateLines(input.lines);
    const account = captureSyncAccountContext();
    const operationId = crypto.randomUUID();
    const invoiceId = options.quoteId ?? createLocalEntityId();
    const now = new Date().toISOString();
    const invoiceDate = validInvoiceIsoDate(input.invoice_date) ? input.invoice_date : todayInvoiceDate();
    const team = isTeamMode();
    if (team && !options.proforma && (!navigator.locks || networkService.isOffline())) throw new Error("TEAM_ONLINE_REQUIRED");
    const result = await localMutationStorage.invoice(async () => {
      assertSyncAccountCurrent(account);
      if (options.quoteId && team && (await queueService.getAll()).some(item => item.entity === INVOICE_ENTITY && item.entityId === options.quoteId)) {
        throw new Error("تبدیل این پیش‌فاکتور در انتظار پاسخ سرور است.");
      }
      const source = options.quoteId ? await invoiceRepository.get(options.quoteId) : undefined;
      if (options.quoteId && !["draft", "proforma", "archived"].includes(source?.status ?? "")) {
        throw new Error("این پیش‌فاکتور قبلاً تبدیل شده یا در دسترس نیست.");
      }
      const products = new Map((await inventoryRepository.getAll()).map((item) => [item.id, item]));
      const snapshots = lines.map((line) => {
        const product = products.get(line.product_id);
        if (!product || product.deleted_at || product.is_hidden) throw new Error("محصول فعال در دسترس نیست.");
        if (line.unit === "pack" && (!product.catalog_product?.is_packaged || product.catalog_product.pack_size !== line.pack_size)) throw new Error("مشخصات بسته با محصول سازگار نیست.");
        const base = line.quantity * (line.pack_size ?? 1);
        const after = options.proforma ? product.quantity : product.quantity + (input.invoice_type === "purchase" ? base : -base);
        if (!Number.isSafeInteger(after) || after < 0) throw new Error("موجودی برای ثبت فروش کافی نیست.");
        assertProductQuantity(after);
        return { product, line: { product_id: product.id, product_name: line.product_name?.trim().slice(0, 200) || product.custom_label || product.catalog_product?.name || `#${product.id}`, quantity: line.quantity, unit: line.unit === "pack" ? "بسته" as const : "عدد" as const, pack_size: line.pack_size, base_quantity: base, unit_price: line.unit_price, line_total: line.quantity * line.unit_price, before_quantity: product.quantity, after_quantity: after } };
      });
      const generatedNumber = nextInvoiceNumber(await invoiceRepository.getAll(), { invoice_type: input.invoice_type, invoice_date: invoiceDate });
      const invoiceNumber = options.proforma ? null : input.invoice_number?.trim() || generatedNumber;
      const documentCode = options.proforma ? null : input.document_code?.trim() || invoiceNumber;
      const payload = { invoice_type: input.invoice_type, title, counterparty_id: input.counterparty_id ?? null, counterparty: input.counterparty?.trim() || null, invoice_date: invoiceDate, invoice_number: invoiceNumber, document_code: documentCode, lines };
      const invoice: Invoice = {
        id: invoiceId,
        invoice_type: input.invoice_type,
        title,
        counterparty_id: input.counterparty_id ?? null,
        counterparty: input.counterparty?.trim() || null,
        status: options.proforma ? "proforma" : "pending",
        inventory_effect: options.proforma ? "not_applied" : "applied",
        total_amount: snapshots.reduce((sum, item) => sum + item.line.line_total, 0),
        invoice_date: invoiceDate,
        invoice_number: invoiceNumber,
        document_code: documentCode,
        actor_user_id: user.id,
        actor_membership_id: user.membership_id ?? null,
        post_operation_id: operationId,
        posted_at: now,
        lines: snapshots.map((item) => item.line),
        returns: [],
      };
      if (!team && !options.proforma) {
        for (const item of snapshots) {
          await inventoryRepository.save({ ...item.product, quantity: item.line.after_quantity, status: stockStatus(item.line.after_quantity, item.product.low_stock_threshold), updated_at: now });
        }
      }
      if (!team || options.proforma) await invoiceRepository.save(invoice);
      if (!options.proforma) {
        await queueService.enqueue(INVOICE_ENTITY, invoiceId, "CREATE", payload, {
          operationId, forceNew: true,
          ...(team ? { executionMode: "team", policyVersion: user.store_policy_version ?? undefined } as const : {}),
        });
      }
      return { invoice, payload };
    });
    if (team && !options.proforma) await teamCommandService.submit(INVOICE_ENTITY, invoiceId, "CREATE", result.payload, operationId);
    assertSyncAccountCurrent(account);
    return (await invoiceRepository.get(invoiceId)) ?? result.invoice;
  },

  async returnItems(invoiceId: number, items: InvoiceReturnItemInput[], options: InvoiceReturnOptions = {}): Promise<InvoiceReturnOutcome> {
    const user = accessState.user();
    if (!user) throw new Error("برای مرجوعی فاکتور وارد حساب شوید.");
    const account = captureSyncAccountContext();
    const team = isTeamMode();
    const queued = team || accessState.canUse("sync");
    const operationId = options.operationId ?? crypto.randomUUID();
    const reason = cleanReason(options.reason, DEFAULT_RETURN_REASON);
    const note = cleanNote(options.note);
    if (team && (!navigator.locks || networkService.isOffline())) throw new Error("TEAM_ONLINE_REQUIRED");
    const now = new Date().toISOString();
    const committed: CommittedReturn = await localMutationStorage.invoice(async () => {
      assertSyncAccountCurrent(account);
      const invoice = await invoiceRepository.get(invoiceId);
      if (!invoice) throw new Error("فاکتور در دسترس نیست.");
      accessState.requireCapability(`invoices.${invoice.invoice_type}`);
      accessState.requireStorePermission("invoices.return");
      const existing = invoiceReturns(invoice).find((item) => item.operation_id === operationId);
      if (existing) return { invoice, returnDocument: existing, payload: null };
      const effect = invoiceInventoryEffect(invoice);
      if (effect === "not_applied") throw new Error("این فاکتور روی موجودی اعمال نشده است و مرجوعی موجودی ندارد.");
      if (effect === "fully_reversed" || invoice.status === "cancelled" || invoice.status === "cancel_pending" || invoice.status === "rejected" || invoice.status === "conflict") {
        throw new Error("این فاکتور قبلاً لغو شده یا همه اقلام آن مرجوع شده است.");
      }
      const requested = resolveRequestedItems(invoice, items);
      return commitLocalReturn({ invoice, requested, reason, note, operationId, clientOccurredAt: options.clientOccurredAt ?? now, mode: "return", team, queued, now });
    });
    return finalizeQueuedReturn(account, invoiceId, operationId, committed, team);
  },

  async cancel(invoiceId: number, options: InvoiceReturnOptions = {}): Promise<InvoiceReturnOutcome> {
    const user = accessState.user();
    if (!user) throw new Error("برای لغو فاکتور وارد حساب شوید.");
    const account = captureSyncAccountContext();
    const team = isTeamMode();
    const queued = team || accessState.canUse("sync");
    const operationId = options.operationId ?? crypto.randomUUID();
    const reason = cleanReason(options.reason, DEFAULT_CANCEL_REASON);
    const note = cleanNote(options.note);
    if (team && (!navigator.locks || networkService.isOffline())) throw new Error("TEAM_ONLINE_REQUIRED");
    const now = new Date().toISOString();
    const committed: CommittedReturn = await localMutationStorage.invoice(async () => {
      assertSyncAccountCurrent(account);
      const invoice = await invoiceRepository.get(invoiceId);
      if (!invoice) throw new Error("فاکتور در دسترس نیست.");
      accessState.requireCapability(`invoices.${invoice.invoice_type}`);
      accessState.requireStorePermission("invoices.cancel");
      const existing = invoiceReturns(invoice).find((item) => item.operation_id === operationId);
      if (existing) return { invoice, returnDocument: existing, payload: null };
      const effect = invoiceInventoryEffect(invoice);
      if (effect === "not_applied") {
        if (invoice.status === "cancelled") throw new Error("این فاکتور قبلاً لغو شده است.");
        if (!["draft", "proforma", "archived"].includes(invoice.status)) throw new Error("این فاکتور قابل لغو محلی نیست.");
        const voidLines: InvoiceReturnLine[] = invoice.lines
          .filter((line): line is InvoiceLine & { product_id: number } => line.product_id != null)
          .slice()
          .sort((first, second) => first.product_id - second.product_id)
          .map((line) => ({
            invoice_line_id: line.id,
            product_id: line.product_id,
            product_name: line.product_name,
            quantity: Math.max(0, line.base_quantity),
            before_quantity: 0,
            after_quantity: 0,
            delta: 0,
          }));
        const returnDocument: InvoiceReturn = {
          id: createLocalEntityId(),
          invoice_id: invoice.id,
          operation_id: operationId,
          document_code: nextLocalReturnDocumentCode(invoice, "void"),
          kind: "void",
          status: "applied",
          reason,
          note,
          actor_user_id: user.id,
          actor_membership_id: user.membership_id ?? null,
          client_occurred_at: options.clientOccurredAt ?? now,
          created_at: now,
          lines: voidLines,
          error: null,
          previous_status: invoice.status,
          previous_inventory_effect: effect,
        };
        const nextInvoice: Invoice = {
          ...invoice,
          status: "cancelled",
          inventory_effect: "not_applied",
          returns: [...invoiceReturns(invoice), returnDocument],
          cancel_operation_id: operationId,
          cancelled_at: now,
        };
        await invoiceRepository.save(nextInvoice);
        return { invoice: nextInvoice, returnDocument, payload: null };
      }
      if (effect === "fully_reversed" || ["cancelled", "cancel_pending", "rejected", "conflict"].includes(invoice.status)) {
        throw new Error("این فاکتور قبلاً لغو شده است.");
      }
      const requested = invoice.lines
        .filter((line): line is InvoiceLine & { product_id: number } => line.product_id != null && lineRemainingBase(line) > 0)
        .slice()
        .sort((first, second) => first.product_id - second.product_id)
        .map((line) => ({ line, base_quantity: lineRemainingBase(line) }));
      if (!requested.length) throw new Error("این فاکتور قبلاً لغو شده است.");
      return commitLocalReturn({ invoice, requested, reason, note, operationId, clientOccurredAt: options.clientOccurredAt ?? now, mode: "cancel", team, queued, now });
    });
    return finalizeQueuedReturn(account, invoiceId, operationId, committed, team);
  },
};
