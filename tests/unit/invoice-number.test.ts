import { describe, expect, it } from "vitest";
import {
  invoiceDateText,
  invoiceFiscalYear,
  invoiceNumberFromSequence,
  invoicePageIdentifier,
  invoiceSerial,
  nextInvoiceNumber,
  toPersianDigits,
  validInvoiceIsoDate,
} from "@/features/invoices/invoice-number";
import { amountInPersianWords, numberToPersianWords } from "@/shared/lib/money/persian-number-words";
import type { Invoice } from "@/features/invoices/types";

const base: Invoice = {
  id: 1, invoice_type: "sale", title: "فروش تست", counterparty: null, status: "accepted",
  total_amount: 100, actor_user_id: 1, actor_membership_id: null, post_operation_id: "op",
  posted_at: "2025-03-21T08:00:00Z", lines: [],
};

describe("invoice serials and page identifiers", () => {
  it("accepts a user-edited sequence while preserving the generated book prefix", () => {
    expect(invoiceNumberFromSequence("1405-ف-0001", "۴۲")).toBe("1405-ف-0042");
    expect(() => invoiceNumberFromSequence("1405-ف-0001", "42A")).toThrow("فقط شامل رقم");
    expect(invoiceSerial({ ...base, invoice_number: "1405-ف-0042", document_code: "SALE-42" })).toBe("SALE-42");
  });
  it("uses the Jalali fiscal year and accepts Persian or Gregorian input dates", () => {
    expect(invoiceDateText({ invoice_date: "2025-03-21", posted_at: "2025-01-01T00:00:00Z" })).toBe("۱۴۰۴/۰۱/۰۱");
    expect(invoiceFiscalYear({ invoice_date: "2025-03-21", posted_at: "2025-01-01T00:00:00Z" })).toBe("1404");
    expect(invoiceDateText({ invoice_date: null, posted_at: "2025-03-20T12:00:00Z" })).toBe("۱۴۰۳/۱۲/۳۰");
  });

  it("starts sequential serials at 0001 per fiscal year and invoice type", () => {
    expect(nextInvoiceNumber([], { invoice_type: "sale", invoice_date: "2025-03-21" })).toBe("1404-ف-0001");
    expect(nextInvoiceNumber([], { invoice_type: "purchase", invoice_date: "2025-03-21" })).toBe("1404-خ-0001");
    const existing: Invoice[] = [
      { ...base, id: 10, invoice_number: "1404-ف-0001", invoice_date: "2025-03-21" },
      { ...base, id: 11, invoice_number: "1404-ف-0007", invoice_date: "2025-03-21" },
      { ...base, id: 12, invoice_type: "purchase", invoice_number: "1404-خ-0009", invoice_date: "2025-03-21" },
      { ...base, id: 13, invoice_number: "1403-ف-0020", invoice_date: "2025-03-20" },
      { ...base, id: 14, invoice_date: "2025-03-21" },
      { ...base, id: 15, invoice_number: "1404-ف-ق12", invoice_date: "2025-03-21" },
    ];
    expect(nextInvoiceNumber(existing, { invoice_type: "sale", invoice_date: "2025-03-21" })).toBe("1404-ف-0008");
    expect(nextInvoiceNumber(existing, { invoice_type: "purchase", invoice_date: "2025-03-21" })).toBe("1404-خ-0010");
    expect(nextInvoiceNumber(existing, { invoice_type: "sale", invoice_date: "2026-03-21" })).toBe("1405-ف-0001");
  });

  it("keeps stored serials, marks drafts and proformas, and gives legacy rows a unique deterministic serial", () => {
    expect(invoiceSerial({ ...base, invoice_number: "1404-ف-0042", invoice_date: "2025-03-21" })).toBe("1404-ف-0042");
    expect(invoiceSerial({ ...base, status: "draft", invoice_date: "2025-03-21" })).toContain("پیش‌نویس");
    expect(invoiceSerial({ ...base, status: "proforma", invoice_date: "2025-03-21" })).toBe("1404-ف-پ000001");
    const legacy = invoiceSerial({ ...base, id: 987654321, invoice_date: "2025-03-21" });
    expect(legacy).toBe("1404-ف-ق987654321");
    expect(invoiceSerial({ ...base, id: 987654321, invoice_date: "2025-03-21" })).toBe(legacy);
    expect(invoiceSerial({ ...base, id: 123456789, invoice_date: "2025-03-21" })).not.toBe(legacy);
  });

  it("builds unique page identifiers and prints Persian digits", () => {
    expect(invoicePageIdentifier("1404-ف-0001", 2)).toBe("1404-ف-0001/2");
    expect(toPersianDigits("1404-ف-0001/2")).toBe("۱۴۰۴-ف-۰۰۰۱/۲");
  });

  it("rejects impossible ISO dates and invalid proforma ids do not collide", () => {
    expect(validInvoiceIsoDate("2024-02-29")).toBe(true);
    expect(validInvoiceIsoDate("2025-02-29")).toBe(false);
    expect(validInvoiceIsoDate("2025-13-01")).toBe(false);
    expect(validInvoiceIsoDate("1404/01/01")).toBe(false);
    expect(invoiceDateText({ invoice_date: "2025-02-29", posted_at: "2025-03-21T08:00:00Z" })).toBe("۱۴۰۴/۰۱/۰۱");
    expect(invoiceSerial({ ...base, id: 1, status: "proforma", invoice_date: "2025-03-21" })).toBe("1404-ف-پ000001");
    expect(invoiceSerial({ ...base, id: 1_000_001, status: "proforma", invoice_date: "2025-03-21" })).toBe("1404-ف-پ1000001");
  });
});

describe("Persian amount in words", () => {
  it("handles zero, teens, hundreds, thousands and billions", () => {
    expect(numberToPersianWords(0)).toBe("صفر");
    expect(numberToPersianWords(1)).toBe("یک");
    expect(numberToPersianWords(19)).toBe("نوزده");
    expect(numberToPersianWords(20)).toBe("بیست");
    expect(numberToPersianWords(100)).toBe("صد");
    expect(numberToPersianWords(1200)).toBe("یک هزار و دویست");
    expect(numberToPersianWords(1234567)).toBe("یک میلیون و دویست و سی و چهار هزار و پانصد و شصت و هفت");
    expect(numberToPersianWords(1000000000)).toBe("یک میلیارد");
    expect(amountInPersianWords(1200, "تومان")).toBe("یک هزار و دویست تومان");
  });

  it("rejects non-integer unsafe values", () => {
    expect(() => numberToPersianWords(12.5)).toThrow("NUMBER_NOT_SAFE_INTEGER");
    expect(() => numberToPersianWords(Number.MAX_SAFE_INTEGER + 1)).toThrow("NUMBER_NOT_SAFE_INTEGER");
  });
});
