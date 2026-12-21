import { accessState } from "@/shared/access/access-state";
import { createLocalEntityId } from "@/shared/lib/infrastructure/storage/local-entity-id";
import { localMutationStorage } from "@/shared/lib/infrastructure/storage/local-mutation-storage";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { invoiceRepository } from "./invoice-repository";
import { nextInvoiceNumber, todayInvoiceDate, validInvoiceIsoDate } from "./invoice-number";
import type { Invoice, InvoiceLine } from "./types";

type DocumentLine = Pick<InvoiceLine, "product_id" | "product_name" | "quantity" | "unit" | "pack_size" | "unit_price">;
type DocumentInput = Pick<Invoice, "invoice_type" | "title" | "counterparty" | "counterparty_id"> & {
  invoice_date?: string | null;
  invoice_number?: string | null;
  document_code?: string | null;
  lines: DocumentLine[];
};

export function validDocumentLine(line: DocumentLine) {
  return Boolean(line.product_name.trim()) && Number.isSafeInteger(line.quantity) && line.quantity > 0
    && line.unit_price !== null && Number.isSafeInteger(line.unit_price) && line.unit_price >= 0
    && Number.isSafeInteger(line.quantity * line.unit_price);
}

export function standaloneInvoice(input: DocumentInput, status: "draft" | "archived"): Invoice {
  accessState.requireCapability(`invoices.${input.invoice_type}`);
  accessState.requireStorePermission("invoices.view");
  accessState.requireStorePermission(input.invoice_type === "purchase" ? "products.purchase_price.view" : "products.sale_price.view");
  if (status === "archived") accessState.requireStorePermission("invoices.post");
  const account = captureSyncAccountContext();
  const title = input.title.trim() || (status === "draft" ? "پیش‌نویس فاکتور" : "");
  if (!title || title.length > 200 || !input.lines.length || input.lines.length > 100 || !input.lines.every(validDocumentLine)) {
    throw new Error("عنوان و ردیف‌های سند را بررسی کنید. شرح، تعداد و قیمت ردیف‌ها باید معتبر باشند.");
  }
  const lines = input.lines.map(line => ({
    ...line,
    product_name: line.product_name.trim(),
    base_quantity: line.quantity * (line.pack_size ?? 1),
    line_total: line.quantity * line.unit_price!,
    before_quantity: 0,
    after_quantity: 0,
  }));
  const total = lines.reduce((sum, line) => sum + line.line_total, 0);
  if (!Number.isSafeInteger(total)) throw new Error("جمع فاکتور خارج از محدودهٔ مجاز است.");
  const id = createLocalEntityId();
  const invoiceDate = validInvoiceIsoDate(input.invoice_date) ? input.invoice_date : todayInvoiceDate();
  return {
    ...input, title, id, status, lines,
    inventory_effect: "not_applied",
    returns: [],
    invoice_date: invoiceDate,
    invoice_number: input.invoice_number ?? null,
    total_amount: total,
    local_user_id: account.actorUserId,
    local_store_id: account.storeId,
    actor_user_id: account.actorUserId,
    actor_membership_id: accessState.user()?.membership_id ?? null,
    post_operation_id: "",
    posted_at: new Date().toISOString(),
  };
}

export async function archiveInvoice(input: DocumentInput) {
  const account = captureSyncAccountContext();
  const invoice = await localMutationStorage.invoice(async () => {
    assertSyncAccountCurrent(account);
    const existing = await invoiceRepository.getAll();
    const invoiceDate = validInvoiceIsoDate(input.invoice_date) ? input.invoice_date : todayInvoiceDate();
    const created = standaloneInvoice({
      ...input,
      invoice_date: invoiceDate,
      invoice_number: input.invoice_number ?? nextInvoiceNumber(existing, { invoice_type: input.invoice_type, invoice_date: invoiceDate }),
      document_code: input.document_code ?? input.invoice_number ?? nextInvoiceNumber(existing, { invoice_type: input.invoice_type, invoice_date: invoiceDate }),
    }, "archived");
    await invoiceRepository.save(created);
    return created;
  });
  assertSyncAccountCurrent(account);
  return invoice;
}

export async function saveInvoiceDraft(input: DocumentInput, draftId?: number) {
  const account = captureSyncAccountContext();
  const invoice = await localMutationStorage.invoice(async () => {
    assertSyncAccountCurrent(account);
    const existing = await invoiceRepository.getAll();
    const invoiceDate = validInvoiceIsoDate(input.invoice_date) ? input.invoice_date : todayInvoiceDate();
    const previous = draftId == null ? undefined : await invoiceRepository.get(draftId);
    if (previous && previous.status !== "draft") throw new Error("فقط پیش‌نویس قابل بازنویسی است.");
    const created = standaloneInvoice({
      ...input,
      invoice_date: invoiceDate,
      invoice_number: input.invoice_number ?? previous?.invoice_number ?? nextInvoiceNumber(existing, { invoice_type: input.invoice_type, invoice_date: invoiceDate }),
      document_code: input.document_code ?? previous?.document_code ?? input.invoice_number ?? previous?.invoice_number ?? nextInvoiceNumber(existing, { invoice_type: input.invoice_type, invoice_date: invoiceDate }),
    }, "draft");
    if (previous) created.id = previous.id;
    await invoiceRepository.save(created);
    return created;
  });
  assertSyncAccountCurrent(account);
  return invoice;
}
