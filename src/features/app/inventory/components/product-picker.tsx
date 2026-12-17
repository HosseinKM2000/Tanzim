import { Box, Popover, Text } from "@radix-ui/themes";
import { MagnifyingGlassIcon } from "@radix-ui/react-icons";
import { useMemo, useState } from "react";

import productPlaceholder from "@/assets/product-placeholder.svg";
import { useResolvedImage } from "@/shared/lib/infrastructure/media/useImage";
import type { Product } from "../types";

function productName(product: Product) {
  return product.custom_label?.trim() || product.catalog_product?.name?.trim() || `محصول ${product.id}`;
}

function productImage(product?: Product) {
  if (!product) return null;
  return product.image_url?.startsWith("local://")
    ? product.image_url
    : product.media_preview_url ?? product.image_url ?? product.catalog_product?.image_url ?? null;
}

function ProductPickerThumb({ product }: { product?: Product }) {
  const imagePath = productImage(product);
  const resolved = useResolvedImage(imagePath);
  return (
    <img
      className="product-picker-thumb"
      src={resolved.src ?? productPlaceholder}
      alt={imagePath && product ? productName(product) : ""}
    />
  );
}

export function ProductPicker({
  products,
  value,
  label,
  onChange,
  disabled = false,
  placeholder = "انتخاب محصول",
}: {
  products: readonly Product[];
  value: string;
  label: string;
  onChange(value: string): void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const selected = products.find((item) => String(item.id) === value);
  const visible = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase("fa-IR");
    if (!normalized) return products;
    return products.filter((item) => {
      const searchable = `${productName(item)} ${item.id} ${item.catalog_product_id ?? ""}`.toLocaleLowerCase("fa-IR");
      return searchable.includes(normalized);
    });
  }, [products, query]);

  return (
    <Popover.Root onOpenChange={(open) => { if (!open) setQuery(""); }}>
      <Popover.Trigger>
        <button type="button" className="product-picker-trigger" aria-label={label} disabled={disabled}>
          <ProductPickerThumb product={selected} />
          <span>{selected ? productName(selected) : placeholder}</span>
        </button>
      </Popover.Trigger>
      <Popover.Content
        dir="rtl"
        className="product-picker-content"
        width="min(390px, calc(100vw - 2rem))"
        aria-label={`${label} — جست‌وجو`}
      >
        <label className="product-picker-search">
          <MagnifyingGlassIcon aria-hidden="true" />
          <span className="sr-only">جست‌وجوی محصول</span>
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="جست‌وجوی نام یا کد محصول…"
          />
        </label>
        <div className="product-picker-options" role="listbox" aria-label={label}>
          {visible.map((item) => (
            <Popover.Close key={item.id}>
              <button
                type="button"
                role="option"
                aria-selected={String(item.id) === value}
                onClick={() => onChange(String(item.id))}
              >
                <ProductPickerThumb product={item} />
                <span>
                  <strong>{productName(item)}</strong>
                  <small>کد: {(item.catalog_product_id || item.id).toLocaleString("fa-IR")}</small>
                </span>
              </button>
            </Popover.Close>
          ))}
          {visible.length === 0 ? (
            <Box p="3" className="product-picker-empty">
              <Text size="2" color="gray">محصولی با این نام یا کد پیدا نشد.</Text>
            </Box>
          ) : null}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}
