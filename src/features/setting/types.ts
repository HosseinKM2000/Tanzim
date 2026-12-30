export type Industry = {
  id: number;
  name: string;
  is_active: boolean;
  description: string;
  tools: Record<string, boolean>;
  sector_code?: string | null;
  taxonomy_version?: string | null;
};

export type IndustryInput = {
  name: string;
  description: string;
  is_active: boolean;
  tools: Record<string, boolean>;
};

export type Category = {
  id: number;
  local_user_id?: number;
  local_store_id?: number;
  local_key?: string;
  name: string;
  description: string;
  code?: string | null;
  sector_code?: string | null;
  origin?: "system" | "custom" | "legacy";
  approval_status?: "approved" | "proposed" | "legacy";
  is_active?: boolean;
  reference_key?: string | null;
  taxonomy_version?: string | null;
  version?: number;
  created_at: string;
  updated_at: string;
};

export type CategoryInput = {
  id?: number;
  name: string;
  description?: string | null;
};

export type Label = {
  id: number;
  local_user_id?: number;
  local_store_id?: number;
  local_key?: string;
  name: string;
  normalized_name: string;
  version?: number;
  created_at: string;
  updated_at: string;
};

export type LabelInput = { name: string };

export type CatalogProduct = {
  id: number;

  industry_id: number;

  is_active: boolean;

  name: string;

  description: string | null;

  brand: string | null;

  image_url: string | null;

  reference_preview_url?: string | null;

  reference_detail_url?: string | null;

  reference_preview?: CatalogReferenceAssetSummary | null;

  reference_detail?: CatalogReferenceAssetSummary | null;

  reference_family_slug?: string | null;

  is_packaged: boolean;

  pack_size: number | null;

  created_at: string;

  // Keep industry_id as the stable source of truth. Legacy API responses may
  // not contain the expanded relation, so consumers must handle its absence.
  industry?: Pick<Industry, "id" | "name"> | null;
};

export type CatalogReferenceAssetSummary = {
  asset_id: string;
  content_hash: string;
  storage_key: string;
  width: number;
  height: number;
  byte_size: number;
};

export type CatalogProductInput = {
  industry_id: number;
  family_id?: number | null;

  name: string;

  description: string | null;

  brand: string | null;

  image_url: string | null;

  is_packaged: boolean;

  pack_size: number | null;
};

export type CatalogProductUpdate = Partial<CatalogProductInput>;

export type CatalogProductListParams = {
  search?: string;
  industry_id?: number;
};

export type CatalogProductPage = {
  items: CatalogProduct[];
  next_cursor: string | null;
  has_more: boolean;
};

export type CatalogFamily = {
  id: number;
  industry_id: number;
  slug: string;
  name: string;
  is_active: boolean;
  sort_order: number;
  product_count: number;
  created_at: string;
  updated_at: string;
};

export type CatalogAdoptionStatus = {
  enabled: boolean;
  cursor_read_v2_enabled: boolean;
  reference_media_v1_enabled: boolean;
  offline_families_v1_enabled: boolean;
};

export type SubscriptionPlan = {
  id: string;
  name: string;
  description: string | null;
  price_minor: number | null;
  price_toman: number | null;
  first_month_price_minor?: number | null;
  first_month_price_toman?: number | null;
  discount_percent?: number | null;
  annual_price_toman?: number | null;
  annual_first_purchase_price_toman?: number | null;
  annual_discount_percent?: number | null;
  annual_savings_toman?: number | null;
  annual_monthly_equivalent_toman?: number | null;
  annual_term_days?: number | null;
  campaign_id?: string | null;
  campaign_title?: string | null;
  campaign_discount_percent?: number | null;
  campaign_price_toman?: number | null;
  campaign_ends_at?: string | null;
  currency: string;
  duration: number | null;
  duration_unit: "day" | "month" | "year" | null;
  is_offer_available: boolean;
  is_active: boolean;
  features: Record<string, boolean>;
  limits: Record<string, number | null>;
  policy_revision: number;
  commercial_status: "legacy_unapproved" | "legacy_only";
  configuration_errors: string[];
  created_at: string;
  updated_at: string;
};

export type SubscriptionPlanInput = Omit<SubscriptionPlan, "created_at" | "updated_at" | "policy_revision" | "commercial_status" | "configuration_errors" | "price_minor" | "currency"> & {
  reason: string;
  expected_revision?: number;
};

export type EntitlementRegistry = {
  capabilities: Array<{ key: string; label_fa: string; status: "implemented" | "planned"; dependencies: string[]; permissions: string[]; enforcement: string[] }>;
  capacities: Array<{ key: string; label_fa: string; unit: string; minimum: number; maximum: number; supports_unlimited: boolean; capability: string | null; enforcement: string[] }>;
  semantics: Record<string, unknown>;
};

export type StorePlanGrant = {
  id: number; request_id: string; store_id: number; plan_id: "personal" | "pro" | "vip";
  source: string; reason: string; starts_at: string; ends_at: string;
  granted_by_user_id: number; revoked_at: string | null; revoked_by_user_id: number | null;
  revocation_reason: string | null; created_at: string;
};
