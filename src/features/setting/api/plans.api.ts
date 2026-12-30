import { apiFetch } from "@/shared/api/client";
import type { AdminUser } from "@/features/auth/types";
import type { EntitlementRegistry, StorePlanGrant, SubscriptionPlan, SubscriptionPlanInput } from "../types";

export const listAvailablePlans = () => apiFetch<SubscriptionPlan[]>("/plans");
export const listAdminPlans = () => apiFetch<SubscriptionPlan[]>("/admin/plans");
export const createPlan = (plan: SubscriptionPlanInput) =>
  apiFetch<SubscriptionPlan>("/admin/plans", { method: "POST", json: plan });
export const updatePlan = (id: string, plan: Partial<SubscriptionPlanInput>) => {
  const { id: _pathId, ...payload } = plan;
  void _pathId;
  return apiFetch<SubscriptionPlan>(`/admin/plans/${id}`, { method: "PATCH", json: payload });
};
export const deletePlan = (id: string) =>
  apiFetch<void>(`/admin/plans/${id}`, { method: "DELETE" });
export const listPlanSubscribers = (id: string) =>
  apiFetch<AdminUser[]>(`/admin/plans/${id}/subscribers`);
export const getEntitlementRegistry = () => apiFetch<EntitlementRegistry>("/admin/entitlements/registry");
export const createStorePlanGrant = (value: {
  request_id: string; store_id: number; plan_id: "personal" | "pro" | "vip"; source: string;
  reason: string; starts_at: string; ends_at: string;
}) => apiFetch<StorePlanGrant>("/admin/grants", { method: "POST", json: value });

export type ReservedGrantSummary = {
  id: number;
  plan_id: string;
  plan_name: string;
  starts_at: string;
  ends_at: string;
};

export type BillingCycle = "monthly" | "annual";

export type StoreCustomOffer = {
  id: string;
  plan_id: string;
  billing_cycle: BillingCycle;
  regular_toman: number;
  final_price_toman: number;
  discount_percent: number;
  discount_percent_exact?: number;
  savings_toman: number;
  monthly_equivalent_toman: number;
  label: string;
  expires_at?: string | null;
};

export type CheckoutStatus = {
  gateway_ready: boolean;
  first_month_eligible: boolean;
  annual_first_purchase_discount_percent?: number;
  annual_term_days?: number;
  campaign?: {
    active: boolean;
    id: string;
    title: string;
    badge_prefix?: string;
    ends_at: string;
    discounts: Record<string, number>;
  } | null;
  active_paid_until?: string | null;
  reserved_until?: string | null;
  reserved_grants?: ReservedGrantSummary[];
  custom_offers?: StoreCustomOffer[];
};

export type PlanCheckoutResponse = {
  payment_id: number;
  order_ref: string;
  dp_id: string;
  pay_url: string;
  plan_id: string;
  billing_cycle?: BillingCycle;
  term_days?: number;
  amount_toman: number;
  is_first_month_discount: boolean;
};

export type PlanVerifyResponse = {
  verified: boolean;
  status?: string;
  plan_id: string;
  billing_cycle?: BillingCycle;
  term_days?: number;
  amount_toman: number;
  ref_code?: string | null;
  reserved?: boolean;
  starts_at?: string | null;
  ends_at?: string | null;
};

export const getCheckoutStatus = () => apiFetch<CheckoutStatus>("/plans/checkout-status");
export const startPlanCheckout = (planId: string, billingCycle: BillingCycle = "monthly") =>
  apiFetch<PlanCheckoutResponse>(`/plans/${planId}/checkout`, {
    method: "POST",
    json: { billing_cycle: billingCycle },
  });
export const verifyPlanPayment = (dpId: string) =>
  apiFetch<PlanVerifyResponse>("/plans/payments/verify", {
    method: "POST",
    json: { dp_id: dpId },
  });
