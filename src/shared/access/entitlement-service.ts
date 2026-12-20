import { planKeys } from "@/features/setting/query/query-keys";
import { apiFetch } from "@/shared/api/client";
import { queryClient } from "@/shared/api/query-client";
import { isAuthenticated } from "@/shared/api/token-store";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { accessState, type Entitlement } from "./access-state";
import type { User } from "@/features/auth/types";
import { authKeys } from "@/features/auth/query/query-keys";

let verification: Promise<boolean> | null = null;
let refresh: Promise<void> | null = null;
let verificationRevision = 0;
let started = false;

async function verifyCurrentEntitlement(): Promise<boolean> {
  if (!isAuthenticated() || networkService.isOffline()) {
    accessState.useOfflineSnapshot();
    return false;
  }

  // Focus/visibility checks are background revalidations. Do not gate an
  // already-authorized session while the server request is in flight: the
  // route tree (and any open product/invoice form) must stay mounted. Gating
  // is already derived from the cached lease/entitlement in accessState, and
  // an authoritative response still revokes or updates access when it lands.
  try {
    const captured = accessState.user();
    if (!captured) throw new Error("ENTITLEMENT_ACCOUNT_MISSING");
    const authoritativeUser = await apiFetch<User>("/auth/me");
    const currentAfterUser = accessState.user();
    if (currentAfterUser?.id !== captured.id || (currentAfterUser.store_id ?? null) !== (captured.store_id ?? null)) {
      throw new Error("ENTITLEMENT_ACCOUNT_CHANGED");
    }
    if (authoritativeUser.id !== captured.id) {
      throw new Error("ENTITLEMENT_RESPONSE_PARTITION_MISMATCH");
    }
    const storeChanged = (authoritativeUser.store_id ?? null) !== (captured.store_id ?? null);
    if (storeChanged) {
      (queryClient as { removeQueries?: () => void }).removeQueries?.();
    }
    accessState.saveUser(authoritativeUser);
    queryClient.setQueryData(authKeys.me, authoritativeUser);
    if (storeChanged) {
      void import("@/shared/lib/infrastructure/sync/sync-service")
        .then(({ syncService }) => syncService.sync())
        .catch(() => {});
    }
    const entitlement = await apiFetch<Entitlement>("/plans/current");
    const user = accessState.user();
    if (!user || entitlement.user_id !== user.id || (entitlement.store_id ?? null) !== (user.store_id ?? null)) {
      throw new Error("Entitlement does not belong to the authenticated user");
    }
    accessState.enableAccount();
    if (accessState.saveEntitlement(entitlement)) {
      queryClient.setQueryData(planKeys.current, entitlement);
    }
    return true;
  } catch (error) {
    // A connection that disappears mid-verification may continue using the
    // last valid offline snapshot. Other failures stay verification-gated.
    const status = (error as { status?: number } | null)?.status;
    const isTransientGatewayError = typeof status === "number" && status >= 502 && status <= 504;
    if (networkService.isOffline() || error instanceof TypeError || isTransientGatewayError) {
      accessState.useOfflineSnapshot();
    }
    throw error;
  }
}

export const entitlementService = {
  start() {
    if (started) return;
    started = true;
    window.setInterval(() => accessState.checkpointTime(), 60_000);
    const refreshVisible = () => {
      if (document.visibilityState === "visible") void this.refresh().catch(() => undefined);
    };
    window.setInterval(refreshVisible, 120_000);
    accessState.checkpointTime();
  },
  async refresh() {
    if (refresh) return refresh;
    if (verification || !isAuthenticated() || networkService.isOffline()) return;
    const captured = accessState.user();
    if (!captured || accessState.evaluate().requiresOnlineVerification) return;
    const revision = verificationRevision;
    refresh = (async () => {
      const entitlement = await apiFetch<Entitlement>("/plans/current");
      const user = accessState.user();
      if (revision !== verificationRevision || user?.id !== captured.id || user.store_id !== captured.store_id
        || entitlement.user_id !== captured.id || (entitlement.store_id ?? null) !== (captured.store_id ?? null)) return;
      if (accessState.saveEntitlement(entitlement)) queryClient.setQueryData(planKeys.current, entitlement);
    })().finally(() => { refresh = null; });
    return refresh;
  },
  markOnline() {
    accessState.requireOnlineVerification();
  },
  markOffline() {
    accessState.useOfflineSnapshot();
  },
  async verify() {
    if (verification) return verification;
    verificationRevision += 1;
    verification = verifyCurrentEntitlement().finally(() => {
      verification = null;
    });
    return verification;
  },
  async ensureVerified() {
    if (networkService.isOffline()) {
      this.markOffline();
      return false;
    }
    if (accessState.evaluate().requiresOnlineVerification) {
      return this.verify();
    }
    return true;
  },
  canUse(capability: string) {
    return accessState.canUse(capability);
  },
  getCurrentSubscription() {
    return accessState.evaluate();
  },
  isSubscriptionActive() {
    const status = accessState.evaluate().status;
    return status === "active" || status === "expiring";
  },
  isSubscriptionExpired() {
    return accessState.evaluate().status === "expired";
  },
  requiresOnlineVerification() {
    return accessState.evaluate().requiresOnlineVerification;
  },
};
