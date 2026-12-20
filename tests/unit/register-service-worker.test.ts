import { afterEach, describe, expect, it, vi } from "vitest";
import { clearStaleDevelopmentServiceWorkerState } from "@/shared/lib/infrastructure/pwa/register-service-worker";

describe("development service-worker cleanup", () => {
  const originalServiceWorker = navigator.serviceWorker;
  const originalCaches = globalThis.caches;

  afterEach(() => {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: originalServiceWorker,
    });
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      value: originalCaches,
    });
  });

  it("unregisters stale workers and deletes only Tanzim application caches", async () => {
    const unregister = vi.fn(async () => true);
    const workerUrl = new URL("sw.js", `${window.location.origin}/`).href;
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { scriptURL: workerUrl },
        getRegistrations: vi.fn(async () => [{
          active: { scriptURL: workerUrl },
          waiting: null,
          installing: null,
          unregister,
        }]),
      },
    });
    const deleteCache = vi.fn(async () => true);
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      value: {
        keys: vi.fn(async () => ["tanzim-app-old-build", "unrelated-cache"]),
        delete: deleteCache,
      },
    });

    await expect(clearStaleDevelopmentServiceWorkerState()).resolves.toBe(true);
    expect(unregister).toHaveBeenCalledOnce();
    expect(deleteCache).toHaveBeenCalledOnce();
    expect(deleteCache).toHaveBeenCalledWith("tanzim-app-old-build");
  });
});
