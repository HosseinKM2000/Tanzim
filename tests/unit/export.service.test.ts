import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { product } from "../helpers/product";
import type { PriceDisplayUnit } from "@/shared/lib/money/money";

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(), requireTool: vi.fn(), requireCapability: vi.fn(), apiFetch: vi.fn(), isOffline: vi.fn(),
  user: vi.fn<() => { id: number; store_id: number; price_display_unit?: PriceDisplayUnit } | null>(() => null),
  hasStorePermission: vi.fn(() => false),
}));
vi.mock("@/features/app/inventory/services/inventory-service", () => ({ inventoryService: { getAll: mocks.getAll } }));
vi.mock("@/shared/access/access-state", () => ({ accessState: {
  requireTool: mocks.requireTool,
  requireCapability: mocks.requireCapability,
  user: mocks.user,
  hasStorePermission: mocks.hasStorePermission,
} }));
vi.mock("@/shared/api/client", () => ({ apiFetch: mocks.apiFetch }));
vi.mock("@/shared/lib/infrastructure/network/network-service", () => ({
  networkService: { isOffline: mocks.isOffline },
}));

import { exportService, ServerExportUnavailableError } from "@/features/setting/services/export.service";

describe("export selection and availability", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.user.mockReturnValue(null);
    mocks.hasStorePermission.mockReturnValue(false);
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:export") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  });
  afterEach(() => mocks.user.mockReturnValue(null));

  it("exports RIAL display values and labels in local exports", async () => {
    mocks.user.mockReturnValue({ id: 1, store_id: 1, price_display_unit: "RIAL" });
    mocks.hasStorePermission.mockReturnValue(true);
    mocks.getAll.mockResolvedValue([product({ id: 1, sale_price: 12_500, purchase_price: 8_000, primary_sku: "SKU-0001" })]);
    await exportService.exportLocal({ format: "csv", scope: "selected", selectedIds: [1] });
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    const text = await blob.text();
    const [header, row] = text.replace(/^\uFEFF/, "").split("\n");
    expect(header).toContain("قیمت فروش (ریال)");
    expect(header).toContain("قیمت خرید (ریال)");
    expect(header).toContain("SKU");
    expect(row).toContain("SKU-0001");
    expect(row).toContain("125000");
    expect(row).toContain("80000");
  });

  it("rejects empty explicit selection", async () => {
    mocks.getAll.mockResolvedValue([product()]);
    await expect(exportService.exportLocal({ format: "csv", scope: "selected", selectedIds: [] })).rejects.toThrow();
  });

  it("exports only the selected local user's products", async () => {
    mocks.getAll.mockResolvedValue([product({ id: 1 }), product({ id: 2 }), product({ id: 3 })]);
    await expect(exportService.exportLocal({ format: "csv", scope: "selected", selectedIds: [2] })).resolves.toBe(1);
    expect(mocks.requireTool).toHaveBeenCalledWith("export");
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:export");
  });

  it("includes low and out-of-stock records in the low-stock scope", async () => {
    mocks.getAll.mockResolvedValue([
      product({ id: 1, status: "in_stock" }),
      product({ id: 2, status: "low_stock" }),
      product({ id: 3, status: "out_of_stock" }),
    ]);
    await expect(exportService.exportLocal({ format: "csv", scope: "low_stock" })).resolves.toBe(2);
  });

  it("embeds the local Vazirmatn face in printable table exports", async () => {
    mocks.getAll.mockResolvedValue([product({ custom_label: "محصول فارسی" })]);
    await exportService.exportLocal({ format: "xlsx", scope: "all" });
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    const html = await blob.text();
    expect(html).toContain("font-family:Vazirmatn");
    expect(html).toContain("Vazirmatn-Variable.woff2");
  });

  it("blocks server export while offline before making a request", async () => {
    mocks.isOffline.mockReturnValue(true);
    await expect(exportService.exportServer({ format: "csv", scope: "all" })).rejects.toBeInstanceOf(ServerExportUnavailableError);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});
