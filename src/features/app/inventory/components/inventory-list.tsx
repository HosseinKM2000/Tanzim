import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Callout, Flex, Spinner, Text } from "@radix-ui/themes";
import { Cross2Icon } from "@radix-ui/react-icons";
import { toast } from "sonner";

import { Button } from "@/shared/ui/button/button";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { useCategories } from "@/features/setting/mutations/use-categories";
import { ContextualCapacity } from "@/features/subscription-experience/subscription-experience";
import FilterPanel from "./filter-panel";
import { AddProductMenu } from "./add-product-menu";
import { ProductCard } from "./inventory-card";
import { productEditScope, QuickProductEditDialog } from "./quick-product-edit-dialog";
import { BulkEditDialog } from "./bulk-edit-dialog";
import { BulkSelectionActions } from "./bulk-selection-actions";
import { LabelPrintDialog } from "@/features/barcode/components/label-print-dialog";
import type { Product, ProductSort } from "../types";
import { useInventoryVirtual } from "../mutations/useInventoryVirtual";
import {
  useBulkDeleteProducts,
  useDeleteProduct,
  useProducts,
} from "../mutations/use-products";
import { catalogVisibilityService } from "../services/catalog-visibility.service";
import { inventoryService } from "../services/inventory-service";
import { useProductSelection } from "../hooks/use-product-selection";
import { useProductLabelFilter } from "../hooks/use-product-label-filter";
import { useLabels } from "@/features/setting/mutations/use-labels";
import {
  inventoryListPreferences,
  type ProductViewMode,
} from "../services/inventory-list-preferences";
import { barcodeService } from "@/features/barcode/services/barcode-service";
import { barcodeRepository } from "@/features/barcode/services/barcode-repository";
import type { ProductBarcode } from "@/features/barcode/types";
import { accessState } from "@/shared/access/access-state";
import { inventoryCapacityNotice } from "@/shared/access/subscription-limit";

const QUICK_STOCK_HINT_KEY = "inventory-quick-stock-hint-v3";
const EMPTY_PRODUCTS: Product[] = [];
const InventoryList = () => {
  const initial = inventoryListPreferences.read();
  const [search, setSearch] = useState(initial.search);
  const [sort, setSort] = useState<ProductSort>(initial.sort);
  const [categoryId, setCategoryId] = useState<number | null>(initial.categoryId);
  const [viewMode, setViewMode] = useState<ProductViewMode>(initial.viewMode);
  const [productToDelete, setProductToDelete] = useState<Product | null>(null);
  const [catalogProductsHidden, setCatalogProductsHidden] = useState(() => catalogVisibilityService.isHidden());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [labelPrintOpen, setLabelPrintOpen] = useState(false);
  const [quickEditTarget, setQuickEditTarget] = useState<{
    product: Product;
    name: string;
    scope: string;
  } | null>(null);
  const [barcodeMatchResult, setBarcodeMatchResult] = useState<{ key: string; hidden: boolean } | null>(null);
  const [inventoryCount, setInventoryCount] = useState<number | null>(null);
  const closeBulkOnAccountChange = useCallback(() => {
    setBulkOpen(false);
    setBulkDeleteOpen(false);
    setLabelPrintOpen(false);
    setQuickEditTarget(null);
  }, []);
  const selection = useProductSelection(closeBulkOnAccountChange);
  const {
    selectedLabelIds,
    toggle: toggleLabel,
    remove: removeLabel,
    clear: clearLabels,
    retainAvailable: retainAvailableLabels,
  } = useProductLabelFilter();
  const { selectedIds, selectionMode, retainAvailable } = selection;
  const { data: categories = [] } = useCategories();
  const { data: labels = [] } = useLabels();
  const [barcodeSnapshot, setBarcodeSnapshot] = useState<{
    scopeKey: string;
    items: ProductBarcode[];
  }>({ scopeKey: "", items: [] });
  const { data, isLoading, isError } = useProducts({
    search: search || undefined,
    sort,
    category_id: categoryId ?? undefined,
    label_ids: selectedLabelIds.length ? selectedLabelIds : undefined,
    hide_catalog_products: catalogProductsHidden,
  });
  const products = data ?? EMPTY_PRODUCTS;
  const quickEditProduct = quickEditTarget
    ? products.find((product) => product.id === quickEditTarget.product.id) ?? quickEditTarget.product
    : null;
  const currentActor = accessState.user();
  const actorId = currentActor?.id ?? null;
  const storeId = currentActor?.store_id ?? currentActor?.id ?? null;
  const canViewBarcodes = accessState.canUse("barcode.lookup") && accessState.hasStorePermission("barcodes.lookup");
  const barcodeScopeKey = canViewBarcodes && actorId != null && storeId != null
    ? `${actorId}:${storeId}`
    : "";
  const categoryNames = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories]);
  const barcodeByProduct = useMemo(() => {
    const resolved = new Map<number, ProductBarcode>();
    if (barcodeSnapshot.scopeKey !== barcodeScopeKey) return resolved;
    for (const barcode of barcodeSnapshot.items) {
      if (!barcode.is_active) continue;
      const current = resolved.get(barcode.product_id);
      if (!current || barcode.is_default) resolved.set(barcode.product_id, barcode);
    }
    return resolved;
  }, [barcodeScopeKey, barcodeSnapshot]);
  const barcodeFilterKey = `${search}|${categoryId ?? ""}|${selectedLabelIds.join(",")}|${catalogProductsHidden}`;
  const barcodeMatchHidden = barcodeMatchResult?.key === barcodeFilterKey && barcodeMatchResult.hidden;
  const canPrintLabels = accessState.canUse("label.print") && accessState.hasStorePermission("labels.print");
  const inventoryNotice = inventoryCount == null
    ? null
    : inventoryCapacityNotice(inventoryCount, accessState.entitlement()?.limits.inventory_items);
  const { parentRef, virtualizer } = useInventoryVirtual(
    viewMode === "grid" ? 0 : products.length,
    viewMode === "compact" ? 86 : 250,
    viewMode === "compact" ? 8 : 16,
  );
  const deleteProduct = useDeleteProduct();
  const bulkDeleteProducts = useBulkDeleteProducts();
  const restored = useRef(false);
  useEffect(() => {
    retainAvailableLabels(new Set(labels.map((label) => label.id)));
  }, [retainAvailableLabels, labels]);

  useEffect(() => {
    let active = true;
    if (!barcodeScopeKey) return () => { active = false; };
    void barcodeRepository.getAll().then((items) => {
      if (active) setBarcodeSnapshot({ scopeKey: barcodeScopeKey, items });
    }).catch(() => {
      if (active) setBarcodeSnapshot({ scopeKey: barcodeScopeKey, items: [] });
    });
    return () => { active = false; };
  }, [barcodeScopeKey]);

  useEffect(() => {
    if (!selectionMode) return;
    let cancelled = false;
    void inventoryService.getAll({ include_hidden: true })
      .then((all) => {
        if (cancelled) return;
        const available = new Set(all.map((product) => product.id));
        retainAvailable(available);
      })
      .catch(() => { /* Keep selection when local availability cannot be verified. */ });
    return () => { cancelled = true; };
  }, [products, selectionMode, retainAvailable]);

  useEffect(() => {
    inventoryListPreferences.update({ search, sort, categoryId, viewMode });
  }, [search, sort, categoryId, viewMode]);

  useEffect(() => {
    let cancelled = false;
    void inventoryService.getAll({ include_hidden: true })
      .then((all) => { if (!cancelled) setInventoryCount(all.length); })
      .catch(() => { if (!cancelled) setInventoryCount(null); });
    return () => { cancelled = true; };
  }, [data]);

  useEffect(() => {
    let cancelled = false;
    if (!search || (!categoryId && selectedLabelIds.length === 0 && !catalogProductsHidden)) {
      return;
    }
    void barcodeService.resolve(search).then((resolution) => {
      if (!cancelled) setBarcodeMatchResult({ key: barcodeFilterKey, hidden: resolution.status === "found" && !products.some((product) => product.id === resolution.productId) });
    }).catch(() => { if (!cancelled) setBarcodeMatchResult({ key: barcodeFilterKey, hidden: false }); });
    return () => { cancelled = true; };
  }, [barcodeFilterKey, catalogProductsHidden, categoryId, products, search, selectedLabelIds]);

  useEffect(() => {
    if (restored.current || isLoading || products.length === 0) return;
    restored.current = true;
    const saved = inventoryListPreferences.read();
    const frame = window.requestAnimationFrame(() => {
      const anchorIndex = saved.anchorProductId == null
        ? -1
        : products.findIndex((product) => product.id === saved.anchorProductId);
      if (viewMode !== "grid" && anchorIndex >= 0) {
        virtualizer.scrollToIndex(anchorIndex, { align: "center" });
      } else if (parentRef.current) {
        parentRef.current.scrollTop = saved.scrollOffset;
      }
      inventoryListPreferences.clearAnchor();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isLoading, parentRef, products, viewMode, virtualizer]);

  useEffect(() => () => {
    inventoryListPreferences.update({ scrollOffset: parentRef.current?.scrollTop ?? 0 });
  }, [parentRef]);

  useEffect(() => {
    try {
      if (products.length > 0 && localStorage.getItem(QUICK_STOCK_HINT_KEY) !== "shown") {
        toast.info("برای تغییر سریع موجودی، دکمه مثبت یا منفی را نگه دارید.");
        localStorage.setItem(QUICK_STOCK_HINT_KEY, "shown");
      }
    } catch {
      // Optional storage can be unavailable in strict privacy modes.
    }
  }, [products.length]);

  const rememberEdit = (product: Product) => {
    inventoryListPreferences.rememberEdit(product.id, parentRef.current?.scrollTop ?? 0);
  };

  const openQuickEdit = useCallback((product: Product, name: string) => {
    const scope = productEditScope();
    if (!scope) return;
    setQuickEditTarget({ product, name, scope });
  }, []);

  const confirmDelete = () => {
    if (!productToDelete) return;
    const name = productToDelete.custom_label ?? productToDelete.catalog_product?.name ?? "محصول";
    deleteProduct.mutate(productToDelete.id, {
      onSuccess: () => { setProductToDelete(null); toast.success(`«${name}» حذف شد.`); },
      onError: (error) => toast.error(error instanceof Error ? error.message : "حذف محصول ناموفق بود"),
    });
  };

  const confirmBulkDelete = () => {
    const ids = [...selectedIds];
    if (ids.length === 0 || bulkDeleteProducts.isPending) return;

    bulkDeleteProducts.mutate(ids, {
      onSuccess: (deletedIds) => {
        setBulkDeleteOpen(false);
        selection.remove(deletedIds);
        toast.success(`${deletedIds.length.toLocaleString("fa-IR")} محصول حذف شد.`);
      },
      onError: (error) => {
        toast.error(error instanceof Error ? error.message : "حذف گروهی محصولات ناموفق بود");
      },
    });
  };

  const updateCatalogVisibility = (hidden: boolean) => {
    catalogVisibilityService.setHidden(hidden);
    setCatalogProductsHidden(hidden);
    parentRef.current?.scrollTo({ top: 0 });
    toast.success(hidden ? "محصولات کاتالوگی مخفی شدند." : "محصولات کاتالوگی نمایش داده می‌شوند.");
  };

  const productCard = (product: Product) => (
    <ProductCard
      key={product.id}
      product={product}
      categoryName={product.category_id == null ? null : categoryNames.get(product.category_id) ?? null}
      barcode={barcodeByProduct.get(product.id)?.value ?? null}
      viewMode={viewMode}
      onEdit={rememberEdit}
      onQuickEdit={openQuickEdit}
      onDelete={() => setProductToDelete(product)}
      deleting={deleteProduct.isPending && deleteProduct.variables === product.id}
      selectionMode={selectionMode}
      selected={selectedIds.has(product.id)}
      onEnterSelection={(item) => selection.enter(item.id)}
      onToggleSelection={(item) => selection.toggle(item.id)}
    />
  );

  return (
    <Flex direction="column" data-selection-mode={selectionMode || undefined} className="inventory-list-shell h-full min-h-0 overflow-hidden p-4 gap-4">
      {selectionMode ? <Flex align="center" gap="2" wrap="wrap" className="inventory-toolbar min-w-0">
        <Flex align="center" gap="2" role="status" aria-live="polite">
          <Text weight="bold">{selectedIds.size.toLocaleString("fa-IR")} انتخاب</Text>
          <Button
            type="button"
            size="2"
            variant="soft"
            color="red"
            className="inventory-clear-selection-button"
            aria-label="لغو همه انتخاب‌ها و خروج از حالت انتخاب"
            onClick={selection.clear}
          >
            <Cross2Icon width="18" height="18" />
            لغو انتخاب‌ها
          </Button>
        </Flex>
      </Flex> : null}

      <div className="inventory-list-workspace flex-1 min-h-0">
        <aside className="inventory-filter-sidebar min-h-0" aria-label="فیلترهای محصولات">
        <FilterPanel
          search={search}
          setSearch={(value) => { setSearch(value); parentRef.current?.scrollTo({ top: 0 }); }}
          sort={sort}
          setSort={(value) => { setSort(value); parentRef.current?.scrollTo({ top: 0 }); }}
          categories={categories}
          categoryId={categoryId}
          setCategoryId={(value) => { setCategoryId(value); parentRef.current?.scrollTo({ top: 0 }); }}
          labels={labels}
          selectedLabelIds={selectedLabelIds}
          onToggleLabel={toggleLabel}
          onRemoveLabel={removeLabel}
          onClearLabels={clearLabels}
          catalogProductsHidden={catalogProductsHidden}
          onCatalogVisibilityChange={updateCatalogVisibility}
          viewMode={viewMode}
          onViewModeChange={(value) => {
            setViewMode(value);
            parentRef.current?.scrollTo({ top: 0 });
          }}
          products={products}
          categoryNames={categoryNames}
          selectedProductIds={selectionMode ? selectedIds : undefined}
          capacityFull={inventoryNotice?.level === "full"}
        />
        </aside>
        <Box className="inventory-list-results min-h-0 min-w-0">
          <ContextualCapacity usageKey="inventory_items" />
          {barcodeMatchHidden ? <Callout.Root color="amber" mb="3"><Callout.Text>بارکد دقیق پیدا شد، اما فیلترهای فعال محصول را پنهان کرده‌اند. برای نمایش، فیلتر دسته/برچسب یا محصولات کاتالوگی را پاک کنید.</Callout.Text></Callout.Root> : null}
          {isLoading && <Flex justify="center" align="center" className="h-full"><Spinner /></Flex>}
          {isError && <Callout.Root color="red"><Callout.Text>خطا در دریافت محصولات</Callout.Text></Callout.Root>}
          {!isLoading && !isError && products.length === 0 && (
            <Flex direction="column" justify="center" align="center" gap="3" className="h-full">
              <Text color="gray">محصولی یافت نشد</Text>
              <AddProductMenu capacityFull={inventoryNotice?.level === "full"} />
            </Flex>
          )}
          {products.length > 0 && (
            <div ref={parentRef} className="inventory-products-scroll h-full overflow-y-auto overscroll-contain scrollbar-thin">
              {viewMode === "grid" ? (
                <div className="inventory-compact-grid grid grid-cols-3 gap-2 pb-4 sm:gap-3">
                  {products.map(productCard)}
                </div>
              ) : (
                <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
                  {virtualizer.getVirtualItems().map((virtualRow) => {
                    const product = products[virtualRow.index];
                    return (
                      <div
                        key={product.id}
                        data-index={virtualRow.index}
                        ref={virtualizer.measureElement}
                        style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${virtualRow.start}px)` }}
                      >
                        {productCard(product)}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </Box>
      </div>

      {selectionMode && <BulkSelectionActions
        selectedCount={selectedIds.size}
        allVisibleSelected={products.length > 0 && products.every((product) => selectedIds.has(product.id))}
        deleting={bulkDeleteProducts.isPending}
        onSelectAll={() => selection.selectMany(products.map((product) => product.id))}
        onEdit={() => setBulkOpen(true)}
        onDelete={() => setBulkDeleteOpen(true)}
        {...(canPrintLabels ? { onPrint: () => setLabelPrintOpen(true) } : {})}
      />}
      {quickEditTarget && quickEditProduct && quickEditTarget.scope === productEditScope() ? <QuickProductEditDialog
        product={quickEditProduct}
        name={quickEditTarget.name}
        scope={quickEditTarget.scope}
        canChangeQuantity={accessState.canWrite() && accessState.hasStorePermission("products.quantity.change")}
        canChangePrice={accessState.canWrite() && accessState.hasStorePermission("products.sale_price.view") && accessState.hasStorePermission("products.sale_price.change")}
        canDelete={accessState.canWrite() && accessState.hasStorePermission("products.delete")}
        onDelete={() => {
          setQuickEditTarget(null);
          setProductToDelete(quickEditProduct);
        }}
        onClose={() => setQuickEditTarget(null)}
      /> : null}
      <LabelPrintDialog open={labelPrintOpen} productIds={[...selectedIds]} onOpenChange={setLabelPrintOpen} />
      <BulkEditDialog
        open={bulkOpen}
        selectedIds={[...selectedIds]}
        onOpenChange={setBulkOpen}
        onComplete={(updated) => {
          const updatedSet = new Set(updated);
          selection.remove(updatedSet);
        }}
      />
      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title="محصولات انتخاب‌شده حذف شوند؟"
        description={`${selectedIds.size.toLocaleString("fa-IR")} محصول انتخاب‌شده از موجودی حذف می‌شود.`}
        confirmLabel="حذف"
        cancelLabel="لغو"
        variant="danger"
        loading={bulkDeleteProducts.isPending}
        onConfirm={confirmBulkDelete}
      />
      <ConfirmDialog
        open={productToDelete !== null}
        onOpenChange={(open) => { if (!open) setProductToDelete(null); }}
        title="محصول حذف شود؟"
        description={productToDelete ? `«${productToDelete.custom_label ?? productToDelete.catalog_product?.name ?? "این محصول"}» از موجودی حذف می‌شود.` : ""}
        confirmLabel="حذف محصول"
        cancelLabel="لغو"
        variant="danger"
        loading={deleteProduct.isPending}
        onConfirm={confirmDelete}
      />
    </Flex>
  );
};

export default InventoryList;
