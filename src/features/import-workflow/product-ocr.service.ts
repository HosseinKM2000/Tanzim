import { apiFetch } from "@/shared/api/client";
import { compressImageForOcr, type OcrInvoiceResult } from "@/features/invoices/invoice-ocr.service";
import type { ExtractedRow } from "./mock-ocr-domain";

export async function extractProductRowsFromImage(file: File, currency: "auto" | "toman" | "rial" = "auto"): Promise<ExtractedRow[]> {
  const image = await compressImageForOcr(file);
  const result = await apiFetch<OcrInvoiceResult>("/imports/ocr", {
    method: "POST",
    json: { image_base64: image, currency_preference: currency },
  });
  if (!result.quality.ok || result.lines.length === 0) {
    throw new Error(result.quality.message || "کالایی در تصویر شناسایی نشد");
  }
  return result.lines.map((line, index) => ({
    sourceId: `dongi-${index + 1}`,
    name: line.name_raw,
    quantity: String(line.quantity),
    salePrice: line.unit_price == null ? "" : String(line.unit_price),
    purchasePrice: line.unit_price == null ? "" : String(line.unit_price),
    productId: line.matched_product_id ?? undefined,
  }));
}
