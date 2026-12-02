import { describe, expect, it } from "vitest";
import { buildReviewRows, extractMockRows, normalizeImportDigits, normalizeImportText, summarizeReview } from "@/features/import-workflow/mock-ocr-domain";
import { createProductInitialValues } from "@/features/app/inventory/form/product-form.initial";

const product = (id: number, name: string) => ({ ...createProductInitialValues(), id, custom_label: name });

describe("mock OCR import domain", () => {
  it("normalizes Persian and Arabic input without guessing currency", () => {
    expect(normalizeImportDigits("۱۲٣٬۴۵۶")).toBe("123٬456");
    expect(normalizeImportText("  كالا ي تست  ")).toBe("کالا ی تست");
  });

  it("prefers an exact product id and otherwise requires one exact normalized name", () => {
    const rows = buildReviewRows([
      { sourceId: "a", productId: 2, name: "نام دیگر", quantity: "۲", salePrice: "", purchasePrice: "" },
      { sourceId: "b", name: "  فيلتر روغن ", quantity: "1", salePrice: "100", purchasePrice: "80" },
    ], [product(1, "فیلتر روغن"), product(2, "لنت")]);
    expect(rows.map((row) => [row.state, row.matchedProductId])).toEqual([["MATCHED", 2], ["MATCHED", 1]]);
  });

  it("blocks ambiguous, duplicate and invalid rows", () => {
    const ambiguous = buildReviewRows([{ sourceId: "a", name: "روغن", quantity: "1", salePrice: "", purchasePrice: "" }], [product(1, "روغن"), product(2, "روغن")]);
    expect(ambiguous[0].state).toBe("AMBIGUOUS");
    const duplicate = buildReviewRows([
      { sourceId: "a", name: "شمع", quantity: "1", salePrice: "", purchasePrice: "" },
      { sourceId: "b", name: "شمع", quantity: "1", salePrice: "", purchasePrice: "" },
    ], []);
    expect(duplicate[1].state).toBe("INVALID");
    expect(summarizeReview(duplicate).INVALID).toBe(1);
  });

  it("offers deterministic scenarios and an explicit failure", async () => {
    await expect(extractMockRows("multiple")).resolves.toHaveLength(3);
    await expect(extractMockRows("failure")).rejects.toThrow("استخراج آزمایشی");
  });
});
