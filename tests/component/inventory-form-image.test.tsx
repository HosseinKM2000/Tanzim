import { Theme } from "@radix-ui/themes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProductForm } from "@/features/app/inventory/components/inventory-form";
import { createProductInitialValues } from "@/features/app/inventory/form/product-form.initial";
import type { Product } from "@/features/app/inventory/types";
import { accessState } from "@/shared/access/access-state";

const mocks = vi.hoisted(() => ({
  imageSave: vi.fn(),
  imageExists: vi.fn(),
  imageRemove: vi.fn(),
  toastError: vi.fn(),
  imagePreviewPending: false,
  draftOptions: null as { enabled?: boolean; onRestore?: (payload: unknown) => void } | null,
}));

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}));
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
    store_id: 1, sku_mode: "legacy", barcode_mode: "legacy", sku_prefix: null, sku_suffix: null,
    sku_separator: "-", sequence_width: 6, sku_template: null, allow_manual_override: false,
    default_internal_symbology: "datamatrix", sku_normalization_version: 1, version: 0,
  }),
}));
vi.mock("@/shared/lib/drafts/use-persistent-draft", () => ({
  usePersistentDraft: (options: { enabled?: boolean; onRestore?: (payload: unknown) => void }) => {
    mocks.draftOptions = options;
    return {
      hasDraft: false,
      scheduleSave: vi.fn(),
      clearDraft: vi.fn(async () => {}),
    };
  },
}));
vi.mock("@/shared/lib/infrastructure/media/image.service", () => ({
  imageService: {
    save: mocks.imageSave,
    exists: mocks.imageExists,
    remove: mocks.imageRemove,
  },
  isLocalImage: (path: unknown) => typeof path === "string" && path.startsWith("local://"),
}));
vi.mock("@/shared/lib/infrastructure/media/useImage", () => ({
  useImage: (path: string | null) =>
    mocks.imagePreviewPending && path?.startsWith("local://") ? undefined : path,
  useResolvedImage: (path: string | null) => ({
    src: mocks.imagePreviewPending && path?.startsWith("local://") ? undefined : path,
    loading: mocks.imagePreviewPending && path?.startsWith("local://"),
    error: undefined,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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
  image_url: "/uploads/original.png",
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

describe("ProductForm image selection", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((value) => {
      if (typeof value === "function" && "mockReset" in value) value.mockReset();
    });
    mocks.draftOptions = null;
    mocks.imagePreviewPending = false;
    vi.spyOn(accessState, "hasStorePermission").mockReturnValue(true);
    vi.spyOn(accessState, "canUse").mockReturnValue(true);
  });

  it("blocks submission until the selected image finishes processing", async () => {
    const pending = deferred<string>();
    mocks.imageSave.mockReturnValue(pending.promise);
    const onSubmit = vi.fn();
    const view = renderForm({ mode: "create", onSubmit });

    fireEvent.change(screen.getByPlaceholderText("نام محصول"), {
      target: { name: "custom_label", value: "محصول عکس‌دار" },
    });

    const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["image"], "product.png", { type: "image/png" });
    const submit = screen.getByRole("button", { name: "ثبت محصول" });
    act(() => {
      fireEvent.change(input, { target: { files: [file] } });
      // Selecting a file with Enter/Open can dispatch an implicit submit
      // before React commits the imageProcessing state update.
      fireEvent.submit(view.container.querySelector("form") as HTMLFormElement);
    });

    expect(submit).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve("local://product-new.webp");
      await pending.promise;
    });

    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      custom_label: "محصول عکس‌دار",
      image_url: "local://product-new.webp",
    });
  });

  it("keeps the image panel stable while the selected local image preview is loading", async () => {
    mocks.imagePreviewPending = true;
    mocks.imageSave.mockResolvedValue("local://product-loading.webp");
    const view = renderForm({ mode: "edit", initial: sampleProduct, onSubmit: vi.fn() });

    const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["image"], "product.webp", { type: "image/webp" })] },
    });

    await waitFor(() => expect(mocks.imageSave).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "تغییر تصویر محصول" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "انتخاب تصویر محصول" })).not.toBeInTheDocument();
  });

  it("does not enable persistent drafts while editing an existing product", () => {
    renderForm({ mode: "edit", initial: sampleProduct, onSubmit: vi.fn() });
    expect(mocks.draftOptions?.enabled).toBe(false);
  });

  it("accepts a product image dropped on the upload area", async () => {
    mocks.imageSave.mockResolvedValue("local://product-dropped.webp");
    const onSubmit = vi.fn();
    renderForm({ mode: "create", onSubmit });

    fireEvent.change(screen.getByPlaceholderText("نام محصول"), {
      target: { name: "custom_label", value: "محصول رهاشده" },
    });

    const file = new File(["image"], "dropped.png", { type: "image/png" });
    fireEvent.drop(screen.getByRole("button", { name: "انتخاب تصویر محصول" }), {
      dataTransfer: { files: [file] },
    });

    await waitFor(() => expect(mocks.imageSave).toHaveBeenCalledWith(file, { purpose: "product" }));
    fireEvent.click(screen.getByRole("button", { name: "ثبت محصول" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      image_url: "local://product-dropped.webp",
    });
  });

  it("replaces an existing product image by dropping a new image while editing", async () => {
    mocks.imageSave.mockResolvedValue("local://product-edit-dropped.webp");
    const onSubmit = vi.fn();
    renderForm({ mode: "edit", initial: sampleProduct, onSubmit });

    const file = new File(["replacement"], "replacement.webp", { type: "image/webp" });
    fireEvent.drop(screen.getByRole("button", { name: "تغییر تصویر محصول" }), {
      dataTransfer: { files: [file] },
    });

    await waitFor(() => expect(mocks.imageSave).toHaveBeenCalledWith(file, { purpose: "product" }));
    fireEvent.click(screen.getByRole("button", { name: "ثبت تغییرات" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      id: sampleProduct.id,
      image_url: "local://product-edit-dropped.webp",
    });
  });

  it("clears a restored draft image that is missing and falls back to the product image", async () => {
    mocks.imageExists.mockResolvedValue(false);
    const onSubmit = vi.fn();
    renderForm({ mode: "edit", initial: sampleProduct, onSubmit });

    const restoredImage = "local://product-missing.webp";
    const values = createProductInitialValues(sampleProduct);
    act(() => {
      mocks.draftOptions?.onRestore?.({
        values: {
          ...values,
          custom_label: "فیلتر روغن پیش‌نویس",
          image_url: restoredImage,
        },
        displaySalePrice: "",
        displayPurchasePrice: "",
        pendingBarcodes: [],
        activeTab: "main",
      });
    });

    const submit = screen.getByRole("button", { name: "ثبت تغییرات" });
    expect(submit).toBeDisabled();
    expect(mocks.imageExists).toHaveBeenCalledWith(restoredImage);

    await waitFor(() => expect(submit).toBeEnabled());
    expect(mocks.toastError).toHaveBeenCalledWith(
      "تصویر ذخیره‌شده در پیش‌نویس در دسترس نیست؛ لطفاً تصویر محصول را دوباره انتخاب کنید.",
    );

    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      custom_label: "فیلتر روغن پیش‌نویس",
      image_url: "/uploads/original.png",
    });
  });

  it("keeps a restored draft image when it still exists", async () => {
    mocks.imageExists.mockResolvedValue(true);
    const onSubmit = vi.fn();
    renderForm({ mode: "create", onSubmit });

    const values = createProductInitialValues(undefined);
    act(() => {
      mocks.draftOptions?.onRestore?.({
        values: {
          ...values,
          custom_label: "پیش‌نویس سالم",
          image_url: "local://product-kept.webp",
        },
        displaySalePrice: "",
        displayPurchasePrice: "",
        pendingBarcodes: [],
        activeTab: "main",
      });
    });

    await waitFor(() => expect(screen.getByRole("button", { name: "ثبت محصول" })).toBeEnabled());
    expect(mocks.toastError).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "ثبت محصول" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      custom_label: "پیش‌نویس سالم",
      image_url: "local://product-kept.webp",
    });
  });
});
