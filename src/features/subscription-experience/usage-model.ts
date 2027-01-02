import type { Entitlement } from "@/shared/access/access-state";
import type { SubscriptionPlan } from "@/features/setting/types";

export type UsageKey = "inventory_items" | "catalog_items" | "active_personnel" | "devices" | "import_rows_per_file";
export type UsageMeter = {
  key: UsageKey;
  label: string;
  capability: string | null;
  enabled: boolean;
  unit: string;
  limit: number | null;
  used: number | null;
  remaining: number | null;
};
export type UsageSnapshot = {
  user_id: number;
  store_id: number;
  plan: string;
  policy_revision: number;
  grant_id: number | null;
  measured_at: string;
  meters: UsageMeter[];
};

export const usageThresholds = { approaching: 0.7, near: 0.85, critical: 0.95 } as const;

export function usageLevel(used: number, limit: number | null, enabled = true) {
  if (!enabled) return "unavailable";
  if (limit == null) return "normal";
  if (used >= limit) return "full";
  if (used >= Math.ceil(limit * usageThresholds.critical)) return "critical";
  if (used >= Math.ceil(limit * usageThresholds.near)) return "near";
  if (used >= Math.ceil(limit * usageThresholds.approaching)) return "approaching";
  return "normal";
}

export function usageMatchesEntitlement(snapshot: UsageSnapshot, entitlement: Entitlement) {
  return Array.isArray(snapshot.meters) && snapshot.user_id === entitlement.user_id && snapshot.store_id === entitlement.store_id
    && snapshot.plan === entitlement.plan && snapshot.policy_revision === entitlement.policy_revision
    && snapshot.grant_id === (entitlement.grant_id ?? null)
    && snapshot.meters.every(meter => meter.key === "devices" || meter.limit === entitlement.limits[meter.key]);
}

export type UpgradeNeed = { key: UsageKey; used: number } | { capability: string };

export function suitableUpgrade(
  options: readonly SubscriptionPlan[], entitlement: Entitlement, need: UpgradeNeed,
) {
  const current = options.find(plan => plan.id === entitlement.plan);
  if (current?.price_toman == null) return undefined;
  const price = current.price_toman;
  return options.filter(plan => {
    if (plan.id === entitlement.plan || !plan.is_active || !plan.is_offer_available
      || plan.commercial_status === "legacy_only" || plan.configuration_errors.length
      || !plan.duration || plan.price_toman == null || plan.price_toman <= price) return false;
    if ("capability" in need) return !entitlement.capabilities[need.capability] && plan.features[need.capability] === true;
    const currentLimit = entitlement.limits[need.key];
    const candidateLimit = plan.limits[need.key];
    if (currentLimit == null || candidateLimit === undefined) return false;
    const capability = need.key === "inventory_items" ? "inventory.write"
      : need.key === "catalog_items" ? "catalog.use"
        : need.key === "active_personnel" ? "personnel"
          : need.key === "import_rows_per_file" ? "import.xlsx"
            : undefined;
    if (!capability || !plan.features[capability]) return false;
    return candidateLimit === null || candidateLimit > Math.max(need.used, currentLimit);
  }).sort((a, b) => a.price_toman! - b.price_toman!)[0];
}
