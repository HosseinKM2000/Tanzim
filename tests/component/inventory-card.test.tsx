import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProductCard } from "@/features/app/inventory/components/inventory-card";
import { QuickProductEditDialog } from "@/features/app/inventory/components/quick-product-edit-dialog";
import type { Product } from "@/features/app/inventory/types";
import type { ProductViewMode } from "@/features/app/inventory/services/inventory-list-preferences";

const mockNavigate = vi.fn();
const mockUpdate = vi.fn();
const mockPermission = vi.fn<(permission: string) => boolean>();

vi.mock("@/features/app/inventory/mutations/use-products", () => ({
  useUpdateProduct: () => ({ mutateAsync: mockUpdate, isPending: false }),
}));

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
    hasStorePermission: (permission: string) => mockPermission(permission),
    user: () => ({ id: 1, store_id: 2 }),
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

function SwipeCardHarness({
  viewMode,
  canDelete = false,
  onDelete,
  product = makeProduct(),
}: {
  viewMode: ProductViewMode;
  canDelete?: boolean;
  onDelete?: () => void;
  product?: Product;
}) {
  const [target, setTarget] = useState<{ product: Product; name: string } | null>(null);
  return <>
    <ProductCard
      product={product}
      viewMode={viewMode}
      onQuickEdit={(nextProduct, name) => setTarget({ product: nextProduct, name })}
    />
    {target ? <QuickProductEditDialog
      product={target.product}
      name={target.name}
      scope="1:2"
      canChangeQuantity={mockPermission("products.quantity.change")}
      canChangePrice={mockPermission("products.sale_price.view") && mockPermission("products.sale_price.change")}
      canDelete={canDelete}
      onDelete={() => {
        onDelete?.();
        setTarget(null);
      }}
      onClose={() => setTarget(null)}
    /> : null}
  </>;
}

describe("TZM-PRELAUNCH-FIX-006 full-surface clickable ProductCard", () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockUpdate.mockReset().mockResolvedValue(undefined);
    mockPermission.mockReset().mockReturnValue(true);
  });

  function pointer(target: HTMLElement, type: string, x: number, y: number) {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      isPrimary: { value: true },
      pointerType: { value: "touch" },
    });
    fireEvent(target, event);
  }

  it("snaps back after a left swipe and sends both edits only after confirmation", async () => {
    render(<SwipeCardHarness viewMode="compact" />);
    const card = screen.getByText("فیلتر هوای پراید").closest<HTMLElement>(".inventory-card")!;
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 145, 105);
    expect(card.style.getPropertyValue("--inventory-swipe-x")).toBe("-95px");
    pointer(card, "pointerup", 145, 105);
    expect(card.style.getPropertyValue("--inventory-swipe-x")).toBe("");
    fireEvent.click(card);
    expect(mockNavigate).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    expect(mockUpdate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "تعداد موجودی" }), { target: { value: "۱۲۳۴۵۶۷" } });
    expect(screen.getByRole("textbox", { name: "تعداد موجودی" })).toHaveValue("1,234,567");
    expect(screen.getByText("یک میلیون و دویست و سی و چهار هزار و پانصد و شصت و هفت عدد")).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "تعداد موجودی" }), { target: { value: "۰" } });
    expect(screen.getByText("صفر عدد")).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "قیمت فروش (تومان)" }), { target: { value: "۲۰۰۰۰۰" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید تغییرات" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mockUpdate).toHaveBeenCalledExactlyOnceWith({ id: 42, input: { quantity: 0, sale_price: 200000 } });
  });

  it("ignores vertical, short, and incomplete cancelled gestures and hides a forbidden sale price", async () => {
    mockPermission.mockImplementation((permission) => permission !== "products.sale_price.view");
    render(<SwipeCardHarness viewMode="grid" />);
    const card = screen.getByText("فیلتر هوای پراید").closest<HTMLElement>(".inventory-card")!;
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 225, 160);
    pointer(card, "pointerup", 160, 165);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 200, 105);
    pointer(card, "pointerup", 200, 105);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 205, 100);
    pointer(card, "pointercancel", 205, 100);
    expect(card.style.getPropertyValue("--inventory-swipe-x")).toBe("");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 150, 100);
    pointer(card, "pointerup", 150, 100);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "تعداد موجودی" })).toBeVisible());
    expect(screen.queryByRole("textbox", { name: "قیمت فروش (تومان)" })).not.toBeInTheDocument();
  });

  it("does not open quick edit when the browser cancels the pointer for native scrolling", async () => {
    render(<SwipeCardHarness viewMode="compact" />);
    const card = screen.getByText("فیلتر هوای پراید").closest<HTMLElement>(".inventory-card")!;

    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 145, 105);
    pointer(card, "pointercancel", 145, 105);

    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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

  async function openQuickEdit(card: HTMLElement) {
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    expect(card).toBeInTheDocument();
  }

  it("shows a trash action in quick edit that requests product deletion", async () => {
    const onDelete = vi.fn();
    render(<SwipeCardHarness viewMode="compact" canDelete onDelete={onDelete} />);
    const card = screen.getByText("فیلتر هوای پراید").closest<HTMLElement>(".inventory-card")!;
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 145, 105);
    pointer(card, "pointerup", 145, 105);
    fireEvent.click(card);
    await openQuickEdit(card);

    const deleteButton = screen.getByRole("button", { name: "حذف فیلتر هوای پراید" });
    expect(deleteButton).toBeEnabled();
    expect(deleteButton).not.toHaveAttribute("title");
    fireEvent.click(deleteButton);
    expect(onDelete).toHaveBeenCalledOnce();
    expect(mockUpdate).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the quick edit trash disabled for catalog-backed products", async () => {
    const onDelete = vi.fn();
    const catalogBacked = { ...makeProduct(), is_catalog_backed: true };
    render(<SwipeCardHarness viewMode="compact" canDelete onDelete={onDelete} product={catalogBacked} />);
    const card = screen.getByText("فیلتر هوای پراید").closest<HTMLElement>(".inventory-card")!;
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 145, 105);
    pointer(card, "pointerup", 145, 105);
    fireEvent.click(card);
    await openQuickEdit(card);

    const deleteButton = screen.getByRole("button", { name: "حذف فیلتر هوای پراید" });
    expect(deleteButton).toBeDisabled();
    expect(deleteButton).toHaveAttribute(
      "title",
      "محصولات کاتالوگی قابل حذف نیستند؛ آن‌ها را مخفی کنید.",
    );
    fireEvent.click(deleteButton);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("hides the quick edit trash when deletion is not allowed", async () => {
    render(<SwipeCardHarness viewMode="compact" />);
    const card = screen.getByText("فیلتر هوای پراید").closest<HTMLElement>(".inventory-card")!;
    pointer(card, "pointerdown", 240, 100);
    pointer(card, "pointermove", 145, 105);
    pointer(card, "pointerup", 145, 105);
    fireEvent.click(card);
    await openQuickEdit(card);

    expect(screen.queryByRole("button", { name: "حذف فیلتر هوای پراید" })).not.toBeInTheDocument();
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
