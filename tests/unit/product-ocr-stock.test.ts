import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ReviewRow } from "@/features/import-workflow/product-import-domain";

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  requireWrite: vi.fn(),
  requireStorePermission: vi.fn(),
  requireCapability: vi.fn(),
  requireTool: vi.fn(),
  requireInventoryCapacity: vi.fn(),
}));

vi.mock("@/features/app/inventory/services/inventory.repository", () => ({
  inventoryRepository: { getAll: mocks.getAll, get: mocks.get },
}));
vi.mock("@/features/app/inventory/services/inventory-service", () => ({
  inventoryService: { create: mocks.create, update: mocks.update },
}));
vi.mock("@/shared/access/access-state", () => ({
  accessState: {
    requireWrite: mocks.requireWrite,
    requireStorePermission: mocks.requireStorePermission,
    requireCapability: mocks.requireCapability,
    requireTool: mocks.requireTool,
    requireInventoryCapacity: mocks.requireInventoryCapacity,
  },
}));
vi.mock("@/shared/lib/infrastructure/sync/sync-account-context", () => ({
  assertSyncAccountCurrent: vi.fn(),
}));

import { applyProductOcrStock, validateProductOcrStock } from "@/features/import-workflow/product-ocr-stock";

const scope = { actorId: 7, storeId: 9 } as never;
const row = (overrides: Partial<ReviewRow> = {}): ReviewRow => ({
  sourceId: "row-1",
  name: "کالای سریع",
  quantity: "",
  salePrice: "",
  purchasePrice: "",
  state: "NEW",
  quantityValue: null,
  salePriceValue: null,
  purchasePriceValue: null,
  matchedProductId: null,
  candidateIds: [],
  errors: [],
  excluded: false,
  ...overrides,
});

describe("product OCR stock policy", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.getAll.mockResolvedValue([]);
    mocks.create.mockResolvedValue(undefined);
  });

  it("validates and creates a name-only row with zero stock and a missing price", async () => {
    const nameOnly = row();
    await expect(validateProductOcrStock([nameOnly], { direction: "increase", updatePrices: false }, scope)).resolves.toBeUndefined();
    await expect(applyProductOcrStock(nameOnly, { direction: "increase", updatePrices: false }, scope)).resolves.toBeUndefined();

    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      custom_label: "کالای سریع",
      quantity: 0,
      price: 0,
      sale_price: null,
      purchase_price: null,
      price_missing: true,
      category_id: null,
    }));
  });

  it("allows a name-only new row in decrease mode because its effective delta is zero", async () => {
    await expect(validateProductOcrStock([row()], { direction: "decrease", updatePrices: false }, scope)).resolves.toBeUndefined();
  });

  it("still prevents creating negative stock for a new row with a positive decrease", async () => {
    await expect(validateProductOcrStock([
      row({ quantity: "2", quantityValue: 2 }),
    ], { direction: "decrease", updatePrices: false }, scope)).rejects.toThrow("ابتدا آن را با موجودی صفر ثبت کنید");
  });
});
