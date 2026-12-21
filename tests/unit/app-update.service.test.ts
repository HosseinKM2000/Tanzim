import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_UPDATE_POLL_MS,
  appUpdateService,
  bindUpdatePolling,
  releaseMatchesInstalled,
  resolveUpdateStatus,
} from "@/features/app-update/services/app-update.service";

afterEach(() => {
  appUpdateService._resetForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("app update versioning", () => {
  it("treats a new build id as an update even when the semver is unchanged", () => {
    const release = { version: "0.13.0", build_id: "0.13.0-new" };
    expect(releaseMatchesInstalled(release, "0.13.0", "0.13.0-old")).toBe(false);
    expect(releaseMatchesInstalled(release, "0.13.0", "0.13.0-new")).toBe(true);
    expect(releaseMatchesInstalled({ version: "0.14.0" }, "0.13.0", "")).toBe(false);
  });

  it("does not report the app as current while a service worker is installing", () => {
    expect(resolveUpdateStatus({ ready: false, installing: true, matchesInstalled: true })).toBe("installing");
    expect(resolveUpdateStatus({ ready: false, installing: true, matchesInstalled: false })).toBe("installing");
    expect(resolveUpdateStatus({ ready: true, installing: true, matchesInstalled: false })).toBe("ready");
    expect(resolveUpdateStatus({ ready: false, installing: false, matchesInstalled: true })).toBe("current");
  });

  it("reports a deferred reload when a newer build is already active in another tab", () => {
    expect(resolveUpdateStatus({
      ready: false,
      installing: false,
      matchesInstalled: false,
      reloadRequired: true,
    })).toBe("deferred");
    expect(resolveUpdateStatus({
      ready: true,
      installing: false,
      matchesInstalled: false,
      reloadRequired: true,
    })).toBe("ready");
    expect(resolveUpdateStatus({
      ready: false,
      installing: true,
      matchesInstalled: false,
      reloadRequired: true,
    })).toBe("installing");
  });

  it("requires a safe user-triggered reload after another tab activates the update", () => {
    appUpdateService.notifyUpdateActivated("0.13.0-new", false);
    expect(appUpdateService.getSnapshot()).toMatchObject({
      status: "deferred",
      canInstall: false,
      reloadRequired: true,
    });
    expect(appUpdateService.getSnapshot().error).toContain("تب دیگری");

    appUpdateService.notifyUpdateReady(() => undefined);
    expect(appUpdateService.getSnapshot()).toMatchObject({
      status: "ready",
      canInstall: true,
      reloadRequired: false,
      error: null,
    });
  });

  it("detects that a newer release is already active behind the current controller", async () => {
    vi.stubEnv("PROD", "true");
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: {} },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      version: "0.14.0",
      released_at: "2026-12-19T00:00:00+03:30",
      title: "نسخه تازه",
      summary: "بهبودها",
      features: [],
    }), { status: 200, headers: { "content-type": "application/json" } })));

    appUpdateService.connectRegistration({
      update: vi.fn(async () => undefined),
      installing: null,
      waiting: null,
    } as unknown as ServiceWorkerRegistration);

    await vi.waitFor(() => {
      expect(appUpdateService.getSnapshot()).toMatchObject({
        status: "deferred",
        canInstall: false,
        reloadRequired: true,
      });
    });
  });

  it("asks the service worker for an update on focus, visibility, and a 30 minute interval", () => {
    vi.useFakeTimers();
    const update = vi.fn(async () => undefined);
    const onWake = vi.fn();
    const listeners = new Map<string, () => void>();
    const target = {
      document: {
        visibilityState: "hidden" as DocumentVisibilityState,
        addEventListener: (type: string, listener: () => void) => { listeners.set(type, listener); },
        removeEventListener: (type: string) => { listeners.delete(type); },
      },
      window: {
        addEventListener: (type: string, listener: () => void) => { listeners.set(type, listener); },
        removeEventListener: (type: string) => { listeners.delete(type); },
        setInterval: window.setInterval.bind(window),
        clearInterval: window.clearInterval.bind(window),
      },
    };
    const stop = bindUpdatePolling(() => ({ update }), onWake, target);
    listeners.get("focus")?.();
    expect(update).toHaveBeenCalledTimes(1);
    target.document.visibilityState = "visible";
    listeners.get("visibilitychange")?.();
    expect(update).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(APP_UPDATE_POLL_MS);
    expect(update).toHaveBeenCalledTimes(3);
    expect(onWake).toHaveBeenCalledTimes(3);
    expect(APP_UPDATE_POLL_MS).toBe(30 * 60 * 1000);
    stop();
    vi.useRealTimers();
  });
});
