import { fetchProductSkuSnapshot, pushJsonBatch } from "@/features/app/inventory/api/sync.api";
import type { SyncQueueItem } from "@/shared/lib/infrastructure/storage/types";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { registerInboundSyncHandler, registerSyncHandler, type SyncHandlerResult } from "@/shared/lib/infrastructure/sync/sync-service";
import { productSkuRepository } from "./product-sku.repository";
import type { ProductSku } from "./types";

export const PRODUCT_SKU_ENTITY = "product_sku";

async function push(items: SyncQueueItem[]): Promise<SyncHandlerResult[]> {
  const account = captureSyncAccountContext();
  const response = await pushJsonBatch(items);
  assertSyncAccountCurrent(account);
  const output: SyncHandlerResult[] = [];
  for (const result of response.results) {
    const item = items.find((candidate) => candidate.operationId === result.operation_id);
    if (!item) continue;
    if (result.record && result.status === "applied") {
      const replacementResult = result.record as { retired?: ProductSku; replacement?: ProductSku };
      if (replacementResult.retired && replacementResult.replacement) {
        await productSkuRepository.saveMany([replacementResult.retired, replacementResult.replacement]);
        output.push({ itemId: item.id, status: result.status, error: result.error });
        continue;
      }
      const record = result.record as ProductSku;
      const hasSuccessor = await queueService.hasSuccessor(item);
      assertSyncAccountCurrent(account);
      if (hasSuccessor) await queueService.prepareSuccessorAfterAcknowledgement(item, record.version);
      if (!hasSuccessor) await productSkuRepository.save(record);
    }
    output.push({ itemId: item.id, status: result.status, error: result.error });
  }
  return output;
}

async function pull() {
  const account = captureSyncAccountContext();
  const { items } = await fetchProductSkuSnapshot();
  assertSyncAccountCurrent(account);
  const pending = new Set((await queueService.getAll())
    .filter((item) => item.entity === PRODUCT_SKU_ENTITY)
    .map((item) => item.entityId));
  const serverIds = new Set(items.map((item) => item.id));
  for (const local of await productSkuRepository.getAll()) {
    if (!serverIds.has(local.id) && !pending.has(local.id)) await productSkuRepository.remove(local.id);
  }
  await productSkuRepository.saveMany(items.filter((item) => !pending.has(item.id)));
}

export function registerProductSkuSync() {
  registerSyncHandler(PRODUCT_SKU_ENTITY, push);
  registerInboundSyncHandler(PRODUCT_SKU_ENTITY, pull);
}
