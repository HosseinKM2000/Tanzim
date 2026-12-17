import { apiFetch } from "@/shared/api/client";
import { toast } from "sonner";
import { assertSyncAccountCurrent } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { buildInvoiceDocument, invoiceFileName } from "./invoice-document";
import { createInvoicePdf } from "./invoice-pdf";
import { currencyUnitLabel } from "@/shared/lib/currency";
import type { Invoice } from "./types";

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const number = (value: number) => new Intl.NumberFormat("fa-IR").format(value);

function customerDocument(invoice: Invoice, receipt: boolean) {
  const document = buildInvoiceDocument(invoice);
  if (receipt && invoice.status !== "proforma") document.typeLabel = invoice.invoice_type === "sale" ? "رسید فروش کالا" : "رسید خرید کالا";
  return document;
}
async function pdf(invoice: Invoice, receipt: boolean) {
  const document = customerDocument(invoice, receipt);
  const file = await createInvoicePdf(document);
  assertSyncAccountCurrent(document.account);
  return { document, file };
}

export const invoiceOutput = {
  async spreadsheet(invoice: Invoice) {
    const doc = customerDocument(invoice, false);
    const [{ workbookToBytes }, { createWorkbook, addWorksheet }, { setCell }] = await Promise.all([
      import("@office-kit/xlsx/io"), import("@office-kit/xlsx/workbook"), import("@office-kit/xlsx/worksheet"),
    ]);
    const workbook = createWorkbook();
    const sheet = addWorksheet(workbook, "فاکتور");
    const unitLabel = currencyUnitLabel();
    const rows = [
      [doc.typeLabel, doc.title, doc.reference, doc.postedAt, doc.counterparty ?? ""],
      ["شرح کالا", "تعداد", "واحد", `قیمت واحد (${unitLabel})`, `جمع (${unitLabel})`],
      ...doc.lines.map(line => [line.product, line.quantity, line.unit, line.unitPrice, line.total]),
      [`جمع کل (${unitLabel})`, doc.total],
    ];
    rows.forEach((row, i) => row.forEach((cell, j) => setCell(sheet, i + 1, j + 1, cell)));
    const bytes = await workbookToBytes(workbook);
    assertSyncAccountCurrent(doc.account);
    const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const url = URL.createObjectURL(new Blob([data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `invoice-${doc.id}.xlsx`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  },
  async link(invoice: Invoice, receipt = false) {
    const doc = customerDocument(invoice, receipt);
    const result = await apiFetch<{path: string}>(`/invoices/${invoice.id}/share`, { method: "POST" });
    assertSyncAccountCurrent(doc.account);
    const url = new URL(result.path + (receipt ? "?receipt=true" : ""), location.origin).href;
    if (navigator.share) {
      try { await navigator.share({ title: doc.title, text: "صادرشده با تنظیم — tanzimapp.ir", url }); return; }
      catch (e) { if (e instanceof DOMException && e.name === "AbortError") return; }
    }
    await navigator.clipboard.writeText(url);
    toast.success("لینک هفت‌روزهٔ مشتری کپی شد.");
  },
  async download(invoice: Invoice, receipt = false) {
    const { document, file } = await pdf(invoice, receipt);
    const url = URL.createObjectURL(file); const anchor = window.document.createElement("a");
    anchor.href = url; anchor.download = invoiceFileName(document); anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 0);
  },
  async share(invoice: Invoice, receipt = false) {
    const { document, file } = await pdf(invoice, receipt);
    if (!navigator.share || !navigator.canShare?.({ files: [file] })) throw new Error("اشتراک‌گذاری فایل در این دستگاه پشتیبانی نمی‌شود؛ PDF را دریافت کنید.");
    try { await navigator.share({ files: [file], title: document.title }); }
    catch (error) { if (!(error instanceof DOMException && error.name === "AbortError")) throw error; }
  },
  print(invoice: Invoice, receipt = false) {
    const document = customerDocument(invoice, receipt);
    const frame = window.document.createElement("iframe"); frame.hidden = true; window.document.body.append(frame);
    const watermark = document.cancelled ? '<div class="watermark">باطل‌شده</div>' : "";
    const rows = document.lines.map((line) => `<tr><td>${escape(line.product)}</td><td>${number(line.quantity)} ${escape(line.unit)}</td><td>${number(line.unitPrice)}</td><td>${number(line.total)}</td></tr>`).join("");
    const unitLabel = currencyUnitLabel();
    frame.contentDocument!.write(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><style>@font-face{font-family:Vazirmatn;src:url('/fonts/vazirmatn/Vazirmatn-Variable.woff2')}@page{size:A4;margin:16mm}body{font-family:Vazirmatn;color:#172b38}.store{margin:0 0 6px;font-size:24px}table{width:100%;border-collapse:collapse}thead{display:table-header-group}th,td{padding:8px;border:1px solid #ccd7de;text-align:right;overflow-wrap:anywhere}.total{font-weight:700;margin-top:18px}.watermark{position:fixed;inset:40% 0;text-align:center;transform:rotate(-32deg);font-size:72px;color:#b4231830;font-weight:800}.local{color:#9a5a00}.brand-footer{margin-top:32px;padding-top:12px;border-top:1px solid #e2e8f0;text-align:center;font-size:12px;color:#64748b}</style></head><body>${watermark}<h2 class="store">${escape(document.storeName)}</h2><h1>${escape(document.typeLabel)}</h1><p>${escape(document.title)} — ${escape(document.postedAt)}</p><p>شناسه: ${escape(document.reference)}</p>${document.counterparty ? `<p>طرف حساب: ${escape(document.counterparty)}</p>` : ""}${document.localOnly ? '<p class="local">ذخیره‌شده روی این دستگاه</p>' : ""}<table><thead><tr><th>شرح کالا</th><th>تعداد</th><th>فی</th><th>مبلغ</th></tr></thead><tbody>${rows}</tbody></table><p class="total">جمع کل: ${number(document.total)} ${unitLabel}</p><footer class="brand-footer">صادرشده با تنظیم — tanzimapp.ir</footer></body></html>`);
    frame.contentDocument!.close(); assertSyncAccountCurrent(document.account);
    frame.contentWindow?.addEventListener("afterprint", () => frame.remove(), { once: true });
    setTimeout(() => { frame.contentWindow?.focus(); frame.contentWindow?.print(); }, 100);
  },
};
