import { ProductImageUpload } from "@/features/app/inventory/components/upload-file";
import { useAppForm } from "@/shared/lib/form/use-app-form";
import { imageService, isLocalImage } from "@/shared/lib/infrastructure/media/image.service";
import { useResolvedImage } from "@/shared/lib/infrastructure/media/useImage";
import { preventEventHandler } from "@/shared/lib/prevent-event";
import { Button } from "@/shared/ui/button/button";
import { SwitchInput } from "@/shared/ui/button/toggle-button";
import { FormField } from "@/shared/ui/form/field/form-field";
import { Form } from "@/shared/ui/form/form";
import { SelectInput } from "@/shared/ui/form/input/select-input";
import { TextAreaInput } from "@/shared/ui/form/input/text-area";
import { TextInput } from "@/shared/ui/form/input/text-input";
import { ChevronDownIcon, Cross2Icon, CubeIcon, EyeOpenIcon, GearIcon, Pencil2Icon, PlusIcon, TokensIcon } from "@radix-ui/react-icons";
import { Badge, Box, Callout, Card, Checkbox, Flex, Grid, Popover, Switch, Text } from "@radix-ui/themes";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { createProductInitialValues } from "../form/product-form.initial";
import { productSchema } from "../schema/product.schema";
import { type Product } from "../types";
import { useCategories } from "@/features/setting/mutations/use-categories";
import { getPackagingBreakdown, validPackSize } from "../domain/packaging";
import { useLabels } from "@/features/setting/mutations/use-labels";
import { LowStockThresholdField } from "./low-stock-threshold-field";
import { BarcodeManager } from "@/features/barcode/components/barcode-manager";
import type { BarcodeMeaning, PendingBarcodeInput } from "@/features/barcode/types";
import { accessState } from "@/shared/access/access-state";
import { formatGroupedIntegerText, normalizeIntegerText } from "../services/localized-integer";
import { BarcodeCaptureField } from "@/features/barcode/components/barcode-capture-field";
import { barcodeLookupCandidates, sanitizeScannedValue, validateBarcode } from "@/features/barcode/domain/barcode";
import { barcodeService } from "@/features/barcode/services/barcode-service";
import { inventoryService } from "../services/inventory-service";
import type { Label } from "@/features/setting/types";
import { MAX_PRODUCT_QUANTITY } from "../domain/inventory-quantity";
import { productPriceMarginDetail } from "../domain/product-validation";
import { shouldFloatProductAction } from "./product-action-docking";
import { usePersistentDraft } from "@/shared/lib/drafts/use-persistent-draft";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { PillTabs, type PillTabItem } from "@/shared/ui/tabs/pill-tabs";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";
import { canonicalToDisplay, displayToCanonical, priceDisplayUnit, priceUnitLabel } from "@/shared/lib/money/money";
import { getIdentificationSettingsForProductForm } from "@/features/product-identification/identification-settings.api";
import { ProductSkuManager } from "@/features/product-identification/product-sku-manager";
import type { PendingProductSkuInput } from "../services/inventory-service";
import { useQuery } from "@tanstack/react-query";
import {
  clearContextualReturn,
  getContextualReturn,
  setContextualReturn,
} from "@/shared/lib/navigation/contextual-return";

export type ProductFormTab = "main" | "barcode" | "details" | "inventory" | "history";

const FIELD_TAB_MAP: Record<string, ProductFormTab> = {
  custom_label: "main",
  quantity: "main",
  sale_price: "main",
  purchase_price: "main",
  price: "main",
  category_id: "main",
  image_url: "main",
  note: "details",
  label_ids: "details",
  low_stock_threshold: "inventory",
  low_stock_alert: "inventory",
  is_hidden: "inventory",
  catalog_product: "inventory",
};

type ProductFormMode = "create" | "edit" | "view";
type ProductFormProps = {
  mode: ProductFormMode;

  initial?: Product;

  initialTab?: ProductFormTab;

  submitting?: boolean;

  deleting?: boolean;

  errorMessage?: string | null;

  onSubmit?(product: Product, pendingBarcodes: PendingBarcodeInput[], pendingSku: PendingProductSkuInput | null, clearDraft?: () => Promise<void>): void;

  onDelete?(): void;
};

export function ProductForm({
  mode,
  initial,
  initialTab = "main",
  submitting = false,
  errorMessage,
  onSubmit,
  onDelete,
  deleting = false,
}: ProductFormProps) {
  const { data: categories = [] } = useCategories();
  const { data: labels = [] } = useLabels();
  const identificationPolicy = useQuery({
    queryKey: ["store-identification-settings", "product-form"],
    queryFn: getIdentificationSettingsForProductForm,
    enabled: mode === "create",
    staleTime: 60_000,
  });
  const readOnly = mode === "view";
  const [displaySalePrice, setDisplaySalePrice] = useState(() =>
    initial?.sale_price != null ? formatGroupedIntegerText(canonicalToDisplay(initial.sale_price)) : initial && !initial.price_missing ? formatGroupedIntegerText(canonicalToDisplay(initial.price)) : "",
  );
  const [displayPurchasePrice, setDisplayPurchasePrice] = useState(() =>
    initial?.purchase_price != null ? formatGroupedIntegerText(canonicalToDisplay(initial.purchase_price)) : "",
  );
  const [salePriceError, setSalePriceError] = useState<string | null>(null);
  const [purchasePriceError, setPurchasePriceError] = useState<string | null>(null);
  const priceUnit = priceDisplayUnit();
  const [pendingBarcodes, setPendingBarcodes] = useState<PendingBarcodeInput[]>([]);
  const [quickBarcode, setQuickBarcode] = useState("");
  const [quickBarcodeBusy, setQuickBarcodeBusy] = useState(false);
  const quickBarcodeLock = useRef(false);
  const [quickBarcodeMessage, setQuickBarcodeMessage] = useState("");
  const [quickBarcodeProduct, setQuickBarcodeProduct] = useState<number | null>(null);

  async function checkQuickBarcode(raw: string) {
    if (quickBarcodeLock.current) return;
    setQuickBarcodeProduct(null);
    const value = sanitizeScannedValue(raw);
    if (/^[a-z][a-z\d+.-]*:/i.test(value)) {
      setQuickBarcodeMessage("این کد حاوی لینک یا دستور است. برای ثبت محصول، شناسه کالای روی بسته را اسکن کنید.");
      return;
    }
    const validation = validateBarcode(value, "unknown");
    if (!validation.valid) {
      setQuickBarcodeMessage(validation.error);
      return;
    }
    quickBarcodeLock.current = true;
    setQuickBarcodeBusy(true);
    setQuickBarcodeMessage("در حال بررسی بارکد…");
    try {
      const result = await barcodeService.resolve(value);
      if (result.status === "found") {
        const product = await inventoryService.get(result.productId);
        const name = product?.custom_label || product?.catalog_product?.name;
        setQuickBarcodeMessage(name ? `این بارکد به «${name}» متصل است.` : "این بارکد به محصولی در فروشگاه متصل است.");
        if (product && !product.deleted_at && !product.is_hidden) setQuickBarcodeProduct(product.id);
        return;
      }
      if (result.status !== "unknown" || /^TZ1-/i.test(value)) {
        setQuickBarcodeMessage("این بارکد برای ثبت سریع در دسترس نیست. شناسه را در بخش بارکدها بررسی کنید.");
        return;
      }
      setPendingBarcodes((current) => current.some((item) => barcodeLookupCandidates(value).includes(item.value))
        ? current
        : [...current, { value, source: "manufacturer", meaning: "unit", scanQuantity: 1 }]);
      setQuickBarcode("");
      setQuickBarcodeMessage("بارکد در پیش‌نویس قرار گرفت. نام و مشخصات محصول را وارد کنید.");
    } catch {
      setQuickBarcodeMessage("بررسی بارکد انجام نشد. دوباره تلاش کنید.");
    } finally {
      quickBarcodeLock.current = false;
      setQuickBarcodeBusy(false);
    }
  }
  const [pendingSkuValue, setPendingSkuValue] = useState("");
  const [pendingBarcodeValue, setPendingBarcodeValue] = useState("");
  const [pendingBarcodeMeaning, setPendingBarcodeMeaning] = useState<BarcodeMeaning>("unit");
  const [pendingBarcodeScanQuantity, setPendingBarcodeScanQuantity] = useState("1");
  const [actionDocked, setActionDocked] = useState(mode !== "view");
  const [confirmClearDraftOpen, setConfirmClearDraftOpen] = useState(false);
  const [canAddCustomCategory, setCanAddCustomCategory] = useState(false);
  const [activeTab, setActiveTab] = useState<ProductFormTab>(() =>
    initialTab === "history" && !initial ? "main" : initialTab,
  );
  const actionAnchorRef = useRef<HTMLDivElement>(null);
  const clearDraftRef = useRef<() => Promise<void>>(async () => {});
  const skuMode = identificationPolicy.data?.sku_mode ?? "legacy";
  const manualSkuAllowed = mode === "create" && (
    skuMode === "manual"
    || skuMode === "hybrid"
    || (skuMode === "automatic" && identificationPolicy.data?.allow_manual_override === true)
  );

  // Images selected in the form are staged in OPFS. Replaced staged files can
  // be removed immediately; the image referenced by the persisted product is
  // only removed by InventoryService after the metadata update succeeds.
  const stagedImages = useRef(new Set<string>());
  const imageRequest = useRef(0);
  const imageProcessingRef = useRef(false);
  const [imageProcessing, setImageProcessing] = useState(false);

  const setImageProcessingState = (processing: boolean) => {
    imageProcessingRef.current = processing;
    setImageProcessing(processing);
  };

  useEffect(() => {
    let active = true;
    void Promise.all([
      syncMetadataStorage.getString("taxonomy-version"),
      syncMetadataStorage.getString("taxonomy-custom-categories"),
    ]).then(([taxonomyVersion, customAllowed]) => {
      if (!active) return;
      const sectorAllows = !taxonomyVersion || customAllowed === "1";
      const permitted =
        accessState.canUse("categories.write") &&
        accessState.hasStorePermission("categories.write");
      setCanAddCustomCategory(sectorAllows && permitted);
    });
    return () => {
      active = false;
    };
  }, []);

  const formTabs: PillTabItem<ProductFormTab>[] = [
    { id: "main", label: "اطلاعات اصلی" },
    { id: "barcode", label: "بارکد و شناسه‌ها" },
    { id: "details", label: "اطلاعات تکمیلی" },
    { id: "inventory", label: "مدیریت موجودی" },
    ...(initial ? [{ id: "history" as const, label: "سوابق و اطلاعات ثبت" }] : []),
  ];

  useEffect(() => {
    if (mode === "view" || !actionAnchorRef.current) return;
    const anchor = actionAnchorRef.current;
    const scrollRoot = anchor.closest("main[data-scroll-restoration-id='app-shell']");
    const mobile = window.matchMedia("(max-width: 767px)");
    const syncDocking = () => {
      const anchorBox = anchor.getBoundingClientRect();
      const rootBox = scrollRoot?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      setActionDocked(shouldFloatProductAction(mobile.matches, anchorBox, rootBox));
    };
    setActionDocked(true);
    const frame = window.requestAnimationFrame(syncDocking);
    scrollRoot?.addEventListener("scroll", syncDocking, { passive: true });
    window.addEventListener("resize", syncDocking, { passive: true });
    mobile.addEventListener("change", syncDocking);
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncDocking);
    const formElement = anchor.closest("form");
    if (formElement) resizeObserver?.observe(formElement);
    return () => {
      window.cancelAnimationFrame(frame);
      scrollRoot?.removeEventListener("scroll", syncDocking);
      window.removeEventListener("resize", syncDocking);
      mobile.removeEventListener("change", syncDocking);
      resizeObserver?.disconnect();
    };
  }, [mode, initial?.id]);

  const form = useAppForm({
    schema: productSchema,

    initialValues: createProductInitialValues(initial),

    onValidationError(firstField) {
      const targetTab = FIELD_TAB_MAP[firstField];
      if (targetTab) setActiveTab(targetTab);
    },

    onSubmit(values) {
      const trimmedLabel = values.custom_label?.trim() ?? null;
      const trimmedNote = values.note?.trim() || null;
      const catalogProduct = {
        ...values.catalog_product,
        name: values.is_catalog_backed
          ? values.catalog_product.name
          : (trimmedLabel || values.catalog_product.name.trim()),
        pack_size: values.catalog_product.is_packaged ? values.catalog_product.pack_size : null,
      };
      onSubmit?.({
        ...values,
        custom_label: trimmedLabel || null,
        note: trimmedNote,
        catalog_product: catalogProduct,
        image_url: values.image_url ?? null,
      }, pendingBarcodes, manualSkuAllowed && pendingSkuValue.trim()
        ? { value: pendingSkuValue, source: "manual" }
        : skuMode === "automatic" ? { source: "generated" } : null, clearDraftRef.current);
    },
  });

  type ProductDraftPayload = {
    values: typeof form.values;
    displaySalePrice: string;
    displayPurchasePrice: string;
    pendingBarcodes: PendingBarcodeInput[];
    pendingSkuValue?: string;
    activeTab?: ProductFormTab;
  };

  const draft = usePersistentDraft<ProductDraftPayload>({
    formType: mode === "create" ? "product_create" : "product_edit",
    recordId: mode === "edit" && initial?.id ? String(initial.id) : "new",
    schemaVersion: 1,
    enabled: mode === "create",
    isMeaningful: (payload) =>
      Boolean(
        payload.values.custom_label?.trim() ||
          payload.values.catalog_product?.name?.trim() ||
          payload.values.note?.trim() ||
          payload.displaySalePrice ||
          payload.displayPurchasePrice ||
          payload.values.quantity > 0 ||
          payload.pendingBarcodes.length > 0 ||
          Boolean(payload.pendingSkuValue?.trim()),
      ),
    onRestore: (payload) => {
      const contextual = getContextualReturn();
      const restoredLabels = payload.values.label_ids ?? [];
      let nextCategoryId = payload.values.category_id;
      let nextLabelIds = restoredLabels;
      if (
        contextual &&
        contextual.createdEntityId != null &&
        typeof window !== "undefined" &&
        contextual.returnTo === window.location.pathname
      ) {
        if (contextual.field === "label_ids" && !nextLabelIds.includes(contextual.createdEntityId)) {
          nextLabelIds = [...nextLabelIds, contextual.createdEntityId];
        } else if (contextual.field === "category_id") {
          nextCategoryId = contextual.createdEntityId;
        }
        clearContextualReturn();
      }
      form.load({ ...payload.values, category_id: nextCategoryId, label_ids: nextLabelIds });
      setDisplaySalePrice(payload.displaySalePrice);
      setDisplayPurchasePrice(payload.displayPurchasePrice);
      setPendingBarcodes(payload.pendingBarcodes ?? []);
      setPendingSkuValue(payload.pendingSkuValue ?? "");
      const restoredTab = contextual?.activeTab as ProductFormTab | undefined;
      const targetTab = restoredTab ?? payload.activeTab;
      if (targetTab && formTabs.some((tab) => tab.id === targetTab)) {
        setActiveTab(targetTab);
      }

      const restoredImage = payload.values.image_url;
      if (isLocalImage(restoredImage)) {
        const request = ++imageRequest.current;
        setImageProcessingState(true);
        void (async () => {
          let exists: boolean;
          try {
            exists = await imageService.exists(restoredImage);
          } catch {
            exists = false;
          }
          if (request !== imageRequest.current) return;
          if (!exists) {
            const fallbackImage =
              initial?.image_url && initial.image_url !== restoredImage
                ? initial.image_url
                : null;
            form.setValue("image_url", fallbackImage);
            toast.error(
              "تصویر ذخیره‌شده در پیش‌نویس در دسترس نیست؛ لطفاً تصویر محصول را دوباره انتخاب کنید.",
            );
          }
          setImageProcessingState(false);
        })();
      }
    },
  });

  clearDraftRef.current = draft.clearDraft;

  useEffect(() => {
    if (mode === "edit") void draft.clearDraft();
  }, [mode, initial?.id, draft.clearDraft]);

  useEffect(() => {
    if (mode === "view" || typeof window === "undefined") return;
    const contextual = getContextualReturn();
    if (
      !contextual ||
      contextual.createdEntityId == null ||
      contextual.returnTo !== window.location.pathname
    ) {
      return;
    }
    if (contextual.field === "label_ids") {
      if (!form.values.label_ids.includes(contextual.createdEntityId)) {
        form.setValue("label_ids", [...form.values.label_ids, contextual.createdEntityId]);
      }
    } else if (contextual.field === "category_id") {
      form.setValue("category_id", contextual.createdEntityId);
    }
    if (contextual.activeTab && formTabs.some((tab) => tab.id === contextual.activeTab)) {
      setActiveTab(contextual.activeTab as ProductFormTab);
    }
    clearContextualReturn();
  }, [mode, form.values.label_ids]);

  const navigateContextual = (
    entityType: "label" | "category",
    field: "label_ids" | "category_id",
    targetPath: string,
    prefillName?: string,
  ) => {
    void draft.flushSave({
      values: form.values,
      displaySalePrice,
      displayPurchasePrice,
      pendingBarcodes,
      pendingSkuValue,
      activeTab,
    });
    if (typeof window !== "undefined") {
      setContextualReturn({
        entityType,
        returnTo: window.location.pathname,
        field,
        activeTab,
        prefillName,
      });
      window.history.pushState({}, "", targetPath);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  };

  useEffect(() => {
    if (mode === "view" || (!form.isDirty && pendingBarcodes.length === 0 && !pendingSkuValue.trim())) return;
    draft.scheduleSave({
      values: form.values,
      displaySalePrice,
      displayPurchasePrice,
      pendingBarcodes,
      pendingSkuValue,
      activeTab,
    });
  }, [mode, form.isDirty, form.values, displaySalePrice, displayPurchasePrice, pendingBarcodes, pendingSkuValue, activeTab, draft.scheduleSave]);

  const imagePath =
    form.values.image_url ??
    (initial?.is_catalog_backed ? initial.catalog_product?.image_url : null) ??
    null;

  const resolvedImage = useResolvedImage(imagePath);

  const handleImageChange = async (file: File | null) => {
    const request = ++imageRequest.current;
    const previousPath = form.values.image_url;

    if (!file) {
      setImageProcessingState(false);
      form.setValue("image_url", null);

      if (previousPath && stagedImages.current.delete(previousPath)) {
        await imageService.remove(previousPath);
      }

      return;
    }

    setImageProcessingState(true);

    try {
      const path = await imageService.save(file, { purpose: "product" });

      if (request !== imageRequest.current) {
        await imageService.remove(path);
        return;
      }

      stagedImages.current.add(path);

      form.setValue("image_url", path);

      if (
        previousPath &&
        previousPath !== path &&
        stagedImages.current.delete(previousPath)
      ) {
        await imageService.remove(previousPath);
      }
    } catch (error) {
      if (request === imageRequest.current) {
        toast.error(
          error instanceof Error ? error.message : "ذخیره تصویر ناموفق بود",
        );
      }
    } finally {
      if (request === imageRequest.current) {
        setImageProcessingState(false);
      }
    }
  };

  const categoryOptions = categories.map((category) => ({
    value: String(category.id),
    label: category.name,
  }));

  const packaging = form.values.catalog_product;
  const packageBreakdown =
    packaging.is_packaged && validPackSize(packaging.pack_size)
    ? getPackagingBreakdown(Number(form.values.quantity), packaging.pack_size)
    : null;
  const packagingReadOnly = readOnly;

  const setPackagingEnabled = (checked: boolean) => {
    form.setValue("catalog_product", {
      ...form.values.catalog_product,
      is_packaged: checked,
      pack_size: checked ? form.values.catalog_product.pack_size : null,
    });
  };

  const setPackSize = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value === "" ? null : Number(event.target.value);
    form.setValue("catalog_product", {
      ...form.values.catalog_product,
      pack_size: value,
    });
  };

  const handlePriceChange = (kind: "sale" | "purchase", event: ChangeEvent<HTMLInputElement>) => {
    const digits = normalizeIntegerText(event.target.value);

    if (!digits) {
      if (kind === "sale") {
        setDisplaySalePrice("");
        setSalePriceError(null);
        form.setValue("sale_price", null);
        form.setValue("price", 0);
      } else {
        setDisplayPurchasePrice("");
        setPurchasePriceError(null);
        form.setValue("purchase_price", null);
      }
      return;
    }

    const displayedPrice = Number(digits);
    if (!Number.isSafeInteger(displayedPrice)) return;
    const formatted = formatGroupedIntegerText(displayedPrice);
    let price: number;
    try { price = displayToCanonical(displayedPrice); }
    catch (error) {
      const isMultipleOfTen = priceUnit === "RIAL" && error instanceof Error && error.message === "RIAL_PRICE_MUST_BE_MULTIPLE_OF_10";
      if (kind === "sale") {
        setDisplaySalePrice(formatted);
        setSalePriceError(isMultipleOfTen ? "قیمت فروش به ریال باید مضربی از ۱۰ باشد" : "قیمت فروش باید عدد صحیح و نامنفی باشد");
        form.setValue("sale_price", Number.NaN);
        form.setValue("price", Number.NaN);
      } else {
        setDisplayPurchasePrice(formatted);
        setPurchasePriceError(isMultipleOfTen ? "قیمت خرید به ریال باید مضربی از ۱۰ باشد" : "قیمت خرید باید عدد صحیح و نامنفی باشد");
        form.setValue("purchase_price", Number.NaN);
      }
      return;
    }
    if (kind === "sale") {
      setDisplaySalePrice(formatted);
      setSalePriceError(null);
      form.setValue("sale_price", price);
      form.setValue("price", price);
    } else {
      setDisplayPurchasePrice(formatted);
      setPurchasePriceError(null);
      form.setValue("purchase_price", price);
    }
  };
  const canViewSalePrice = accessState.hasStorePermission("products.sale_price.view");
  const canEditSalePrice = accessState.hasStorePermission("products.sale_price.change") || (mode === "create" && accessState.hasStorePermission("products.create"));
  const canViewPurchasePrice = accessState.hasStorePermission("products.purchase_price.view");
  const canEditPurchasePrice = accessState.hasStorePermission("products.purchase_price.change");
  const priceMarginWarning =
    canViewSalePrice && canViewPurchasePrice
      ? productPriceMarginDetail(form.values.sale_price, form.values.purchase_price)
      : null;

  const modeLabel = mode === "create"
    ? "افزودن محصول"
    : mode === "edit"
      ? "ویرایش محصول"
      : "مشاهده محصول";
  const ModeIcon = mode === "create" ? PlusIcon : mode === "edit" ? Pencil2Icon : EyeOpenIcon;
  const handleFormSubmit = () => {
    if (submitting || imageProcessingRef.current || quickBarcodeLock.current) return;
    form.submit();
  };

  return (
    <Form
      isDirty={form.isDirty || imageProcessing}
      isSubmitting={submitting || imageProcessing || quickBarcodeBusy}
      onSubmit={preventEventHandler(handleFormSubmit)}
    >
      <Box
        mt="6"
        mb="9"
        data-mode={mode}
        data-spotlight-id="product-form"
        className="product-form bg-foreground/5 border border-foreground/20 rounded-2xl p-5"
      >
        <Flex align="center" gap="3" className="product-form-heading">
          <Box className="product-form-mode-icon" aria-hidden="true">
            <ModeIcon width="22" height="22" />
          </Box>
          <Box>
            <Text as="div" size="6" weight="bold">{modeLabel}</Text>
            <Text as="div" size="2" color="gray">
              {mode === "create" ? "ثبت یک محصول تازه در موجودی" : mode === "edit" ? "به‌روزرسانی اطلاعات محصول موجود" : "اطلاعات ثبت‌شده محصول"}
            </Text>
          </Box>
        </Flex>

        {errorMessage && (
          <Callout.Root color="red" dir="rtl" mt="4">
            <Callout.Text>{errorMessage}</Callout.Text>
          </Callout.Root>
        )}

        {initial?.is_catalog_backed && mode !== "create" && (
          <Callout.Root color="violet" dir="rtl" mt="4">
            <Callout.Text>
              نام، توضیحات و برند این محصول از کاتالوگ دریافت می‌شود و فقط مدیر
              کاتالوگ می‌تواند آن‌ها را تغییر دهد. اطلاعات موجودی و نمایش محصول
              همچنان قابل ویرایش است.
            </Callout.Text>
          </Callout.Root>
        )}

        <Box mt="4" data-spotlight-id="product-form-tabs">
          <PillTabs
            tabs={formTabs}
            value={activeTab}
            onValueChange={setActiveTab}
            ariaLabel="بخش‌های فرم محصول"
          />
        </Box>

        {activeTab === "main" && (
          <Grid
            id="pill-panel-main"
            role="tabpanel"
            aria-labelledby="pill-tab-main"
            columns={{ initial: "1", md: "3" }}
            gap="5"
            mt="5"
            className="product-form-tab-panel"
          >
            <FormField
              id="custom_label"
              label={initial?.is_catalog_backed ? "لیبل سفارشی" : "نام محصول"}
              error={form.errors.custom_label}
            >
              <TextInput
                size="3"
                name="custom_label"
                value={form.values.custom_label ?? ""}
                placeholder="نام محصول"
                onChange={form.handleChange}
                disabled={readOnly}
              />
            </FormField>

            {mode === "create" && accessState.canUse("barcode.lookup") &&
              accessState.hasStorePermission("barcodes.lookup") &&
              accessState.canUse("barcode.manage") && accessState.hasStorePermission("barcodes.manage") && (
                <Flex direction="column" gap="2">
                  <Text size="2" weight="bold">ثبت سریع با بارکد</Text>
                  <BarcodeCaptureField
                    value={quickBarcode}
                    onValueChange={(value) => {
                      setQuickBarcode(value);
                      setQuickBarcodeMessage("");
                      setQuickBarcodeProduct(null);
                    }}
                    onScan={(value) => void checkQuickBarcode(value)}
                    disabled={quickBarcodeBusy || submitting}
                  />
                  <Button type="button" variant="soft" disabled={!quickBarcode || quickBarcodeBusy || submitting}
                    onClick={() => void checkQuickBarcode(quickBarcode)}>
                    بررسی بارکد
                  </Button>
                  <Text size="2" role="status">{quickBarcodeMessage}</Text>
                  {quickBarcodeProduct !== null && (
                    <a href={`/inventory/edit?id=${quickBarcodeProduct}`} target="_blank" rel="noopener noreferrer">
                      باز کردن محصول موجود
                    </a>
                  )}
                </Flex>
              )}

            <FormField id="quantity" label="تعداد" error={form.errors.quantity}>
              <TextInput
                size="3"
                type="number"
                min={0}
                max={MAX_PRODUCT_QUANTITY}
                name="quantity"
                value={form.values.quantity}
                placeholder="۰"
                onFocus={(event) => {
                  if (Number(form.values.quantity) === 0) event.currentTarget.value = "";
                  else event.currentTarget.select();
                }}
                onBlur={(event) => {
                  if (event.currentTarget.value === "") form.setValue("quantity", 0);
                }}
                onChange={form.handleChange}
                disabled={readOnly}
              />
            </FormField>

            {canViewSalePrice ? <FormField id="sale_price" label={`قیمت (${priceUnitLabel()})`} error={salePriceError ?? form.errors.sale_price}>
              <TextInput
                id="sale_price"
                size="3"
                type="text"
                inputMode="numeric"
                name="sale_price"
                value={displaySalePrice}
                placeholder="خالی یعنی نامشخص"
                onChange={(event) => handlePriceChange("sale", event)}
                disabled={readOnly || !canEditSalePrice}
              />
            </FormField> : null}

            {canViewPurchasePrice ? <FormField id="purchase_price" label={`قیمت خرید (${priceUnitLabel()})`} error={purchasePriceError ?? form.errors.purchase_price}>
              <TextInput
                id="purchase_price"
                size="3"
                type="text"
                inputMode="numeric"
                name="purchase_price"
                value={displayPurchasePrice}
                placeholder="خالی یعنی نامشخص"
                onChange={(event) => handlePriceChange("purchase", event)}
                disabled={readOnly || !canEditPurchasePrice}
              />
            </FormField> : null}

            {priceMarginWarning ? (
              <Box className="md:col-span-3">
                <Callout.Root color="amber" dir="rtl" role="status">
                  <Callout.Text>نیازمند بررسی: {priceMarginWarning}. (ثبت محصول همچنان مجاز است)</Callout.Text>
                </Callout.Root>
              </Box>
            ) : null}

            <FormField id="category_id" label="دسته‌بندی">
              <Flex gap="2" align="center" wrap="wrap">
                <Box className="grow">
                  <SelectInput
                    size="3"
                    value={form.values.category_id == null ? "none" : String(form.values.category_id)}
                    onValueChange={(value) => form.setValue("category_id", value === "none" ? null : Number(value))}
                    options={[
                      {
                        label: mode === "create" ? "انتخاب دسته‌بندی (اختیاری)" : "بدون دسته‌بندی",
                        value: "none",
                      },
                      ...categoryOptions,
                    ]}
                    disabled={readOnly}
                  />
                </Box>
                {canAddCustomCategory && !readOnly ? (
                  <Button
                    type="button"
                    size="2"
                    variant="soft"
                    onClick={() => navigateContextual("category", "category_id", "/tools/categories")}
                    leftIcon={<PlusIcon />}
                  >
                    افزودن دسته‌بندی
                  </Button>
                ) : null}
              </Flex>
            </FormField>

            <Box className="md:col-span-3">
              <ProductImageUpload
                value={resolvedImage.src}
                hasImage={Boolean(imagePath) || imageProcessing}
                loading={resolvedImage.loading || imageProcessing}
                onChange={handleImageChange}
                disabled={readOnly}
              />
            </Box>
          </Grid>
        )}

        {activeTab === "barcode" && (
          <Grid
            id="pill-panel-barcode"
            role="tabpanel"
            aria-labelledby="pill-tab-barcode"
            columns={{ initial: "1", md: "3" }}
            gap="5"
            mt="5"
            className="product-form-tab-panel"
          >
            {mode === "create" && manualSkuAllowed ? (
              <Card size="3" className="rounded-3xl md:col-span-3">
                <Flex direction="column" gap="3">
                  <Box>
                    <Text as="div" size="5" weight="bold">کد محصول (SKU)</Text>
                    <Text as="div" size="2" color="gray" mt="1">اختیاری؛ این کد داخل مجموعه یکتا است و همراه محصول به‌صورت اتمیک ثبت می‌شود.{skuMode === "automatic" ? " اگر خالی بماند، سرور کد خودکار امن تخصیص می‌دهد." : ""}</Text>
                  </Box>
                  <FormField id="initial_sku" label="SKU اولیه" description="حروف کوچک و فاصله‌ها برای جست‌وجو یکسان‌سازی می‌شوند، اما مقدار واردشده در سابقه حفظ خواهد شد.">
                    <TextInput
                      id="initial_sku"
                      dir="ltr"
                      maxLength={160}
                      value={pendingSkuValue}
                      placeholder="مثلاً PRD-000123"
                      disabled={readOnly || submitting}
                      onChange={(event) => setPendingSkuValue(event.target.value)}
                    />
                  </FormField>
                </Flex>
              </Card>
            ) : null}
            {mode === "create" && skuMode === "automatic" ? (
              <Callout.Root color="blue" className="md:col-span-3">
                <Callout.Text>SKU خودکار هنگام پذیرش Sync توسط سرور تخصیص می‌یابد؛ این دستگاه شماره ترتیبی مستقل تولید نمی‌کند.</Callout.Text>
              </Callout.Root>
            ) : null}
            {mode === "create" && identificationPolicy.isError ? (
              <Callout.Root color="amber" className="md:col-span-3">
                <Callout.Text>سیاست SKU در دسترس نیست؛ محصول بدون SKU اولیه ثبت می‌شود و اطلاعات فعلی تغییر نمی‌کند.</Callout.Text>
              </Callout.Root>
            ) : null}
            {initial ? <><ProductSkuManager product={initial} readOnly={readOnly} /><BarcodeManager product={initial} readOnly={readOnly} tone="edit" /></> : (
              <Card size="3" className="product-barcode-card rounded-3xl md:col-span-3">
                <Flex align="center" gap="3" className="product-barcode-header">
                  <Box className="product-barcode-title-icon" aria-hidden="true"><TokensIcon width="24" height="24" /></Box>
                  <Box>
                    <Text as="div" size="5" weight="bold">بارکدها</Text>
                    <Text as="div" size="2" color="gray">اختیاری؛ هر محصول می‌تواند چند شناسه داشته باشد.</Text>
                  </Box>
                </Flex>
                <Box mt="4" className="product-barcode-composer">
                  <Grid columns={{ initial: "1", sm: pendingBarcodeMeaning === "package" ? "3" : "2" }} gap="3" className="product-barcode-inputs">
                    <Box>
                      <Text as="div" size="2" weight="medium" mb="2">کد بارکد</Text>
                      <BarcodeCaptureField value={pendingBarcodeValue} onValueChange={setPendingBarcodeValue} placeholder="اسکن یا ورود دستی" tone="create" />
                    </Box>
                    <Box>
                      <Text as="div" size="2" weight="medium" mb="2">مبنا</Text>
                      <SelectInput
                        value={pendingBarcodeMeaning}
                        onValueChange={(next) => {
                          const meaning = next as BarcodeMeaning;
                          setPendingBarcodeMeaning(meaning);
                          if (meaning === "package") {
                            const current = Number(pendingBarcodeScanQuantity);
                            if (!Number.isSafeInteger(current) || current < 2) {
                              setPendingBarcodeScanQuantity(
                                validPackSize(packaging.pack_size) ? String(packaging.pack_size) : "",
                              );
                            }
                          } else {
                            setPendingBarcodeScanQuantity("1");
                          }
                        }}
                        options={[{ label: "یک واحد", value: "unit" }, { label: "بسته", value: "package" }]}
                      />
                    </Box>
                    {pendingBarcodeMeaning === "package" ? (
                      <Box>
                        <Text as="div" size="2" weight="medium" mb="2">تعداد در هر اسکن</Text>
                        <TextInput
                          size="3"
                          type="number"
                          min="1"
                          step="1"
                          inputMode="numeric"
                          value={pendingBarcodeScanQuantity}
                          placeholder="مثلاً ۱۲"
                          onChange={(event) => setPendingBarcodeScanQuantity(event.target.value)}
                        />
                      </Box>
                    ) : null}
                  </Grid>
                  {pendingBarcodeMeaning === "package" && Number.isSafeInteger(Number(pendingBarcodeScanQuantity)) && Number(pendingBarcodeScanQuantity) >= 1 ? (
                    <Text as="p" size="1" color="gray" mt="2">
                      هر اسکن معادل {Number(pendingBarcodeScanQuantity).toLocaleString("fa-IR")} عدد از محصول است.
                    </Text>
                  ) : null}
                  <Flex direction="column" gap="2" mt="3">
                    <Button className="product-barcode-add" type="button" variant="outline" color="green" disabled={!pendingBarcodeValue.trim()} onClick={() => {
                      const scanQuantity = pendingBarcodeMeaning === "package" ? Number(pendingBarcodeScanQuantity) : 1;
                      if (!Number.isSafeInteger(scanQuantity) || scanQuantity < 1) return toast.error("تعداد واحد در هر بسته باید عدد صحیح بزرگ‌تر از صفر باشد");
                      setPendingBarcodes((current) => [...current, { value: pendingBarcodeValue, source: "manufacturer", meaning: pendingBarcodeMeaning, scanQuantity }]);
                      setPendingBarcodeValue("");
                    }} leftIcon={<PlusIcon />}>افزودن کد موجود</Button>
                    <Text size="1" color="gray">اگر کد موجود وارد نکنید، پس از ثبت موفق یک بارکد داخلی امن و دسته‌محور صادر می‌شود.</Text>
                  </Flex>
                </Box>
                {pendingBarcodes.length ? <Flex direction="column" gap="2" mt="4" className="product-barcode-list">{pendingBarcodes.map((item, index) => <Flex key={`${item.value}-${index}`} justify="between" align="center" gap="3" className="product-barcode-row product-barcode-row--pending"><Box className="product-barcode-row-main"><Text as="div" weight="bold" dir="ltr">{item.value}</Text><Text as="div" size="1" color="gray">{item.meaning === "package" ? `بسته — هر اسکن ${item.scanQuantity.toLocaleString("fa-IR")} واحد` : "واحد — هر اسکن یک واحد"}</Text></Box><Button className="product-barcode-pending-remove" type="button" size="2" color="red" variant="soft" aria-label={`برداشتن بارکد ${item.value} از فرم`} onClick={() => setPendingBarcodes((current) => current.filter((_, currentIndex) => currentIndex !== index))}>برداشتن</Button></Flex>)}</Flex> : null}
              </Card>
            )}
          </Grid>
        )}

        {activeTab === "details" && (
          <Grid
            id="pill-panel-details"
            role="tabpanel"
            aria-labelledby="pill-tab-details"
            columns={{ initial: "1", md: "3" }}
            gap="5"
            mt="5"
            className="product-form-tab-panel"
          >
            {initial?.is_catalog_backed && (
              <Card className="md:col-span-3" size="2">
                <Text as="div" weight="bold" mb="3">
                  اطلاعات کاتالوگ (فقط خواندنی)
                </Text>
                <Grid columns={{ initial: "1", md: "2" }} gap="4">
                  <FormField id="catalog_name" label="نام کاتالوگ">
                    <TextInput
                      size="3"
                      value={form.values.catalog_product?.name ?? ""}
                      disabled
                    />
                  </FormField>
                  <FormField id="brand" label="برند">
                    <TextInput
                      size="3"
                      value={form.values.catalog_product?.brand ?? ""}
                      disabled
                    />
                  </FormField>
                  <Box className="md:col-span-2">
                    <FormField id="catalog_description" label="توضیحات کاتالوگ">
                      <TextAreaInput
                        size="3"
                        value={form.values.catalog_product?.description ?? ""}
                        disabled
                      />
                    </FormField>
                  </Box>
                </Grid>
              </Card>
            )}

            <Box className="md:col-span-3">
              <FormField id="note" label="یادداشت و موقعیت در انبار (قفسه)" error={form.errors.note}>
                <TextAreaInput
                  size="3"
                  name="note"
                  value={form.values.note ?? ""}
                  placeholder="مثلاً: راهرو ۳، قفسه B-12، کد فنی معادل: 405-FB"
                  onChange={form.handleChange}
                  disabled={readOnly}
                />
              </FormField>
            </Box>

            <Box className="md:col-span-3">
              <FormField id="label_ids" label="برچسب‌ها">
                <ProductLabelsSelect
                  labels={labels}
                  selectedIds={form.values.label_ids}
                  disabled={readOnly}
                  onChange={(next) => form.setValue("label_ids", next)}
                  onCreateLabel={(prefillName) =>
                    navigateContextual("label", "label_ids", "/tools/labels", prefillName)
                  }
                />
              </FormField>
            </Box>
          </Grid>
        )}

        {activeTab === "inventory" && (
          <Grid
            id="pill-panel-inventory"
            role="tabpanel"
            aria-labelledby="pill-tab-inventory"
            columns={{ initial: "1", md: "3" }}
            gap="5"
            mt="5"
            className="product-form-tab-panel"
          >
            <Box className="product-form-configurations md:col-span-3">
              <Text as="div" size="3" weight="bold" mb="3">پیکربندی محصول</Text>
              <Grid columns={{ initial: "1", lg: "3" }} gap="4" align="stretch">
                <Card size="3" className="product-form-config-card rounded-3xl">
                  <Flex align="center" gap="3" mb="4">
                    <Box className="card-title-icon" aria-hidden="true"><CubeIcon width="20" height="20" /></Box>
                    <Text weight="bold">بسته‌بندی</Text>
                  </Flex>
                  <Flex direction="column" gap="4">
                    <FormField id="is_packaged" label="محصول به‌صورت بسته‌ای عرضه می‌شود؟">
                      <Box pt="2">
                        <SwitchInput checked={packaging.is_packaged} disabled={packagingReadOnly} onCheckedChange={setPackagingEnabled} />
                      </Box>
                    </FormField>
                    {packaging.is_packaged && (
                      <FormField id="pack_size" label="تعداد در هر بسته" error={!validPackSize(packaging.pack_size) ? "یک عدد صحیح بزرگ‌تر از صفر وارد کنید" : undefined}>
                        <TextInput id="pack_size" type="number" min="1" step="1" inputMode="numeric" value={packaging.pack_size ?? ""} placeholder="برای نمونه: ۱۲" onChange={setPackSize} disabled={packagingReadOnly} />
                      </FormField>
                    )}
                    {packageBreakdown && (
                      <Flex direction="column" gap="1">
                        <Text size="2"><Text color="gray">بسته کامل: </Text>{packageBreakdown.completePackages.toLocaleString("fa-IR")}</Text>
                        <Text size="2"><Text color="gray">تعداد کل: </Text>{Number(form.values.quantity).toLocaleString("fa-IR")}</Text>
                        {packageBreakdown.remainingUnits > 0 && <Text size="2" color="amber">واحد باقی‌مانده: {packageBreakdown.remainingUnits.toLocaleString("fa-IR")}</Text>}
                      </Flex>
                    )}
                  </Flex>
                </Card>

                <Card size="3" className="product-form-config-card rounded-3xl">
                  <Flex align="center" gap="3" mb="4">
                    <Box className="card-title-icon" aria-hidden="true"><EyeOpenIcon width="20" height="20" /></Box>
                    <Text weight="bold">نمایش محصول</Text>
                  </Flex>
                  <FormField id="is_hidden" label="محصول از فهرست مخفی باشد؟">
                    <Box pt="2">
                      <Switch checked={form.values.is_hidden} disabled={readOnly} onCheckedChange={(checked) => form.setValue("is_hidden", checked)} />
                    </Box>
                  </FormField>
                </Card>

                <Card size="3" className="product-form-config-card rounded-3xl">
                  <Flex align="center" gap="3" mb="4">
                    <Box className="card-title-icon" aria-hidden="true"><GearIcon width="20" height="20" /></Box>
                    <Text weight="bold">هشدار کمبود موجودی</Text>
                  </Flex>
                  <Flex direction="column" gap="4">
                    <FormField id="low_stock_alert" label="هشدار فعال باشد؟">
                      <Box pt="2">
                        <SwitchInput checked={form.values.low_stock_alert} disabled={readOnly} onCheckedChange={(checked) => form.setValue("low_stock_alert", checked)} />
                      </Box>
                    </FormField>
                    <LowStockThresholdField value={form.values.low_stock_threshold} disabled={readOnly} error={form.errors.low_stock_threshold} onValueChange={(value) => form.setValue("low_stock_threshold", Number(value || 0))} />
                  </Flex>
                </Card>
              </Grid>
            </Box>
          </Grid>
        )}

        {activeTab === "history" && initial && (
          <Grid
            id="pill-panel-history"
            role="tabpanel"
            aria-labelledby="pill-tab-history"
            columns={{ initial: "1", md: "3" }}
            gap="5"
            mt="5"
            className="product-form-tab-panel"
          >
            <FormField id="product_code" label="شناسه محصول">
              <TextInput size="3" dir="ltr" value={`TZ-${String(initial.id).padStart(3, "0")}`} disabled />
            </FormField>
            <FormField id="product_status_readonly" label="وضعیت موجودی">
              <TextInput
                size="3"
                value={
                  form.values.status === "out_of_stock"
                    ? "ناموجود"
                    : form.values.status === "low_stock"
                      ? "کمبود موجودی"
                      : "موجود"
                }
                disabled
              />
            </FormField>
            <FormField id="product_qty_readonly" label="موجودی ثبت‌شده">
              <TextInput size="3" value={Number(form.values.quantity).toLocaleString("fa-IR")} disabled />
            </FormField>
          </Grid>
        )}

        {mode !== "view" && (
          <Grid mt="6" className="product-form-actions">
            <div ref={actionAnchorRef} className="product-form-action-anchor" aria-hidden="true" />
            <Button
              type="submit"
              loading={submitting || imageProcessing}
              aria-label={mode === "create" ? "ثبت محصول" : "ثبت تغییرات"}
              data-spotlight-id="product-form-submit"
              data-floating={actionDocked}
              className="product-form-primary-action"
            >
              {actionDocked ? mode === "create" ? "ثبت" : "ذخیره" : mode === "create" ? "ثبت محصول" : "ثبت تغییرات"}
            </Button>

            {mode === "edit" && onDelete && (
              <Button
                mt="3"
                color="red"
                type="button"
                loading={deleting}
                disabled={initial?.is_catalog_backed}
                title={
                  initial?.is_catalog_backed
                    ? "محصولات کاتالوگی قابل حذف نیستند؛ از گزینه مخفی کردن استفاده کنید."
                    : undefined
                }
                onClick={onDelete}
              >
                {initial?.is_catalog_backed ? "محصول کاتالوگی قابل حذف نیست" : "حذف"}
              </Button>
            )}

            {draft.hasDraft && (
              <Button
                mt="3"
                variant="soft"
                color="gray"
                type="button"
                onClick={() => setConfirmClearDraftOpen(true)}
              >
                پاک کردن پیش‌نویس
              </Button>
            )}
          </Grid>
        )}
      </Box>
      <ConfirmDialog
        open={confirmClearDraftOpen}
        onOpenChange={setConfirmClearDraftOpen}
        title="پاک کردن پیش‌نویس"
        description="اطلاعات ثبت‌نشده این فرم پاک شود و به حالت اولیه برگردد؟"
        confirmLabel="پاک کردن"
        onConfirm={() => {
          void draft.clearDraft().then(() => {
            form.reset();
            setDisplaySalePrice("");
            setDisplayPurchasePrice("");
            setPendingBarcodes([]);
            setActiveTab("main");
            setConfirmClearDraftOpen(false);
          });
        }}
      />
    </Form>
  );
}

function ProductLabelsSelect({ labels, selectedIds, disabled, onChange, onCreateLabel }: {
  labels: Label[];
  selectedIds: number[];
  disabled: boolean;
  onChange(ids: number[]): void;
  onCreateLabel(prefillName?: string): void;
}) {
  const [search, setSearch] = useState("");
  const selected = labels.filter((label) => selectedIds.includes(label.id));
  const toggle = (id: number) => onChange(
    selectedIds.includes(id) ? selectedIds.filter((current) => current !== id) : [...selectedIds, id],
  );
  const query = search.trim().toLocaleLowerCase("fa-IR");
  const filteredLabels = query
    ? labels.filter((label) => label.name.toLocaleLowerCase("fa-IR").includes(query))
    : labels;

  return (
    <Box className="product-label-select">
      <Flex gap="2" align="center" wrap="wrap">
        <Popover.Root>
          <Popover.Trigger>
            <Button
              type="button"
              variant="surface"
              color="gray"
              disabled={disabled}
              className="product-label-select-trigger"
              aria-label="انتخاب برچسب‌های محصول"
            >
              <span>{selected.length ? `${selected.length.toLocaleString("fa-IR")} برچسب انتخاب شده` : labels.length === 0 ? "هنوز برچسبی ثبت نشده است" : "انتخاب برچسب‌ها"}</span>
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          </Popover.Trigger>
          <Popover.Content dir="rtl" width="min(360px, calc(100vw - 2rem))">
            <Flex direction="column" gap="2">
              <TextInput
                size="2"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="جست‌وجوی برچسب..."
                aria-label="جست‌وجوی برچسب"
              />
              <Flex direction="column" gap="1" className="max-h-56 overflow-y-auto">
                {filteredLabels.map((label) => (
                  <Text as="label" key={label.id} size="2" className="product-label-option">
                    <Checkbox checked={selectedIds.includes(label.id)} onCheckedChange={() => toggle(label.id)} />
                    <span>{label.name}</span>
                  </Text>
                ))}
                {filteredLabels.length === 0 && (
                  <Flex direction="column" gap="2" py="2" align="center">
                    <Text size="2" color="gray">
                      {labels.length === 0 ? "هنوز برچسبی وجود ندارد." : "برچسبی با این نام پیدا نشد."}
                    </Text>
                    {!disabled ? (
                      <Button
                        type="button"
                        size="2"
                        variant="soft"
                        onClick={() => onCreateLabel(search.trim() || undefined)}
                        leftIcon={<PlusIcon />}
                      >
                        {search.trim() ? `افزودن برچسب «${search.trim()}»` : "افزودن برچسب"}
                      </Button>
                    ) : null}
                  </Flex>
                )}
              </Flex>
              {!disabled && filteredLabels.length > 0 ? (
                <Button
                  type="button"
                  size="2"
                  variant="soft"
                  onClick={() => onCreateLabel(search.trim() || undefined)}
                  leftIcon={<PlusIcon />}
                >
                  افزودن برچسب
                </Button>
              ) : null}
            </Flex>
          </Popover.Content>
        </Popover.Root>
        {!disabled ? (
          <Button
            type="button"
            size="2"
            variant="soft"
            onClick={() => onCreateLabel(search.trim() || undefined)}
            leftIcon={<PlusIcon />}
          >
            افزودن برچسب
          </Button>
        ) : null}
      </Flex>
      {selected.length ? (
        <Flex gap="2" wrap="wrap" mt="2" className="product-label-selected" aria-label="برچسب‌های انتخاب‌شده">
          {selected.map((label) => (
            <Badge key={label.id} size="2" variant="soft" color="violet">
              {label.name}
              {!disabled ? (
                <button type="button" aria-label={`حذف برچسب ${label.name}`} onClick={() => toggle(label.id)}>
                  <Cross2Icon />
                </button>
              ) : null}
            </Badge>
          ))}
        </Flex>
      ) : null}
    </Box>
  );
}
