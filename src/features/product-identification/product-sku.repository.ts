import { accessState } from "@/shared/access/access-state";
import { db } from "@/shared/lib/infrastructure/storage/db";
import type { ProductSku } from "./types";

function scope() {
  const user = accessState.user?.();
  return user ? { actor: user.id, store: user.store_id ?? user.id } : null;
}

function key(id: number) {
  const current = scope();
  return current ? `${current.actor}:${current.store}:${id}` : "";
}

function scoped(value: ProductSku): ProductSku {
  const current = scope();
  if (!current) throw new Error("برای دسترسی به SKU باید وارد حساب شوید");
  return { ...value, local_user_id: current.actor, local_store_id: current.store, store_id: current.store, local_key: key(value.id) };
}

export const productSkuRepository = {
  getAll(): Promise<ProductSku[]> {
    const current = scope();
    return current
      ? db.productSkus.where("[local_user_id+local_store_id]").equals([current.actor, current.store]).toArray()
      : Promise.resolve([]);
  },
  get(id: number) { return db.productSkus.get(key(id)); },
  async forProduct(productId: number) {
    return (await this.getAll()).filter((item) => item.product_id === productId);
  },
  async findCanonical(canonical: string) {
    const current = scope();
    if (!current) return [];
    return db.productSkus
      .where("[local_user_id+local_store_id+canonical_value]")
      .equals([current.actor, current.store, canonical])
      .toArray();
  },
  save(value: ProductSku) { return db.productSkus.put(scoped(value)); },
  saveMany(values: ProductSku[]) { return db.productSkus.bulkPut(values.map(scoped)); },
  async remove(id: number) { await db.productSkus.delete(key(id)); },
};
