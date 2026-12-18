import type { User } from "@/features/auth/types";
import { normalizeUser } from "@/features/auth/normalize-user";
import { storage } from "@/shared/lib/infrastructure/storage/local-storage";
import { recordPhonePartition } from "@/shared/lib/infrastructure/sync/phone-partition-recovery.service";
import { isAdmin } from "./authorization";
import { SubscriptionRestrictionError } from "./subscription-limit";
import type { DomainToolId } from "./tools";

export type Entitlement = {
  user_id: number;
  store_id?: number | null;
  plan: string;
  label: string;
  status: "active" | "expired";
  account_status: "active";
  started_at: string | null;
  expires_at: string | null;
  server_time: string;
  synced_at: string;
  capabilities: Record<string, boolean>;
  limits: Record<string, number | null>;
  tools?: Record<string, boolean>;
  base_plan?: string;
  entitlement_source?: "subscription" | "grant" | "administrator";
  grant_id?: number | null;
  grant_expires_at?: string | null;
  policy_revision?: number;
};

export type LocalEntitlement = Entitlement & {
  verified_at: string;
  captured_at_ms: number;
  last_observed_at_ms: number;
};

export type EntitlementAccessStatus =
  | "active"
  | "expiring"
  | "expired"
  | "requires_online_verification"
  | "disabled"
  | "missing";

export type EntitlementEvaluation = {
  entitlement: LocalEntitlement | null;
  status: EntitlementAccessStatus;
  remainingMs: number | null;
  requiresOnlineVerification: boolean;
};

const USER_KEY = "inventory-last-user";
const LEGACY_ENTITLEMENT_KEY = "inventory-entitlement";
const ENTITLEMENT_PREFIX = "inventory-entitlement-v2:";
const EXPIRING_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
const EXPIRED_CAPABILITIES = new Set(["inventory.read"]);
const EXPLICIT_STORE_CONTEXT_PERMISSIONS = new Set([
  "products.purchase_price.view",
  "products.purchase_price.change",
  "finance.view",
]);
export const PERSONNEL_AUTHORIZATION_VALIDITY_MS = 24 * 60 * 60 * 1000;
const listeners = new Set<() => void>();

let revision = 0;
let verificationRequired =
  typeof navigator !== "undefined" && navigator.onLine;
let runtimeAnchor: { userId: number; serverMs: number; monotonicMs: number } | null = null;

function entitlementKey(userId: number, storeId?: number | null) {
  return `${ENTITLEMENT_PREFIX}${userId}:${storeId ?? "none"}`;
}

function emit() {
  revision += 1;
  listeners.forEach((listener) => listener());
}

function readUser(): User | null {
  const user = storage.get<User>(USER_KEY);
  return user ? normalizeUser(user) : null;
}

function readEntitlement(user: User): LocalEntitlement | null {
  const current = storage.get<LocalEntitlement>(entitlementKey(user.id, user.store_id));
  if (current?.user_id === user.id && (current.store_id ?? null) === (user.store_id ?? null)) return current;

  const legacy = storage.get<Partial<Entitlement>>(LEGACY_ENTITLEMENT_KEY);
  const priorUserOnly = storage.get<LocalEntitlement>(`${ENTITLEMENT_PREFIX}${user.id}`);
  const candidate = priorUserOnly ?? legacy;
  if (candidate?.user_id === user.id && candidate.plan) {
    const now = Date.now();
    const serverTime = candidate.server_time ?? candidate.synced_at ?? new Date(now).toISOString();
    const migrated: LocalEntitlement = {
      ...(candidate as Entitlement),
      user_id: user.id,
      store_id: user.store_id ?? null,
      account_status: "active",
      base_plan: candidate.base_plan ?? candidate.plan,
      entitlement_source: candidate.entitlement_source ?? "subscription",
      grant_id: candidate.grant_id ?? null,
      grant_expires_at: candidate.grant_expires_at ?? null,
      policy_revision: candidate.policy_revision ?? 0,
      server_time: serverTime,
      verified_at: serverTime,
      captured_at_ms: now,
      last_observed_at_ms: now,
    };
    storage.set(entitlementKey(user.id, user.store_id), migrated);
    storage.remove(`${ENTITLEMENT_PREFIX}${user.id}`);
    storage.remove(LEGACY_ENTITLEMENT_KEY);
    return migrated;
  }
  // The legacy global snapshot was not user-bound, so it is unsafe to grant
  // offline permissions from it. One online verification creates the v2 copy.
  if (legacy) storage.remove(LEGACY_ENTITLEMENT_KEY);
  return null;
}

function trustedNow(snapshot: LocalEntitlement): number {
  const wallClock = Date.now();
  const serverClock = new Date(snapshot.server_time).getTime();
  let runtimeClock = serverClock;

  if (Number.isFinite(serverClock)) {
    if (!runtimeAnchor || runtimeAnchor.userId !== snapshot.user_id) {
      runtimeAnchor = {
        userId: snapshot.user_id,
        serverMs: serverClock,
        monotonicMs: performance.now(),
      };
    }
    runtimeClock = runtimeAnchor.serverMs + Math.max(0, performance.now() - runtimeAnchor.monotonicMs);
  }

  // Reasonable rollback resistance, not DRM: the backend remains authoritative.
  return Math.max(wallClock, snapshot.last_observed_at_ms, runtimeClock);
}

function evaluate(): EntitlementEvaluation {
  const user = readUser();
  if (user?.is_active === false) {
    return { entitlement: null, status: "disabled", remainingMs: null, requiresOnlineVerification: false };
  }

  const entitlement = user ? readEntitlement(user) : null;
  if (!entitlement) {
    return {
      entitlement: null,
      status: verificationRequired ? "requires_online_verification" : "missing",
      remainingMs: null,
      requiresOnlineVerification: true,
    };
  }

  const now = trustedNow(entitlement);
  if (!user?.is_store_owner && user?.membership_authorization_checked_at) {
    const checkedAt = new Date(user.membership_authorization_checked_at).getTime();
    if (!Number.isFinite(checkedAt) || now - checkedAt > PERSONNEL_AUTHORIZATION_VALIDITY_MS) {
      return { entitlement, status: "requires_online_verification", remainingMs: null, requiresOnlineVerification: true };
    }
  }
  const expiresAt = entitlement.expires_at ? new Date(entitlement.expires_at).getTime() : null;
  const remainingMs = expiresAt == null || !Number.isFinite(expiresAt)
    ? null
    : Math.max(0, expiresAt - now);

  if (verificationRequired) {
    return { entitlement, status: "requires_online_verification", remainingMs, requiresOnlineVerification: true };
  }
  if (entitlement.status === "expired" || remainingMs === 0) {
    return { entitlement, status: "expired", remainingMs: 0, requiresOnlineVerification: false };
  }
  return {
    entitlement,
    status: remainingMs != null && remainingMs <= EXPIRING_WINDOW_MS ? "expiring" : "active",
    remainingMs,
    requiresOnlineVerification: false,
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === USER_KEY || event.key?.startsWith(ENTITLEMENT_PREFIX)) emit();
  });
}

export const accessState = {
  user: readUser,
  entitlement() {
    const user = readUser();
    return user ? readEntitlement(user) : null;
  },
  evaluate(_revision?: number) {
    void _revision;
    return evaluate();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  revision: () => revision,
  canUse(capability: string) {
    const user = this.user();
    if (isAdmin(user)) return user?.is_active !== false;
    const state = evaluate();
    if (!state.entitlement || state.status === "disabled" || state.status === "missing") return false;
    if (state.status === "requires_online_verification") {
      if (!user?.is_store_owner) return false;
      return capability === "inventory.read" && state.entitlement.capabilities[capability] === true;
    }
    if (state.status === "expired") {
      return EXPIRED_CAPABILITIES.has(capability) && state.entitlement.capabilities[capability] === true;
    }
    return state.entitlement.capabilities[capability] === true;
  },
  canWrite() {
    return this.canUse("inventory.write");
  },
  hasStorePermission(permission: string) {
    const user = this.user();
    if (!user) return false;
    if (isAdmin(user)) return user.is_active !== false;
    if (
      EXPLICIT_STORE_CONTEXT_PERMISSIONS.has(permission)
      && user.membership_id == null
      && !user.store_permissions?.includes(permission)
    ) {
      return false;
    }
    if (user.is_store_owner || user.store_permissions?.includes(permission)) return true;
    if (permission === "products.sale_price.view" && user.store_permissions?.includes("products.view")) return true;
    if (permission === "products.sale_price.change" && user.store_permissions?.includes("products.price.change")) return true;
    return false;
  },
  requireStorePermission(permission: string) {
    if (!this.hasStorePermission(permission)) throw new Error(`PERMISSION_REQUIRED:${permission}`);
  },
  isDomainToolEnabled(tool: DomainToolId) {
    const user = this.user();
    if (isAdmin(user)) return user?.is_active !== false;
    const state = evaluate();
    if (state.status === "disabled") return false;
    // Older/offline snapshots contain no domain policy. Treat that as the
    // migration default (all tools enabled) until an authoritative snapshot arrives.
    if (!state.entitlement) return user?.is_active === true;
    return state.entitlement.tools?.[tool] !== false;
  },
  canUseTool(tool: DomainToolId) {
    if (!this.isDomainToolEnabled(tool)) return false;
    if (tool === "import") return this.canUse("import.xlsx");
    if (tool === "labels") return this.canUse("labels.write");
    if (tool === "categories") return this.canUse("categories.write");
    if (tool === "export") return this.canUse("export.local") || this.canUse("export.server");
    if (tool === "scanner") return this.canUse("barcode.lookup");
    if (tool === "catalog") {
      const capabilities = this.entitlement()?.capabilities;
      // Pre-02A cached snapshots had no dedicated catalog key; preserve their
      // prior read-only behavior until the next authoritative refresh.
      return capabilities && "catalog.use" in capabilities
        ? this.canUse("catalog.use")
        : this.canUse("inventory.read");
    }
    return this.canUse("inventory.read");
  },
  requireTool(tool: DomainToolId) {
    if (!this.canAccess()) throw new Error("حساب کاربری غیرفعال است");
    if (!this.isDomainToolEnabled(tool)) {
      throw new Error("این ابزار برای حوزه کاری شما غیرفعال است");
    }
    if (!this.canUseTool(tool)) {
      const entitlement = this.entitlement();
      throw new SubscriptionRestrictionError(
        { code: "capability", plan: entitlement?.label ?? entitlement?.plan ?? "فعلی", capability: `tool.${tool}` },
        `TOOL_CAPABILITY_REQUIRED:${tool}`,
      );
    }
  },
  canAccess() {
    return this.user()?.is_active === true;
  },
  requireWrite() {
    if (!this.canAccess()) throw new Error("حساب کاربری غیرفعال است");
    if (!this.canWrite()) {
      const entitlement = this.entitlement();
      throw new SubscriptionRestrictionError(
        { code: "capability", plan: entitlement?.label ?? entitlement?.plan ?? "فعلی", capability: "inventory.write" },
        "CAPABILITY_REQUIRED:inventory.write",
      );
    }
  },
  requireCapability(capability: string) {
    if (!this.canAccess()) throw new Error("حساب کاربری غیرفعال است");
    if (!this.canUse(capability)) {
      const entitlement = this.entitlement();
      throw new SubscriptionRestrictionError(
        { code: "capability", plan: entitlement?.label ?? entitlement?.plan ?? "فعلی", capability },
        `CAPABILITY_REQUIRED:${capability}`,
      );
    }
  },
  requireInventoryCapacity(currentCount: number, requested = 1) {
    if (isAdmin(this.user())) return;
    const limit = this.entitlement()?.limits.inventory_items;
    if (limit != null && currentCount + requested > limit) {
      const entitlement = this.entitlement();
      throw new SubscriptionRestrictionError(
        { code: "inventory_limit", plan: entitlement?.label ?? entitlement?.plan ?? "فعلی", limit },
        "INVENTORY_LIMIT_REACHED",
      );
    }
  },
  requireCatalogCapacity(currentCount: number, requested = 1) {
    if (isAdmin(this.user())) return;
    this.requireCapability("catalog.use");
    const entitlement = this.entitlement();
    const limit = entitlement?.limits.catalog_items;
    if (limit != null && currentCount + requested > limit) {
      throw new SubscriptionRestrictionError(
        { code: "catalog_limit", usageKey: "catalog_items", plan: entitlement?.label ?? "فعلی", limit },
        "CATALOG_LIMIT_REACHED",
      );
    }
  },
  saveUser(user: User) {
    const normalized = normalizeUser(user);
    recordPhonePartition(normalized);
    storage.set(USER_KEY, normalized);
    emit();
  },
  saveEntitlement(value: Entitlement) {
    const now = Date.now();
    const serverMs = new Date(value.server_time).getTime();
    const user = this.user();
    if (!Number.isFinite(serverMs)) throw new Error("ENTITLEMENT_SERVER_TIME_INVALID");
    if (!user || value.user_id !== user.id || (value.store_id ?? null) !== (user.store_id ?? null)) {
      throw new Error("ENTITLEMENT_STORE_MISMATCH");
    }
    const current = readEntitlement(user);
    const currentServerMs = current ? new Date(current.server_time).getTime() : Number.NEGATIVE_INFINITY;
    if (
      current
      && current.user_id === value.user_id
      && (current.store_id ?? null) === (value.store_id ?? null)
      && Number.isFinite(currentServerMs)
      && serverMs < currentServerMs
    ) {
      return false;
    }
    if (user?.id === value.user_id) {
      storage.set(USER_KEY, normalizeUser({
        ...user,
        plan: value.plan,
        subscription_started_at: value.started_at,
        subscription_expires_at: value.expires_at,
        is_active: true,
      }));
    }
    const snapshot: LocalEntitlement = {
      ...value,
      verified_at: value.server_time,
      captured_at_ms: now,
      last_observed_at_ms: Math.max(now, serverMs),
    };
    storage.set(entitlementKey(value.user_id, value.store_id), snapshot);
    runtimeAnchor = { userId: value.user_id, serverMs, monotonicMs: performance.now() };
    verificationRequired = false;
    emit();
    return true;
  },
  checkpointTime() {
    const snapshot = this.entitlement();
    if (!snapshot) return emit();
    const observed = trustedNow(snapshot);
    if (observed > snapshot.last_observed_at_ms) {
      storage.set(entitlementKey(snapshot.user_id, snapshot.store_id), { ...snapshot, last_observed_at_ms: observed });
    }
    emit();
  },
  requireOnlineVerification() {
    verificationRequired = true;
    emit();
  },
  useOfflineSnapshot() {
    verificationRequired = false;
    emit();
  },
  disableAccount() {
    const user = this.user();
    if (user) this.saveUser({ ...user, is_active: false });
    emit();
  },
  enableAccount() {
    const user = this.user();
    if (user?.is_active === false) this.saveUser({ ...user, is_active: true });
  },
  clear() {
    const user = this.user();
    if (user) recordPhonePartition(user);
    storage.remove(USER_KEY);
    if (user) storage.remove(entitlementKey(user.id, user.store_id));
    storage.remove(LEGACY_ENTITLEMENT_KEY);
    runtimeAnchor = null;
    verificationRequired = typeof navigator !== "undefined" && navigator.onLine;
    emit();
  },
};
