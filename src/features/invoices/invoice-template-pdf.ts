import type { InvoiceDocument } from "./invoice-document";
import { buildPdfFileFromCanvases, ensurePersianPdfFont } from "@/shared/lib/pdf/pdf-from-canvases";

const W = 1240, LEFT = 52, RIGHT = W - 52, WIDTH = RIGHT - LEFT;
const C = { ink: "#09124f", line: "#162568", fill: "#eef1fa", header: "#dfe5f5", white: "#ffffff", muted: "#4f587e", danger: "#b42318" };
type Ctx = CanvasRenderingContext2D;
const money = (value: number) => new Intl.NumberFormat("fa-IR").format(value);
const fa = (value: number) => new Intl.NumberFormat("fa-IR", { useGrouping: false }).format(value);

export type Layout = { rotation: 0 | 90 | 180 | 270; paper: "A4" | "A5"; wide: boolean; font: number; digits: number; title:number; info:number; columns:number; footer:number };
export const standard: Layout = { rotation: 0, paper: "A4", wide: false, font: 100, digits: 100, title:100,info:100,columns:100,footer:100 };
export function dimensions(layout: Layout) {
  const sides = layout.paper === "A5" ? [148, 210] : [210, 297];
  return layout.wide !== (layout.rotation % 180 !== 0) ? sides.reverse() : sides;
}
function text(ctx: Ctx, value: string, x: number, y: number, o: { size?: number; weight?: number; align?: CanvasTextAlign; limit?: number; color?: string; baseline?: CanvasTextBaseline } = {}) {
  ctx.save(); ctx.font = `${o.weight ?? 600} ${o.size ?? 21}px Vazirmatn, sans-serif`; ctx.fillStyle = o.color ?? C.ink;
  ctx.textAlign = o.align ?? "right"; ctx.textBaseline = o.baseline ?? "alphabetic"; ctx.direction = "rtl"; ctx.fillText(value, x, y, o.limit ?? WIDTH); ctx.restore();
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
  text(ctx, value, x, y, { ...o, size, weight, limit: maxWidth });
}
function header(ctx: Ctx, doc: InvoiceDocument, page: number, pages: number, layout: Layout) {
  const {wide}=layout, title=layout.title/100, info=layout.info/100;
  if (wide) {
    fitted(ctx, [doc.typeLabel, doc.statusNote].filter(Boolean).join(" • "), W/2, 76, 690, 32*title, {align:"center", weight:800});
    text(ctx, "صفحه " + fa(page) + " از " + fa(pages), LEFT, 74, {size:20*info,limit:200,align:"left"});
    box(ctx, LEFT, 96, WIDTH, 62, 12, C.fill);
    fitted(ctx, "شماره " + doc.serialDisplay, RIGHT-16, 136, 330, 23*info);
    fitted(ctx, doc.invoiceDate, W/2, 136, 270, 23*info, {align:"center"});
    fitted(ctx, doc.counterparty || "-", LEFT+16, 136, 380, 23*info, {align:"left"});
    return 178;
  }
  text(ctx, "بسمه تعالی", W / 2, 82, { size: 20*title, limit:104, weight: 500, align: "center", color: C.muted });
  rule(ctx, W / 2 - 210, 77, W / 2 - 55, 77); rule(ctx, W / 2 + 55, 77, W / 2 + 210, 77);
  ctx.save(); const gradient = ctx.createLinearGradient(W / 2 - 210, 0, W / 2 + 210, 0); gradient.addColorStop(0, "#f2f4fb"); gradient.addColorStop(.5, "#dfe4f4"); gradient.addColorStop(1, "#f2f4fb"); ctx.fillStyle = gradient; ctx.beginPath(); ctx.roundRect(W / 2 - 205, 111, 410, 82, 23); ctx.fill(); ctx.restore();
  fitted(ctx, doc.typeLabel, W / 2, 165, 370, 41*title, { weight: 800, align: "center" });
  if (doc.statusNote) { box(ctx, RIGHT - 170, 124, 145, 44, 22, C.fill, 1.2); fitted(ctx, doc.statusNote, RIGHT - 98, 152, 120, 17*info, { weight: 700, align: "center", color: C.muted }); }
  if (pages > 1) text(ctx, `صفحه ${fa(page)} از ${fa(pages)}`, LEFT + 18, 151, { size: 15*info, limit:300, align: "left", color: C.muted });
  const gap = 24, boxW = (WIDTH - gap * 2) / 3, y = 235;
  const fields = [
    { x: RIGHT - boxW, label: "شماره فاکتور:", value: doc.serialDisplay },
    { x: RIGHT - boxW * 2 - gap, label: "تاریخ:", value: doc.invoiceDate },
    { x: LEFT, label: doc.typeLabel.includes("خرید") ? "نام فروشنده:" : "نام مشتری:", value: doc.counterparty || "-" },
  ];
  for (const field of fields) { box(ctx, field.x, y, boxW, 70, 13, C.fill); const labelWidth = Math.min(155, 127*info); fitted(ctx, field.label, field.x + boxW - 12, y + 43, labelWidth, 20*info,{weight:750}); fitted(ctx, field.value, field.x + boxW - labelWidth - 22, y + 43, boxW - labelWidth - 34, 19*info); }
  box(ctx, LEFT, 330, WIDTH, 66, 13, C.fill); text(ctx, "شماره تماس (اختیاری):", RIGHT - 18, 372, { size: 19*info, color: C.muted });
  return 432;
}
const col = { right: RIGHT, index: RIGHT - 86, description: RIGHT - 570, quantity: RIGHT - 705, unit: RIGHT - 925, left: LEFT };
function table(ctx: Ctx, doc: InvoiceDocument, rows: InvoiceDocument["lines"], offset: number, top: number, ROWS: number, rowH: number, layout: Layout) {
  const scale = layout.columns/100;
  const head = 88, bottom = top + head + ROWS * rowH; box(ctx, LEFT, top, WIDTH, bottom - top, 17, C.white, 2.2);
  ctx.save(); ctx.beginPath(); ctx.roundRect(LEFT + 1, top + 1, WIDTH - 2, head, 16); ctx.clip(); ctx.fillStyle = C.header; ctx.fillRect(LEFT, top, WIDTH, head); ctx.restore();
  for (const x of [col.index, col.description, col.quantity, col.unit]) rule(ctx, x, top, x, bottom); rule(ctx, LEFT, top + head, RIGHT, top + head, 1.8);
  for (let i = 1; i < ROWS; i += 1) rule(ctx, LEFT, top + head + i * rowH, RIGHT, top + head + i * rowH, 1);
  text(ctx, "ردیف", (col.right + col.index) / 2, top + 53, { limit:76, size: 21*scale, weight: 750, align: "center" });
  text(ctx, "شرح کالا / خدمات", (col.index + col.description) / 2, top + 53, { size: 21*scale, weight: 750, align: "center" });
  text(ctx, "تعداد", (col.description + col.quantity) / 2, top + 53, { size: 21*scale, weight: 750, align: "center" });
  text(ctx, "قیمت واحد", (col.quantity + col.unit) / 2, top + 33, { size: 19*scale, limit:195, weight: 750, align: "center" }); text(ctx, `(${doc.currencyLabel})`, (col.quantity + col.unit) / 2, top + 69, { size: 16*scale, limit:195, align: "center" });
  text(ctx, "مبلغ کل", (col.unit + col.left) / 2, top + 33, { size: 19*scale, limit:195, weight: 750, align: "center" }); text(ctx, `(${doc.currencyLabel})`, (col.unit + col.left) / 2, top + 69, { size: 16*scale, limit:195, align: "center" });
  for (let i = 0; i < ROWS; i += 1) {
    const row = rows[i], cy = top + head + i * rowH + rowH / 2 + 1; text(ctx, fa(offset + i + 1), (col.right + col.index) / 2, cy, { size: 19*layout.digits/100, limit:74, align: "center", baseline: "middle" });
    if (!row) continue;
    fitted(ctx, row.product, col.index - 14, cy + 7, col.index - col.description - 28, 18 * layout.font / 100);
    fitted(ctx, `${money(row.quantity)} ${row.unit}`, (col.description + col.quantity) / 2, cy + 7, col.description - col.quantity - 16, 18 * layout.digits / 100, { align: "center" });
    fitted(ctx, money(row.unitPrice), (col.quantity + col.unit) / 2, cy + 7, col.quantity - col.unit - 18, 18 * layout.digits / 100, { align: "center" });
    fitted(ctx, money(row.total), (col.unit + col.left) / 2, cy + 7, col.unit - col.left - 18, 18 * layout.digits / 100, { weight: 700, align: "center" });
  }
  return bottom;
}
function footer(ctx: Ctx, doc: InvoiceDocument, bottom: number, final: boolean, H: number, layout: Layout) {
  const scale = layout.footer/100;
  if (!final) { text(ctx, "ادامه در صفحه بعد", W / 2, bottom + 55, { size: 17*scale, align: "center", color: C.muted }); return; }
  const y = bottom + (layout.wide ? 16 : 63); box(ctx, LEFT, y, WIDTH, 75, 13, C.fill);
  ctx.save(); ctx.beginPath(); ctx.roundRect(LEFT + 1, y + 1, WIDTH - 2, 73, 12); ctx.clip(); ctx.fillStyle = C.header; ctx.fillRect(RIGHT - 480, y, 480, 75); ctx.restore();
  text(ctx, `جمع کل (${doc.currencyLabel})`, RIGHT - 28, y + 47, { size: 23*scale, limit:430, weight: 800 }); fitted(ctx, money(doc.total), RIGHT - 510, y + 52, WIDTH - 540, 27 * layout.digits / 100, { weight: 800 });
  const sy = y + (layout.wide ? 90 : 132), sw = 520; box(ctx, LEFT + 18, sy, sw, 132, 16); box(ctx, RIGHT - sw - 18, sy, sw, 132, 16);
  text(ctx, "امضای فروشنده:", LEFT + sw - 8, sy + 42, { size: 20*scale, weight: 750 }); text(ctx, "امضای خریدار:", RIGHT - 42, sy + 42, { size: 20*scale, weight: 750 });
  rule(ctx, LEFT + 70, sy + 103, LEFT + sw - 55, sy + 103, 1, true); rule(ctx, RIGHT - sw + 45, sy + 103, RIGHT - 70, sy + 103, 1, true);
  if (doc.invoiceAddress || doc.invoiceAccount) {
    const lines: string[] = [];
    if (doc.invoiceAddress) {
      ctx.save();
      ctx.font = "600 "+21*scale+"px Vazirmatn, sans-serif";
      let line = "";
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
    if (doc.invoiceAccount) lines.push(`\u2066${doc.invoiceAccount}\u2069`);
    const step = Math.min(33*scale, (H - 90 - sy - 135) / lines.length);
    lines.forEach((line, i) => text(ctx, line, W / 2, H - 90 - (lines.length - 1 - i) * step,
      { size: Math.min(21*scale, step * .8), align: "center" }));
  }
  text(ctx, `صادرشده توسط ${doc.storeName} با تنظیم - tanzimapp.ir`, W / 2, H - 48, { size: 13*scale, weight: 500, align: "center", color: C.muted });
}
function watermark(ctx: Ctx, doc: InvoiceDocument, H: number) { if (!doc.cancelled) return; ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(-.55); ctx.globalAlpha = .13; text(ctx, "باطل‌شده", 0, 0, { size: 135, weight: 900, align: "center", color: C.danger, baseline: "middle" }); ctx.restore(); }

export async function renderInvoicePages(document: InvoiceDocument, layout = standard, previewIndex?: number) {
  const [w,h] = dimensions({...layout,rotation:0});
  const H = Math.round(W*h/w);
  const details = document.invoiceAddress || document.invoiceAccount;
  const rowH = Math.max(details ? 45 : 53, Math.ceil(Math.max(layout.font, layout.digits)*0.36));
  const available = layout.wide ? H-178-88-330 : 795;
  const ROWS = Math.max(1, Math.min(15, Math.floor((available - (details ? 120 : 0))/rowH)));
  await ensurePersianPdfFont(); const pages = Math.max(1, Math.ceil(document.lines.length / ROWS));
  return Array.from({ length: previewIndex == null ? pages : 1 }, (_, i) => {
    const index = previewIndex ?? i;
    const canvas = window.document.createElement("canvas");
    const swap = layout.rotation % 180 !== 0;
    canvas.width = swap ? H : W;
    canvas.height = swap ? W : H;
    const ctx = canvas.getContext("2d")!;
    // Rotate the finished layout without reflowing rows or changing pagination.
    if (layout.rotation === 90) ctx.setTransform(0,1,-1,0,H,0);
    if (layout.rotation === 180) ctx.setTransform(-1,0,0,-1,W,H);
    if (layout.rotation === 270) ctx.setTransform(0,-1,1,0,0,W);
    ctx.fillStyle = C.white; ctx.fillRect(0, 0, W, H); ctx.direction = "rtl";
    box(ctx, 24, 24, W - 48, H - 48, 27, C.white, 3.5); const top = header(ctx, document, index + 1, pages, layout);
    const bottom = table(ctx, document, document.lines.slice(index * ROWS, (index + 1) * ROWS), index * ROWS, top, ROWS, rowH, layout); footer(ctx, document, bottom, index === pages - 1, H, layout); watermark(ctx, document, H); return canvas;
  });
}
export async function createInvoicePdf(document: InvoiceDocument, layout = standard) {
  const pages = await renderInvoicePages(document, layout);
  const points = dimensions(layout).map(mm => (mm * 72 / 25.4).toFixed(2)).join(" ");
  return buildPdfFileFromCanvases(pages, `invoice-${document.id}.pdf`, pages[0].width, pages[0].height, points);
}
