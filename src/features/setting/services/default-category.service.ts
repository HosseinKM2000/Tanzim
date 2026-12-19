import type { Category } from "../types";
import { categoryStorage } from "@/shared/lib/infrastructure/storage/category-storage";
import { createLocalEntityId } from "@/shared/lib/infrastructure/storage/local-entity-id";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";

export const SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY = "category:system:other";
export const SYSTEM_DEFAULT_CATEGORY_NAME = "سایر دسته‌بندی‌ها";
export const SYSTEM_DEFAULT_CATEGORY_CODE = "99";
export const SYSTEM_DEFAULT_CATEGORY_DESCRIPTION =
  "دسته‌بندی پیش‌فرض برای محصولاتی که هنوز دسته‌بندی مشخصی برای آن‌ها انتخاب نشده است";

export function normalizeCategoryName(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\u200c\u200b\u00a0]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .toLocaleLowerCase("fa-IR");
}

const NORMALIZED_DEFAULT_NAME = normalizeCategoryName(SYSTEM_DEFAULT_CATEGORY_NAME);

export function isSystemDefaultCategory(
  category: Pick<Category, "reference_key" | "origin" | "name">,
): boolean {
  if (category.reference_key === SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY) return true;
  return normalizeCategoryName(category.name) === NORMALIZED_DEFAULT_NAME;
}

export function findSystemDefaultCategory(categories: readonly Category[]): Category | undefined {
  const byReference = categories.find(
    (category) =>
      category.is_active !== false &&
      category.reference_key === SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY,
  );
  if (byReference) return byReference;

  return categories.find(
    (category) =>
      category.is_active !== false &&
      normalizeCategoryName(category.name) === NORMALIZED_DEFAULT_NAME,
  );
}

export async function ensureSystemDefaultCategory(): Promise<Category> {
  const existing = findSystemDefaultCategory(await categoryStorage.getAll());
  if (existing) return existing;

  const [taxonomyVersion, sectorCode] = await Promise.all([
    syncMetadataStorage.getString("taxonomy-version"),
    syncMetadataStorage.getString("taxonomy-sector-code"),
  ]);

  const now = new Date().toISOString();
  const category: Category = {
    id: createLocalEntityId(),
    name: SYSTEM_DEFAULT_CATEGORY_NAME,
    description: SYSTEM_DEFAULT_CATEGORY_DESCRIPTION,
    code: SYSTEM_DEFAULT_CATEGORY_CODE,
    sector_code: sectorCode ?? null,
    origin: "system",
    approval_status: taxonomyVersion ? "approved" : "legacy",
    is_active: true,
    reference_key: SYSTEM_DEFAULT_CATEGORY_REFERENCE_KEY,
    taxonomy_version: taxonomyVersion ?? null,
    created_at: now,
    updated_at: now,
  };

  await categoryStorage.save(category);
  return category;
}
