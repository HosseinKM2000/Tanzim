import { describe, expect, it } from "vitest";
import { lineNeedsReview, ocrTotalsMismatch, OCR_MAX_EDGE, OCR_JPEG_QUALITY, OCR_MAX_IMAGE_BYTES } from "@/features/invoices/invoice-ocr.service";

describe("invoice OCR review signals", () => {
  it("flags a line that failed arithmetic or carries a review reason", () => {
    expect(lineNeedsReview({ verified: true, confidence: 0.96, needs_review: false, review_reasons: [] })).toBe(false);
    expect(lineNeedsReview({ verified: false, confidence: 0.7, needs_review: true, review_reasons: ["مقیاس قیمت با جمع فاکتور اصلاح شد"] })).toBe(true);
  });

  it("detects an invoice total that does not match the line sum", () => {
    expect(ocrTotalsMismatch({ printed_total: 245780, calculated_total: 2457800 })).toBe(true);
    expect(ocrTotalsMismatch({ printed_total: 245780, calculated_total: 245780 })).toBe(false);
  });

  it("uses one client resize ceiling and the shared byte limit", () => {
    expect(OCR_MAX_EDGE).toBe(2048);
    expect(OCR_JPEG_QUALITY).toBe(0.9);
    expect(OCR_MAX_IMAGE_BYTES).toBe(12 * 1024 * 1024);
  });
});
