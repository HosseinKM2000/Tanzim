import type { InvoiceDocument } from "./invoice-document";
import { buildPdfFileFromCanvases, ensurePersianPdfFont } from "@/shared/lib/pdf/pdf-from-canvases";

const W = 1240, H = 1754, LEFT = 52, RIGHT = W - 52, WIDTH = RIGHT - LEFT, ROWS = 15;
const C = { ink: "#09124f", line: "#162568", fill: "#eef1fa", header: "#dfe5f5", white: "#ffffff", muted: "#4f587e", danger: "#b42318" };
type Ctx = CanvasRenderingContext2D;
const money = (value: number) => new Intl.NumberFormat("fa-IR").format(value);
const fa = (value: number) => new Intl.NumberFormat("fa-IR", { useGrouping: false }).format(value);

function text(ctx: Ctx, value: string, x: number, y: number, o: { size?: number; weight?: number; align?: CanvasTextAlign; color?: string; baseline?: CanvasTextBaseline } = {}) {
  ctx.save(); ctx.font = `${o.weight ?? 600} ${o.size ?? 21}px Vazirmatn, sans-serif`; ctx.fillStyle = o.color ?? C.ink;
  ctx.textAlign = o.align ?? "right"; ctx.textBaseline = o.baseline ?? "alphabetic"; ctx.direction = "rtl"; ctx.fillText(value, x, y); ctx.restore();
}
function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, fill = C.white, width = 1.8) {
  ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = C.line; ctx.lineWidth = width; ctx.stroke(); ctx.restore();
}
function rule(ctx: Ctx, x1: number, y1: number, x2: number, y2: number, width = 1.3, dashed = false) {
  ctx.save(); ctx.beginPath(); if (dashed) ctx.setLineDash([4, 5]); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.strokeStyle = C.line; ctx.lineWidth = width; ctx.stroke(); ctx.restore();
}
function fitted(ctx: Ctx, value: string, x: number, y: number, maxWidth: number, preferred: number, o: { weight?: number; align?: CanvasTextAlign; color?: string } = {}) {
  const weight = o.weight ?? 600; let size = preferred;
  while (size > 11) { ctx.font = `${weight} ${size}px Vazirmatn, sans-serif`; if (ctx.measureText(value).width <= maxWidth) break; size -= 1; }
  text(ctx, value, x, y, { ...o, size, weight });
}
function header(ctx: Ctx, doc: InvoiceDocument, page: number, pages: number) {
  text(ctx, "بسمه تعالی", W / 2, 82, { size: 20, weight: 500, align: "center", color: C.muted });
  rule(ctx, W / 2 - 210, 77, W / 2 - 55, 77); rule(ctx, W / 2 + 55, 77, W / 2 + 210, 77);
  ctx.save(); const gradient = ctx.createLinearGradient(W / 2 - 210, 0, W / 2 + 210, 0); gradient.addColorStop(0, "#f2f4fb"); gradient.addColorStop(.5, "#dfe4f4"); gradient.addColorStop(1, "#f2f4fb"); ctx.fillStyle = gradient; ctx.beginPath(); ctx.roundRect(W / 2 - 205, 111, 410, 82, 23); ctx.fill(); ctx.restore();
  fitted(ctx, doc.typeLabel, W / 2, 165, 360, 43, { weight: 800, align: "center" });
  if (doc.statusNote) { box(ctx, RIGHT - 170, 124, 145, 44, 22, C.fill, 1.2); fitted(ctx, doc.statusNote, RIGHT - 98, 152, 120, 17, { weight: 700, align: "center", color: C.muted }); }
  if (pages > 1) text(ctx, `صفحه ${fa(page)} از ${fa(pages)}`, LEFT + 18, 151, { size: 15, align: "left", color: C.muted });
  const gap = 24, boxW = (WIDTH - gap * 2) / 3, y = 235;
  const fields = [
    { x: RIGHT - boxW, label: "شماره فاکتور:", value: doc.serialDisplay },
    { x: RIGHT - boxW * 2 - gap, label: "تاریخ:", value: doc.invoiceDate },
    { x: LEFT, label: doc.typeLabel.includes("خرید") ? "نام فروشنده:" : "نام مشتری:", value: doc.counterparty || "-" },
  ];
  for (const field of fields) { box(ctx, field.x, y, boxW, 70, 13, C.fill); text(ctx, field.label, field.x + boxW - 16, y + 42, { size: 20, weight: 750 }); fitted(ctx, field.value, field.x + boxW - 155, y + 42, boxW - 175, 19); }
  box(ctx, LEFT, 330, WIDTH, 66, 13, C.fill); text(ctx, "شماره تماس (اختیاری):", RIGHT - 18, 372, { size: 19, color: C.muted });
  return 432;
}
const col = { right: RIGHT, index: RIGHT - 86, description: RIGHT - 570, quantity: RIGHT - 705, unit: RIGHT - 925, left: LEFT };
function table(ctx: Ctx, doc: InvoiceDocument, rows: InvoiceDocument["lines"], offset: number, top: number) {
  const head = 88, rowH = doc.invoiceAddress || doc.invoiceAccount ? 45 : 53, bottom = top + head + ROWS * rowH; box(ctx, LEFT, top, WIDTH, bottom - top, 17, C.white, 2.2);
  ctx.save(); ctx.beginPath(); ctx.roundRect(LEFT + 1, top + 1, WIDTH - 2, head, 16); ctx.clip(); ctx.fillStyle = C.header; ctx.fillRect(LEFT, top, WIDTH, head); ctx.restore();
  for (const x of [col.index, col.description, col.quantity, col.unit]) rule(ctx, x, top, x, bottom); rule(ctx, LEFT, top + head, RIGHT, top + head, 1.8);
  for (let i = 1; i < ROWS; i += 1) rule(ctx, LEFT, top + head + i * rowH, RIGHT, top + head + i * rowH, 1);
  text(ctx, "ردیف", (col.right + col.index) / 2, top + 53, { size: 21, weight: 750, align: "center" });
  text(ctx, "شرح کالا / خدمات", (col.index + col.description) / 2, top + 53, { size: 21, weight: 750, align: "center" });
  text(ctx, "تعداد", (col.description + col.quantity) / 2, top + 53, { size: 21, weight: 750, align: "center" });
  text(ctx, "قیمت واحد", (col.quantity + col.unit) / 2, top + 35, { size: 19, weight: 750, align: "center" }); text(ctx, `(${doc.currencyLabel})`, (col.quantity + col.unit) / 2, top + 64, { size: 16, align: "center" });
  text(ctx, "مبلغ کل", (col.unit + col.left) / 2, top + 35, { size: 19, weight: 750, align: "center" }); text(ctx, `(${doc.currencyLabel})`, (col.unit + col.left) / 2, top + 64, { size: 16, align: "center" });
  for (let i = 0; i < ROWS; i += 1) {
    const row = rows[i], cy = top + head + i * rowH + rowH / 2 + 1; text(ctx, fa(offset + i + 1), (col.right + col.index) / 2, cy, { size: 19, align: "center", baseline: "middle" });
    if (!row) continue;
    fitted(ctx, row.product, col.index - 14, cy + 7, col.index - col.description - 28, 18);
    fitted(ctx, `${money(row.quantity)} ${row.unit}`, (col.description + col.quantity) / 2, cy + 7, col.description - col.quantity - 16, 18, { align: "center" });
    fitted(ctx, money(row.unitPrice), (col.quantity + col.unit) / 2, cy + 7, col.quantity - col.unit - 18, 18, { align: "center" });
    fitted(ctx, money(row.total), (col.unit + col.left) / 2, cy + 7, col.unit - col.left - 18, 18, { weight: 700, align: "center" });
  }
  return bottom;
}
function footer(ctx: Ctx, doc: InvoiceDocument, bottom: number, final: boolean) {
  if (!final) { text(ctx, "ادامه در صفحه بعد", W / 2, bottom + 55, { size: 17, align: "center", color: C.muted }); return; }
  const y = bottom + 63; box(ctx, LEFT, y, WIDTH, 75, 13, C.fill);
  ctx.save(); ctx.beginPath(); ctx.roundRect(LEFT + 1, y + 1, WIDTH - 2, 73, 12); ctx.clip(); ctx.fillStyle = C.header; ctx.fillRect(RIGHT - 480, y, 480, 75); ctx.restore();
  text(ctx, `جمع کل (${doc.currencyLabel})`, RIGHT - 28, y + 47, { size: 23, weight: 800 }); fitted(ctx, money(doc.total), RIGHT - 510, y + 48, WIDTH - 540, 27, { weight: 800 });
  const sy = y + 132, sw = 520; box(ctx, LEFT + 18, sy, sw, 132, 16); box(ctx, RIGHT - sw - 18, sy, sw, 132, 16);
  text(ctx, "امضای فروشنده:", LEFT + sw - 8, sy + 37, { size: 20, weight: 750 }); text(ctx, "امضای خریدار:", RIGHT - 42, sy + 37, { size: 20, weight: 750 });
  rule(ctx, LEFT + 70, sy + 103, LEFT + sw - 55, sy + 103, 1, true); rule(ctx, RIGHT - sw + 45, sy + 103, RIGHT - 70, sy + 103, 1, true);
  if (doc.invoiceAddress || doc.invoiceAccount) {
    const lines: string[] = [];
    if (doc.invoiceAddress) {
      ctx.save();
      ctx.font = "600 21px Vazirmatn, sans-serif";
      let line = "آدرس فروشگاه: ";
      for (const char of doc.invoiceAddress) {
        if (ctx.measureText(line + char).width > WIDTH - 32) {
          const space = line.lastIndexOf(" ");
          const cut = space > line.length / 2 ? space + 1 : line.length;
          lines.push(line.slice(0, cut).trim());
          line = line.slice(cut);
        }
        line += char;
      }
      lines.push(line.trim());
      ctx.restore();
    }
    if (doc.invoiceAccount) lines.push(`شماره حساب یا کارت: \u2066${doc.invoiceAccount}\u2069`);
    const step = Math.min(33, (H - 90 - sy - 135) / lines.length);
    lines.forEach((line, i) => text(ctx, line, W / 2, H - 90 - (lines.length - 1 - i) * step,
      { size: Math.min(21, step * .8), align: "center" }));
  }
  text(ctx, `صادرشده توسط ${doc.storeName} با تنظیم - tanzimapp.ir`, W / 2, H - 48, { size: 13, weight: 500, align: "center", color: C.muted });
}
function watermark(ctx: Ctx, doc: InvoiceDocument) { if (!doc.cancelled) return; ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(-.55); ctx.globalAlpha = .13; text(ctx, "باطل‌شده", 0, 0, { size: 135, weight: 900, align: "center", color: C.danger, baseline: "middle" }); ctx.restore(); }

export async function renderInvoicePages(document: InvoiceDocument) {
  await ensurePersianPdfFont(); const pages = Math.max(1, Math.ceil(document.lines.length / ROWS));
  return Array.from({ length: pages }, (_, index) => {
    const canvas = window.document.createElement("canvas"); canvas.width = W; canvas.height = H; const ctx = canvas.getContext("2d")!; ctx.fillStyle = C.white; ctx.fillRect(0, 0, W, H); ctx.direction = "rtl";
    box(ctx, 24, 24, W - 48, H - 48, 27, C.white, 3.5); const top = header(ctx, document, index + 1, pages);
    const bottom = table(ctx, document, document.lines.slice(index * ROWS, (index + 1) * ROWS), index * ROWS, top); footer(ctx, document, bottom, index === pages - 1); watermark(ctx, document); return canvas;
  });
}
export async function createInvoicePdf(document: InvoiceDocument) { return buildPdfFileFromCanvases(await renderInvoicePages(document), `invoice-${document.id}.pdf`, W, H); }
