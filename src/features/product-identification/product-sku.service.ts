import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import { accessState } from "@/shared/access/access-state";
import { createLocalEntityId } from "@/shared/lib/infrastructure/storage/local-entity-id";
import { localMutationStorage } from "@/shared/lib/infrastructure/storage/local-mutation-storage";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { productSkuRepository } from "./product-sku.repository";
import { PRODUCT_SKU_ENTITY } from "./product-sku.sync";
import type { ProductSku, ProductSkuSource } from "./types";

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function normalizeSku(value: string) {
  const raw = value;
  const normalized = value.normalize("NFKC");
  if (CONTROL.test(normalized)) throw new Error("SKU_CONTROL_CHARACTER_INVALID");
  const canonical = normalized.trim().replace(/\s+/gu, " ").toUpperCase();
  if (!canonical) throw new Error("SKU_EMPTY");
  if (canonical.length > 160) throw new Error("SKU_TOO_LONG");
  return { raw, canonical };
}

export const productSkuService = {
  async create(input: {
    productId: number;
    value: string;
    source: Exclude<ProductSkuSource, "generated" | "legacy">;
    externalSystem?: string | null;
    externalReference?: string | null;
  }) {
    accessState.requireWrite();
    accessState.requireCapability("inventory.write");
    accessState.requireStorePermission("products.edit");
    const product = await inventoryRepository.get(input.productId);
    if (!product || product.deleted_at) throw new Error("PRODUCT_NOT_FOUND");
    if (input.source === "external" && !input.externalSystem) throw new Error("EXTERNAL_SYSTEM_REQUIRED");
    const { raw, canonical } = normalizeSku(input.value);
    if ((await productSkuRepository.findCanonical(canonical)).length) throw new Error("SKU_VALUE_RESERVED");
    if ((await productSkuRepository.forProduct(input.productId)).some((item) => item.status === "active")) {
      throw new Error("PRODUCT_ACTIVE_SKU_EXISTS");
    }
    const now = new Date().toISOString();
    const sku: ProductSku = {
      id: createLocalEntityId(),
      product_id: input.productId,
      raw_value: raw,
      canonical_value: canonical,
      source: input.source,
      status: "active",
      is_primary: true,
      external_system: input.externalSystem ?? null,
      external_reference: input.externalReference ?? null,
      replaced_by_sku_id: null,
      version: 1,
      created_at: now,
      updated_at: now,
      retired_at: null,
    };
    await localMutationStorage.productSku(async () => {
      await productSkuRepository.save(sku);
      await queueService.enqueue(PRODUCT_SKU_ENTITY, sku.id, "CREATE", sku);
    });
    return sku;
  },

  async retire(id: number) {
    accessState.requireWrite();
    accessState.requireCapability("inventory.write");
    accessState.requireStorePermission("products.edit");
    const current = await productSkuRepository.get(id);
    if (!current) throw new Error("SKU_NOT_FOUND");
    if (current.status !== "active") throw new Error("SKU_NOT_ACTIVE");
    const now = new Date().toISOString();
    const retired: ProductSku = {
      ...current,
      status: "retired",
      is_primary: false,
      retired_at: now,
      updated_at: now,
    };
    await localMutationStorage.productSku(async () => {
      await productSkuRepository.save(retired);
      await queueService.enqueue(PRODUCT_SKU_ENTITY, id, "DELETE", retired);
    });
    return retired;
  },
};
