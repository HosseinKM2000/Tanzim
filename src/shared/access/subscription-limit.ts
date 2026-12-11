import { ApiError } from "@/shared/api/api-error";
import { accessState } from "./access-state";
import { captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { usageLevel, type UsageKey } from "@/features/subscription-experience/usage-model";

export const subscriptionRestrictionEvent = "tanzim:subscription-restriction";

export type SubscriptionRestriction = {
  code: "inventory_limit" | "catalog_limit" | "personnel_limit" | "capability";
  plan: string;
  limit?: number;
  capability?: string;
  usageKey?: UsageKey;
};

export type InventoryCapacityNotice = {
  level: "approaching" | "near" | "critical" | "full";
  used: number;
  limit: number;
  remaining: number;
};

export function inventoryCapacityNotice(used: number, limit: number | null | undefined): InventoryCapacityNotice | null {
  if (limit == null) return null;
  const level = usageLevel(used, limit);
  if (level === "normal" || level === "unavailable") return null;
  return { level, used, limit, remaining: Math.max(0, limit - used) };
}

export class SubscriptionRestrictionError extends Error {
  readonly restriction: SubscriptionRestriction;

  constructor(restriction: SubscriptionRestriction, message: string) {
    super(message);
    this.name = "SubscriptionRestrictionError";
    this.restriction = restriction;
  }
}

export function subscriptionRestrictionFrom(error: unknown): SubscriptionRestriction | null {
  if (error instanceof SubscriptionRestrictionError) return error.restriction;
  if ((error instanceof ApiError || error instanceof Error) && error.message === "INVENTORY_LIMIT_REACHED") {
    return { code: "inventory_limit", plan: "فعلی", usageKey: "inventory_items" };
  }
  if ((error instanceof ApiError || error instanceof Error) && error.message === "PERSONNEL_CAPACITY_REACHED") {
    return { code: "personnel_limit", plan: "فعلی", usageKey: "active_personnel" };
  }
  if ((error instanceof ApiError || error instanceof Error) && error.message === "CATALOG_LIMIT_REACHED") {
    return { code: "catalog_limit", plan: "فعلی", usageKey: "catalog_items" };
  }
  if ((error instanceof ApiError || error instanceof Error) && error.message.startsWith("CAPABILITY_REQUIRED:")) {
    return { code: "capability", plan: "فعلی", capability: error.message.split(":", 2)[1] };
  }
  return null;
}

export function subscriptionRestrictionMessage(restriction: SubscriptionRestriction) {
  if (restriction.code === "inventory_limit") {
    const allowed = restriction.limit == null
      ? "به سقف مجاز رسیده‌اید"
      : `طرح ${restriction.plan} تا ${restriction.limit.toLocaleString("fa-IR")} محصول را پشتیبانی می‌کند`;
    return `امکان افزودن محصول وجود ندارد؛ ${allowed}.`;
  }
  if (restriction.code === "catalog_limit") return "ظرفیت کالاهای متصل به کاتالوگ تکمیل شده است.";
  if (restriction.code === "personnel_limit") return "ظرفیت همکاران فعال تکمیل شده است. می‌توانید وضعیت همکاران فعلی را در بخش پرسنل بررسی کنید.";
  return `این قابلیت در طرح ${restriction.plan} در دسترس نیست.`;
}

export function notifySubscriptionRestriction(error: unknown): boolean {
  const restriction = subscriptionRestrictionFrom(error);
  if (!restriction || !accessState.user()) return false;
  const entitlement = accessState.entitlement();
  const value = { ...restriction, plan: entitlement?.label ?? restriction.plan,
    usageKey: restriction.usageKey ?? (restriction.code === "inventory_limit" ? "inventory_items" : undefined) };
  window.dispatchEvent(new CustomEvent(subscriptionRestrictionEvent, {
    detail: { restriction: value, account: captureSyncAccountContext() },
  }));
  return true;
}
