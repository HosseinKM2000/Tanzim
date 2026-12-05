import { Dialog, Flex, Text, TextField } from "@radix-ui/themes";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { accessState } from "@/shared/access/access-state";
import { normalizeDateDigits } from "@/shared/lib/date/jalali";
import { Button } from "@/shared/ui/button/button";
import { productQuantityError } from "../domain/inventory-quantity";
import { productPriceError } from "../domain/product-validation";
import { useUpdateProduct } from "../mutations/use-products";
import type { Product, ProductInput } from "../types";

export function productEditScope() {
  const user = accessState.user();
  return user ? `${user.id}:${user.store_id ?? user.id}` : null;
}

function readInteger(input: string) {
  const value = normalizeDateDigits(input.trim());
  return /^\d+$/.test(value) ? Number(value) : NaN;
}

type Props = {
  product: Product;
  name: string;
  scope: string;
  canChangeQuantity: boolean;
  canChangePrice: boolean;
  onClose: () => void;
};

export function QuickProductEditDialog({ product, name, scope, canChangeQuantity, canChangePrice, onClose }: Props) {
  const salePrice = product.sale_price ?? (product.price_missing ? null : product.price);
  const [initial] = useState({ quantity: product.quantity, salePrice });
  const [quantity, setQuantity] = useState(String(initial.quantity));
  const [price, setPrice] = useState(initial.salePrice == null ? "" : String(initial.salePrice));
  const [saveError, setSaveError] = useState("");
  const update = useUpdateProduct();
  const input: ProductInput = {};
  const nextQuantity = readInteger(quantity);
  const nextPrice = readInteger(price);
  if (canChangeQuantity && nextQuantity !== initial.quantity) input.quantity = nextQuantity;
  if (canChangePrice && (price.trim() || initial.salePrice !== null) && nextPrice !== initial.salePrice) input.sale_price = nextPrice;
  const quantityError = canChangeQuantity ? productQuantityError(nextQuantity) : null;
  const priceError = input.sale_price === undefined ? null : productPriceError(input.sale_price, "قیمت فروش");
  const stale = (input.quantity !== undefined && product.quantity !== initial.quantity)
    || (input.sale_price !== undefined && salePrice !== initial.salePrice);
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
      <Dialog.Content dir="rtl" maxWidth="400px">
        <Dialog.Title>ویرایش سریع محصول</Dialog.Title>
        <Dialog.Description size="2" color="gray" className="break-words">{name}</Dialog.Description>
        <form onSubmit={submit}>
          <Flex direction="column" gap="3" mt="4">
            {canChangeQuantity && <label>
              <Text as="div" size="2" mb="1">تعداد موجودی</Text>
              <TextField.Root inputMode="numeric" dir="ltr" value={quantity} aria-invalid={Boolean(quantityError)} disabled={update.isPending} onChange={(event) => setQuantity(event.target.value)} />
            </label>}
            {canChangePrice && <label>
              <Text as="div" size="2" mb="1">قیمت فروش (تومان)</Text>
              <TextField.Root inputMode="numeric" dir="ltr" value={price} aria-invalid={Boolean(priceError)} disabled={update.isPending} onChange={(event) => setPrice(event.target.value)} />
            </label>}
            {(validationError || saveError) && <Text size="2" color="red" role="alert">{validationError || saveError}</Text>}
            <Flex gap="2" justify="end">
              <Button type="button" variant="soft" disabled={update.isPending} onClick={onClose}>انصراف</Button>
              <Button type="submit" disabled={!canSave} loading={update.isPending}>تأیید تغییرات</Button>
            </Flex>
          </Flex>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
