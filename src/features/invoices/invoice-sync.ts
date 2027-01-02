import { pushJsonBatch } from "@/features/app/inventory/api/sync.api";
import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import type { Product } from "@/features/app/inventory/types";
import type { SyncQueueItem } from "@/shared/lib/infrastructure/storage/types";
import { registerSyncHandler, type SyncHandlerResult } from "@/shared/lib/infrastructure/sync/sync-service";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { invoiceRepository } from "./invoice-repository";
import { INVOICE_ENTITY } from "./invoice-service";
import {
  invoiceReturns,
  mergeServerInvoice,
  pendingStockDocuments,
  returnLineStockDelta,
  rollbackReturnProjection,
  unconfirmedStockDocuments,
} from "./invoice-return-projection";
import type { Invoice, InvoiceReturn, InvoiceReturnLine } from "./types";

function productStatus(product: Product, quantity: number) { return quantity <= 0 ? "out_of_stock" as const : product.low_stock_threshold > 0 && quantity <= product.low_stock_threshold ? "low_stock" as const : "in_stock" as const; }

type InvoiceSyncRecord = {
  invoice?: Omit<Invoice, "status"> & { status: Invoice["status"] | "posted" };
  products?: Array<Partial<Product> & Pick<Product, "id" | "quantity">>;
  return?: InvoiceReturn | null;
} | null;

type StockLine = Pick<InvoiceReturnLine, "product_id" | "before_quantity" | "after_quantity"> & { delta?: number | null };
type ServerProduct = Partial<Product> & Pick<Product, "id" | "quantity">;

/**
 * Undoes exactly this document's signed stock delta, independent of the order
 * in which multiple pending returns on the same product are rejected.
 */
async function revertStock(lines: StockLine[]) {
  for (const line of lines) {
    const current = await inventoryRepository.get(line.product_id);
    if (!current) continue;
    const quantity = Math.max(0, current.quantity - returnLineStockDelta(line));
    await inventoryRepository.save({
      ...current,
      quantity,
      status: productStatus(current, quantity),
      updated_at: new Date().toISOString(),
    });
  }
}

async function applyServerProducts(products: ServerProduct[], overlay: ReadonlyMap<number, number> = new Map()) {
  for (const value of products) {
    const current = await inventoryRepository.get(value.id);
    if (!current) continue;
    // Re-apply local optimistic deltas that the server snapshot cannot contain
    // yet (pending returns, or returns omitted by a stale replay response).
    const quantity = Math.max(0, Math.trunc(value.quantity) + (overlay.get(value.id) ?? 0));
    await inventoryRepository.save({
      ...current,
      ...value,
      quantity,
      status: productStatus(current, quantity),
    });
  }
}

async function stockOverlayForProducts(
  products: ServerProduct[],
  currentInvoice: Invoice,
  serverOperationIds: ReadonlySet<string>,
) {
  const productIds = new Set(products.map((product) => product.id));
  const overlay = new Map<number, number>();
  const addDocuments = (documents: InvoiceReturn[]) => {
    for (const document of documents) {
      for (const line of document.lines) {
        if (!productIds.has(line.product_id)) continue;
        const delta = returnLineStockDelta(line);
        if (!delta) continue;
        overlay.set(line.product_id, (overlay.get(line.product_id) ?? 0) + delta);
      }
    }
  };
  addDocuments(unconfirmedStockDocuments(currentInvoice, serverOperationIds));
  for (const other of await invoiceRepository.getAll()) {
    if (other.id === currentInvoice.id) continue;
    addDocuments(pendingStockDocuments(other));
  }
  return overlay;
}

export async function handleInvoicePush(items: SyncQueueItem[]): Promise<SyncHandlerResult[]> {
  const account = captureSyncAccountContext();
  const response = await pushJsonBatch(items);
  assertSyncAccountCurrent(account);
  const output: SyncHandlerResult[] = [];
  for (const result of response.results) {
    const item = items.find((value) => value.operationId === result.operation_id);
    if (!item) continue;
    const local = await invoiceRepository.get(item.entityId);
    const record = result.record as InvoiceSyncRecord;
    const error = result.error ?? undefined;

    if (result.status === "applied") {
      if (!record?.invoice) {
        output.push({ itemId: item.id, status: "fatal_error", error: "INVOICE_SYNC_RESULT_MISSING" });
        continue;
      }
      const payload = item.payload && typeof item.payload === "object" ? item.payload as { action?: unknown } : {};
      const isReturnUpdate = item.action === "UPDATE" && (payload.action === "return" || payload.action === "cancel");
      const serverReturns = invoiceReturns(record.invoice);
      const authoritativeReturns = [...serverReturns];
      if (record.return && !authoritativeReturns.some((value) => value.operation_id === record.return!.operation_id)) {
        authoritativeReturns.push(record.return);
      }
      // A cancel can be applied by the server as an idempotent no-op on an
      // already fully reversed invoice without creating a return document.
      // Drop the unconfirmed local projection instead of leaving it pending.
      const discardLocalOperationIds = isReturnUpdate
        && !record.return
        && !serverReturns.some((value) => value.operation_id === item.operationId)
        ? [item.operationId]
        : [];
      const serverInvoice = { ...record.invoice, returns: authoritativeReturns };
      const merged = local
        ? mergeServerInvoice(serverInvoice, local, { discardLocalOperationIds })
        : mergeServerInvoice(serverInvoice);
      await invoiceRepository.save(merged);
      const serverOperationIds = new Set(authoritativeReturns.map((value) => value.operation_id));
      const overlay = item.executionMode === "team"
        ? new Map<number, number>()
        : await stockOverlayForProducts(record.products ?? [], merged, serverOperationIds);
      await applyServerProducts(record.products ?? [], overlay);
      output.push({ itemId: item.id, status: "applied" });
      continue;
    }

    if (local) {
      const team = item.executionMode === "team";
      let next: Invoice = local;
      if (item.action === "CREATE") {
        if (local.status !== "proforma" && local.status !== "archived") {
          const pendingReturns = [...invoiceReturns(local)].filter((value) => value.status === "pending").reverse();
          for (const document of pendingReturns) {
            if (!team) await revertStock(document.lines);
            next = rollbackReturnProjection(next, document.operation_id, error ?? "INVOICE_NOT_POSTED");
          }
          if (!team) {
            await revertStock(next.lines.map((line) => ({
              product_id: line.product_id ?? -1,
              before_quantity: line.before_quantity,
              after_quantity: line.after_quantity,
            })));
          }
          next = {
            ...next,
            status: result.status === "conflict" ? "conflict" : "rejected",
            inventory_effect: "not_applied",
          };
        }
      } else if (item.action === "UPDATE") {
        const payload = item.payload && typeof item.payload === "object" ? item.payload as { action?: unknown } : {};
        const document = invoiceReturns(local).find((value) => value.operation_id === item.operationId && value.status === "pending");
        if (payload.action === "return" || payload.action === "cancel" || document) {
          if (document) {
            if (!team) await revertStock(document.lines);
            next = rollbackReturnProjection(local, item.operationId, error ?? "INVOICE_RETURN_FAILED");
          }
        }
      }
      if (next !== local) await invoiceRepository.save(next);
    }
    output.push({ itemId: item.id, status: result.status, error });
  }
  return output;
}

export function registerInvoiceSync() { registerSyncHandler(INVOICE_ENTITY, handleInvoicePush); }
