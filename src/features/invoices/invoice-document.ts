import { accessState } from "@/shared/access/access-state";
import { formatJalaliDateTime } from "@/shared/lib/date/jalali";
import { captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import type { Invoice } from "./types";
import { canonicalToDisplay, priceUnitLabel } from "@/shared/lib/money/money";
import { amountInPersianWords } from "@/shared/lib/money/persian-number-words";
import { invoiceDateText, invoiceSerial, toPersianDigits } from "./invoice-number";

export type InvoiceDocument = {
  id: number;
  storeName: string;
  invoiceAddress?: string;
  invoiceAccount?: string;
  typeLabel: string;
  statusNote: string | null;
  reference: string;
  serial: string;
  serialDisplay: string;
  invoiceDate: string;
  postedAt: string;
  title: string;
  counterparty: string | null;
  cancelled: boolean;
  localOnly: boolean;
  total: number;
  totalInWords: string;
  currencyLabel: string;
  lines: Array<{ product: string; quantity: number; unit: string; unitPrice: number; total: number }>;
  account: ReturnType<typeof captureSyncAccountContext>;
};

export function buildInvoiceDocument(invoice: Invoice): InvoiceDocument {
  accessState.requireCapability(invoice.invoice_type === "purchase" ? "invoices.purchase" : "invoices.sale");
  accessState.requireStorePermission("invoices.view");
  accessState.requireStorePermission(invoice.invoice_type === "purchase" ? "products.purchase_price.view" : "products.sale_price.view");
  const account = captureSyncAccountContext();
  const storeName = accessState.user()?.store_name?.trim() || accessState.user()?.username || "تنظیم";
  if (invoice.local_user_id !== account.actorUserId || invoice.local_store_id !== account.storeId) throw new Error("INVOICE_SCOPE_MISMATCH");
  const localOnly = invoice.status === "pending" && accessState.user()?.store_operating_mode === "solo";
  if (!["draft", "archived", "proforma", "accepted", "cancelled", "cancel_pending"].includes(invoice.status) && !localOnly) throw new Error("این فاکتور هنوز سند نهایی قابل ارائه ندارد.");
  const typeLabel = invoice.invoice_type === "purchase" ? "فاکتور خرید" : "فاکتور فروش";
  const statusNote = invoice.status === "cancelled" ? "باطل‌شده"
    : invoice.status === "cancel_pending" ? "در انتظار ثبت لغو"
    : invoice.status === "archived" ? "بدون تغییر موجودی"
    : localOnly ? "ذخیره‌شده روی این دستگاه"
    : invoice.status === "draft" ? "پیش‌نویس"
    : invoice.status === "proforma" ? "پیش‌فاکتور"
    : invoice.inventory_effect === "partially_reversed" ? "مرجوعی جزئی"
    : null;
  if (invoice.total_amount == null || invoice.lines.some((line) => line.unit_price == null || line.line_total == null)) {
    throw new Error("قیمت‌های این فاکتور برای شما قابل مشاهده نیست.");
  }
  const total = canonicalToDisplay(invoice.total_amount);
  const currencyLabel = priceUnitLabel();
  const serial = invoiceSerial(invoice);
  return {
    id: invoice.id,
    storeName,
    invoiceAddress: accessState.user()?.invoice_address?.trim() || undefined,
    invoiceAccount: accessState.user()?.invoice_account?.trim() || undefined,
    typeLabel,
    statusNote,
    reference: invoice.post_operation_id || String(invoice.id),
    serial,
    serialDisplay: toPersianDigits(serial),
    invoiceDate: invoiceDateText(invoice),
    postedAt: formatJalaliDateTime(invoice.posted_at),
    title: invoice.title,
    counterparty: invoice.counterparty,
    cancelled: invoice.status === "cancelled",
    localOnly,
    total,
    totalInWords: amountInPersianWords(total, currencyLabel),
    currencyLabel,
    lines: invoice.lines.map((line) => ({ product: line.product_name, quantity: line.quantity, unit: line.unit, unitPrice: canonicalToDisplay(line.unit_price!), total: canonicalToDisplay(line.line_total!) })),
    account,
  };
}

export function invoiceFileName(document: InvoiceDocument) {
  return `invoice-${document.id}.pdf`;
}
