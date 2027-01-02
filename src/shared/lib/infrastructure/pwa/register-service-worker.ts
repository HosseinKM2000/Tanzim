export type ServiceWorkerLifecycle = {
  onOfflineReady?(): void;
  onUpdateReady?(activate: () => void): void;
  onUpdateActivated?(buildId: string, activatedHere: boolean): void;
  onUpdateFailed?(): void;
  onRegistered?(registration: ServiceWorkerRegistration): void;
};

const OWNED_CACHE_PREFIX = "tanzim-app-";
const DEV_CLEANUP_RELOAD_KEY = "tanzim-dev-sw-cleanup-v1";

export async function clearStaleDevelopmentServiceWorkerState() {
  if (!("serviceWorker" in navigator)) return false;

  const hadController = Boolean(navigator.serviceWorker.controller);
  const registrations = await navigator.serviceWorker.getRegistrations();
  const ownedWorkerUrl = new URL("sw.js", window.location.origin + import.meta.env.BASE_URL).href;
  await Promise.all(
    registrations
      .filter((registration) => [
        registration.active,
        registration.waiting,
        registration.installing,
      ].some((worker) => worker?.scriptURL === ownedWorkerUrl))
      .map((registration) => registration.unregister()),
  );

  if (typeof caches !== "undefined") {
    const cacheNames = await caches.keys();
    await Promise.all(
      cacheNames
        .filter((name) => name.startsWith(OWNED_CACHE_PREFIX))
        .map((name) => caches.delete(name)),
    );
  }

  return hadController;
}

export function registerServiceWorker(lifecycle: ServiceWorkerLifecycle = {}) {
  if (!import.meta.env.PROD) {
    void clearStaleDevelopmentServiceWorkerState().then((hadController) => {
      if (!hadController) {
        sessionStorage.removeItem(DEV_CLEANUP_RELOAD_KEY);
        return;
      }
      if (sessionStorage.getItem(DEV_CLEANUP_RELOAD_KEY) === "done") return;
      sessionStorage.setItem(DEV_CLEANUP_RELOAD_KEY, "done");
      window.location.reload();
    }).catch(() => {
      // Development must remain usable even when browser storage is blocked.
    });
    return;
  }
  if (!("serviceWorker" in navigator)) return;

  window.addEventListener("load", () => {
    const base = new URL(import.meta.env.BASE_URL, window.location.origin);
    let applyingUpdate = false;
    let reloadedForActivation = false;
    const announceBuild = () => navigator.serviceWorker.controller?.postMessage({
      type: "tanzim-client-build",
      buildId: import.meta.env.VITE_BUILD_ID,
    });

    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "tanzim-offline-ready") {
        lifecycle.onOfflineReady?.();
      }
      if (event.data?.type === "tanzim-update-activated") {
        lifecycle.onUpdateActivated?.(event.data.buildId, applyingUpdate);
      }
    });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      announceBuild();
      if (applyingUpdate && !reloadedForActivation) {
        reloadedForActivation = true;
        window.location.reload();
      }
    });

    void navigator.serviceWorker
      .register(new URL("sw.js", base).toString(), {
        scope: base.pathname,
        updateViaCache: "none",
      })
      .then((registration) => {
        lifecycle.onRegistered?.(registration);
        const offerUpdate = (worker: ServiceWorker | null) => {
          if (!worker || worker.state !== "installed") return;
          lifecycle.onUpdateReady?.(() => {
            applyingUpdate = true;
            worker.postMessage({ type: "tanzim-activate-update" });
          });
        };

        offerUpdate(registration.waiting);
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          worker?.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              offerUpdate(registration.waiting ?? worker);
            }
            if (worker.state === "redundant" && navigator.serviceWorker.controller) {
              lifecycle.onUpdateFailed?.();
            }
          });
        });

        announceBuild();
        navigator.serviceWorker.controller?.postMessage({
          type: "tanzim-check-offline-ready",
        });
      })
      .catch(() => {
        lifecycle.onUpdateFailed?.();
        // Offline support is progressive; registration failure must not block
        // locally stored inventory or normal application startup.
      });
  });
}
