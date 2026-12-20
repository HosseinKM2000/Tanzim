import { Cross2Icon, ImageIcon, Pencil1Icon } from "@radix-ui/react-icons";

import { Box, Button, Card, Flex, IconButton, Spinner, Text } from "@radix-ui/themes";

import { type DragEvent, type KeyboardEvent, useRef, useState } from "react";
import productPlaceholder from "@/assets/product-placeholder.svg";

const PRODUCT_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/avif";
const PRODUCT_IMAGE_TYPES = new Set(PRODUCT_IMAGE_ACCEPT.split(","));

type ProductImageUploadProps = {
  value?: string;
  hasImage?: boolean;
  loading?: boolean;
  disabled?: boolean;
  onChange?: (file: File | null) => void;
};

export function ProductImageUpload({
  value,
  hasImage = Boolean(value),
  loading = false,
  disabled = false,
  onChange,
}: ProductImageUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const openPicker = () => {
    if (disabled) return;

    inputRef.current?.click();
  };

  const handleFile = (file: File | null) => {
    if (inputRef.current) {
      inputRef.current.value = "";
    }

    if (!file) return;

    onChange?.(file);
  };

  const handleRemove = () => {
    if (disabled) return;

    if (inputRef.current) {
      inputRef.current.value = "";
    }

    onChange?.(null);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (disabled) return;

    const file = event.dataTransfer.files?.[0] ?? null;
    if (file && PRODUCT_IMAGE_TYPES.has(file.type)) {
      handleFile(file);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    openPicker();
  };

  const dropTargetProps = {
    role: "button",
    tabIndex: disabled ? -1 : 0,
    "aria-disabled": disabled,
    "aria-label": hasImage ? "تغییر تصویر محصول" : "انتخاب تصویر محصول",
    "data-dragging": isDragging || undefined,
    onKeyDown: handleKeyDown,
    onDragEnter: (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (!disabled) setIsDragging(true);
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      if (!disabled) event.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setIsDragging(false);
      }
    },
    onDrop: handleDrop,
  };

  return (
    <Box dir="rtl">
      <input
        ref={inputRef}
        hidden
        type="file"
        accept={PRODUCT_IMAGE_ACCEPT}
        disabled={disabled}
        onChange={(event) => {
          event.preventDefault();
          event.stopPropagation();
          handleFile(event.target.files?.[0] ?? null);
        }}
      />

      {!hasImage ? (
        <Card
          {...dropTargetProps}
          className={`
              rounded-3xl
              border-2
              border-dashed
              border-foreground/15
              data-[dragging=true]:border-accent-9
              data-[dragging=true]:bg-accent-3
              ${!disabled && "cursor-pointer hover:bg-foreground/5"}
            `}
          onClick={openPicker}
        >
          <Flex
            direction="column"
            align="center"
            justify="center"
            gap="3"
            py="8"
          >
            <ImageIcon width={40} height={40} />

            <Text>تصویر محصول</Text>

            {!disabled && <Text size="2" color="gray">تصویر را اینجا رها کنید یا از دستگاه انتخاب کنید</Text>}

            {!disabled && (
              <Button type="button" variant="soft">
                انتخاب تصویر
              </Button>
            )}
          </Flex>
        </Card>
      ) : (
        <Card
          {...dropTargetProps}
          onClick={openPicker}
          className="overflow-hidden rounded-3xl data-[dragging=true]:ring-2 data-[dragging=true]:ring-accent-9"
        >
          <Box className="relative">
            {value ? (
              <img
                src={value}
                alt="تصویر محصول"
                onError={(event) => {
                  if (!event.currentTarget.src.endsWith(productPlaceholder)) {
                    event.currentTarget.src = productPlaceholder;
                  }
                }}
                className="h-64 w-full object-cover"
              />
            ) : (
              <Flex direction="column" align="center" justify="center" gap="3" className="h-64" role="status">
                <Spinner size="3" />
                <Text size="2" color="gray">در حال آماده‌سازی تصویر…</Text>
              </Flex>
            )}

            {loading && value ? (
              <Flex align="center" justify="center" className="absolute inset-0 bg-background/65" role="status">
                <Spinner size="3" />
              </Flex>
            ) : null}

            {!disabled && (
              <Flex
                gap="2"
                className="
                      absolute
                      left-3
                      top-3
                    "
              >
                <IconButton type="button" aria-label="تغییر تصویر" onClick={(event) => { event.stopPropagation(); openPicker(); }}>
                  <Pencil1Icon />
                </IconButton>

                <IconButton type="button" color="red" aria-label="حذف تصویر" onClick={(event) => { event.stopPropagation(); handleRemove(); }}>
                  <Cross2Icon />
                </IconButton>
              </Flex>
            )}
          </Box>
        </Card>
      )}
    </Box>
  );
}
