import { describe, expect, it, vi } from "vitest";
import {
  APP_UPDATE_POLL_MS,
  bindUpdatePolling,
  releaseMatchesInstalled,
  resolveUpdateStatus,
} from "@/features/app-update/services/app-update.service";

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
