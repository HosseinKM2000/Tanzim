export type ProductSkuSource = "manual" | "generated" | "imported" | "external" | "legacy";
export type ProductSkuStatus = "active" | "retired" | "pending_allocation";

export type ProductSku = {
  id: number;
  local_key?: string;
  local_user_id?: number;
  local_store_id?: number;
  store_id?: number;
  product_id: number;
  raw_value: string;
  canonical_value: string;
  source: ProductSkuSource;
  status: ProductSkuStatus;
  is_primary: boolean;
  external_system: string | null;
  external_reference: string | null;
  replaced_by_sku_id: number | null;
  version: number;
  created_at: string;
  updated_at: string;
  retired_at: string | null;
};
