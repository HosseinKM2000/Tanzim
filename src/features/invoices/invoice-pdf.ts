import type { InvoiceDocument } from "./invoice-document";
import { buildPdfFileFromCanvases, ensurePersianPdfFont } from "@/shared/lib/pdf/pdf-from-canvases";

const W = 1240;
const H = 1754;
const M = 64;
const CONTENT_LEFT = M;
const CONTENT_RIGHT = W - M;
const CONTENT_WIDTH = CONTENT_RIGHT - CONTENT_LEFT;
const CONTENT_BOTTOM = H - 120;
const TABLE_HEADER_HEIGHT = 82;
const SUMMARY_WORDS_WIDTH = 568;
const SUMMARY_TOTAL_WIDTH = 520;

const COLORS = {
  primary: "#25307d",
  primarySoft: "#eef0fb",
  headerFill: "#dfe3f8",
  zebra: "#f7f8fd",
  text: "#1c2340",
  muted: "#5d6480",
  border: "#25307d",
  grid: "rgba(37, 48, 125, 0.32)",
  danger: "#b42318",
  white: "#ffffff",
};

const COLUMN = {
  index: { x: 1106, width: 70 },
  product: { x: 586, width: 520 },
  quantity: { x: 496, width: 90 },
  unitPrice: { x: 296, width: 200 },
  total: { x: 64, width: 232 },
} as const;

const SEPARATORS = [COLUMN.index.x, COLUMN.product.x, COLUMN.quantity.x, COLUMN.unitPrice.x];

type Ctx = CanvasRenderingContext2D;

type Page = {
  canvas: HTMLCanvasElement;
  ctx: Ctx;
  badge: { x: number; y: number; w: number; h: number };
  tableTop: number;
};

const fa = (value: number) => new Intl.NumberFormat("fa-IR", { useGrouping: false }).format(value);
const money = (value: number) => new Intl.NumberFormat("fa-IR").format(value);

type TextOptions = {
  size?: number;
  weight?: number;
  color?: string;
  align?: CanvasTextAlign;
  direction?: CanvasDirection;
  baseline?: CanvasTextBaseline;
};

function drawText(ctx: Ctx, value: string, x: number, y: number, options: TextOptions = {}) {
  const {
    size = 20, weight = 500, color = COLORS.text,
    align = "right", direction = "rtl", baseline = "alphabetic",
  } = options;
  ctx.save();
  ctx.font = `${weight} ${size}px Vazirmatn, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.direction = direction;
  ctx.fillText(value, x, y);
  ctx.restore();
}

function roundedRect(ctx: Ctx, x: number, y: number, width: number, height: number, radius: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, Math.min(radius, width / 2, height / 2));
}

function fillRounded(ctx: Ctx, x: number, y: number, width: number, height: number, radius: number, fill: string) {
  ctx.save();
  roundedRect(ctx, x, y, width, height, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function strokeRounded(ctx: Ctx, x: number, y: number, width: number, height: number, radius: number, stroke: string, lineWidth = 1.5) {
  ctx.save();
  roundedRect(ctx, x, y, width, height, radius);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
  ctx.restore();
}

function drawLine(ctx: Ctx, x1: number, y1: number, x2: number, y2: number, color: string, lineWidth = 1, dash?: number[]) {
  ctx.save();
  ctx.beginPath();
  if (dash) ctx.setLineDash(dash);
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
  ctx.restore();
}

function ellipsize(ctx: Ctx, value: string, maxWidth: number) {
  if (ctx.measureText(value).width <= maxWidth) return value;
  let text = value;
  while (text.length > 1 && ctx.measureText(`${text}…`).width > maxWidth) text = text.slice(0, -1);
  return `${text}…`;
}

function wrapLines(ctx: Ctx, value: string, maxWidth: number, maxLines = 6) {
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized) return [""];
  const words = normalized.split(" ");
  const lines: string[] = [];
  let current = "";
  let consumed = 0;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const next = current ? `${current} ${word}` : word;
    if (current && ctx.measureText(next).width > maxWidth) {
      lines.push(current);
      current = word;
      consumed = index + 1;
      if (lines.length === maxLines) break;
    } else {
      current = next;
      consumed = index + 1;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  if (consumed < words.length && lines.length) {
    const last = lines.length - 1;
    lines[last] = ellipsize(ctx, `${lines[last]} …`, maxWidth);
  }
  return lines.length ? lines : [""];
}

function fitFontSize(ctx: Ctx, value: string, maxWidth: number, preferred: number, minimum: number, weight: number) {
  let size = preferred;
  while (size > minimum) {
    ctx.save();
    ctx.font = `${weight} ${size}px Vazirmatn, sans-serif`;
    const width = ctx.measureText(value).width;
    ctx.restore();
    if (width <= maxWidth) break;
    size -= 1;
  }
  return size;
}

function drawBorders(ctx: Ctx) {
  ctx.save();
  ctx.strokeStyle = COLORS.primary;
  ctx.lineWidth = 4;
  roundedRect(ctx, 26, 26, W - 52, H - 52, 24);
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.globalAlpha = 0.55;
  roundedRect(ctx, 38, 38, W - 76, H - 76, 18);
  ctx.stroke();
  ctx.restore();
}

function drawWatermark(ctx: Ctx, document: InvoiceDocument) {
  if (!document.cancelled) return;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(-Math.PI / 5);
  ctx.globalAlpha = 0.11;
  ctx.fillStyle = COLORS.danger;
  ctx.font = "800 150px Vazirmatn, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.direction = "rtl";
  ctx.fillText("باطل‌شده", 0, 0);
  ctx.restore();
}

function drawOrnament(ctx: Ctx, centerX: number, y: number) {
  ctx.save();
  ctx.strokeStyle = COLORS.primary;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(centerX - 170, y);
  ctx.lineTo(centerX - 30, y);
  ctx.moveTo(centerX + 30, y);
  ctx.lineTo(centerX + 170, y);
  ctx.stroke();
  ctx.fillStyle = COLORS.primary;
  ctx.beginPath();
  ctx.moveTo(centerX, y - 9);
  ctx.lineTo(centerX + 11, y);
  ctx.lineTo(centerX, y + 9);
  ctx.lineTo(centerX - 11, y);
  ctx.closePath();
  ctx.fill();
  for (const dotX of [centerX - 22, centerX + 22]) {
    ctx.beginPath();
    ctx.arc(dotX, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSerialPill(ctx: Ctx, document: InvoiceDocument) {
  const label = `شماره سریال: ${document.serialDisplay}`;
  const size = fitFontSize(ctx, label, 720, 24, 15, 700);
  ctx.save();
  ctx.font = `700 ${size}px Vazirmatn, sans-serif`;
  const measured = ctx.measureText(label).width;
  ctx.restore();
  const width = Math.min(760, Math.max(360, measured + 64));
  const x = (W - width) / 2;
  fillRounded(ctx, x, 158, width, 48, 24, COLORS.primary);
  drawText(ctx, label, W / 2, 183, { size, weight: 700, color: COLORS.white, align: "center", baseline: "middle" });
}

function drawLabeledBox(ctx: Ctx, label: string, value: string, x: number, y: number, width: number, height: number, valueSize = 22) {
  fillRounded(ctx, x, y, width, height, 10, COLORS.primarySoft);
  strokeRounded(ctx, x, y, width, height, 10, COLORS.border, 1.2);
  drawText(ctx, label, x + width - 14, y + 20, { size: 14, weight: 700, color: COLORS.muted });
  ctx.save();
  ctx.font = `700 ${valueSize}px Vazirmatn, sans-serif`;
  const fitted = ellipsize(ctx, value, width - 28);
  ctx.restore();
  drawText(ctx, fitted, x + width - 14, y + height - 12, { size: valueSize, weight: 700, color: COLORS.text });
}

function drawInlineField(ctx: Ctx, label: string, value: string, rightX: number, baseline: number, maxWidth: number) {
  drawText(ctx, label, rightX, baseline, { size: 17, weight: 700, color: COLORS.muted });
  ctx.save();
  ctx.font = "700 17px Vazirmatn, sans-serif";
  const labelWidth = ctx.measureText(label).width;
  ctx.restore();
  const valueRight = rightX - labelWidth - 8;
  const available = Math.max(40, Math.min(maxWidth - labelWidth - 8, valueRight - CONTENT_LEFT));
  ctx.save();
  ctx.font = "600 18px Vazirmatn, sans-serif";
  const fitted = ellipsize(ctx, value, available);
  ctx.restore();
  drawText(ctx, fitted, valueRight, baseline, { size: 18, weight: 600, color: COLORS.text });
}

function drawAccountBox(ctx: Ctx, document: InvoiceDocument) {
  fillRounded(ctx, CONTENT_LEFT, 296, CONTENT_WIDTH, 96, 14, COLORS.primarySoft);
  strokeRounded(ctx, CONTENT_LEFT, 296, CONTENT_WIDTH, 96, 14, COLORS.border, 1.4);
  drawInlineField(ctx, "صورت‌حساب:", document.counterparty || "—", CONTENT_RIGHT - 26, 330, 520);
  drawInlineField(ctx, "فروشنده:", document.storeName, CONTENT_RIGHT - 26, 368, 520);
  drawInlineField(ctx, "موضوع:", document.title, 600, 330, 500);
  drawInlineField(ctx, "آدرس:", "—", 600, 368, 500);
}

function drawFirstHeader(ctx: Ctx, document: InvoiceDocument) {
  drawBorders(ctx);
  const titleSize = fitFontSize(ctx, document.typeLabel, CONTENT_WIDTH - 80, 52, 32, 800);
  drawText(ctx, document.typeLabel, W / 2, 112, { size: titleSize, weight: 800, color: COLORS.primary, align: "center" });
  drawOrnament(ctx, W / 2, 140);
  drawSerialPill(ctx, document);
  drawLabeledBox(ctx, "کد اقتصادی", "—", 880, 222, 296, 58);
  drawLabeledBox(ctx, "تاریخ", document.invoiceDate, CONTENT_LEFT, 222, 296, 58, 24);
  drawAccountBox(ctx, document);
  return 412;
}

function drawContinuationHeader(ctx: Ctx, document: InvoiceDocument) {
  drawBorders(ctx);
  const titleSize = fitFontSize(ctx, document.typeLabel, 640, 32, 22, 800);
  drawText(ctx, document.typeLabel, CONTENT_RIGHT, 88, { size: titleSize, weight: 800, color: COLORS.primary });
  const serialLabel = `شماره سریال: ${document.serialDisplay}`;
  const serialSize = fitFontSize(ctx, serialLabel, 700, 20, 13, 700);
  drawText(ctx, serialLabel, CONTENT_RIGHT, 124, { size: serialSize, weight: 700, color: COLORS.primary });
  drawText(ctx, `تاریخ: ${document.invoiceDate}`, CONTENT_LEFT, 88, { size: 20, weight: 600, color: COLORS.text, align: "left" });
  drawInlineField(ctx, "صورت‌حساب:", document.counterparty || "—", CONTENT_RIGHT, 176, 520);
  drawInlineField(ctx, "موضوع:", document.title, 600, 176, 500);
  return 202;
}

function drawTableHeader(ctx: Ctx, y: number, currencyLabel: string) {
  fillRounded(ctx, CONTENT_LEFT, y, CONTENT_WIDTH, TABLE_HEADER_HEIGHT, 14, COLORS.headerFill);
  ctx.save();
  ctx.fillStyle = COLORS.headerFill;
  ctx.fillRect(CONTENT_LEFT, y + TABLE_HEADER_HEIGHT / 2, CONTENT_WIDTH, TABLE_HEADER_HEIGHT / 2);
  ctx.restore();
  for (const x of SEPARATORS) drawLine(ctx, x, y, x, y + TABLE_HEADER_HEIGHT, COLORS.border, 1);
  drawText(ctx, "ردیف", 1141, y + 50, { size: 20, weight: 700, align: "center" });
  drawText(ctx, "شرح کالا / خدمات", 846, y + 50, { size: 20, weight: 700, align: "center" });
  drawText(ctx, "تعداد", 541, y + 50, { size: 20, weight: 700, align: "center" });
  drawText(ctx, "قیمت واحد", 396, y + 33, { size: 19, weight: 700, align: "center" });
  drawText(ctx, `(${currencyLabel})`, 396, y + 60, { size: 17, weight: 600, color: COLORS.muted, align: "center" });
  drawText(ctx, "قیمت کل", 180, y + 33, { size: 19, weight: 700, align: "center" });
  drawText(ctx, `(${currencyLabel})`, 180, y + 60, { size: 17, weight: 600, color: COLORS.muted, align: "center" });
  return y + TABLE_HEADER_HEIGHT;
}

function drawRow(ctx: Ctx, line: InvoiceDocument["lines"][number], index: number, y: number, height: number, nameLines: string[]) {
  if (index % 2 === 1) {
    ctx.save();
    ctx.fillStyle = COLORS.zebra;
    ctx.fillRect(CONTENT_LEFT, y, CONTENT_WIDTH, height);
    ctx.restore();
  }
  for (const x of SEPARATORS) drawLine(ctx, x, y, x, y + height, COLORS.grid, 1);
  drawLine(ctx, CONTENT_LEFT, y + height, CONTENT_RIGHT, y + height, COLORS.grid, 1);
  drawText(ctx, fa(index + 1), 1141, y + height / 2, { size: 19, weight: 700, align: "center", baseline: "middle" });
  const startY = y + (height - nameLines.length * 27) / 2 + 19;
  nameLines.forEach((name, position) => drawText(ctx, name, 1106 - 14, startY + position * 27, { size: 19, weight: 500 }));
  drawText(ctx, `${money(line.quantity)} ${line.unit}`, 541, y + height / 2, { size: 18, weight: 600, align: "center", baseline: "middle" });
  drawText(ctx, money(line.unitPrice), 396, y + height / 2, { size: 18, weight: 600, align: "center", baseline: "middle" });
  drawText(ctx, money(line.total), 180, y + height / 2, { size: 19, weight: 700, align: "center", baseline: "middle" });
}

function strokeTable(ctx: Ctx, top: number, bottom: number) {
  if (bottom <= top) return;
  strokeRounded(ctx, CONTENT_LEFT, top, CONTENT_WIDTH, bottom - top, 14, COLORS.border, 2);
}

function summaryWords(ctx: Ctx, document: InvoiceDocument) {
  ctx.save();
  ctx.font = "600 18px Vazirmatn, sans-serif";
  const lines = wrapLines(ctx, document.totalInWords, SUMMARY_WORDS_WIDTH - 36, 4);
  ctx.restore();
  return lines;
}

function summaryHeight(ctx: Ctx, document: InvoiceDocument) {
  const lines = summaryWords(ctx, document);
  const boxHeight = Math.max(84, lines.length * 25 + 38);
  return boxHeight + 18 + 24 + 20 + 126 + 18 + 24;
}

function drawSignature(ctx: Ctx, label: string, x: number, y: number, width: number) {
  fillRounded(ctx, x, y, width, 126, 14, "rgba(238, 240, 251, 0.55)");
  strokeRounded(ctx, x, y, width, 126, 14, COLORS.border, 1.4);
  drawText(ctx, label, x + width - 20, y + 34, { size: 18, weight: 700 });
  drawLine(ctx, x + 28, y + 92, x + width - 28, y + 92, COLORS.muted, 1.4, [5, 6]);
  drawText(ctx, "مهر و امضاء", x + width / 2, y + 114, { size: 13, weight: 500, color: COLORS.muted, align: "center" });
}

function drawSummaryHeading(ctx: Ctx, y: number) {
  drawText(ctx, "جمع‌بندی فاکتور", W / 2, y, { size: 22, weight: 700, color: COLORS.primary, align: "center" });
}

function drawSummary(ctx: Ctx, document: InvoiceDocument, y: number) {
  const lines = summaryWords(ctx, document);
  const boxHeight = Math.max(84, lines.length * 25 + 38);
  const totalX = CONTENT_RIGHT - SUMMARY_TOTAL_WIDTH;
  fillRounded(ctx, totalX, y, SUMMARY_TOTAL_WIDTH, boxHeight, 14, COLORS.primary);
  drawText(ctx, `جمع کل (${document.currencyLabel})`, CONTENT_RIGHT - 20, y + 32, { size: 18, weight: 700, color: COLORS.primarySoft });
  ctx.save();
  ctx.font = "800 30px Vazirmatn, sans-serif";
  const totalText = ellipsize(ctx, money(document.total), SUMMARY_TOTAL_WIDTH - 40);
  ctx.restore();
  drawText(ctx, totalText, CONTENT_RIGHT - 20, y + 66, { size: 30, weight: 800, color: COLORS.white });

  fillRounded(ctx, CONTENT_LEFT, y, SUMMARY_WORDS_WIDTH, boxHeight, 14, COLORS.primarySoft);
  strokeRounded(ctx, CONTENT_LEFT, y, SUMMARY_WORDS_WIDTH, boxHeight, 14, COLORS.border, 1.2);
  drawText(ctx, "مبلغ به حروف:", CONTENT_LEFT + SUMMARY_WORDS_WIDTH - 18, y + 30, { size: 16, weight: 700, color: COLORS.muted });
  lines.forEach((line, position) => drawText(ctx, line, CONTENT_LEFT + SUMMARY_WORDS_WIDTH - 18, y + 58 + position * 25, { size: 18, weight: 600 }));

  y += boxHeight + 18;
  const itemCount = document.lines.reduce((sum, line) => sum + line.quantity, 0);
  drawText(ctx, `تعداد اقلام: ${fa(itemCount)}`, CONTENT_RIGHT - 16, y + 20, { size: 16, weight: 600, color: COLORS.muted });
  drawText(ctx, `تاریخ: ${document.invoiceDate}`, W / 2, y + 20, { size: 16, weight: 600, color: COLORS.muted, align: "center" });
  drawText(ctx, `شماره سریال: ${document.serialDisplay}`, CONTENT_LEFT + 16, y + 20, { size: 16, weight: 600, color: COLORS.muted, align: "left" });
  y += 24 + 20;

  drawSignature(ctx, "امضاء فروشنده:", totalX, y, SUMMARY_TOTAL_WIDTH);
  drawSignature(ctx, "امضاء خریدار:", CONTENT_LEFT, y, SUMMARY_WORDS_WIDTH);
  y += 126 + 18;
  drawText(ctx, "این فاکتور به منزله رسید پرداخت نیست.", W / 2, y + 12, { size: 15, weight: 500, color: COLORS.muted, align: "center" });
  return y + 24;
}

function stampPages(pages: Page[], document: InvoiceDocument) {
  const total = pages.length;
  pages.forEach((page, index) => {
    const { ctx, badge } = page;
    const pageNumber = index + 1;
    fillRounded(ctx, badge.x, badge.y, badge.w, badge.h, 10, COLORS.primarySoft);
    strokeRounded(ctx, badge.x, badge.y, badge.w, badge.h, 10, COLORS.border, 1.1);
    const centerX = badge.x + badge.w / 2;
    drawText(ctx, `برگ ${fa(pageNumber)} از ${fa(total)}`, centerX, badge.y + 23, { size: 16, weight: 700, color: COLORS.primary, align: "center" });
    const pageId = `شناسه برگ: ${document.serialDisplay}/${fa(pageNumber)}`;
    const pageIdSize = fitFontSize(ctx, pageId, badge.w - 20, 13, 9, 500);
    drawText(ctx, pageId, centerX, badge.y + 44, { size: pageIdSize, weight: 500, color: COLORS.muted, align: "center" });

    drawLine(ctx, CONTENT_LEFT, H - 92, CONTENT_RIGHT, H - 92, COLORS.grid, 1);
    drawText(ctx, pageId, CONTENT_RIGHT, H - 58, { size: 13, weight: 500, color: COLORS.muted });
    const brand = `صادرشده با تنظیم — tanzimapp.ir${document.statusNote ? ` · ${document.statusNote}` : ""}`;
    drawText(ctx, brand, W / 2, H - 58, { size: 13, weight: 500, color: COLORS.muted, align: "center" });
    drawText(ctx, `برگ ${fa(pageNumber)} از ${fa(total)}`, CONTENT_LEFT, H - 58, { size: 13, weight: 600, color: COLORS.muted, align: "left" });
  });
}

export async function renderInvoicePages(document: InvoiceDocument): Promise<HTMLCanvasElement[]> {
  await documentFont();
  const pages: Page[] = [];
  let current!: Page;
  let tableTop = 0;
  let tableOpen = false;
  let y = 0;

  const startPage = (first: boolean, withTable: boolean) => {
    const canvas = window.document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, H);
    ctx.direction = "rtl";
    drawWatermark(ctx, document);
    const headerTableTop = first ? drawFirstHeader(ctx, document) : drawContinuationHeader(ctx, document);
    const page: Page = {
      canvas,
      ctx,
      badge: first ? { x: 380, y: 222, w: 480, h: 58 } : { x: 64, y: 100, w: 360, h: 52 },
      tableTop: withTable ? headerTableTop : headerTableTop + TABLE_HEADER_HEIGHT,
    };
    pages.push(page);
    current = page;
    tableTop = headerTableTop;
    tableOpen = withTable;
    if (withTable) {
      y = drawTableHeader(ctx, headerTableTop, document.currencyLabel);
    } else {
      drawSummaryHeading(ctx, page.tableTop + 6);
      y = page.tableTop + 36;
    }
  };

  startPage(true, true);
  for (let index = 0; index < document.lines.length; index += 1) {
    const line = document.lines[index];
    current.ctx.save();
    current.ctx.font = "500 19px Vazirmatn, sans-serif";
    const nameLines = wrapLines(current.ctx, line.product, COLUMN.product.width - 28);
    current.ctx.restore();
    const rowHeight = Math.max(58, nameLines.length * 27 + 26);
    if (y + rowHeight > CONTENT_BOTTOM) {
      if (tableOpen) strokeTable(current.ctx, tableTop, y);
      startPage(false, true);
    }
    drawRow(current.ctx, line, index, y, rowHeight, nameLines);
    y += rowHeight;
  }
  if (tableOpen) strokeTable(current.ctx, tableTop, y);

  const needed = summaryHeight(current.ctx, document);
  let summaryY = y;
  if (y + needed > CONTENT_BOTTOM) {
    startPage(false, false);
    summaryY = y;
  } else if (tableOpen) {
    // Keep totals, amount in words and signatures in the bottom block of the
    // final page, matching the reference invoice layout rather than floating
    // them directly under a short table.
    summaryY = Math.max(y, CONTENT_BOTTOM - needed);
  }
  drawSummary(current.ctx, document, summaryY);
  stampPages(pages, document);
  return pages.map((page) => page.canvas);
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
