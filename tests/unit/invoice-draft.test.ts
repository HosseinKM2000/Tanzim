import { afterEach, describe, expect, it, vi } from "vitest";
import type { PriceDisplayUnit } from "@/shared/lib/money/money";

const currentUser = vi.hoisted(() => vi.fn<() => { price_display_unit?: PriceDisplayUnit } | null>(() => null));
vi.mock("@/shared/access/access-state", () => ({ accessState: { user: currentUser } }));

import { draftLinesForCurrentUnit } from "@/features/invoices/invoice-draft";

const line = (price: string) => ({ productId: "1", quantity: "1", price, unit: "unit" as const });

describe("invoice draft price unit conversion", () => {
  afterEach(() => currentUser.mockReturnValue(null));

  it("treats legacy drafts without a valid saved unit as toman and converts to rial", () => {
    currentUser.mockReturnValue({ price_display_unit: "RIAL" });
    expect(draftLinesForCurrentUnit([line("125000"), line("")], undefined).map((row) => row.price)).toEqual(["1250000", ""]);
    expect(draftLinesForCurrentUnit([line("125000")], "TOMAN")[0].price).toBe("1250000");
    expect(draftLinesForCurrentUnit([line("125000")], "UNKNOWN")[0].price).toBe("1250000");
  });

  it("converts rial drafts to toman and leaves same-unit drafts untouched", () => {
    currentUser.mockReturnValue({ price_display_unit: "TOMAN" });
    const rialDraft = [line("1250000")];
    expect(draftLinesForCurrentUnit(rialDraft, "RIAL")[0].price).toBe("125000");
    const same = draftLinesForCurrentUnit(rialDraft, "TOMAN");
    expect(same).toBe(rialDraft);
  });

  it("leaves empty and invalid saved prices untouched", () => {
    currentUser.mockReturnValue({ price_display_unit: "RIAL" });
    expect(draftLinesForCurrentUnit([line(""), line("12.5")], "TOMAN")).toEqual([line(""), line("12.5")]);
  });
});
