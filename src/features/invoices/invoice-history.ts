import { apiFetch } from "@/shared/api/client";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { invoiceRepository } from "./invoice-repository";
import type { Invoice } from "./types";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";
import { accessState } from "@/shared/access/access-state";
import { mergeServerInvoice } from "./invoice-return-projection";

export const INVOICE_HISTORY_COMPLETE_AT = "invoice-history-complete-at";

type ServerInvoice = Omit<Invoice, "status"> & { status: "posted" | "cancelled" | "accepted" };

async function refreshInvoiceHistoryOnce() {
  if (networkService.isOffline() || !accessState.canUse("sync")) return false;
  const account = captureSyncAccountContext();
  const records = await apiFetch<ServerInvoice[]>("/invoices");
  assertSyncAccountCurrent(account);
  const existing = await invoiceRepository.getAll();
  const localById = new Map(existing.map((invoice) => [invoice.id, invoice]));
  await invoiceRepository.saveManyForScope(records.map((invoice) => mergeServerInvoice(invoice, localById.get(invoice.id))), account.actorUserId, account.storeId);
  assertSyncAccountCurrent(account);
  await syncMetadataStorage.set(INVOICE_HISTORY_COMPLETE_AT, Date.now());
  assertSyncAccountCurrent(account);
  return true;
}

let refreshQueue: Promise<boolean> = Promise.resolve(false);

/**
 * Refreshes the invoice history from the server. Calls are serialized so a
 * slower stale response can never overwrite the result of a newer refresh
 * (for example right after a queued return finishes syncing).
 */
export function refreshInvoiceHistory(): Promise<boolean> {
  const next = refreshQueue.catch(() => false).then(refreshInvoiceHistoryOnce);
  refreshQueue = next;
  return next;
}
