import { formatJalaliDate, formatJalaliDateOnly, normalizeDateDigits } from "@/shared/lib/date/jalali";
import type { Invoice } from "./types";

const TYPE_CODE = { sale: "ف", purchase: "خ" } as const;
const SERIAL_PATTERN = /^(\d{4})-([فخ])-(\d{4,})$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function toPersianDigits(value: string | number) {
  return String(value).replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
}

/** Accepts only real calendar dates in `YYYY-MM-DD` form. */
export function validInvoiceIsoDate(value: string | null | undefined): value is string {
  const match = value ? ISO_DATE_PATTERN.exec(value) : null;
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The printed invoice date. New invoices persist an ISO date so it stays
 * stable; legacy rows fall back to the Tehran date of their posting time.
 */
export function invoiceDateText(invoice: Pick<Invoice, "invoice_date" | "posted_at">) {
  if (validInvoiceIsoDate(invoice.invoice_date)) {
    return formatJalaliDateOnly(invoice.invoice_date);
  }
  return formatJalaliDate(invoice.posted_at);
}

export function invoiceFiscalYear(invoice: Pick<Invoice, "invoice_date" | "posted_at">) {
  return normalizeDateDigits(invoiceDateText(invoice)).split("/")[0] ?? "";
}

/** Today's civil date in Tehran as an ISO `YYYY-MM-DD` value. */
export function todayInvoiceDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Sequential serial numbers start at 0001 in each fiscal year and are kept
 * separate for sale and purchase books, mirroring Iranian invoice books.
 */
export function nextInvoiceNumber(
  existing: Invoice[],
  input: { invoice_type: Invoice["invoice_type"]; invoice_date: string },
) {
  const year = normalizeDateDigits(formatJalaliDateOnly(input.invoice_date)).split("/")[0] ?? "";
  const code = TYPE_CODE[input.invoice_type];
  const prefix = `${year}-${code}-`;
  let maximum = 0;
  for (const invoice of existing) {
    const value = invoice.invoice_number?.trim();
    if (!value) continue;
    const match = SERIAL_PATTERN.exec(value);
    if (!match || match[1] !== year || match[2] !== code) continue;
    const sequence = Number(match[3]);
    if (Number.isSafeInteger(sequence) && sequence > maximum) maximum = sequence;
  }
  return `${prefix}${String(maximum + 1).padStart(4, "0")}`;
}

export function invoiceNumberFromSequence(generated: string, sequence: string) {
  const normalized = sequence.replace(/[\u06f0-\u06f9]/g, digit => String("\u06f0\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7\u06f8\u06f9".indexOf(digit))).trim();
  if (!/^\d{1,12}$/.test(normalized)) throw new Error("شماره فاکتور باید فقط شامل رقم باشد.");
  const prefix = generated.slice(0, generated.lastIndexOf("-") + 1);
  return `${prefix}${normalized.padStart(4, "0")}`;
}

/**
 * Resolves a serial that is unique for old and new invoices alike. Stored
 * serials are never rewritten, so cancelled invoices keep their number.
 * Legacy rows that predate numbering receive a deterministic `ق` serial
 * derived from their durable entity id, which cannot collide with the
 * sequential numeric range used by new invoices.
 */
export function invoiceSerial(invoice: Invoice) {
  const documentCode = invoice.document_code?.trim();
  if (documentCode) return documentCode;
  const stored = invoice.invoice_number?.trim();
  if (stored) return stored;
  const year = invoiceFiscalYear(invoice);
  const code = TYPE_CODE[invoice.invoice_type];
  if (invoice.status === "draft") return `${year}-${code}-پیش‌نویس`;
  if (invoice.status === "proforma") return `${year}-${code}-پ${String(invoice.id).padStart(6, "0")}`;
  return `${year}-${code}-ق${invoice.id}`;
}

/** Unique identifier for a single printed page of an invoice. */
export function invoicePageIdentifier(serial: string, page: number) {
  return `${serial}/${page}`;
}
