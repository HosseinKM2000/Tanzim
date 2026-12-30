import type { AppRelease, AppUpdateSnapshot, AppUpdateStatus } from "../types";
import { activateWhenSafe, reloadWhenSafe, type UpdateDeferral } from "./update-safety";

const listeners = new Set<() => void>();
let registration: ServiceWorkerRegistration | null = null;
let initialized = false;
let activation: (() => void) | null = null;
let stopPolling: (() => void) | null = null;

export const APP_UPDATE_POLL_MS = 30 * 60 * 1000;

const currentBuildId = import.meta.env.VITE_BUILD_ID ?? "";

let snapshot: AppUpdateSnapshot = {
  status: "idle",
  currentVersion: import.meta.env.VITE_APP_VERSION ?? "0.13.0",
  currentBuildId,
  release: null,
  lastCheckedAt: null,
  canInstall: false,
  reloadRequired: false,
  error: null,
};

function emit(patch: Partial<AppUpdateSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

export function isNewerVersion(candidate: string, current: string) {
  const parse = (value: string) => value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const next = parse(candidate);
  const active = parse(current);
  for (let index = 0; index < Math.max(next.length, active.length); index += 1) {
    if ((next[index] ?? 0) !== (active[index] ?? 0)) return (next[index] ?? 0) > (active[index] ?? 0);
  }
  return false;
}

export function releaseMatchesInstalled(
  release: Pick<AppRelease, "version" | "build_id">,
  installedVersion: string,
  installedBuildId: string,
) {
  if (release.build_id && installedBuildId) return release.build_id === installedBuildId;
  return !isNewerVersion(release.version, installedVersion);
}

export function resolveUpdateStatus(input: {
  ready: boolean;
  installing: boolean;
  matchesInstalled: boolean;
  reloadRequired?: boolean;
}): AppUpdateStatus {
  if (input.installing) return input.ready ? "ready" : "installing";
  if (input.ready) return "ready";
  if (input.reloadRequired) return "deferred";
  if (!input.matchesInstalled) return "checking";
  return "current";
}

type UpdatePollTarget = {
  document: {
    visibilityState: DocumentVisibilityState;
    addEventListener: (type: string, listener: () => void) => void;
    removeEventListener: (type: string, listener: () => void) => void;
  };
  window: {
    addEventListener: (type: string, listener: () => void) => void;
    removeEventListener: (type: string, listener: () => void) => void;
    setInterval: (handler: () => void, timeout: number) => number;
    clearInterval: (id: number) => void;
  };
};

export function bindUpdatePolling(
  getRegistration: () => { update: () => Promise<unknown> } | null,
  onWake: () => void,
  target: UpdatePollTarget = { document, window } as UpdatePollTarget,
) {
  const tick = () => {
    void Promise.resolve(getRegistration()?.update()).catch(() => undefined);
    onWake();
  };
  const onVisibility = () => {
    if (target.document.visibilityState === "visible") tick();
  };
  target.document.addEventListener("visibilitychange", onVisibility);
  target.window.addEventListener("focus", tick);
  const timer = target.window.setInterval(tick, APP_UPDATE_POLL_MS);
  return () => {
    target.document.removeEventListener("visibilitychange", onVisibility);
    target.window.removeEventListener("focus", tick);
    target.window.clearInterval(timer);
  };
}

let savingOffline: Promise<string> | null = null;

async function cachePublishedBuild() {
  if (!import.meta.env.PROD || !registration || !navigator.onLine) throw new Error("OFFLINE_UNAVAILABLE");
  const current = registration;
  const [release] = await Promise.all([loadRelease(), current.update()]);
  if (!release.build_id) throw new Error("MISSING_BUILD");
  const installing = current.installing;
  if (installing) {
    await new Promise<void>((resolve, reject) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        installing.removeEventListener("statechange", check);
        if (ok) resolve(); else reject(new Error("INSTALL_FAILED"));
      };
      const check = () => {
        if (installing.state === "redundant") finish(false);
        else if (installing.state !== "installing") finish(true);
      };
      const timer = setTimeout(() => finish(false), 120_000);
      installing.addEventListener("statechange", check);
      check();
    });
  }
  const worker = current.waiting ?? current.active ?? installing;
  if (!worker) throw new Error("NO_WORKER");
  return new Promise<string>((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error("OFFLINE_TIMEOUT"));
    }, 60_000);
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      channel.port1.close();
      if (data?.ready && data.buildId === release.build_id) resolve(release.version);
      else reject(new Error("OFFLINE_BUILD_MISMATCH"));
    };
    worker.postMessage({ type: "tanzim-save-offline" }, [channel.port2]);
  });
}

function saveOffline() {
  savingOffline ??= cachePublishedBuild().finally(() => { savingOffline = null; });
  return savingOffline;
}

async function loadRelease() {
  const response = await fetch(
    new URL("app-release.json", new URL(import.meta.env.BASE_URL, window.location.origin)),
    { cache: "no-store", headers: { accept: "application/json" } },
  );
  if (!response.ok) throw new Error(`release:${response.status}`);
  return response.json() as Promise<AppRelease>;
}

const deferralMessages: Record<UpdateDeferral, string> = {
  unsaved_form: "یک فرم ذخیره‌نشده در یکی از تب‌ها باز است. آن را ذخیره کنید یا عمداً ببندید و دوباره تلاش کنید.",
  active_request: "یک ذخیره‌سازی در حال انجام است. پس از پایان آن دوباره تلاش کنید.",
  critical_recovery: "بازیابی یا انتقال حیاتی فایل هنوز کامل نشده است. ابتدا آن مرحله را تمام یا از بخش بازیابی ادامه دهید.",
  another_tab: "تب دیگری در حال نوشتن داده یا اعمال بروزرسانی است. آن تب را تمام کنید و دوباره تلاش کنید.",
  locking_unavailable: "این مرورگر هماهنگی امن بین تب‌ها را پشتیبانی نمی‌کند. تب‌های دیگر را ببندید و برنامه را دوباره باز کنید.",
  local_state_unavailable: "وضعیت بازیابی داده‌های محلی قابل بررسی نیست. برنامه را باز نگه دارید، تب‌های دیگر را ببندید و دوباره تلاش کنید؛ در صورت تکرار از بخش پشتیبان و بازیابی کمک بگیرید.",
};

async function checkForUpdate() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
    emit({ status: "unsupported", error: null, canInstall: false, reloadRequired: false });
    return;
  }
  emit({ status: "checking", error: null });
  try {
    const [release] = await Promise.all([loadRelease(), registration?.update()]);
    const ready = Boolean(activation);
    const installing = Boolean(registration?.installing);
    const matchesInstalled = releaseMatchesInstalled(release, snapshot.currentVersion, snapshot.currentBuildId);
    const reloadRequired = !ready && (
      Boolean(snapshot.reloadRequired) ||
      Boolean(registration && !installing && !matchesInstalled && navigator.serviceWorker.controller)
    );
    emit({
      release,
      lastCheckedAt: new Date().toISOString(),
      status: resolveUpdateStatus({
        ready,
        installing,
        matchesInstalled,
        reloadRequired,
      }),
      canInstall: ready,
      reloadRequired,
      error: null,
    });
  } catch {
    const reloadRequired = Boolean(snapshot.reloadRequired);
    emit({
      status: activation ? "ready" : reloadRequired ? "deferred" : "failed",
      canInstall: Boolean(activation),
      reloadRequired,
      error: "بررسی نسخه جدید انجام نشد. نسخه فعلی همچنان قابل استفاده است؛ اتصال را بررسی و دوباره تلاش کنید.",
    });
  }
}

async function activateUpdate() {
  if (!activation || snapshot.status === "applying") return false;
  const blocked = await activateWhenSafe(activation);
  if (blocked) {
    emit({ status: "deferred", canInstall: true, reloadRequired: false, error: deferralMessages[blocked] });
    return false;
  }
  emit({ status: "applying", canInstall: false, error: null });
  return true;
}

async function reloadUpdate() {
  if (snapshot.status === "applying") return false;
  const blocked = await reloadWhenSafe();
  if (blocked) {
    emit({ status: "deferred", canInstall: false, reloadRequired: true, error: deferralMessages[blocked] });
    return false;
  }
  emit({ status: "applying", canInstall: false, reloadRequired: true, error: null });
  return true;
}

export const appUpdateService = {
  initialize() {
    if (initialized) return;
    initialized = true;
    if (typeof document !== "undefined" && typeof window !== "undefined") {
      stopPolling = bindUpdatePolling(() => registration, () => { void checkForUpdate(); });
    }
    void checkForUpdate();
  },
  checkForUpdate,
  saveOffline,
  activateUpdate,
  reloadUpdate,
  connectRegistration(value: ServiceWorkerRegistration) {
    registration = value;
    const refreshOffline = () => { void saveOffline().catch(() => undefined); };
    window.addEventListener("online", refreshOffline);
    refreshOffline();
    if (value.installing && snapshot.status === "current") {
      emit({ status: "installing", canInstall: Boolean(activation) });
    }
    void checkForUpdate();
  },
  notifyUpdateReady(callback: () => void) {
    activation = callback;
    emit({ status: "ready", canInstall: true, reloadRequired: false, error: null });
  },
  notifyUpdateFailed() {
    emit({
      status: "failed",
      canInstall: Boolean(activation),
      error: "نسخه جدید کامل دریافت نشد. نسخه فعلی دست‌نخورده باقی مانده است؛ دوباره تلاش کنید.",
    });
  },
  notifyUpdateActivated(_buildId: string, activatedHere: boolean) {
    activation = null;
    if (!activatedHere) {
      emit({
        status: "deferred",
        canInstall: false,
        reloadRequired: true,
        error: "نسخه جدید در تب دیگری فعال شد. پس از ذخیره کارهای این تب، آن را بازنشانی کنید.",
      });
    } else {
      emit({ reloadRequired: false });
    }
  },
  notifyClientMigrationFailed(blocked = false) {
    emit({
      status: blocked ? "deferred" : "failed",
      canInstall: false,
      error: blocked
        ? "ارتقای داده محلی منتظر بسته‌شدن یک تب قدیمی است. داده‌ها حذف نشده‌اند؛ تب‌های دیگر را ببندید و دوباره تلاش کنید."
        : "ارتقای داده محلی کامل نشد. داده‌ها پاک نشده‌اند؛ برنامه را نبندید و برای تلاش مجدد یا پشتیبانی از همین صفحه استفاده کنید.",
    });
  },
  getSnapshot: () => snapshot,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  _resetForTests() {
    stopPolling?.();
    stopPolling = null;
    initialized = false;
    registration = null;
    activation = null;
    snapshot = {
      status: "idle",
      currentVersion: import.meta.env.VITE_APP_VERSION ?? "0.13.0",
      currentBuildId,
      release: null,
      lastCheckedAt: null,
      canInstall: false,
      reloadRequired: false,
      error: null,
    };
  },
};
