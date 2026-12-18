import type { Product } from "../types";
import { formatJalaliDate } from "@/shared/lib/date/jalali";
import { buildPdfFileFromCanvases, ensurePersianPdfFont } from "@/shared/lib/pdf/pdf-from-canvases";
import { currencyUnitLabel } from "@/shared/lib/currency";

const W = 1240;
const H = 1754;
const formatFa = (value: number) => new Intl.NumberFormat("fa-IR").format(value);

export type CustomerSafeProductRow = {
  index: number;
  name: string;
  category: string;
  availability: string;
  salePriceText: string;
};

/**
 * Maps products into customer-safe rows for quick PDF export/sharing.
 * Never includes confidential purchase prices, profit margins, or private notes.
 */
export function buildCustomerSafeProductRows(
  products: readonly Product[],
  categoryNames: ReadonlyMap<number, string>,
): CustomerSafeProductRow[] {
  return products.map((product, idx) => {
    const name = product.custom_label?.trim() || product.catalog_product?.name?.trim() || "محصول";
    const category =
      product.category_id != null ? (categoryNames.get(product.category_id) ?? "—") : "—";
    const availability = product.quantity > 0 ? `موجود (${formatFa(product.quantity)})` : "ناموجود";
    const rawPrice = product.sale_price ?? product.price;
    const salePriceText = rawPrice != null && rawPrice > 0 ? `${formatFa(rawPrice)} ${currencyUnitLabel()}` : "تماس بگیرید";
    return {
      index: idx + 1,
      name,
      category,
      availability,
      salePriceText,
    };
  });
}

export function buildProductsPdfFilename(storeName: string, nowIso = new Date().toISOString()): string {
  const safeStore = (storeName || "تنظیم")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-");
  const jalaliDate = formatJalaliDate(nowIso).replace(/\//g, "-");
  return `${safeStore}-فهرست-محصولات-${jalaliDate}.pdf`;
}

function wrapText(context: CanvasRenderingContext2D, value: string, maxWidth: number): string[] {
  const words = value.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && context.measureText(next).width > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function drawHeader(
  context: CanvasRenderingContext2D,
  storeName: string,
  dateLabel: string,
  totalCount: number,
  page: number,
) {
  context.fillStyle = "#5B21B6";
  context.fillRect(0, 0, W, 18);

  context.fillStyle = "#1F1235";
  context.textAlign = "right";
  context.direction = "rtl";
  context.font = "800 32px Vazirmatn";
  context.fillText(storeName || "فروشگاه تنظیم", 1160, 66);

  context.font = "700 40px Vazirmatn";
  context.fillText("فهرست محصولات", 1160, 122);

  context.font = "500 22px Vazirmatn";
  context.fillStyle = "#4B5563";
  context.fillText(`تعداد اقلام: ${formatFa(totalCount)} مورد`, 1160, 166);

  context.textAlign = "left";
  context.direction = "ltr";
  context.fillText(`صفحه ${formatFa(page)}`, 80, 74);
  context.direction = "rtl";
  context.fillText(`تاریخ تهیه: ${dateLabel}`, 80, 118);
}

function drawTableHeader(context: CanvasRenderingContext2D, y: number): number {
  context.fillStyle = "#EDE9FE";
  context.fillRect(80, y, 1080, 56);
  context.fillStyle = "#3B0764";
  context.font = "700 22px Vazirmatn";
  context.textAlign = "right";
  context.direction = "rtl";
  context.fillText("ردیف", 1135, y + 36);
  context.fillText("نام محصول", 1045, y + 36);
  context.fillText("دسته‌بندی", 585, y + 36);
  context.fillText("موجودی", 390, y + 36);
  context.fillText("قیمت فروش", 215, y + 36);
  return y + 56;
}

export async function createProductsCatalogPdf(params: {
  products: readonly Product[];
  categoryNames: ReadonlyMap<number, string>;
  storeName: string;
}): Promise<File> {
  await ensurePersianPdfFont();
  const rows = buildCustomerSafeProductRows(params.products, params.categoryNames);
  const nowIso = new Date().toISOString();
  const dateLabel = formatJalaliDate(nowIso);
  const pages: HTMLCanvasElement[] = [];

  let canvas!: HTMLCanvasElement;
  let context!: CanvasRenderingContext2D;
  let y = 0;

  const nextPage = () => {
    canvas = window.document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    context = canvas.getContext("2d")!;
    context.fillStyle = "#FFFFFF";
    context.fillRect(0, 0, W, H);
    pages.push(canvas);
    drawHeader(context, params.storeName, dateLabel, rows.length, pages.length);
    y = drawTableHeader(context, 200);
  };

  nextPage();

  for (const row of rows) {
    context.font = "500 21px Vazirmatn";
    const nameLines = wrapText(context, row.name, 420);
    const catLines = wrapText(context, row.category, 165);
    const lineCount = Math.max(nameLines.length, catLines.length);
    const rowHeight = Math.max(54, lineCount * 30 + 22);

    if (y + rowHeight > H - 70) {
      nextPage();
    }

    context.strokeStyle = "#E5E7EB";
    context.strokeRect(80, y, 1080, rowHeight);

    context.fillStyle = "#1F2937";
    context.textAlign = "right";
    context.direction = "rtl";
    context.fillText(formatFa(row.index), 1135, y + 34);
    nameLines.forEach((line, i) => context.fillText(line, 1045, y + 34 + i * 30));
    catLines.forEach((line, i) => context.fillText(line, 585, y + 34 + i * 30));
    context.fillText(row.availability, 390, y + 34);
    context.fillText(row.salePriceText, 215, y + 34);

    y += rowHeight;
  }

  return buildPdfFileFromCanvases(
    pages,
    buildProductsPdfFilename(params.storeName, nowIso),
    W,
    H,
  );
}

export function canShareFileNatively(file: File): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export function triggerFileDownload(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
