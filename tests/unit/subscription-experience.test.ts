import { describe, expect, it } from "vitest";
import { suitableUpgrade, usageLevel, usageMatchesEntitlement, type UsageSnapshot } from "@/features/subscription-experience/usage-model";
import { subscriptionNotifications } from "@/features/subscription-experience/subscription-notifications";
import type { Entitlement } from "@/shared/access/access-state";
import type { SubscriptionPlan } from "@/features/setting/types";

const now = "2026-11-25T00:00:00Z";
const entitlement: Entitlement = {
  user_id: 1, store_id: 2, plan: "free", label: "Free", status: "active", account_status: "active",
  started_at: null, expires_at: null, server_time: now, synced_at: now, policy_revision: 4, grant_id: null,
  limits: { inventory_items: 200 }, capabilities: { "inventory.write": true, sync: false },
};
const snapshot: UsageSnapshot = {
  user_id: 1, store_id: 2, plan: "free", policy_revision: 4, grant_id: null, measured_at: now,
  meters: [{ key: "inventory_items", label: "Products", capability: "inventory.write",
    unit: "record", enabled: true, limit: 200, used: 196, remaining: 4 }],
};
function plan(id: string, price: number, limit: number | null): SubscriptionPlan {
  return {
    id, name: id, description: null, price_minor: price * 10, price_toman: price, currency: "IRR",
    duration: 30, duration_unit: "day", is_offer_available: true, is_active: true,
    features: { "inventory.write": true, sync: id !== "free" }, limits: { inventory_items: limit },
    policy_revision: 1, commercial_status: "legacy_unapproved", configuration_errors: [], created_at: now, updated_at: now,
  };
}

describe("subscription experience", () => {
  it("distinguishes zero, unlimited, disabled, near and full capacity", () => {
    expect(usageLevel(0, 0)).toBe("full");
    expect(usageLevel(0, 0, false)).toBe("unavailable");
    expect(usageLevel(200, null)).toBe("normal");
    expect(usageLevel(180, 200)).toBe("near");
    expect(usageLevel(200, 200)).toBe("full");
  });

  it("does not display another store, old policy, or replaced grant snapshot", () => {
    expect(usageMatchesEntitlement(snapshot, entitlement)).toBe(true);
    expect(usageMatchesEntitlement(snapshot, { ...entitlement, store_id: 99 })).toBe(false);
    expect(usageMatchesEntitlement(snapshot, { ...entitlement, policy_revision: 5 })).toBe(false);
    expect(usageMatchesEntitlement(snapshot, { ...entitlement, grant_id: 8 })).toBe(false);
    expect(usageMatchesEntitlement(snapshot, { ...entitlement, limits: { inventory_items: 250 } })).toBe(false);
  });

  it("only proposes selectable upgrades with enough capacity or the requested capability", () => {
    const options = [plan("free", 0, 200), plan("personal", 100, 300), plan("pro", 250, 600), plan("vip", 500, null)];
    expect(suitableUpgrade(options, entitlement, { key: "inventory_items", used: 302 })?.id).toBe("pro");
    expect(suitableUpgrade(options, entitlement, { capability: "sync" })?.id).toBe("personal");
    expect(suitableUpgrade(options, { ...entitlement, plan: "vip", limits: { inventory_items: null } }, { key: "inventory_items", used: 200 })).toBeUndefined();
    expect(suitableUpgrade(options.map(item => ({ ...item, is_offer_available: false })), entitlement, { capability: "sync" })).toBeUndefined();
  });

  it("uses stable notification keys and clears removed conditions after sync or renewal", () => {
    const view = {
      entitlement: { ...entitlement, expires_at: "2026-11-27T00:00:00Z", verified_at: entitlement.server_time,
        captured_at_ms: 0, last_observed_at_ms: 0 },
      remainingMs: 2 * 86_400_000, status: "expiring" as const, requiresOnlineVerification: false,
      widgets: [], user: null, online: true, localOnly: false, cached: false,
      measuredAt: now, pendingAdds: 0, meters: snapshot.meters, revision: 1,
    };
    const first = subscriptionNotifications(view);
    expect(first.map(item => item.kind)).toEqual(["subscription_expiry", "subscription_capacity"]);
    expect(subscriptionNotifications({ ...view, online: false, cached: true }).map(item => item.id)).toEqual(first.map(item => item.id));
    expect(subscriptionNotifications({ ...view, status: "active", meters: [] })).toEqual([]);
    expect(subscriptionNotifications({ ...view, requiresOnlineVerification: true })).toEqual([]);
  });
});
