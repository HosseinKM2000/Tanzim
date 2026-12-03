import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProductCard } from "@/features/app/inventory/components/inventory-card";
import type { Product } from "@/features/app/inventory/types";

const mockNavigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
  Link: ({ children, ...props }: { children: React.ReactNode; [k: string]: unknown }) => (
    <a {...props}>{children}</a>
  ),
}));

vi.mock("@/shared/lib/infrastructure/media/useImage", () => ({
  useResolvedImage: () => ({ src: null, error: false }),
}));

vi.mock("@/shared/access/use-entitlement", () => ({
  useEntitlementAccess: () => ({ status: "active", requiresOnlineVerification: false }),
}));

vi.mock("@/shared/access/apprentice-mode", () => ({
  useApprenticeMode: () => ({ isApprenticeMode: false }),
}));

vi.mock("@/shared/access/access-state", () => ({
  accessState: {
    canWrite: () => true,
    hasStorePermission: () => true,
  },
}));

vi.mock("@/features/app/inventory/components/quick-stock-adjustment", () => ({
  QuickStockAdjustment: () => <button type="button">تغییر موجودی</button>,
}));

function makeProduct(): Product {
  return {
    id: 42,
    custom_label: "فیلتر هوای پراید",
    quantity: 7,
    price: 150000,
    sale_price: 150000,
    purchase_price: 100000,
    status: "in_stock",
    is_catalog_backed: false,
    category_id: null,
    label_ids: [],
    low_stock_alert: false,
    low_stock_threshold: 0,
    is_hidden: false,
    image_url: null,
  } as unknown as Product;
}

describe("TZM-PRELAUNCH-FIX-006 full-surface clickable ProductCard", () => {
  beforeEach(() => {
    mockNavigate.mockClear();
  });

  it("navigates to edit page when clicking product title in comfortable mode", () => {
    render(<ProductCard product={makeProduct()} viewMode="comfortable" />);
    fireEvent.click(screen.getByText("فیلتر هوای پراید"));
    expect(mockNavigate).toHaveBeenCalledWith({ to: "/inventory/edit", search: { id: 42 } });
  });

  it("navigates to edit page when clicking card in compact and grid modes", () => {
    const first = render(<ProductCard product={makeProduct()} viewMode="compact" />);
    fireEvent.click(screen.getByText("فیلتر هوای پراید"));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    first.unmount();

    mockNavigate.mockClear();
    render(<ProductCard product={makeProduct()} viewMode="grid" />);
    fireEvent.click(screen.getByText("فیلتر هوای پراید"));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it("does not navigate to edit when clicking independent delete button or in selection mode", () => {
    const onDelete = vi.fn();
    const onToggle = vi.fn();
    const { rerender } = render(
      <ProductCard product={makeProduct()} viewMode="comfortable" onDelete={onDelete} />,
    );
    const deleteButtons = screen.getAllByLabelText("حذف فیلتر هوای پراید");
    fireEvent.click(deleteButtons[0]);
    expect(onDelete).toHaveBeenCalledWith(42);
    expect(mockNavigate).not.toHaveBeenCalled();

    rerender(
      <ProductCard
        product={makeProduct()}
        viewMode="comfortable"
        selectionMode
        onToggleSelection={onToggle}
      />,
    );
    fireEvent.click(screen.getByText("فیلتر هوای پراید"));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
