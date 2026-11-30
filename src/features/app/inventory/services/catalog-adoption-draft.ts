import type { Product } from "../types";
import { createLocalEntityId } from "@/shared/lib/infrastructure/storage/local-entity-id";

export function catalogAdoptionDraft(
  catalog: NonNullable<Product["catalog_product"]>,
  categoryId: number | null = null,
): Product {
  const now = new Date().toISOString();
  return {
    id: createLocalEntityId(),
    catalog_product_id: catalog.id,
    is_catalog_backed: true,
    category_id: categoryId,
    label_ids: [],
    quantity: 0,
    price: 0,
    sale_price: null,
    purchase_price: null,
    price_missing: true,
    custom_label: "",
    note: null,
    low_stock_threshold: 0,
    low_stock_alert: false,
    is_hidden: false,
    image_url: null,
    deleted_at: null,
    status: "out_of_stock",
    created_at: now,
    updated_at: now,
    catalog_product: catalog,
  };
}
