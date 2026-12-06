import { Link, useNavigate } from "@tanstack/react-router";
import { Badge, Card, Flex, IconButton, Text } from "@radix-ui/themes";
import { Barcode, Check, Copy, Database, House, MapPin, Package, Pencil, ShoppingBag, ShoppingCart, Store, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/shared/ui/button/button";
import productPlaceholder from "@/assets/product-placeholder.svg";
import { useResolvedImage } from "@/shared/lib/infrastructure/media/useImage";
import { accessState } from "@/shared/access/access-state";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { useApprenticeMode } from "@/shared/access/apprentice-mode";
import { getPackagingBreakdown, packagingOf } from "../domain/packaging";
import { useLongPress } from "../hooks/use-long-press";
import { useCardSwipe } from "../hooks/use-card-swipe";
import type { Product, ProductStatus } from "../types";
import type { ProductViewMode } from "../services/inventory-list-preferences";
import { QuickStockAdjustment } from "./quick-stock-adjustment";
import { productEditScope, QuickProductEditDialog } from "./quick-product-edit-dialog";
import { copyPlainText, productClipboardText } from "../services/clipboard.service";
import "./inventory-card-swipe.css";

const STATUS_META: Record<ProductStatus, { label: string; color: "green" | "yellow" | "red" }> = {
  in_stock: { label: "موجود", color: "green" },
  low_stock: { label: "کمبود", color: "yellow" },
  out_of_stock: { label: "ناموجود", color: "red" },
};

type Props = {
  product: Product;
  categoryName?: string | null;
  barcode?: string | null;
  deleting?: boolean;
  viewMode?: ProductViewMode;
  showActions?: boolean;
  showQuickStock?: boolean;
  onDelete?: (id: number) => void;
  onEdit?: (product: Product) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelection?: (product: Product) => void;
  onEnterSelection?: (product: Product) => void;
};

export function ProductCard({
  product,
  categoryName = null,
  barcode = null,
  deleting,
  viewMode = "comfortable",
  showActions = true,
  showQuickStock = true,
  onDelete,
  onEdit,
  selectionMode = false,
  selected = false,
  onToggleSelection,
  onEnterSelection,
}: Props) {
  useEntitlementAccess();
  const { isApprenticeMode } = useApprenticeMode();
  const navigate = useNavigate();
  const canWrite = accessState.canWrite();
  const hasPermission = (permission: string) => accessState.hasStorePermission?.(permission) ?? true;
  const canEdit = canWrite && (
    hasPermission("products.edit")
    || hasPermission("products.price.change")
    || hasPermission("products.sale_price.change")
    || hasPermission("products.purchase_price.change")
    || hasPermission("products.quantity.change")
  );
  const canDelete = canWrite && hasPermission("products.delete");
  const canAdjustQuantity = canWrite && hasPermission("products.quantity.change");
  const canViewSalePrice = hasPermission("products.sale_price.view");
  const canAdjustPrice = canWrite && canViewSalePrice && accessState.hasStorePermission("products.sale_price.change");
  const canViewPurchasePrice = hasPermission("products.purchase_price.view");
  const status = STATUS_META[product.status];
  const packaging = packagingOf(product.catalog_product);
  const packageBreakdown = packaging.isPackaged
    ? getPackagingBreakdown(product.quantity, packaging.packSize)
    : null;
  const imagePath = product.image_url?.startsWith("local://")
    ? product.image_url
    : product.media_preview_url ?? product.image_url ?? product.catalog_product?.image_url ?? null;
  const resolvedImage = useResolvedImage(imagePath);
  const [unavailableImagePath, setUnavailableImagePath] = useState<string | null>(null);
  const imagePreview = resolvedImage.src ?? productPlaceholder;
  const hasViewableImage = Boolean(imagePath && resolvedImage.src && !resolvedImage.error && unavailableImagePath !== imagePath);
  const name = product.custom_label?.trim() || product.catalog_product?.name?.trim() || "محصول بدون نام";
  const salePrice = product.sale_price ?? (product.price_missing ? null : product.price);
  const shelfMatch = (product.note ?? "").match(/(?:قفسه|راهرو|ردیف|باکس|انبار|shelf|bin)[\s:：-]+[^\n,،.]+/i);
  const shelfLocation = shelfMatch ? shelfMatch[0] : null;
  const longPress = useLongPress(() => onEnterSelection?.(product), 550);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const navigatingRef = useRef(false);

  const edit = () => {
    if (!canEdit || navigatingRef.current) return;
    navigatingRef.current = true;
    window.setTimeout(() => { navigatingRef.current = false; }, 400);
    onEdit?.(product);
    void navigate({ to: "/inventory/edit", search: { id: product.id } });
  };

  const isCardInteractive = selectionMode || canEdit;
  const [quickEditScope, setQuickEditScope] = useState<string | null>(null);
  const canSwipe = showActions && !selectionMode
    && (canAdjustPrice || (canAdjustQuantity && accessState.hasStorePermission("products.quantity.change")));
  const swipe = useCardSwipe(canSwipe ? () => setQuickEditScope(productEditScope()) : null);

  const pointerBindings = {
    ...longPress,
    "data-swipe-enabled": canSwipe || undefined,
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      pointerStartRef.current = { x: event.clientX, y: event.clientY };
      longPress.onPointerDown(event);
      swipe.onPointerDown(event);
    },
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      longPress.onPointerMove(event);
      swipe.onPointerMove(event);
    },
    onPointerUp(event: React.PointerEvent<HTMLElement>) {
      longPress.onPointerUp();
      swipe.onPointerUp(event);
    },
    onPointerCancel(event: React.PointerEvent<HTMLElement>) {
      longPress.onPointerCancel();
      swipe.onPointerCancel(event);
    },
    onPointerLeave(event: React.PointerEvent<HTMLElement>) {
      longPress.onPointerLeave();
      swipe.onPointerLeave(event);
    },
    onLostPointerCapture: swipe.onLostPointerCapture,
    onClickCapture(event: React.MouseEvent<HTMLElement>) {
      longPress.onClickCapture(event);
      swipe.onClickCapture(event);
    },
  };

  const handleCardClick = (event: React.MouseEvent<HTMLElement>) => {
    if (!isCardInteractive) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-product-action], button, a, input, select, textarea')) {
      return;
    }
    const start = pointerStartRef.current;
    pointerStartRef.current = null;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
      return;
    }
    if (selectionMode) {
      onToggleSelection?.(product);
    } else if (canEdit) {
      edit();
    }
  };

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!isCardInteractive || event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (selectionMode) onToggleSelection?.(product);
      else if (canEdit) edit();
    }
  };

  const copy = async () => {
    const text = productClipboardText(name, product.sale_price ?? (product.price_missing ? null : product.price));
    try {
      await copyPlainText(text);
      toast.success("نام و قیمت محصول کپی شد");
    } catch {
      window.prompt("کپی خودکار در دسترس نیست؛ متن را دستی کپی کنید:", text);
      toast.error("کپی خودکار انجام نشد");
    }
  };

  const image = (className: string) => {
    const content = (
      <img
        src={imagePreview}
        alt={hasViewableImage ? name : ""}
        draggable={false}
        onError={(event) => {
          setUnavailableImagePath(imagePath);
          event.currentTarget.onerror = null;
          event.currentTarget.src = productPlaceholder;
        }}
        className="h-full w-full object-cover"
      />
    );

    return (
      <div
        className={`${className} inventory-card-image-trigger relative block touch-pan-y overflow-hidden bg-[var(--gray-a3)]`}
      >
        {content}
      </div>
    );
  };
  const selectionOverlay = selected ? (
    <span className="inventory-selection-overlay" aria-hidden="true">
      <span className="inventory-selection-check"><Check size={18} strokeWidth={2.5} /></span>
    </span>
  ) : null;
  const quickEdit = canSwipe && quickEditScope && quickEditScope === productEditScope() ? (
    <QuickProductEditDialog
      product={product}
      name={name}
      scope={quickEditScope}
      canChangeQuantity={canAdjustQuantity && accessState.hasStorePermission("products.quantity.change")}
      canChangePrice={canAdjustPrice}
      onClose={() => setQuickEditScope(null)}
    />
  ) : null;

  if (viewMode === "compact") {
    return (
      <><Card
        size="1"
        role={isCardInteractive ? "button" : undefined}
        tabIndex={isCardInteractive ? 0 : undefined}
        aria-label={
          selectionMode
            ? `${selected ? "لغو انتخاب" : "انتخاب"} ${name}`
            : canEdit
              ? `ویرایش ${name}`
              : undefined
        }
        aria-pressed={selectionMode ? selected : undefined}
        className={`inventory-card inventory-card--compact relative overflow-hidden transition-all duration-150 ${
          isCardInteractive
            ? "cursor-pointer hover:shadow-md active:scale-[0.995] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-8)]"
            : ""
        } ${selected ? "inventory-card--selected" : ""}`}
        {...pointerBindings}
        onClick={handleCardClick}
        onKeyDown={handleCardKeyDown}
      >
        <Flex align="center" gap="3" className="inventory-compact-card min-w-0" dir="rtl">
          {image("inventory-compact-image h-20 w-20 shrink-0 rounded-xl")}
          <Flex direction="column" gap="2" className="inventory-compact-info min-w-0 flex-1">
            <Text weight="bold" size="3" className="inventory-compact-title truncate">{name}</Text>
            <Flex gap="2" align="center" wrap="wrap" className="inventory-compact-facts">
              <Text size="2" color="gray" className="inventory-compact-quantity">{product.quantity.toLocaleString("fa-IR")}<span className="inventory-compact-unit"> عدد</span></Text>
              <Badge size="1" color={status.color} className="inventory-compact-status">{status.label}</Badge>
              {canViewSalePrice && <Text size="2" weight="bold" color="green" className="inventory-compact-price">{salePrice == null ? "بدون قیمت" : `${salePrice.toLocaleString("fa-IR")} تومان`}</Text>}
              {shelfLocation && <Badge size="1" color="orange" variant="soft" className="inventory-compact-shelf"><MapPin size={11} aria-hidden="true" />{shelfLocation}</Badge>}
            </Flex>
          </Flex>
          {showQuickStock && canAdjustQuantity && !selectionMode && <div className="inventory-compact-quick" data-product-action onClick={(event) => event.stopPropagation()}><QuickStockAdjustment product={product} /></div>}
        </Flex>
        {selectionOverlay}
      </Card>{quickEdit}</>
    );
  }

  return (
    <><Card
      size="2"
      role={isCardInteractive ? "button" : undefined}
      tabIndex={isCardInteractive ? 0 : undefined}
      aria-pressed={selectionMode ? selected : undefined}
      aria-label={
        selectionMode
          ? `${selected ? "لغو انتخاب" : "انتخاب"} ${name}`
          : canEdit
            ? `ویرایش ${name}`
            : undefined
      }
      className={`inventory-card inventory-card--${viewMode} relative h-auto overflow-hidden transition-all duration-200 ${
        isCardInteractive
          ? "cursor-pointer hover:shadow-md active:scale-[0.995] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-8)]"
          : ""
      } ${showActions ? "" : "inventory-card--readonly"} ${selected ? "inventory-card--selected" : ""}`}
      {...pointerBindings}
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
    >
      <Flex className={`inventory-card-layout min-w-0 ${viewMode === "grid" ? "inventory-grid-card" : ""}`} dir="rtl">
        <div className="inventory-card-media">
          {image("inventory-card-image shrink-0")}
          {viewMode === "grid" && <span className="inventory-grid-status-dot" data-status={product.status} title={status.label}><span className="sr-only">{status.label}</span></span>}
          {!selectionMode && <Badge color={status.color} className="inventory-card-image-status">{status.label}<Package size={16} aria-hidden="true" /></Badge>}
        </div>
        <Flex direction="column" justify="between" className="inventory-card-content min-w-0 flex-1 p-3 sm:p-4">
          <div className="inventory-card-identity min-w-0">
            <Flex justify="between" align="start" gap="2" className="min-w-0">
              <Text weight="bold" size="3" className={`inventory-card-title ${viewMode === "grid" ? "inventory-grid-title" : ""}`}>{name}</Text>
              {!selectionMode && <Badge color={status.color} className="inventory-card-mobile-status shrink-0">{status.label}</Badge>}
            </Flex>
            <Flex direction="column" gap="1" className="inventory-card-mobile-meta">
              {product.catalog_product?.brand && <Text size="2" color="gray" className="break-words"><Store size={16} aria-hidden="true" />{product.catalog_product.brand}</Text>}
              <Text size="2" color="gray" dir="ltr" className="inventory-card-code"><span>TZ-{String(product.id).padStart(3, "0")}</span><Barcode size={18} aria-hidden="true" /></Text>
            </Flex>
          </div>
          <Text size="2" color="gray" className="inventory-card-description line-clamp-2 break-words">
            {product.note ?? product.catalog_product?.description ?? "بدون توضیح"}
          </Text>
          {packageBreakdown && viewMode === "grid" && (
            <Text size="2" color="gray" className="inventory-card-stock-details inventory-grid-quantity"><Package size={16} className="inline-block align-middle" /> {product.quantity.toLocaleString("fa-IR")} عدد</Text>
          )}
          {packageBreakdown && viewMode !== "grid" && (
            <Flex gap="3" wrap="wrap" className="inventory-card-stock-details">
              <Text size="2" className="inventory-card-stock-fact">
                {viewMode === "comfortable" ? <Package size={16} aria-hidden="true" className="inventory-card-list-icon" /> : null}
                <Text color="gray">بسته: </Text>{packageBreakdown.completePackages.toLocaleString("fa-IR")}
              </Text>
              <Text size="2" className="inventory-card-stock-fact">
                {viewMode === "comfortable" ? <Database size={16} aria-hidden="true" className="inventory-card-list-icon" /> : null}
                <Text color="gray">تعداد کل: </Text>{product.quantity.toLocaleString("fa-IR")}
              </Text>
            </Flex>
          )}
          {!packageBreakdown && <Text size="2" color="gray" className={`inventory-card-stock-details ${viewMode === "grid" ? "inventory-grid-quantity" : ""}`}><Package size={16} className="inline-block align-middle" /> {product.quantity.toLocaleString("fa-IR")} عدد</Text>}
          <Flex justify="between" gap="3" className="inventory-card-footer min-w-0">
            <Flex gap="2" wrap="wrap" className="min-w-0">
              {canViewSalePrice && <Badge size="3" color="green" data-long-price={salePrice != null && String(salePrice).length >= 10} className="inventory-card-price max-w-full overflow-hidden"><ShoppingCart size={15} aria-hidden="true" />{salePrice == null ? "قیمت ثبت نشده" : <><strong>{salePrice.toLocaleString("fa-IR")}</strong><span>تومان</span></>}</Badge>}
              {canViewPurchasePrice && <Badge size="2" color={isApprenticeMode ? "amber" : "blue"} title={isApprenticeMode ? "حالت شاگرد: قیمت خرید پنهان است" : undefined} className="inventory-card-purchase-price">{viewMode === "comfortable" ? <ShoppingBag size={15} aria-hidden="true" className="inventory-card-list-icon" /> : null}خرید: {isApprenticeMode ? "•••" : (product.purchase_price == null ? "نامشخص" : `${product.purchase_price.toLocaleString("fa-IR")} تومان`)}</Badge>}
            </Flex>
            {showActions && !selectionMode && <Flex gap="2" justify="end" data-product-action className="inventory-card-actions inventory-card-mobile-actions">
              <IconButton type="button" size="2" variant="soft" aria-label={`کپی نام و قیمت ${name}`} onClick={(event) => { event.stopPropagation(); void copy(); }}><Copy size={17} /></IconButton>
              {canEdit && <Link to="/inventory/edit" search={{ id: product.id }} onClick={() => onEdit?.(product)}>
                <Button size="2" variant="soft" color="amber" className="inventory-card-edit-button" aria-label={`ویرایش ${name}`}><Pencil size={18} /></Button>
              </Link>}
              {canDelete && <Button
                size="2" color="red" variant="soft" loading={deleting}
                disabled={product.is_catalog_backed}
                title={product.is_catalog_backed ? "محصولات کاتالوگی قابل حذف نیستند؛ آن‌ها را مخفی کنید." : undefined}
                onClick={(event) => { event.stopPropagation(); onDelete?.(product.id); }} aria-label={`حذف ${name}`}
              ><Trash2 size={19} /></Button>}
            </Flex>}
          </Flex>
          <Flex direction="column" gap="1" className="inventory-card-classification min-w-0">
            <Flex gap="2" wrap="wrap" align="center">
              {categoryName && <Badge size="1" color="violet" variant="soft" className="inventory-card-category">
                {viewMode === "comfortable" ? <House size={15} aria-hidden="true" className="inventory-card-list-icon" /> : null}
                {categoryName}
              </Badge>}
              {shelfLocation && <Badge size="1" color="orange" variant="soft" className="inventory-card-shelf">
                <MapPin size={13} aria-hidden="true" />
                <span>{shelfLocation}</span>
              </Badge>}
            </Flex>
            <Text size="1" color="gray" dir={barcode ? "ltr" : "rtl"} data-empty={!barcode} className="inventory-card-barcode"><Barcode size={13} aria-hidden="true" /><span>{barcode ?? "بدون بارکد"}</span></Text>
          </Flex>
        </Flex>
        {showActions && !selectionMode && <div className="inventory-card-controls" data-product-action>
          {showQuickStock && canAdjustQuantity && <div className="inventory-card-quick shrink-0 border-[var(--gray-a5)] bg-[var(--gray-a2)]">
            <QuickStockAdjustment key={`${product.id}-${product.catalog_product?.is_packaged}-${product.catalog_product?.pack_size ?? "none"}`} product={product} />
          </div>}
          <Flex align="center" gap="3" className="inventory-card-desktop-end">
            <Badge color={status.color} className="inventory-card-desktop-status shrink-0"><span className="inventory-card-status-dot" aria-hidden="true" />{status.label}</Badge>
            <Flex gap="2" className="inventory-card-actions">
              <IconButton type="button" size="2" variant="soft" aria-label={`کپی نام و قیمت ${name}`} onClick={(event) => { event.stopPropagation(); void copy(); }}><Copy size={17} /></IconButton>
              {canEdit && <Link to="/inventory/edit" search={{ id: product.id }} onClick={() => onEdit?.(product)}>
                <Button size="2" variant="soft" color="amber" aria-label={`ویرایش ${name}`}><Pencil size={18} /></Button>
              </Link>}
              {canDelete && <Button size="2" color="red" variant="soft" loading={deleting} disabled={product.is_catalog_backed} onClick={(event) => { event.stopPropagation(); onDelete?.(product.id); }} aria-label={`حذف ${name}`}><Trash2 size={19} /></Button>}
            </Flex>
          </Flex>
        </div>}
      </Flex>
      {selectionOverlay}
    </Card>{quickEdit}</>
  );
}
