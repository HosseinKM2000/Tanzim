import { apiFetch } from "@/shared/api/client";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { invoiceRepository } from "./invoice-repository";
import type { Invoice } from "./types";
import { syncMetadataStorage } from "@/shared/lib/infrastructure/storage/sync-metadata-storage";
import { accessState } from "@/shared/access/access-state";

export const INVOICE_HISTORY_COMPLETE_AT = "invoice-history-complete-at";

type ServerInvoice = Omit<Invoice, "status"> & { status: "posted" | "cancelled" };

export async function refreshInvoiceHistory() {
  if (networkService.isOffline() || !accessState.canUse("sync")) return false;
  const account = captureSyncAccountContext();
  const records = await apiFetch<ServerInvoice[]>("/invoices");
  assertSyncAccountCurrent(account);
  const existing = await invoiceRepository.getAll();
  const localById = new Map(existing.map((invoice) => [invoice.id, invoice]));
  await invoiceRepository.saveManyForScope(records.map((invoice) => {
    const local = localById.get(invoice.id);
    return {
      ...invoice,
      status: invoice.status === "posted" ? "accepted" : "cancelled",
      // Older servers do not return the printed date/serial yet. Keep the
      // device's stable values instead of dropping them on refresh.
      invoice_date: invoice.invoice_date ?? local?.invoice_date ?? null,
      invoice_number: invoice.invoice_number ?? local?.invoice_number ?? null,
      document_code: invoice.document_code ?? local?.document_code ?? null,
    };
  }), account.actorUserId, account.storeId);
  assertSyncAccountCurrent(account);
  await syncMetadataStorage.set(INVOICE_HISTORY_COMPLETE_AT, Date.now());
  assertSyncAccountCurrent(account);
  return true;
}
