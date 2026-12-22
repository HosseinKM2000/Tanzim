import { apiFetch } from "@/shared/api/client";
import { accessState } from "@/shared/access/access-state";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";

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
  next_sku_preview: string | null;
  version: number;
};

export type IdentificationSettingsUpdate = Omit<IdentificationSettings, "store_id" | "sku_normalization_version" | "next_sku_preview" | "version"> & {
  expected_version: number;
};

const CACHE_KEY = "product-identification-settings-v1";

function legacySettings(): IdentificationSettings {
  const user = accessState.user?.();
  return {
    store_id: user?.store_id ?? user?.id ?? 0,
    sku_mode: "legacy",
    barcode_mode: "legacy",
    sku_prefix: null,
    sku_suffix: null,
    sku_separator: "-",
    sequence_width: 6,
    sku_template: null,
    allow_manual_override: false,
    default_internal_symbology: "datamatrix",
    sku_normalization_version: 1,
    next_sku_preview: null,
    version: 0,
  };
}

async function cacheSettings(value: IdentificationSettings) {
  try {
    await syncMetadataStorage.set(CACHE_KEY, JSON.stringify(value));
  } catch {
    // A successful server read/write must not fail just because optional offline policy caching is unavailable.
  }
  return value;
}

export async function getCachedIdentificationSettings(): Promise<IdentificationSettings | null> {
  const raw = await syncMetadataStorage.getString(CACHE_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<IdentificationSettings>;
    if (
      typeof value.store_id !== "number"
      || typeof value.version !== "number"
      || !["legacy", "manual", "automatic", "imported", "external", "hybrid"].includes(value.sku_mode ?? "")
    ) return null;
    return value as IdentificationSettings;
  } catch {
    return null;
  }
}

export async function getIdentificationSettings() {
  return cacheSettings(await apiFetch<IdentificationSettings>("/store/product-identification"));
}

export async function getIdentificationSettingsForProductForm() {
  const cached = await getCachedIdentificationSettings();
  if (networkService.isOffline()) return cached ?? legacySettings();
  try {
    return await getIdentificationSettings();
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}

export async function updateIdentificationSettings(input: IdentificationSettingsUpdate) {
  return cacheSettings(await apiFetch<IdentificationSettings>("/store/product-identification", { method: "PATCH", json: input }));
}
