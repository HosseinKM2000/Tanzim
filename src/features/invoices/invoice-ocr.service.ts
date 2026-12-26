import { apiFetch } from "@/shared/api/client";

export const OCR_MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const OCR_MAX_EDGE = 2048;
export const OCR_JPEG_QUALITY = 0.9;
export const OCR_CLIENT_TIMEOUT_MS = 90_000;
export const OCR_MAX_PAGES = 5;
export const OCR_TIMEOUT_MESSAGE = "خواندن تصویر بیش از ۹۰ ثانیه طول کشید. اتصال را بررسی کنید و دوباره تلاش کنید.";
const OCR_OVERSIZE_MESSAGE = "حجم تصویر بیشتر از ۱۲ مگابایت است و فشرده‌سازی آن در این دستگاه ممکن نشد.";

function dataUrlBytes(dataUrl: string) {
  const encoded = dataUrl.split(",", 2)[1] ?? "";
  return Math.floor(encoded.length * 3 / 4);
}

export type OcrLineItem = {
  name_raw: string;
  quantity: number;
  unit: "unit" | "pack";
  unit_label: string;
  pack_size: number | null;
  unit_price: number;
  line_total: number;
  verified: boolean;
  confidence: number;
  matched_product_id: number | null;
  matched_product_name: string | null;
  current_stock: number;
  suggested_price: number;
  match_score: number;
  barcode?: string | null;
  review_reasons?: string[];
  needs_review?: boolean;
  page?: number;
};

export type OcrInvoiceResult = {
  supplier_name: string | null;
  buyer_name?: string | null;
  invoice_no: string | null;
  invoice_date: string | null;
  currency: string;
  printed_total: number | null;
  calculated_total: number;
  lines: OcrLineItem[];
  review_reasons?: string[];
  quality: { ok: boolean; message?: string; warnings?: string[] };
  sample?: boolean;
};

export type OcrScanRequest = {
  image?: string;
  images?: string[];
  currency?: "auto" | "toman" | "rial";
  invoice_type?: "purchase" | "sale";
  sample?: boolean;
};

export function ocrTotalsMismatch(result: Pick<OcrInvoiceResult, "printed_total" | "calculated_total">) {
  if (!result.printed_total || !result.calculated_total) return false;
  const delta = Math.abs(result.printed_total - result.calculated_total);
  return delta > Math.max(5, result.printed_total * 0.02);
}

export function lineNeedsReview(line: {
  verified?: boolean;
  confidence?: number;
  needs_review?: boolean;
  review_reasons?: string[];
}) {
  return Boolean(line.needs_review || !line.verified || (line.confidence ?? 1) < 0.85 || (line.review_reasons?.length ?? 0) > 0);
}

export async function compressImageForOcr(
  fileOrDataUrl: File | string,
  maxWidth = OCR_MAX_EDGE,
  maxHeight = OCR_MAX_EDGE,
  quality = OCR_JPEG_QUALITY
): Promise<string> {
  let dataUrl = "";
  if (typeof fileOrDataUrl === "string") {
    dataUrl = fileOrDataUrl;
  } else {
    dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(fileOrDataUrl);
    });
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxWidth || height > maxHeight) {
        if (width / height > maxWidth / maxHeight) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        } else {
          width = Math.round((width * maxHeight) / height);
          height = maxHeight;
        }
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(dataUrl);
        return;
      }

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      let output = canvas.toDataURL("image/jpeg", quality);
      if (dataUrlBytes(output) > OCR_MAX_IMAGE_BYTES) {
        output = canvas.toDataURL("image/jpeg", 0.72);
      }
      if (dataUrlBytes(output) > OCR_MAX_IMAGE_BYTES) {
        reject(new Error(OCR_OVERSIZE_MESSAGE));
        return;
      }
      resolve(output);
    };
    img.onerror = () => fileOrDataUrl instanceof File && fileOrDataUrl.size > OCR_MAX_IMAGE_BYTES
      ? reject(new Error(OCR_OVERSIZE_MESSAGE))
      : resolve(dataUrl);
    img.src = dataUrl;
  });
}

export const invoiceOcrService = {
  async processInvoice(payload: OcrScanRequest): Promise<OcrInvoiceResult> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), OCR_CLIENT_TIMEOUT_MS);
    try {
      return await apiFetch<OcrInvoiceResult>("/invoices/ocr", {
        method: "POST",
        signal: controller.signal,
        json: {
          image_base64: payload.image,
          images_base64: payload.images,
          currency_preference: payload.currency ?? "auto",
          invoice_type: payload.invoice_type ?? "purchase",
          sample: payload.sample ?? false,
        },
      });
    } catch (error) {
      if (controller.signal.aborted) throw new Error(OCR_TIMEOUT_MESSAGE, { cause: error });
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  },
};
