import type {
  Invoice,
  InvoiceInventoryEffect,
  InvoiceLine,
  InvoiceReturn,
  InvoiceReturnKind,
  InvoiceReturnLine,
  InvoiceStatus,
} from "./types";

const NOT_APPLIED_STATUSES: ReadonlySet<InvoiceStatus> = new Set(["draft", "archived", "proforma", "conflict", "rejected"]);

type ReturnableLine = Pick<InvoiceLine, "returned_base_quantity" | "base_quantity">;

/** Clamped base quantity already returned for one invoice line. */
export function lineReturnedBase(line: ReturnableLine) {
  const base = Number.isSafeInteger(line.base_quantity) ? Math.max(0, line.base_quantity) : 0;
  const returned = Number.isFinite(line.returned_base_quantity) ? Math.max(0, Math.trunc(line.returned_base_quantity ?? 0)) : 0;
  return Math.min(base, returned);
}

/** Base quantity still available to return for one invoice line. */
export function lineRemainingBase(line: ReturnableLine) {
  const base = Number.isSafeInteger(line.base_quantity) ? Math.max(0, line.base_quantity) : 0;
  return Math.max(0, base - lineReturnedBase(line));
}

export function invoiceReturns(invoice: Pick<Invoice, "returns">): InvoiceReturn[] {
  return invoice.returns ?? [];
}

export function hasPendingReturn(invoice: Pick<Invoice, "returns">) {
  return invoiceReturns(invoice).some((item) => item.status === "pending");
}

/** Signed stock effect of one return line (+ adds stock, - removes stock). */
export function returnLineStockDelta(
  line: Pick<InvoiceReturnLine, "before_quantity" | "after_quantity"> & { delta?: number | null },
) {
  const delta = Number(line.delta);
  if (Number.isFinite(delta) && delta !== 0) return Math.trunc(delta);
  const before = Number(line.before_quantity);
  const after = Number(line.after_quantity);
  return Number.isFinite(before) && Number.isFinite(after) ? Math.trunc(after - before) : 0;
}

function affectsStock(document: InvoiceReturn) {
  return document.kind !== "void";
}

/**
 * Local return documents on a merged invoice whose optimistic stock effect is
 * still missing from the server's product snapshot: unconfirmed pending returns
 * plus previously acknowledged returns omitted by a stale replay response.
 */
export function unconfirmedStockDocuments(
  invoice: Pick<Invoice, "returns">,
  serverOperationIds: ReadonlySet<string>,
): InvoiceReturn[] {
  return invoiceReturns(invoice).filter((document) => affectsStock(document)
    && document.stock_applied === true
    && (document.status === "pending"
      || (document.status === "applied" && !serverOperationIds.has(document.operation_id))));
}

/** Pending local returns on another invoice that still hold an optimistic stock effect. */
export function pendingStockDocuments(invoice: Pick<Invoice, "returns">): InvoiceReturn[] {
  return invoiceReturns(invoice).filter((document) => affectsStock(document)
    && document.stock_applied === true
    && document.status === "pending");
}

/** Derives the inventory effect from line return counters. */
export function computedInventoryEffect(
  lines: ReadonlyArray<ReturnableLine>,
): InvoiceInventoryEffect | null {
  if (!lines.length) return null;
  const anyReturned = lines.some((line) => lineReturnedBase(line) > 0);
  if (!anyReturned) return "applied";
  return lines.every((line) => lineRemainingBase(line) === 0) ? "fully_reversed" : "partially_reversed";
}

/** Explicit inventory effect; legacy records without the field are derived. */
export function invoiceInventoryEffect(invoice: Invoice): InvoiceInventoryEffect {
  if (invoice.inventory_effect) return invoice.inventory_effect;
  if (NOT_APPLIED_STATUSES.has(invoice.status)) return "not_applied";
  const derived = computedInventoryEffect(invoice.lines ?? []);
  if (invoice.status === "cancelled") return derived === "partially_reversed" ? "partially_reversed" : "fully_reversed";
  return derived ?? "applied";
}

export function isInventoryApplied(invoice: Invoice) {
  return invoiceInventoryEffect(invoice) !== "not_applied";
}

export function canEditInventoryLocally(invoice: Invoice) {
  const effect = invoiceInventoryEffect(invoice);
  return effect === "not_applied" && ["draft", "proforma", "archived"].includes(invoice.status);
}

export function nextLocalReturnDocumentCode(invoice: Invoice, kind: InvoiceReturnKind) {
  const returns = invoiceReturns(invoice);
  const used = new Set(returns.map((item) => item.document_code));
  if (kind === "void") {
    let sequence = returns.filter((item) => item.document_code.startsWith(`VOID-${invoice.id}-`)).length + 1;
    while (used.has(`VOID-${invoice.id}-${sequence}`)) sequence += 1;
    return `VOID-${invoice.id}-${sequence}`;
  }
  let sequence = returns.filter((item) => item.status !== "rejected" && item.document_code.startsWith(`RTN-${invoice.id}-`)).length + 1;
  while (used.has(`RTN-${invoice.id}-${sequence}`)) sequence += 1;
  return `RTN-${invoice.id}-${sequence}`;
}

function mergeReturnDocuments(
  serverReturns: InvoiceReturn[],
  local: Invoice | undefined,
  discardLocalOperationIds: ReadonlySet<string>,
) {
  const localReturns = invoiceReturns(local ?? { returns: [] });
  const extraLocal = localReturns
    .filter((item) => !discardLocalOperationIds.has(item.operation_id)
      && !serverReturns.some((server) => server.operation_id === item.operation_id))
    .sort((first, second) => String(first.created_at ?? "").localeCompare(String(second.created_at ?? "")));
  return {
    merged: [...serverReturns, ...extraLocal],
    // Applied local documents absent from the server snapshot are kept too:
    // a replayed/stale server response must never erase an acknowledged return.
    activeExtras: extraLocal.filter((item) => affectsStock(item)
      && (item.status === "pending" || item.status === "applied")),
  };
}

export type MergeServerInvoiceOptions = {
  /** Local pending operations the server applied as a no-op without a return document. */
  discardLocalOperationIds?: Iterable<string>;
};

/**
 * Merges an authoritative server invoice into the local projection without
 * dropping unsynced or recently acknowledged local return documents. Active
 * local extras are re-applied on top of the server's returned counters and
 * inventory effect until the server response confirms them.
 */
export function mergeServerInvoice(
  server: Omit<Invoice, "status"> & { status: InvoiceStatus | "posted" },
  local?: Invoice,
  options: MergeServerInvoiceOptions = {},
): Invoice {
  const localReturns = invoiceReturns(local ?? { returns: [] });
  const serverReturns: InvoiceReturn[] = (server.returns ?? []).map((item) => {
    const localDocument = localReturns.find((value) => value.operation_id === item.operation_id);
    return {
      ...item,
      lines: item.lines ?? [],
      status: item.status ?? "applied",
      // Keep the local marker so a later stale replay still overlays the
      // optimistic stock delta this non-team client already applied.
      stock_applied: item.stock_applied ?? localDocument?.stock_applied,
    };
  });
  const discard = new Set(options.discardLocalOperationIds ?? []);
  const { merged: mergedReturns, activeExtras } = mergeReturnDocuments(serverReturns, local, discard);
  const pendingExtras = activeExtras.filter((item) => item.status === "pending");
  const appliedExtras = activeExtras.filter((item) => item.status === "applied");

  const lines: InvoiceLine[] = (server.lines ?? []).map((line) => ({
    ...line,
    returned_base_quantity: lineReturnedBase(line),
  }));
  const serverStatus: InvoiceStatus = server.status === "posted" ? "accepted" : server.status;
  if (serverStatus === "cancelled" && !server.inventory_effect) {
    // Legacy cancelled invoices predate explicit return counters: treat every line as returned.
    for (const line of lines) line.returned_base_quantity = Math.max(0, line.base_quantity);
  }
  for (const document of activeExtras) {
    for (const returnLine of document.lines) {
      const line = lines.find((item) => item.product_id === returnLine.product_id);
      if (!line) continue;
      line.returned_base_quantity = Math.min(line.base_quantity, lineReturnedBase(line) + Math.max(0, Math.trunc(returnLine.quantity || 0)));
    }
  }

  const derivedEffect = computedInventoryEffect(lines);
  const baseEffect: InvoiceInventoryEffect = server.inventory_effect
    ?? (NOT_APPLIED_STATUSES.has(serverStatus) ? "not_applied" : null)
    ?? (serverStatus === "cancelled"
      ? (derivedEffect === "partially_reversed" ? "partially_reversed" : "fully_reversed")
      : derivedEffect)
    ?? "applied";
  const effect = activeExtras.length
    ? (computedInventoryEffect(lines) ?? baseEffect)
    : baseEffect;

  let status: InvoiceStatus;
  if (serverStatus === "cancelled") status = "cancelled";
  else if (activeExtras.length && effect === "fully_reversed") status = pendingExtras.length ? "cancel_pending" : "cancelled";
  else if (pendingExtras.length) status = "accepted";
  else status = serverStatus;

  const pendingFull = pendingExtras.find((item) => item.kind === "full");
  const appliedFullExtra = appliedExtras.find((item) => item.kind === "full");
  let cancelOperationId = server.cancel_operation_id ?? null;
  if (!cancelOperationId && status === "cancel_pending") {
    cancelOperationId = pendingFull?.operation_id ?? local?.cancel_operation_id ?? null;
  }
  if (!cancelOperationId && status === "cancelled") {
    cancelOperationId = appliedFullExtra?.operation_id ?? local?.cancel_operation_id ?? null;
  }
  const cancelledAt = server.cancelled_at
    ?? (status === "cancelled" || status === "cancel_pending"
      ? (local?.cancelled_at ?? (status === "cancelled" ? appliedFullExtra?.created_at ?? null : null))
      : null);

  return {
    ...server,
    status,
    inventory_effect: effect,
    lines,
    returns: mergedReturns,
    invoice_date: server.invoice_date ?? local?.invoice_date ?? null,
    invoice_number: server.invoice_number ?? local?.invoice_number ?? null,
    document_code: server.document_code ?? local?.document_code ?? null,
    cancel_operation_id: cancelOperationId,
    cancelled_at: cancelledAt,
    local_key: local?.local_key,
    local_user_id: local?.local_user_id,
    local_store_id: local?.local_store_id,
  };
}

/**
 * Reverts the optimistic local projection of a rejected return document and
 * keeps the document as an auditable rejected record. Stock reversal is done
 * separately by the sync layer because it needs the current product rows.
 */
export function rollbackReturnProjection(invoice: Invoice, operationId: string, error: unknown): Invoice {
  const returns = invoiceReturns(invoice);
  const document = returns.find((item) => item.operation_id === operationId);
  if (!document || document.status !== "pending") return invoice;

  const message = typeof error === "string"
    ? error
    : error instanceof Error ? error.message : document.error ?? "INVOICE_RETURN_FAILED";
  const rejected: InvoiceReturn = { ...document, status: "rejected", error: message };
  const lines = invoice.lines.map((line) => {
    if (line.product_id == null) return line;
    const returned = document.lines
      .filter((item) => item.product_id === line.product_id)
      .reduce((sum, item) => sum + Math.max(0, Math.trunc(item.quantity || 0)), 0);
    if (!returned) return line;
    return { ...line, returned_base_quantity: Math.max(0, lineReturnedBase(line) - returned) };
  });
  const hasOtherPending = returns.some((item) => item.operation_id !== operationId && item.status === "pending");
  // Always derive from the remaining returned counters: a pending return's
  // previous_inventory_effect snapshot may itself include another pending
  // return that has since been rejected (out-of-order rollback).
  const effect: InvoiceInventoryEffect = computedInventoryEffect(lines)
    ?? document.previous_inventory_effect
    ?? "applied";
  const status: InvoiceStatus = hasOtherPending
    ? (document.previous_status ?? (effect === "fully_reversed" ? "cancel_pending" : "accepted"))
    : (document.previous_status ?? (effect === "fully_reversed" ? "cancelled" : "accepted"));

  return {
    ...invoice,
    status,
    inventory_effect: effect,
    lines,
    returns: returns.map((item) => item.operation_id === operationId ? rejected : item),
    cancel_operation_id: status === "cancel_pending" && invoice.cancel_operation_id === operationId
      ? null
      : status === "cancel_pending" ? invoice.cancel_operation_id ?? null : null,
    cancelled_at: status === "cancelled" || status === "cancel_pending" ? invoice.cancelled_at ?? null : null,
  };
}

/** Human label for an invoice's inventory effect badge. */
export function inventoryEffectLabel(effect: InvoiceInventoryEffect) {
  switch (effect) {
    case "not_applied": return "اثر موجودی: اعمال‌نشده";
    case "applied": return "اثر موجودی: اعمال‌شده";
    case "partially_reversed": return "اثر موجودی: مرجوعی جزئی";
    case "fully_reversed": return "اثر موجودی: کاملاً برگشت‌خورده";
  }
}
