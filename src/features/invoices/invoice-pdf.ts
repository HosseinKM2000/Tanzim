import type { InvoiceDocument } from "./invoice-document";
import { buildPdfFileFromCanvases, ensurePersianPdfFont } from "@/shared/lib/pdf/pdf-from-canvases";
import { currencyUnitLabel } from "@/shared/lib/currency";

const W = 1240;
const H = 1754;
const number = (value: number) => new Intl.NumberFormat("fa-IR").format(value);

function wrap(context: CanvasRenderingContext2D, value: string, width: number) {
  const words = value.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && context.measureText(next).width > width) { lines.push(current); current = word; }
    else current = next;
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function header(context: CanvasRenderingContext2D, document: InvoiceDocument, page: number) {
  context.fillStyle = "#152b3b";
  context.fillRect(0, 0, W, 18);
  context.fillStyle = "#10212d";
  context.textAlign = "right";
  context.direction = "rtl";
  context.font = "800 30px Vazirmatn";
  context.fillText(document.storeName, 1140, 58);
  context.font = "700 44px Vazirmatn";
  context.fillText(document.typeLabel, 1140, 112);
  context.font = "500 25px Vazirmatn";
  context.fillStyle = "#405261";
  context.fillText(document.title, 1140, 158);
  context.textAlign = "left";
  context.direction = "ltr";
  context.fillText(`صفحه ${number(page)}`, 100, 92);
  context.direction = "rtl";
  context.fillText(`تاریخ: ${document.postedAt}`, 100, 135);
  context.textAlign = "right";
  context.fillText(`شناسه: ${document.reference}`, 1140, 202);
  if (document.counterparty) context.fillText(`طرف حساب: ${document.counterparty}`, 1140, 242);
  if (document.localOnly) { context.fillStyle = "#9a5a00"; context.fillText("ذخیره‌شده روی این دستگاه", 1140, 282); }
}

function tableHeader(context: CanvasRenderingContext2D, y: number) {
  context.fillStyle = "#e9eff3"; context.fillRect(80, y, 1080, 58);
  context.fillStyle = "#213442"; context.font = "700 23px Vazirmatn"; context.textAlign = "right"; context.direction = "rtl";
  context.fillText("شرح کالا", 1120, y + 38); context.fillText("تعداد", 590, y + 38); context.fillText("فی", 400, y + 38); context.fillText("مبلغ", 190, y + 38);
  return y + 58;
}

function watermark(context: CanvasRenderingContext2D, document: InvoiceDocument) {
  if (!document.cancelled) return;
  context.save(); context.translate(W / 2, H / 2); context.rotate(-Math.PI / 5); context.globalAlpha = .13;
  context.fillStyle = "#b42318"; context.font = "800 150px Vazirmatn"; context.textAlign = "center"; context.direction = "rtl";
  context.fillText("باطل‌شده", 0, 0); context.restore();
}

function footer(context: CanvasRenderingContext2D) {
  context.save();
  context.strokeStyle = "#e2e8f0";
  context.beginPath();
  context.moveTo(80, H - 72);
  context.lineTo(W - 80, H - 72);
  context.stroke();
  context.fillStyle = "#64748b";
  context.font = "500 20px Vazirmatn";
  context.textAlign = "center";
  context.direction = "rtl";
  context.fillText("صادرشده با تنظیم — tanzimapp.ir", W / 2, H - 36);
  context.restore();
}

export async function renderInvoicePages(document: InvoiceDocument): Promise<HTMLCanvasElement[]> {
  await documentFont();
  const pages: HTMLCanvasElement[] = [];
  let canvas!: HTMLCanvasElement; let context!: CanvasRenderingContext2D; let y = 0;
  const nextPage = () => {
    canvas = window.document.createElement("canvas"); canvas.width = W; canvas.height = H;
    context = canvas.getContext("2d")!; context.fillStyle = "white"; context.fillRect(0, 0, W, H);
    pages.push(canvas); header(context, document, pages.length); watermark(context, document); footer(context); y = tableHeader(context, 310);
  };
  nextPage();
  for (const line of document.lines) {
    context.font = "500 24px Vazirmatn";
    const names = wrap(context, line.product, 470); const rowHeight = Math.max(62, names.length * 34 + 24);
    if (y + rowHeight > H - 190) nextPage();
    context.strokeStyle = "#d8e0e5"; context.strokeRect(80, y, 1080, rowHeight);
    context.fillStyle = "#172b38"; context.textAlign = "right"; context.direction = "rtl";
    names.forEach((name, index) => context.fillText(name, 1120, y + 38 + index * 34));
    context.fillText(`${number(line.quantity)} ${line.unit}`, 590, y + 38);
    context.fillText(number(line.unitPrice), 400, y + 38); context.fillText(number(line.total), 190, y + 38); y += rowHeight;
  }
  if (y + 105 > H - 80) nextPage();
  context.fillStyle = "#152b3b"; context.fillRect(650, y + 28, 510, 68); context.fillStyle = "white"; context.font = "700 29px Vazirmatn";
  context.textAlign = "right"; context.fillText(`جمع کل: ${number(document.total)} ${currencyUnitLabel()}`, 1120, y + 73);
  return pages;
}

async function documentFont() {
  // The app font is normally already cached. A rejected font fetch while the
  // device is offline must not prevent creation of an otherwise local PDF.
  await ensurePersianPdfFont();
}

export async function createInvoicePdf(document: InvoiceDocument): Promise<File> {
  const pages = await renderInvoicePages(document);
  return buildPdfFileFromCanvases(pages, `invoice-${document.id}.pdf`, W, H);
}
