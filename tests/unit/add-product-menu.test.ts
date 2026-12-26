import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAddProductOptions } from "@/features/app/inventory/components/add-product-menu";

const mockAccess = vi.hoisted(() => ({
  canWrite: vi.fn(() => true),
  hasStorePermission: vi.fn((_permission: string) => true),
  canUse: vi.fn((_capability: string) => true),
  isDomainToolEnabled: vi.fn(() => true),
}));

vi.mock("@/shared/access/access-state", () => ({ accessState: mockAccess }));

describe("add product menu options", () => {
  beforeEach(() => {
    mockAccess.canWrite.mockReturnValue(true);
    mockAccess.hasStorePermission.mockReturnValue(true);
    mockAccess.canUse.mockReturnValue(true);
    mockAccess.isDomainToolEnabled.mockReturnValue(true);
  });

  it("returns all methods enabled when online and permitted", () => {
    const options = getAddProductOptions({ isOffline: false });
    expect(options.map((option) => option.id)).toEqual([
      "manual",
      "excel",
      "invoice_scan",
    ]);
    expect(options.every((option) => option.enabled)).toBe(true);
  });

  it("marks invoice scan as offline while keeping other methods enabled", () => {
    const options = getAddProductOptions({ isOffline: true });
    expect(options.map((option) => option.enabled)).toEqual([
      true,
      true,
      false,
    ]);
    expect(options[2].disabledKind).toBe("offline");
  });

  it("keeps invoice capture available when product capacity is full", () => {
    const options = getAddProductOptions({
      isOffline: false,
      capacityFull: true,
    });
    expect(options.map((option) => option.enabled)).toEqual([
      false,
      false,
      true,
    ]);
    expect(
      options.slice(0, 2).every((option) => option.disabledKind === "plan"),
    ).toBe(true);
  });

  it("distinguishes plan limits from role permissions", () => {
    mockAccess.canUse.mockImplementation(
      (capability) => capability !== "import.xlsx",
    );
    mockAccess.hasStorePermission.mockImplementation(
      (permission) => permission !== "products.create",
    );
    const options = getAddProductOptions({ isOffline: false });
    expect(options[0].disabledKind).toBe("permission");
    expect(options[1].disabledKind).toBe("plan");
    expect(options[2].enabled).toBe(true);
  });
});
