import { apiFetch } from "@/shared/api/client";
import { compressImageForOcr, OCR_CLIENT_TIMEOUT_MS, OCR_MAX_PAGES, OCR_TIMEOUT_MESSAGE, lineNeedsReview, type OcrInvoiceResult } from "@/features/invoices/invoice-ocr.service";
import { canonicalToDisplay } from "@/shared/lib/money/money";
import type { ExtractedRow } from "./product-import-domain";

export function ocrPriceToDisplayText(unitPrice: number | null | undefined): string {
  if (unitPrice == null) return "";
  try {
    return String(canonicalToDisplay(unitPrice));
  } catch {
    return "";
  }
}

export function extractedRowsFromOcrLines(
  lines: OcrInvoiceResult["lines"],
  invoiceType: "purchase" | "sale",
  sourcePrefix: string,
  includeReview = true,
): ExtractedRow[] {
  return lines.map((line, index) => {
    const priceText = ocrPriceToDisplayText(line.unit_price);
    return {
      sourceId: `${sourcePrefix}-${index + 1}`,
      name: line.name_raw,
      quantity: String(line.quantity),
      salePrice: invoiceType === "sale" ? priceText : "",
      purchasePrice: invoiceType === "purchase" ? priceText : "",
      productId: line.matched_product_id ?? undefined,
      ...(includeReview ? {
        confidence: line.confidence,
        needsReview: lineNeedsReview(line),
        reviewReasons: line.review_reasons,
      } : {}),
    };
  });
}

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
      rows: extractedRowsFromOcrLines(result.lines, invoiceType, "dongi"),
    };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(OCR_TIMEOUT_MESSAGE, { cause: error });
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}
