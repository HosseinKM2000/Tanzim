import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import { accessState } from "@/shared/access/access-state";
import { createLocalEntityId } from "@/shared/lib/infrastructure/storage/local-entity-id";
import { localMutationStorage } from "@/shared/lib/infrastructure/storage/local-mutation-storage";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { isTeamMode, teamCommandService } from "@/shared/lib/infrastructure/sync/team-command.service";
import { productSkuRepository } from "./product-sku.repository";
import { PRODUCT_SKU_ENTITY } from "./product-sku.sync";
import type { ProductSku, ProductSkuSource } from "./types";

const CONTROL = /[\p{Cc}\p{Cs}]/u;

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

  async replace(id: number, value: string) {
    accessState.requireWrite();
    accessState.requireCapability("inventory.write");
    accessState.requireStorePermission("products.edit");
    const current = await productSkuRepository.get(id);
    if (!current) throw new Error("SKU_NOT_FOUND");
    if (current.status !== "active") throw new Error("SKU_NOT_ACTIVE");
    const { raw, canonical } = normalizeSku(value);
    if ((await productSkuRepository.findCanonical(canonical)).length) throw new Error("SKU_VALUE_RESERVED");
    const now = new Date().toISOString();
    const replacement: ProductSku = {
      id: createLocalEntityId(),
      product_id: current.product_id,
      raw_value: raw,
      canonical_value: canonical,
      source: "manual",
      status: "active",
      is_primary: true,
      external_system: null,
      external_reference: null,
      replaced_by_sku_id: null,
      version: 1,
      created_at: now,
      updated_at: now,
      retired_at: null,
    };
    const retired: ProductSku = {
      ...current,
      status: "retired",
      is_primary: false,
      replaced_by_sku_id: replacement.id,
      version: current.version + 1,
      retired_at: now,
      updated_at: now,
    };
    const payload = { version: current.version, replacement };
    if (isTeamMode()) {
      await teamCommandService.submit(PRODUCT_SKU_ENTITY, id, "UPDATE", payload);
      const confirmed = await productSkuRepository.get(replacement.id);
      if (!confirmed) throw new Error("TEAM_RESULT_MISSING");
      return confirmed;
    }
    await localMutationStorage.productSku(async () => {
      if ((await productSkuRepository.findCanonical(canonical)).length) throw new Error("SKU_VALUE_RESERVED");
      await productSkuRepository.saveMany([retired, replacement]);
      await queueService.enqueue(PRODUCT_SKU_ENTITY, id, "UPDATE", payload);
    });
    return replacement;
  },
};
