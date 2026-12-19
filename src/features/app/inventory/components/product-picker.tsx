import { Box, Button, Dialog, Text } from "@radix-ui/themes";
import { CheckIcon, Cross2Icon, MagnifyingGlassIcon, PlusIcon } from "@radix-ui/react-icons";
import { useMemo, useState } from "react";

import productPlaceholder from "@/assets/product-placeholder.svg";
import { useResolvedImage } from "@/shared/lib/infrastructure/media/useImage";
import type { Product } from "../types";

function productName(product: Product) {
  return product.custom_label?.trim() || product.catalog_product?.name?.trim() || `محصول ${product.id}`;
}

function productImage(product?: Product) {
  if (!product) return null;
  return product.image_url?.startsWith("local://") ? product.image_url : product.media_preview_url ?? product.image_url ?? product.catalog_product?.image_url ?? null;
}

function ProductPickerThumb({ product }: { product?: Product }) {
  const imagePath = productImage(product);
  const resolved = useResolvedImage(imagePath);
  return <img className="product-picker-thumb" src={resolved.src ?? productPlaceholder} alt={imagePath && product ? productName(product) : ""} />;
}

type PickerDialogProps = {
  products: readonly Product[]; selectedIds: readonly string[]; label: string; multiple: boolean; open: boolean;
  onOpenChange(open: boolean): void; onConfirm(ids: string[]): void;
};

function ProductPickerDialog({ products, selectedIds, label, multiple, open, onOpenChange, onConfirm }: PickerDialogProps) {
  const [query, setQuery] = useState("");
  const [draftIds, setDraftIds] = useState<string[]>([]);
  const visible = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase("fa-IR");
    if (!normalized) return products;
    return products.filter((item) => `${productName(item)} ${item.id} ${item.catalog_product_id ?? ""}`.toLocaleLowerCase("fa-IR").includes(normalized));
  }, [products, query]);

  const changeOpen = (next: boolean) => {
    if (next) setDraftIds([...selectedIds]);
    else setQuery("");
    onOpenChange(next);
  };
  const toggle = (id: string) => setDraftIds((current) => multiple
    ? current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    : [id]);

  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Content dir="rtl" className="product-picker-dialog" aria-describedby={undefined} onOpenAutoFocus={(event) => event.preventDefault()}>
      <header className="product-picker-dialog-header">
        <div>
          <Dialog.Title>{multiple ? "انتخاب محصولات" : label}</Dialog.Title>
          <Text as="p" size="2" color="gray">{multiple ? "محصولات موردنظر را انتخاب و سپس تأیید کنید." : "یک محصول را انتخاب و تأیید کنید."}</Text>
        </div>
        <Dialog.Close><button type="button" className="product-picker-close" aria-label="بستن و لغو"><Cross2Icon /></button></Dialog.Close>
      </header>
      <label className="product-picker-search">
        <MagnifyingGlassIcon aria-hidden="true" /><span className="sr-only">جست‌وجوی محصول</span>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="جست‌وجوی نام یا کد محصول…" />
      </label>
      <div className="product-picker-options" role="listbox" aria-label={label} aria-multiselectable={multiple || undefined}>
        {visible.map((item) => {
          const id = String(item.id); const selected = draftIds.includes(id);
          return <button key={id} type="button" role="option" aria-selected={selected} onClick={() => toggle(id)}>
            <ProductPickerThumb product={item} />
            <span><strong>{productName(item)}</strong><small>کد: {(item.catalog_product_id || item.id).toLocaleString("fa-IR")}</small></span>
            <span className="product-picker-check" aria-hidden="true">{selected ? <CheckIcon /> : null}</span>
          </button>;
        })}
        {visible.length === 0 ? <Box p="3" className="product-picker-empty"><Text size="2" color="gray">محصولی با این نام یا کد پیدا نشد.</Text></Box> : null}
      </div>
      <footer className="product-picker-dialog-actions">
        <Dialog.Close><Button type="button" variant="soft" color="gray">لغو</Button></Dialog.Close>
        <Button type="button" disabled={draftIds.length === 0} onClick={() => { onConfirm(draftIds); changeOpen(false); }}>
          <CheckIcon /> {multiple ? `تأیید ${draftIds.length.toLocaleString("fa-IR")} محصول` : "تأیید محصول"}
        </Button>
      </footer>
    </Dialog.Content>
  </Dialog.Root>;
}

export function ProductPicker({ products, value, label, onChange, disabled = false, placeholder = "انتخاب محصول", id, invalid = false, describedBy }: {
  products: readonly Product[]; value: string; label: string; onChange(value: string): void; disabled?: boolean; placeholder?: string;
  id?: string; invalid?: boolean; describedBy?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = products.find((item) => String(item.id) === value);
  return <>
    <button
      id={id}
      type="button"
      className="product-picker-trigger"
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => setOpen(true)}
    >
      <ProductPickerThumb product={selected} /><span>{selected ? productName(selected) : placeholder}</span>
    </button>
    <ProductPickerDialog products={products} selectedIds={value ? [value] : []} label={label} multiple={false} open={open} onOpenChange={setOpen} onConfirm={(ids) => onChange(ids[0])} />
  </>;
}

export function BulkProductPicker({ products, excludedIds = [], onConfirm, disabled = false, triggerLabel = "انتخاب محصولات", id }: {
  products: readonly Product[]; excludedIds?: readonly string[]; onConfirm(values: string[]): void; disabled?: boolean; triggerLabel?: string; id?: string;
}) {
  const [open, setOpen] = useState(false);
  const available = useMemo(() => products.filter((item) => !excludedIds.includes(String(item.id))), [excludedIds, products]);
  return <>
    <Button id={id} type="button" variant="soft" disabled={disabled || available.length === 0} onClick={() => setOpen(true)}><PlusIcon /> {triggerLabel}</Button>
    <ProductPickerDialog products={available} selectedIds={[]} label="انتخاب گروهی محصولات" multiple open={open} onOpenChange={setOpen} onConfirm={onConfirm} />
  </>;
}
