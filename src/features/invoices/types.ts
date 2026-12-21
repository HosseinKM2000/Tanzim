export type InvoiceStatus = "draft" | "archived" | "proforma" | "pending" | "accepted" | "conflict" | "rejected" | "cancel_pending" | "cancelled";

export type InvoiceInventoryEffect = "not_applied" | "applied" | "partially_reversed" | "fully_reversed";

export type InvoiceReturnKind = "partial" | "full" | "void";

export type InvoiceReturnStatus = "pending" | "applied" | "rejected";

export type InvoiceLine = {
  id?: number;
  product_id: number | null;
  product_name: string;
  quantity: number;
  unit: "عدد" | "بسته";
  pack_size: number | null;
  base_quantity: number;
  unit_price: number | null;
  line_total: number | null;
  before_quantity: number;
  after_quantity: number;
  returned_base_quantity?: number;
};

export type InvoiceReturnLine = {
  id?: number;
  invoice_line_id?: number;
  product_id: number;
  product_name: string;
  quantity: number;
  before_quantity: number;
  after_quantity: number;
  delta: number;
};

export type InvoiceReturn = {
  id: number;
  invoice_id: number;
  operation_id: string;
  document_code: string;
  kind: InvoiceReturnKind;
  status: InvoiceReturnStatus;
  reason: string;
  note: string | null;
  actor_user_id: number;
  actor_membership_id: number | null;
  client_occurred_at: string | null;
  created_at: string | null;
  lines: InvoiceReturnLine[];
  error?: string | null;
  /** Local-only rollback checkpoints; never sent to or read from the server. */
  previous_status?: InvoiceStatus | null;
  previous_inventory_effect?: InvoiceInventoryEffect | null;
  /** Local-only flag: this device already applied the optimistic stock effect. */
  stock_applied?: boolean;
};

export type Invoice = {
  local_key?: string;
  local_user_id?: number;
  local_store_id?: number;
  id: number;
  invoice_type: "purchase" | "sale";
  title: string;
  counterparty_id?: number | null;
  counterparty: string | null;
  status: InvoiceStatus;
  inventory_effect?: InvoiceInventoryEffect;
  total_amount: number | null;
  invoice_date?: string | null;
  invoice_number?: string | null;
  document_code?: string | null;
  actor_user_id: number;
  actor_membership_id: number | null;
  post_operation_id: string;
  cancel_operation_id?: string | null;
  posted_at: string;
  cancelled_at?: string | null;
  lines: InvoiceLine[];
  returns?: InvoiceReturn[];
};

export type InvoiceCommandLine = {
  product_id: number;
  product_name?: string;
  quantity: number;
  unit: "unit" | "pack";
  pack_size: number | null;
  unit_price: number;
};
