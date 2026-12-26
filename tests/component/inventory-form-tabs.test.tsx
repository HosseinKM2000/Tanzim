import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProductForm } from "@/features/app/inventory/components/inventory-form";
import { accessState } from "@/shared/access/access-state";
import type { Product } from "@/features/app/inventory/types";

vi.mock("@/features/setting/mutations/use-categories", () => ({
  useCategories: () => ({ data: [{ id: 1, name: "لوازم برقی", description: "" }] }),
}));
vi.mock("@/features/setting/mutations/use-labels", () => ({
  useLabels: () => ({ data: [] }),
}));
vi.mock("@/features/barcode/components/barcode-manager", () => ({
  BarcodeManager: () => <div data-testid="barcode-manager">BarcodeManager</div>,
}));
vi.mock("@/features/product-identification/identification-settings.api", () => ({
  getIdentificationSettingsForProductForm: async () => ({
    store_id: 1, sku_mode: "manual", barcode_mode: "legacy", sku_prefix: null, sku_suffix: null,
    sku_separator: "-", sequence_width: 6, sku_template: null, allow_manual_override: false,
    default_internal_symbology: "datamatrix", sku_normalization_version: 1, version: 1,
  }),
}));
vi.mock("@/shared/lib/drafts/use-persistent-draft", () => ({
  usePersistentDraft: () => ({
    hasDraft: false,
    scheduleSave: vi.fn(),
    clearDraft: vi.fn(async () => {}),
  }),
}));

function renderForm(props: React.ComponentProps<typeof ProductForm>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Theme>
        <ProductForm {...props} />
      </Theme>
    </QueryClientProvider>,
  );
}

const sampleProduct: Product = {
  id: 12,
  catalog_product_id: 12,
  is_catalog_backed: false,
  category_id: 1,
  label_ids: [],
  quantity: 5,
  price: 250000,
  sale_price: 250000,
  purchase_price: 180000,
  price_missing: false,
  custom_label: "فیلتر روغن",
  note: "قفسه ۱",
  low_stock_threshold: 2,
  low_stock_alert: true,
  is_hidden: false,
  image_url: null,
  deleted_at: null,
  status: "in_stock",
  created_at: "2026-12-01T10:00:00.000Z",
  updated_at: "2026-12-02T10:00:00.000Z",
  catalog_product: {
    id: 12,
    industry_id: 1,
    is_active: true,
    name: "فیلتر روغن",
    description: null,
    brand: null,
    image_url: null,
    is_packaged: false,
    pack_size: null,
    created_at: "2026-12-01T10:00:00.000Z",
  },
};

describe("ProductForm Pill Tabs (TZM-PRELAUNCH-FIX-010)", () => {
  beforeEach(() => {
    vi.spyOn(accessState, "hasStorePermission").mockReturnValue(true);
    vi.spyOn(accessState, "canUse").mockReturnValue(true);
  });

  it("renders 4 tabs in create mode (hiding history tab) and 5 tabs in edit mode", () => {
    const { unmount } = renderForm({ mode: "create" });
    expect(screen.getAllByRole("tab")).toHaveLength(4);
    expect(screen.queryByRole("tab", { name: "سوابق و اطلاعات ثبت" })).toBeNull();
    unmount();

    renderForm({ mode: "edit", initial: sampleProduct });
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    expect(screen.getByRole("tab", { name: "سوابق و اطلاعات ثبت" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "سوابق و اطلاعات ثبت" }));
    expect(screen.queryByText("تاریخ ایجاد")).toBeNull();
    expect(screen.queryByText("آخرین بروزرسانی")).toBeNull();
  });

  it("preserves values across tab switches and submits unified form from any tab", async () => {
    const onSubmit = vi.fn();
    renderForm({ mode: "create", onSubmit });

    const nameInput = screen.getByPlaceholderText("نام محصول");
    fireEvent.change(nameInput, { target: { name: "custom_label", value: "شمع خودرو" } });

    fireEvent.click(screen.getByRole("tab", { name: "اطلاعات تکمیلی" }));
    const noteInput = screen.getByPlaceholderText(/راهرو/);
    fireEvent.change(noteInput, { target: { name: "note", value: "قفسه B2" } });

    fireEvent.click(screen.getByRole("tab", { name: "مدیریت موجودی" }));
    fireEvent.click(screen.getByRole("button", { name: "ثبت محصول" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      custom_label: "شمع خودرو",
      note: "قفسه B2",
    });
  });

  it("submits a policy-authorized manual SKU with the product create intent", async () => {
    const onSubmit = vi.fn();
    renderForm({ mode: "create", onSubmit });

    fireEvent.change(screen.getByPlaceholderText("نام محصول"), { target: { name: "custom_label", value: "کالای SKU" } });
    fireEvent.click(screen.getByRole("tab", { name: "بارکد و شناسه‌ها" }));
    const skuInput = await screen.findByPlaceholderText("مثلاً PRD-000123");
    fireEvent.change(skuInput, { target: { value: " 00ab-123 " } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت محصول" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][2]).toEqual({ value: " 00ab-123 ", source: "manual" });
  });

  it("lets a catalog-backed product enable packaging and submits it through catalog_product", async () => {
    const onSubmit = vi.fn();
    const catalogBacked: Product = {
      ...sampleProduct,
      is_catalog_backed: true,
      custom_label: null,
      catalog_product: sampleProduct.catalog_product!,
    };
    renderForm({ mode: "edit", initial: catalogBacked, onSubmit });

    fireEvent.click(screen.getByRole("tab", { name: "مدیریت موجودی" }));
    const packagingCard = screen.getByText("بسته‌بندی").closest<HTMLElement>(".rt-Card")!;
    const packagingSwitch = within(packagingCard).getByRole("switch");
    expect(packagingSwitch).toBeEnabled();
    fireEvent.click(packagingSwitch);
    fireEvent.change(screen.getByPlaceholderText("برای نمونه: ۱۲"), {
      target: { value: "12" },
    });

    fireEvent.click(screen.getByRole("button", { name: "ثبت تغییرات" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].catalog_product).toMatchObject({
      id: 12,
      name: "فیلتر روغن",
      is_packaged: true,
      pack_size: 12,
    });
  });

  it("switches to the tab containing the first invalid field when submitting from another tab", async () => {
    const onSubmit = vi.fn();
    renderForm({ mode: "create", onSubmit });

    // Switch away from main tab while name is still empty
    fireEvent.click(screen.getByRole("tab", { name: "اطلاعات تکمیلی" }));
    expect(screen.getByRole("tab", { name: "اطلاعات تکمیلی" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "ثبت محصول" }));

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "اطلاعات اصلی" }).getAttribute("aria-selected")).toBe("true");
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
