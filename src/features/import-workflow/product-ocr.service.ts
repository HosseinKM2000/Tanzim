import { apiFetch } from "@/shared/api/client";
import { compressImageForOcr, OCR_CLIENT_TIMEOUT_MS, OCR_MAX_PAGES, OCR_TIMEOUT_MESSAGE, lineNeedsReview, type OcrInvoiceResult } from "@/features/invoices/invoice-ocr.service";
import type { ExtractedRow } from "./product-import-domain";

export async function extractProductRowsFromImage(
  files: File | File[],
  currency: "auto" | "toman" | "rial" = "auto",
  invoiceType: "purchase" | "sale" = "purchase",
): Promise<{ rows: ExtractedRow[]; result: OcrInvoiceResult }> {
  const selected = (Array.isArray(files) ? files : [files]).slice(0, OCR_MAX_PAGES);
  const images = await Promise.all(selected.map((file) => compressImageForOcr(file)));
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), OCR_CLIENT_TIMEOUT_MS);
  try {
    const result = await apiFetch<OcrInvoiceResult>("/imports/ocr", {
      method: "POST",
      signal: controller.signal,
      json: {
        image_base64: images[0],
        images_base64: images.length > 1 ? images : undefined,
        currency_preference: currency,
        invoice_type: invoiceType,
      },
    });
    if (!result.lines?.length) {
      throw new Error(result.quality?.message || "کالایی در تصویر شناسایی نشد");
    }
    return {
      result,
      rows: result.lines.map((line, index) => ({
        sourceId: `dongi-${index + 1}`,
        name: line.name_raw,
        quantity: String(line.quantity),
        salePrice: invoiceType === "sale" && line.unit_price != null ? String(line.unit_price) : "",
        purchasePrice: invoiceType === "purchase" && line.unit_price != null ? String(line.unit_price) : "",
        productId: line.matched_product_id ?? undefined,
        confidence: line.confidence,
        needsReview: lineNeedsReview(line),
        reviewReasons: line.review_reasons,
      })),
    };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(OCR_TIMEOUT_MESSAGE, { cause: error });
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}
