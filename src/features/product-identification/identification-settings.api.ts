import { apiFetch } from "@/shared/api/client";

export type SkuMode = "legacy" | "manual" | "automatic" | "imported" | "external" | "hybrid";
export type BarcodeMode = "legacy" | "existing" | "internal" | "hybrid" | "external";

export type IdentificationSettings = {
  store_id: number;
  sku_mode: SkuMode;
  barcode_mode: BarcodeMode;
  sku_prefix: string | null;
  sku_suffix: string | null;
  sku_separator: string;
  sequence_width: number;
  sku_template: string | null;
  allow_manual_override: boolean;
  default_internal_symbology: "datamatrix" | "code128";
  sku_normalization_version: number;
  version: number;
};

export type IdentificationSettingsUpdate = Omit<IdentificationSettings, "store_id" | "sku_normalization_version" | "version"> & {
  expected_version: number;
};

export function getIdentificationSettings() {
  return apiFetch<IdentificationSettings>("/store/product-identification");
}

export function updateIdentificationSettings(input: IdentificationSettingsUpdate) {
  return apiFetch<IdentificationSettings>("/store/product-identification", { method: "PATCH", json: input });
}
