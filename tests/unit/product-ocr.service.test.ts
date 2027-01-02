import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(), compress: vi.fn(),
  user: vi.fn<() => { price_display_unit?: "TOMAN" | "RIAL" } | null>(() => null),
}));
vi.mock("@/shared/api/client", () => ({ apiFetch: mocks.apiFetch }));
vi.mock("@/shared/access/access-state", () => ({ accessState: { user: mocks.user } }));
vi.mock("@/features/invoices/invoice-ocr.service", async () => {
  const actual = await vi.importActual<typeof import("@/features/invoices/invoice-ocr.service")>("@/features/invoices/invoice-ocr.service");
  return { ...actual, compressImageForOcr: mocks.compress };
});

import { extractProductRowsFromImage, extractedRowsFromOcrLines } from "@/features/import-workflow/product-ocr.service";

describe("product OCR service", () => {
  beforeEach(() => { mocks.apiFetch.mockReset(); mocks.compress.mockReset(); mocks.user.mockReturnValue(null); });
  afterEach(() => mocks.user.mockReturnValue(null));

  it("converts canonical OCR prices to the active RIAL display unit", async () => {
    mocks.user.mockReturnValue({ price_display_unit: "RIAL" });
    const lines = [{ name_raw: "لنت ترمز", quantity: 2, unit_price: 1_200, matched_product_id: null, unit: "unit" as const, unit_label: "عدد", pack_size: null, line_total: 2_400, verified: false, confidence: 1, matched_product_name: null, current_stock: 0, suggested_price: 0, match_score: 0 }];
    const rows = extractedRowsFromOcrLines(lines, "sale", "test", false);
    expect(rows[0]).toMatchObject({ salePrice: "12000", purchasePrice: "" });
    expect(rows[0]).not.toHaveProperty("confidence");
  });

  it("sends the compressed image only to the authenticated backend and maps rows", async () => {
    mocks.compress.mockResolvedValue("data:image/jpeg;base64,abc");
    mocks.apiFetch.mockResolvedValue({ quality: { ok: true }, lines: [{ name_raw: "لنت ترمز", quantity: 4, unit_price: 1200, matched_product_id: 91 }] });
    const { rows } = await extractProductRowsFromImage(new File(["x"], "invoice.jpg", { type: "image/jpeg" }), "toman");
    expect(mocks.apiFetch).toHaveBeenCalledWith("/imports/ocr", expect.objectContaining({
      method: "POST",
      json: expect.objectContaining({ image_base64: "data:image/jpeg;base64,abc", currency_preference: "toman", invoice_type: "purchase" }),
    }));
    expect(rows[0]).toMatchObject({ name: "لنت ترمز", quantity: "4", salePrice: "", purchasePrice: "1200", productId: 91 });
  });

  it("does not invent rows when provider quality is insufficient", async () => {
    mocks.compress.mockResolvedValue("data:image/jpeg;base64,abc");
    mocks.apiFetch.mockResolvedValue({ quality: { ok: false, message: "تصویر خوانا نیست" }, lines: [] });
    await expect(extractProductRowsFromImage(new File(["x"], "bad.jpg"))).rejects.toThrow("تصویر خوانا نیست");
  });
});
