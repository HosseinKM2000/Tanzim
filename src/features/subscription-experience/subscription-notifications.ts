import type { SubscriptionNotification } from "@/features/notifications/types";
import type { useSubscriptionUsage } from "./use-subscription-usage";
import { usageLevel } from "./usage-model";

export function subscriptionNotifications(usage: ReturnType<typeof useSubscriptionUsage>): SubscriptionNotification[] {
  const { entitlement } = usage;
  if (!entitlement || usage.requiresOnlineVerification || entitlement.entitlement_source === "administrator") return [];
  const result: SubscriptionNotification[] = [];
  const expired = usage.status === "expired";
  if (entitlement.expires_at && (expired || usage.status === "expiring")) {
    const days = Math.ceil((usage.remainingMs ?? 0) / 86_400_000);
    result.push({
      id: `subscription:${entitlement.store_id}:expiry:${entitlement.expires_at}`,
      kind: "subscription_expiry", severity: expired ? "critical" : "warning",
      title: expired ? "اعتبار اشتراک به پایان رسیده" : "اشتراک نزدیک پایان اعتبار است",
      description: expired ? "وضعیت دسترسی و راه تمدید را در مدیریت اشتراک بررسی کنید."
        : days <= 1 ? "کمتر از یک روز تا پایان اعتبار باقی مانده است."
        : `${days.toLocaleString("fa-IR")} روز تا پایان اعتبار باقی مانده است.`,
      context: entitlement.label, route: "/setting/subscription",
      renew: usage.user?.is_store_owner ? true : undefined,
    });
  }
  for (const meter of usage.meters) {
    if (meter.used == null) continue;
    const level = usageLevel(meter.used, meter.limit, meter.enabled);
    if (level !== "critical" && level !== "full") continue;
    result.push({
      id: `subscription:${entitlement.store_id}:capacity:${meter.key}`,
      kind: "subscription_capacity", severity: level === "full" && !usage.cached ? "critical" : "warning",
      title: level === "full" ? `سقف ${meter.label} تکمیل شده` : `ظرفیت ${meter.label} نزدیک سقف است`,
      description: `${meter.used.toLocaleString("fa-IR")} از ${meter.limit!.toLocaleString("fa-IR")} ظرفیت استفاده شده است.`,
      context: usage.localOnly && (meter.key === "inventory_items" || meter.key === "catalog_items") ? "همین دستگاه"
        : usage.cached ? "آخرین آمار ذخیره‌شده" : entitlement.label,
      route: "/setting/subscription",
    });
  }
  return result;
}
