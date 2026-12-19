import { Cross1Icon } from "@radix-ui/react-icons";
import { Dialog, IconButton } from "@radix-ui/themes";
import { ImageIcon } from "lucide-react";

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
        className="app-image-dialog h-auto! w-[min(92vw,60rem)]! max-w-[60rem]! overflow-hidden rounded-2xl! p-0!"
      >
        <div className="app-image-dialog-shell">
          <header className="app-image-dialog-header">
            <div className="app-image-dialog-title">
              <span className="app-image-dialog-title-icon" aria-hidden="true"><ImageIcon /></span>
              <div className="app-image-dialog-title-copy">
                <Dialog.Title>تصویر {name}</Dialog.Title>
                <span className="app-image-dialog-subtitle">پیش‌نمایش تصویر محصول</span>
              </div>
            </div>
            <Dialog.Close>
              <IconButton
                type="button"
                aria-label="بستن تصویر"
                color="gray"
                variant="soft"
                size="3"
                className="app-image-dialog-close"
              >
                <Cross1Icon width="20" height="20" />
              </IconButton>
            </Dialog.Close>
          </header>
          <div className="app-image-dialog-body">
            <div className="app-image-dialog-frame">
              <img
                src={image}
                alt={name}
                className="app-image-dialog-image"
                onError={(event) => {
                  event.currentTarget.onerror = null;
                  event.currentTarget.src = productPlaceholder;
                }}
              />
            </div>
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
