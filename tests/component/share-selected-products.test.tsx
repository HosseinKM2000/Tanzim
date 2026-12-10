import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { expect, it, vi } from "vitest";

import { ShareProductsMenu } from "@/features/app/inventory/components/share-products-menu";
import type { Product } from "@/features/app/inventory/types";

const mocks = vi.hoisted(() => ({ all: vi.fn(), pdf: vi.fn(), download: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/shared/auth/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/shared/access/use-entitlement", () => ({ useEntitlementAccess: vi.fn() }));
vi.mock("@/shared/access/access-state", () => ({ accessState: {
  hasStorePermission: () => true, canUseTool: () => true, user: () => ({ id: 1, store_id: 2 }),
} }));
vi.mock("@/features/app/inventory/services/inventory-service", () => ({ inventoryService: { getAll: mocks.all } }));
vi.mock("@/features/app/inventory/services/products-pdf", () => ({
  createProductsCatalogPdf: mocks.pdf, triggerFileDownload: mocks.download, canShareFileNatively: () => false,
}));

it("exports selected products even when the current filter hides them", async () => {
  const visible = { id: 1, deleted_at: null } as Product;
  const selected = { id: 2, deleted_at: null } as Product;
  const pdf = new File([], "products.pdf");
  mocks.all.mockResolvedValue([visible, selected]);
  mocks.pdf.mockResolvedValue(pdf);
  render(<Theme><ShareProductsMenu products={[visible]} categoryNames={new Map()} categoryId={null} selectedProductIds={new Set([2])} /></Theme>);

  fireEvent.click(screen.getByRole("button", { name: "اشتراک‌گذاری محصولات انتخاب‌شده" }));
  fireEvent.click(screen.getByRole("button", { name: /دانلود PDF محصولات/ }));
  await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(pdf));
  expect(mocks.pdf).toHaveBeenCalledWith(expect.objectContaining({ products: [selected] }));
});
