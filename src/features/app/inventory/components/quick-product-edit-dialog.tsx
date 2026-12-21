import { Callout, Dialog, Text } from "@radix-ui/themes";
import { Boxes, Check, Coins, Package, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { accessState } from "@/shared/access/access-state";
import { normalizeDateDigits } from "@/shared/lib/date/jalali";
import { Button } from "@/shared/ui/button/button";
import { productQuantityError } from "../domain/inventory-quantity";
import { productPriceError, productPriceMarginDetail } from "../domain/product-validation";
import { persianQuantityWords } from "../domain/persian-quantity-words";
import { useUpdateProduct } from "../mutations/use-products";
import type { Product, ProductInput } from "../types";
import "./quick-product-edit-dialog.css";
import { canonicalToDisplay, displayToCanonical, priceDisplayUnit, priceUnitLabel } from "@/shared/lib/money/money";

export function productEditScope() {
  const user = accessState.user();
  return user ? `${user.id}:${user.store_id ?? user.id}` : null;
}

function readInteger(input: string) {
  const value = normalizeDateDigits(input.trim()).replace(/[\s,٬،]/g, "");
  return /^\d+$/.test(value) ? Number(value) : NaN;
}

type Props = {
  product: Product;
  name: string;
  scope: string;
  canChangeQuantity: boolean;
  canChangePrice: boolean;
  canDelete?: boolean;
  onDelete?: () => void;
  onClose: () => void;
};

export function QuickProductEditDialog({ product, name, scope, canChangeQuantity, canChangePrice, canDelete = false, onDelete, onClose }: Props) {
  const salePrice = product.sale_price ?? (product.price_missing ? null : product.price);
  const [initial] = useState({ quantity: product.quantity, salePrice });
  const [quantity, setQuantity] = useState(initial.quantity.toLocaleString("en-US"));
  const quantityInput = useRef<HTMLInputElement>(null);
  const quantityCaretDigits = useRef<number | null>(null);
  const [price, setPrice] = useState(initial.salePrice == null ? "" : canonicalToDisplay(initial.salePrice).toLocaleString("en-US"));
  const priceInput = useRef<HTMLInputElement>(null);
  const priceCaretDigits = useRef<number | null>(null);
  const [saveError, setSaveError] = useState("");
  const update = useUpdateProduct();
  const input: ProductInput = {};
  const nextQuantity = readInteger(quantity);
  const quantityWords = persianQuantityWords(nextQuantity);
  useLayoutEffect(() => {
    const digits = quantityCaretDigits.current;
    if (digits === null) return;
    quantityCaretDigits.current = null;
    const field = quantityInput.current;
    if (!field || document.activeElement !== field) return;
    let position = 0;
    let count = 0;
    while (position < field.value.length && count < digits) {
      if (/\d/.test(field.value[position])) count += 1;
      position += 1;
    }
    field.setSelectionRange(position, position);
  }, [quantity]);
  useLayoutEffect(() => {
    const digits = priceCaretDigits.current;
    if (digits === null) return;
    priceCaretDigits.current = null;
    const field = priceInput.current;
    if (!field || document.activeElement !== field) return;
    let position = 0;
    let count = 0;
    while (position < field.value.length && count < digits) {
      if (/\d/.test(field.value[position])) count += 1;
      position += 1;
    }
    field.setSelectionRange(position, position);
  }, [price]);
  const displayedPrice = readInteger(price);
  let nextPrice = Number.NaN;
  try { nextPrice = displayToCanonical(displayedPrice); } catch { /* validation below */ }
  if (canChangeQuantity && nextQuantity !== initial.quantity) input.quantity = nextQuantity;
  if (canChangePrice && (price.trim() || initial.salePrice !== null) && nextPrice !== initial.salePrice) input.sale_price = nextPrice;
  const quantityError = canChangeQuantity ? productQuantityError(nextQuantity) : null;
  const rialMultipleError = Number.isSafeInteger(displayedPrice) && priceDisplayUnit() === "RIAL" && displayedPrice % 10 !== 0
    ? "قیمت فروش به ریال باید مضربی از ۱۰ باشد"
    : null;
  const priceError = input.sale_price === undefined ? null : rialMultipleError ?? productPriceError(input.sale_price, "قیمت فروش");
  const stale = (input.quantity !== undefined && product.quantity !== initial.quantity)
    || (input.sale_price !== undefined && salePrice !== initial.salePrice);
  const canViewPurchasePrice = accessState.hasStorePermission("products.purchase_price.view");
  const priceMarginWarning =
    canChangePrice && canViewPurchasePrice && Number.isFinite(nextPrice) && price.trim() !== ""
      ? productPriceMarginDetail(nextPrice, product.purchase_price)
      : null;
  const validationError = stale ? "این محصول تغییر کرده است. فرم را دوباره باز کنید." : quantityError ?? priceError;
  const canSave = !update.isPending && !validationError && Object.keys(input).length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSave || scope !== productEditScope()) return;
    setSaveError("");
    try {
      await update.mutateAsync({ id: product.id, input });
      if (scope !== productEditScope()) return;
      toast.success("تغییرات محصول ذخیره شد.");
      onClose();
    } catch {
      setSaveError("ذخیره تغییرات انجام نشد. دوباره تلاش کنید.");
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !update.isPending) onClose(); }}>
      <Dialog.Content dir="rtl" maxWidth="560px" className="quick-product-edit-dialog">
        <div className="quick-product-edit-header">
          <span className="quick-product-edit-icon" aria-hidden="true"><Package /></span>
          <Dialog.Title className="quick-product-edit-title">ویرایش سریع محصول</Dialog.Title>
          <button type="button" className="quick-product-edit-close" aria-label="بستن" disabled={update.isPending} onClick={onClose}><X aria-hidden="true" /></button>
        </div>
        <Dialog.Description className="quick-product-edit-name">{name}</Dialog.Description>
        <form onSubmit={submit} className="quick-product-edit-form">
          <div className="quick-product-edit-fields">
            {canChangeQuantity && <label className="quick-product-edit-field">
              <span className="quick-product-edit-label"><Boxes aria-hidden="true" />تعداد موجودی</span>
              <input ref={quantityInput} aria-label="تعداد موجودی" inputMode="numeric" dir="ltr" value={quantity} aria-invalid={Boolean(quantityError)} disabled={update.isPending} onChange={(event) => {
                const normalized = normalizeDateDigits(event.target.value);
                const digits = normalized.replace(/[\s,٬،]/g, "");
                if (!/^\d*$/.test(digits)) {
                  setQuantity(event.target.value);
                  return;
                }
                quantityCaretDigits.current = (normalized.slice(0, event.target.selectionStart ?? normalized.length).match(/\d/g) ?? []).length;
                setQuantity(digits.replace(/\B(?=(\d{3})+(?!\d))/g, ","));
              }} />
              {quantityWords && <span className="quick-product-edit-quantity-words" aria-live="polite">{quantityWords} عدد</span>}
            </label>}
            {canChangePrice && <label className="quick-product-edit-field">
              <span className="quick-product-edit-label"><Coins aria-hidden="true" />قیمت فروش ({priceUnitLabel()})</span>
              <span className="quick-product-edit-price-input">
                <input ref={priceInput} inputMode="numeric" dir="ltr" value={price} aria-invalid={Boolean(priceError)} disabled={update.isPending} onChange={(event) => {
                  const normalized = normalizeDateDigits(event.target.value);
                  const digits = normalized.replace(/[\s,٬]/g, "");
                  if (!/^\d*$/.test(digits)) {
                    setPrice(event.target.value);
                    return;
                  }
                  priceCaretDigits.current = (normalized.slice(0, event.target.selectionStart ?? normalized.length).match(/\d/g) ?? []).length;
                  setPrice(digits.replace(/\B(?=(\d{3})+(?!\d))/g, ","));
                }} onBlur={() => {
                  if (Number.isSafeInteger(displayedPrice) && displayedPrice >= 0) setPrice(displayedPrice.toLocaleString("en-US"));
                }} />
                <span aria-hidden="true">{priceUnitLabel()}</span>
              </span>
            </label>}
          </div>
          {priceMarginWarning && !validationError && (
            <Callout.Root color="amber" dir="rtl" role="status">
              <Callout.Text>نیازمند بررسی: {priceMarginWarning}. (ثبت تغییرات همچنان مجاز است)</Callout.Text>
            </Callout.Root>
          )}
          {(validationError || saveError) && <Text size="2" color="red" role="alert">{validationError || saveError}</Text>}
          {canDelete && (
            <Button
              type="button"
              color="red"
              variant="soft"
              className="quick-product-edit-delete"
              disabled={update.isPending || product.is_catalog_backed}
              title={product.is_catalog_backed ? "محصولات کاتالوگی قابل حذف نیستند؛ آن‌ها را مخفی کنید." : undefined}
              aria-label={`حذف ${name}`}
              onClick={onDelete}
            >
              <Trash2 aria-hidden="true" /> حذف محصول
            </Button>
          )}
          <div className="quick-product-edit-actions">
            <Button type="submit" disabled={!canSave} loading={update.isPending} className="quick-product-edit-submit"><Check aria-hidden="true" />تأیید تغییرات</Button>
            <Button type="button" disabled={update.isPending} onClick={onClose} className="quick-product-edit-cancel">انصراف</Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
