import { apiFetch } from "@/shared/api/client";
import { toast } from "sonner";
import { assertSyncAccountCurrent } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { buildInvoiceDocument, invoiceFileName } from "./invoice-document";
import { createInvoicePdf } from "./invoice-pdf";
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
  print(invoice: Invoice, receipt = false) {
    const document = customerDocument(invoice, receipt);
    const frame = window.document.createElement("iframe"); frame.hidden = true; window.document.body.append(frame);
    const rows = document.lines.map((line, index) => `<tr><td>${number(index + 1)}</td><td>${escape(line.product)}</td><td>${number(line.quantity)} ${escape(line.unit)}</td><td>${number(line.unitPrice)}</td><td>${number(line.total)}</td></tr>`).join("");
    const watermark = document.cancelled ? '<div class="watermark">باطل‌شده</div>' : "";
    const statusNote = document.statusNote ? ` · ${escape(document.statusNote)}` : "";
    frame.contentDocument!.write(`<!doctype html><html dir="rtl" lang="fa"><head><meta charset="utf-8"><style>
      @font-face{font-family:Vazirmatn;src:url('/fonts/vazirmatn/Vazirmatn-Variable.woff2') format('woff2')}
      @page{size:A4;margin:14mm}
      *{box-sizing:border-box}
      body{font-family:Vazirmatn,sans-serif;color:#1c2340;margin:0;padding:18px;border:3px solid #25307d;border-radius:18px}
      .title{text-align:center;color:#25307d;font-size:30px;font-weight:800;margin:0 0 10px}
      .serial{display:table;margin:0 auto 12px;padding:6px 26px;border-radius:999px;color:#fff;background:#25307d;font-size:16px;font-weight:700}
      .meta{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:13px;margin-bottom:10px}
      .meta b{color:#25307d}
      .account{display:grid;grid-template-columns:1fr 1fr;gap:6px 18px;padding:10px 14px;border:1px solid #25307d;border-radius:12px;background:#eef0fb;font-size:13px;margin-bottom:12px}
      table{width:100%;border-collapse:separate;border-spacing:0;border:2px solid #25307d;border-radius:12px;overflow:hidden;font-size:13px}
      thead{display:table-header-group}
      th{background:#dfe3f8;color:#1c2340;font-weight:700;padding:10px 8px;border-bottom:1px solid #25307d}
      th+th,td+td{border-right:1px solid rgba(37,48,125,.32)}
      td{padding:9px 8px;text-align:center;vertical-align:middle;border-bottom:1px solid rgba(37,48,125,.32)}
      td:nth-child(2){text-align:right}
      tr{page-break-inside:avoid}
      .summary{display:grid;grid-template-columns:1fr 1.1fr;gap:10px;margin-top:14px}
      .words,.total{padding:12px 14px;border-radius:12px;font-size:13px}
      .words{border:1px solid #25307d;background:#eef0fb}
      .words b,.total b{display:block;margin-bottom:4px;color:#5d6480;font-weight:600}
      .total{background:#25307d;color:#fff}
      .total b{color:#dfe3f8}
      .total strong{display:block;text-align:left;font-size:22px}
      .signatures{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px}
      .signature{min-height:100px;padding:12px 14px;border:1px solid #25307d;border-radius:12px;background:rgba(238,240,251,.55);font-size:13px;font-weight:700}
      .signature i{display:block;margin-top:42px;border-top:1px dashed #5d6480}
      .note{text-align:center;color:#5d6480;font-size:11px;margin-top:12px}
      .brand-footer{margin-top:14px;padding-top:10px;border-top:1px solid rgba(37,48,125,.3);text-align:center;font-size:11px;color:#5d6480}
      .watermark{position:fixed;inset:40% 0;text-align:center;transform:rotate(-32deg);font-size:72px;color:#b4231830;font-weight:800;z-index:10}
    </style></head><body>
      ${watermark}
      <h1 class="title">${escape(document.typeLabel)}</h1>
      <div class="serial">شماره سریال: ${escape(document.serialDisplay)}</div>
      <div class="meta"><span>تاریخ: <b>${escape(document.invoiceDate)}</b></span><span>کد اقتصادی: <b>—</b></span><span>شناسه: <b>${escape(document.reference)}</b></span></div>
      <div class="account">
        <span>صورت‌حساب: <b>${escape(document.counterparty || "—")}</b></span><span>فروشنده: <b>${escape(document.storeName)}</b></span>
        <span>موضوع: <b>${escape(document.title)}</b></span><span>آدرس: <b>—</b></span>
      </div>
      <table><thead><tr><th>ردیف</th><th>شرح کالا / خدمات</th><th>تعداد</th><th>قیمت واحد (${escape(document.currencyLabel)})</th><th>قیمت کل (${escape(document.currencyLabel)})</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="summary"><div class="words"><b>مبلغ به حروف:</b>${escape(document.totalInWords)}</div><div class="total"><b>جمع کل (${escape(document.currencyLabel)})</b><strong>${number(document.total)}</strong></div></div>
      <div class="signatures"><div class="signature">امضاء فروشنده:<i></i></div><div class="signature">امضاء خریدار:<i></i></div></div>
      <div class="note">این فاکتور به منزله رسید پرداخت نیست.</div>
      <footer class="brand-footer">شناسه برگ: ${escape(document.serialDisplay)} · صادرشده با تنظیم — tanzimapp.ir${statusNote}</footer>
    </body></html>`);
    frame.contentDocument!.close(); assertSyncAccountCurrent(document.account);
    frame.contentWindow?.addEventListener("afterprint", () => frame.remove(), { once: true });
    setTimeout(() => { frame.contentWindow?.focus(); frame.contentWindow?.print(); }, 100);
  },
};
