import { apiFetch } from "@/shared/api/client";
import type { User } from "@/features/auth/types";

export interface BranchItem {
  store_id: number;
  parent_store_id: number | null;
  name: string;
  branch_code: string | null;
  branch_address: string | null;
  branch_phone: string | null;
  is_main_branch: boolean;
  is_owner: boolean;
  is_active: boolean;
  industry_id: number | null;
  industry_name: string | null;
  plan: string;
  item_count: number;
  total_quantity: number;
  total_value: number;
  low_stock_count: number;
  created_at: string;
}

export interface BranchesSummary {
  branch_count: number;
  total_items: number;
  total_quantity: number;
  total_value: number;
  total_low_stock: number;
}

export interface BranchesListResponse {
  max_branches: number;
  owned_count: number;
  can_create_more: boolean;
  requires_subscription: boolean;
  active_store_id: number | null;
  summary: BranchesSummary;
  branches: BranchItem[];
}

export interface BranchMutationResponse {
  branch: BranchItem;
  user: User;
}

export interface BranchTransferLine {
  catalog_product_id: number;
  source_item_id: number;
  target_item_id: number;
  product_name: string;
  quantity: number;
  unit_cost: number | null;
}

export interface BranchTransferItem {
  id: number;
  transfer_code: string;
  from_store_id: number;
  from_store_name: string;
  to_store_id: number;
  to_store_name: string;
  note: string | null;
  status: string;
  created_at: string;
  lines: BranchTransferLine[];
}

export function listBranches(): Promise<BranchesListResponse> {
  return apiFetch<BranchesListResponse>("/branches");
}

export function createBranch(payload: {
  name: string;
  branch_code?: string | null;
  branch_address?: string | null;
  branch_phone?: string | null;
  industry_id?: number | null;
}): Promise<BranchMutationResponse> {
  return apiFetch<BranchMutationResponse>("/branches", {
    method: "POST",
    json: payload,
  });
}

export function updateBranch(
  branchId: number,
  payload: {
    name?: string;
    branch_code?: string | null;
    branch_address?: string | null;
    branch_phone?: string | null;
  },
): Promise<BranchItem> {
  return apiFetch<BranchItem>(`/branches/${branchId}`, {
    method: "PATCH",
    json: payload,
  });
}

export function switchBranch(branchId: number): Promise<BranchMutationResponse> {
  return apiFetch<BranchMutationResponse>(`/branches/${branchId}/switch`, {
    method: "POST",
  });
}

export function listBranchTransfers(): Promise<BranchTransferItem[]> {
  return apiFetch<BranchTransferItem[]>("/branches/transfers");
}

export function createBranchTransfer(payload: {
  from_store_id: number;
  to_store_id: number;
  note?: string | null;
  lines: Array<{ source_item_id: number; quantity: number }>;
}): Promise<BranchTransferItem> {
  return apiFetch<BranchTransferItem>("/branches/transfer", {
    method: "POST",
    json: payload,
  });
}
