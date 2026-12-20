import { apiFetch } from "@/shared/api/client";
import { toast } from "sonner";
import { assertSyncAccountCurrent } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { buildInvoiceDocument, invoiceFileName } from "./invoice-document";
import { createInvoicePdf, renderInvoicePages } from "./invoice-template-pdf";
import type { Invoice } from "./types";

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
    const rows = [
      [doc.typeLabel, doc.serialDisplay, doc.invoiceDate, doc.title, doc.counterparty ?? ""],
      ["ردیف", "شرح کالا / خدمات", "تعداد", "واحد", `قیمت واحد (${doc.currencyLabel})`, `جمع (${doc.currencyLabel})`],
      ...doc.lines.map((line, index) => [index + 1, line.product, line.quantity, line.unit, line.unitPrice, line.total]),
      [`جمع کل (${doc.currencyLabel})`, doc.total],
      ["مبلغ به حروف", doc.totalInWords],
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
  async print(invoice: Invoice, receipt = false) {
    const document = customerDocument(invoice, receipt);
    const pages = await renderInvoicePages(document);
    assertSyncAccountCurrent(document.account);
    const images = pages.map((page) => `<img alt="" src="${page.toDataURL("image/png")}">`).join("");
    const frame = window.document.createElement("iframe"); frame.hidden = true; window.document.body.append(frame);
    frame.contentDocument!.write(`<!doctype html><html dir="rtl" lang="fa"><head><meta charset="utf-8"><style>
      @page{size:A4;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}img{display:block;width:210mm;height:297mm;object-fit:fill;break-after:page}img:last-child{break-after:auto}
    </style></head><body>
      ${images}
    </body></html>`);
    frame.contentDocument!.close(); assertSyncAccountCurrent(document.account);
    frame.contentWindow?.addEventListener("afterprint", () => frame.remove(), { once: true });
    setTimeout(() => { frame.contentWindow?.focus(); frame.contentWindow?.print(); }, 100);
  },
};
