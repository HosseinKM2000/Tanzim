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
import type { Invoice, InvoiceCommandLine } from "./types";
import { assertProductQuantity } from "@/features/app/inventory/domain/inventory-quantity";

export const INVOICE_ENTITY = "invoice";

function status(quantity: number, threshold: number) {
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
      const invoice: Invoice = { id: invoiceId, invoice_type: input.invoice_type, title, counterparty_id: input.counterparty_id ?? null, counterparty: input.counterparty?.trim() || null, status: options.proforma ? "proforma" : "pending", total_amount: snapshots.reduce((sum, item) => sum + item.line.line_total, 0), invoice_date: invoiceDate, invoice_number: invoiceNumber, document_code: documentCode, actor_user_id: user.id, actor_membership_id: user.membership_id ?? null, post_operation_id: operationId, posted_at: now, lines: snapshots.map((item) => item.line) };
      if (!team && !options.proforma) {
        for (const item of snapshots) {
          await inventoryRepository.save({ ...item.product, quantity: item.line.after_quantity, status: status(item.line.after_quantity, item.product.low_stock_threshold), updated_at: now });
        }
      }
      if (!team || options.proforma) await invoiceRepository.save(invoice);
      if (!options.proforma) {
        await queueService.enqueue(INVOICE_ENTITY, invoiceId, "CREATE", payload, { operationId, forceNew: true,
          ...(team ? { executionMode: "team", policyVersion: user.store_policy_version ?? undefined } as const : {}) });
      }
      return { invoice, payload };
    });
    if (team && !options.proforma) await teamCommandService.submit(INVOICE_ENTITY, invoiceId, "CREATE", result.payload, operationId);
    assertSyncAccountCurrent(account);
    return (await invoiceRepository.get(invoiceId)) ?? result.invoice;
  },

  async returnItems(invoiceId: number, requested: Array<{ product_id: number; quantity: number }>) {
    const user = accessState.user();
    if (!user) throw new Error("وارد حساب شوید.");
    const account = captureSyncAccountContext();
    const team = isTeamMode();
    const operationId = crypto.randomUUID();
    if (team && (!navigator.locks || networkService.isOffline())) throw new Error("TEAM_ONLINE_REQUIRED");
    const payload = await localMutationStorage.invoice(async () => {
      assertSyncAccountCurrent(account);
      const invoice = await invoiceRepository.get(invoiceId);
      if (!invoice) throw new Error("فاکتور در دسترس نیست.");
      accessState.requireCapability(`invoices.${invoice.invoice_type}`);
      accessState.requireStorePermission("invoices.cancel");
      if (!["accepted", "pending"].includes(invoice.status)) throw new Error("این فاکتور قبلاً لغو شده یا قابل برگشت نیست.");
      const requestedByProduct = new Map(requested.map(item => [item.product_id, item.quantity]));
      if (!requested.length || requestedByProduct.size !== requested.length) throw new Error("حداقل یک قلم معتبر برای برگشت انتخاب کنید.");
      const effects: Array<{ product: Awaited<ReturnType<typeof inventoryRepository.get>> & {}; before: number; after: number }> = [];
      const nextLines = invoice.lines.map(line => ({ ...line }));
      for (const line of invoice.lines) {
        const quantity = line.product_id == null ? undefined : requestedByProduct.get(line.product_id);
        if (quantity == null) continue;
        if (line.product_id == null) throw new Error("محصول فاکتور در دسترس نیست.");
        if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error("تعداد برگشتی باید عدد صحیح مثبت باشد.");
        const returnBase = quantity * (line.pack_size ?? 1);
        const remainingBase = line.base_quantity - (line.returned_base_quantity ?? 0);
        if (returnBase > remainingBase) throw new Error("تعداد برگشتی بیشتر از مقدار باقی‌مانده فاکتور است.");
        const product = await inventoryRepository.get(line.product_id);
        if (!product) throw new Error("محصول فاکتور در دسترس نیست.");
        const after = product.quantity + (invoice.invoice_type === "purchase" ? -returnBase : returnBase);
        if (after < 0) throw new Error("موجودی برای برگشت فاکتور خرید کافی نیست.");
        assertProductQuantity(after);
        effects.push({ product, before: product.quantity, after });
        const nextLine = nextLines.find(item => item.product_id === line.product_id)!;
        nextLine.returned_base_quantity = (line.returned_base_quantity ?? 0) + returnBase;
      }
      if (effects.length !== requested.length) throw new Error("قلم انتخاب‌شده در فاکتور وجود ندارد.");
      const fullyReturned = nextLines.every(line => (line.returned_base_quantity ?? 0) >= line.base_quantity);
      const payload = { action: "return", items: requested.map(item => {
        const line = invoice.lines.find(value => value.product_id === item.product_id)!;
        return { product_id: item.product_id, base_quantity: item.quantity * (line.pack_size ?? 1) };
      }), effects: effects.map((value) => ({ product_id: value.product.id, before: value.before, after: value.after })) };
      if (!team) {
        const now = new Date().toISOString();
        for (const effect of effects) {
          await inventoryRepository.save({ ...effect.product, quantity: effect.after, status: status(effect.after, effect.product.low_stock_threshold), updated_at: now });
        }
      }
      await invoiceRepository.save({ ...invoice, lines: nextLines, status: team || accessState.canUse("sync") ? "cancel_pending" : fullyReturned ? "cancelled" : "accepted", cancel_operation_id: operationId, cancel_effects: payload.effects, return_previous_lines: invoice.lines });
      await queueService.enqueue(INVOICE_ENTITY, invoiceId, "UPDATE", payload, { operationId, forceNew: true,
        ...(team ? { executionMode: "team", policyVersion: user.store_policy_version ?? undefined } as const : {}) });
      return payload;
    });
    if (team) await teamCommandService.submit(INVOICE_ENTITY, invoiceId, "UPDATE", payload, operationId);
  },

  async cancel(invoiceId: number) {
    const invoice = await invoiceRepository.get(invoiceId);
    if (!invoice) throw new Error("فاکتور در دسترس نیست.");
    return this.returnItems(invoiceId, invoice.lines.filter(line => line.product_id != null).map(line => ({
      product_id: line.product_id!,
      quantity: (line.base_quantity - (line.returned_base_quantity ?? 0)) / (line.pack_size ?? 1),
    })));
  },
};
