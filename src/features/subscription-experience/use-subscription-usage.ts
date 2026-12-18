import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/shared/api/client";
import { accessState } from "@/shared/access/access-state";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { assertSyncAccountCurrent } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { planKeys } from "@/features/setting/query/query-keys";
import { usageMatchesEntitlement, type UsageSnapshot, type UsageMeter } from "./usage-model";

export function useSubscriptionUsage() {
  const access = useEntitlementAccess();
  const online = useOnline();
  const entitlement = access.entitlement;
  const user = accessState.user();
  const actor = user?.id;
  const store = user?.store_id;
  const canDisplay = actor != null && store != null && entitlement?.store_id === store
    && !access.requiresOnlineVerification && !user?.temporary_password_required;
  const query = useQuery({
    queryKey: [...planKeys.usage, actor, store],
    enabled: canDisplay && online,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      if (actor == null || store == null) throw new Error("USAGE_SCOPE_REQUIRED");
      const snapshot = await apiFetch<UsageSnapshot>("/plans/usage", { signal });
      assertSyncAccountCurrent({ actorUserId: actor, storeId: store });
      if (snapshot.user_id !== actor || snapshot.store_id !== store) throw new Error("USAGE_SCOPE_MISMATCH");
      try { localStorage.setItem(`tanzim:usage:${actor}:${store}`, JSON.stringify(snapshot)); } catch { /* Optional offline cache. */ }
      return snapshot;
    },
  });
  const mayReadProducts = canDisplay && accessState.hasStorePermission("products.view");
  const local = useQuery({
    queryKey: [...planKeys.localUsage, actor, store],
    enabled: mayReadProducts,
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      const [products, pending] = await Promise.all([inventoryRepository.getAll(), queueService.getAll()]);
      assertSyncAccountCurrent({ actorUserId: actor!, storeId: store! });
      return {
        inventory: products.length,
        catalog: products.filter(product => product.is_catalog_backed).length,
        pendingAdds: new Set(pending.filter(item => item.entity === "product" && item.action === "CREATE"
          && item.status === "pending" && item.attemptState === "never").map(item => item.entityId)).size,
      };
    },
  });
  let snapshot = query.data;
  if (canDisplay && !snapshot) {
    try { snapshot = JSON.parse(localStorage.getItem(`tanzim:usage:${actor}:${store}`) ?? "null") ?? undefined; }
    catch { /* Optional offline cache. */ }
  }
  if (!canDisplay || !entitlement || !snapshot || !usageMatchesEntitlement(snapshot, entitlement)) snapshot = undefined;
  const mayReadCatalog = mayReadProducts && accessState.hasStorePermission("tools.catalog");
  let meters = (snapshot?.meters ?? []).filter(meter =>
    meter.key === "inventory_items" ? mayReadProducts : meter.key === "catalog_items" ? mayReadCatalog : user?.is_store_owner);
  const localOnly = Boolean(entitlement && canDisplay && access.status !== "expired" && !entitlement.capabilities.sync && mayReadProducts && local.data);
  if (localOnly && local.data && entitlement) {
    const data = local.data;
    function localMeter(key: "inventory_items" | "catalog_items", label: string, capability: string, used: number): UsageMeter {
      const limit = entitlement!.limits[key];
      return { key, label, capability, unit: "record", enabled: entitlement!.capabilities[capability] === true,
        limit, used, remaining: limit == null ? null : Math.max(0, limit - used) };
    }
    meters = [
      localMeter("inventory_items", "تعداد کالا", "inventory.write", data.inventory),
      ...(mayReadCatalog ? [localMeter("catalog_items", "کالای متصل به کاتالوگ", "catalog.use", data.catalog)] : []),
      ...meters.filter(meter => meter.key !== "inventory_items" && meter.key !== "catalog_items"),
    ];
  }
  return {
    ...access, user, online, meters, localOnly,
    measuredAt: snapshot?.measured_at,
    cached: Boolean(snapshot && (!online || query.isError || snapshot !== query.data)),
    pendingAdds: !localOnly ? local.data?.pendingAdds ?? 0 : 0,
  };
}
