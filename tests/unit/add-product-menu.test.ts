import { describe, expect, it, vi } from "vitest";
import { getAddProductOptions } from "@/features/app/inventory/components/add-product-menu";

const mockAccess = vi.hoisted(() => ({
  canWrite: vi.fn(() => true),
  hasStorePermission: vi.fn(() => true),
  canUseTool: vi.fn(() => true),
}));

vi.mock("@/shared/access/access-state", () => ({
  accessState: mockAccess,
}));

describe("TZM-PRELAUNCH-FIX-003 add product menu options", () => {
  it("returns the 3 methods in the required order when online and permitted", () => {
    const options = getAddProductOptions({ isOffline: false, capacityFull: false });
    expect(options.map((o) => o.id)).toEqual(["manual", "excel", "invoice_scan"]);
    expect(options.every((o) => o.enabled)).toBe(true);
  });

  it("disables invoice scan with an offline reason while keeping manual & excel enabled", () => {
    const options = getAddProductOptions({ isOffline: true, capacityFull: false });
    expect(options[0].enabled).toBe(true);
    expect(options[1].enabled).toBe(true);
    expect(options[2].enabled).toBe(false);
    expect(options[2].disabledReason).toContain("اینترنت");
  });

  it("keeps invoice capture available when product capacity is full", () => {
    const options = getAddProductOptions({ isOffline: false, capacityFull: true });
    expect(options.map(option => option.enabled)).toEqual([false, false, true]);
  });
});
