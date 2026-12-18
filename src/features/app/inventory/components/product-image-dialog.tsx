import { Cross1Icon } from "@radix-ui/react-icons";
import { Dialog, IconButton } from "@radix-ui/themes";

import productPlaceholder from "@/assets/product-placeholder.svg";
import { useImage } from "@/shared/lib/infrastructure/media/useImage";
import type { Product } from "../types";

type Props = {
  product: Product | null;
  onOpenChange: (open: boolean) => void;
};

export function ProductImageDialog({ product, onOpenChange }: Props) {
  const image = useImage(
    (product?.image_url?.startsWith("local://") ? product.image_url : product?.media_detail_url)
      ?? product?.image_url ?? product?.catalog_product?.image_url,
  ) ?? productPlaceholder;
  const name = product?.custom_label ?? product?.catalog_product?.name ?? "محصول";

  return (
    <Dialog.Root open={product !== null} onOpenChange={onOpenChange}>
      <Dialog.Content
        aria-describedby={undefined}
        className="app-image-dialog h-auto! w-[min(92vw,60rem)]! max-w-[60rem]! overflow-hidden rounded-2xl! bg-black/95! p-0!"
      >
        <Dialog.Title className="sr-only">تصویر {name}</Dialog.Title>
        <Dialog.Close>
          <IconButton
            type="button"
            aria-label="بستن تصویر"
            color="gray"
            variant="solid"
            size="3"
            className="absolute left-3 top-3 z-10 shadow-lg"
          >
            <Cross1Icon width="20" height="20" />
          </IconButton>
        </Dialog.Close>
        <div className="flex w-full items-center justify-center p-3 sm:p-5">
          <img
            src={image}
            alt={name}
            className="block h-[70dvh] max-h-[70dvh] w-full select-none object-contain"
            onError={(event) => {
              event.currentTarget.onerror = null;
              event.currentTarget.src = productPlaceholder;
            }}
          />
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
