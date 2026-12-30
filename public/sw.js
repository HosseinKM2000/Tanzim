const BUILD_ID = "__TANZIM_BUILD_ID__";
const CACHE_NAME = `tanzim-app-${BUILD_ID}`;
const OWNED_CACHE_PREFIX = "tanzim-app-";
const clientBuilds = new Map();
const scopeUrl = new URL(self.registration.scope);
const scoped = (path) => new URL(path, scopeUrl).toString();
const READY_MARKER = scoped(`.__offline-ready-${BUILD_ID}`);
const APP_SHELL = [
  "./",
  "index.html",
  "favicon-16.png",
  "favicon-32.png",
  "favicon-48.png",
  "pwa-icon-96.png",
  "pwa-icon-128.png",
  "pwa-icon-144.png",
  "pwa-icon-192.png",
  "pwa-icon-256.png",
  "pwa-icon-384.png",
  "pwa-icon-512.png",
  "pwa-icon-maskable-192.png",
  "pwa-icon-maskable-96.png",
  "pwa-icon-maskable-128.png",
  "pwa-icon-maskable-144.png",
  "pwa-icon-maskable-256.png",
  "pwa-icon-maskable-384.png",
  "pwa-icon-maskable-512.png",
  "apple-touch-icon-120.png",
  "apple-touch-icon-152.png",
  "apple-touch-icon-167.png",
  "apple-touch-icon-180.png",
  "apple-touch-icon.png",
  "manifest.webmanifest",
  "app-release.json",
  "fonts/vazirmatn/Vazirmatn-Variable.woff2",
].map(scoped);

// Stamped from the build manifest, including lazy routes. No public .vite directory required.
const BUILD_ASSETS = /* build assets */ [];
const RESOURCES = [...new Set([...APP_SHELL, ...BUILD_ASSETS.map(scoped)])];
const LATEST = scoped(".__latest-complete");
const INDEX_CACHE = "tanzim-offline-index";
let saving;

async function precacheApplication() {
  if (!BUILD_ASSETS.length) throw new Error("Missing build assets");
  const cache = await caches.open(CACHE_NAME);
  const existing = new Set((await cache.keys()).map(request => request.url));
  // Never overwrite a working shell with a response from a different deployment.
  // An incomplete build is not eligible until the last resource is stored.
  const missing = RESOURCES.filter(resource => !existing.has(resource));
  if (missing.length) await cache.delete(READY_MARKER);
  for (let i = 0; i < missing.length; i += 8) {
    await Promise.all(missing.slice(i, i + 8).map(async resource => {
      const response = await fetch(new Request(resource, { cache: "reload" }));
      if (!response.ok) throw new Error(`Precache failed: ${response.status}`);
      if (resource === scoped("./") || resource === scoped("index.html")) {
        const html = await response.clone().text();
        if (!html.includes(`name="tanzim-build" content="${BUILD_ID}"`)) throw new Error("Mixed shell");
      } else if (response.headers.get("content-type")?.includes("text/html")) {
        throw new Error("Unexpected HTML fallback");
      }
      if (resource === scoped("app-release.json") && (await response.clone().json()).build_id !== BUILD_ID) {
        throw new Error("Mixed release");
      }
      await cache.put(resource, response);
    }));
  }
  if (!(await cache.match(READY_MARKER))) {
    await cache.put(READY_MARKER, new Response(JSON.stringify({ cache: CACHE_NAME, resources: RESOURCES.length })));
  }
}

function ensureSaved() {
  if (!saving) saving = precacheApplication().finally(() => { saving = undefined; });
  return saving;
}

async function isOfflineReady() {
  const cache = await caches.open(CACHE_NAME);
  return Boolean(await cache.match(READY_MARKER));
}

async function notifyClients(message) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of clients) client.postMessage(message);
}

async function cleanupObsoleteCachesIfSafe() {
  if (self.registration.installing || self.registration.waiting) return false;
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (clients.some((client) => clientBuilds.get(client.id) !== BUILD_ID)) return false;
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter((key) => key.startsWith(OWNED_CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => caches.delete(key)),
  );
  return true;
}

self.addEventListener("install", (event) => {
  // An update remains waiting until an open client explicitly accepts it.
  event.waitUntil(ensureSaved().then(async () => {
    const index = await caches.open(INDEX_CACHE);
    await index.put(LATEST, new Response(BUILD_ID));
  }));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    self.clients.claim()
      .then(async () => {
        if (!(await isOfflineReady())) return;
        await notifyClients({ type: "tanzim-update-activated", buildId: BUILD_ID });
        await notifyClients({ type: "tanzim-offline-ready", buildId: BUILD_ID });
      }),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "tanzim-inspect-offline" && event.ports[0]) {
    const port = event.ports[0];
    event.waitUntil((async () => {
      try {
        const keys = await caches.has(CACHE_NAME)
          ? await (await caches.open(CACHE_NAME)).keys() : [];
        const urls = new Set(keys.map(key => key.url));
        const stored = RESOURCES.filter(url => urls.has(url)).length;
        port.postMessage({
          build: BUILD_ID, stored, total: RESOURCES.length,
          ready: urls.has(READY_MARKER) && stored === RESOURCES.length,
        });
      } catch {
        port.postMessage(null);
      }
    })());
    return;
  }
  if (event.data?.type === "tanzim-save-offline") {
    const port = event.ports[0];
    if (!port) return;
    event.waitUntil(ensureSaved().then(
      () => port.postMessage({ ready: true, buildId: BUILD_ID }),
      () => port.postMessage({ ready: false }),
    ));
    return;
  }
  if (event.data?.type === "tanzim-activate-update") {
    void self.skipWaiting();
    return;
  }

  if (event.data?.type === "tanzim-check-offline-ready") {
    event.waitUntil(
      isOfflineReady().then((ready) => {
        if (ready) event.source?.postMessage({ type: "tanzim-offline-ready" });
      }),
    );
    return;
  }

  if (event.data?.type === "tanzim-client-build" && event.source?.id) {
    clientBuilds.set(event.source.id, event.data.buildId);
    event.waitUntil(cleanupObsoleteCachesIfSafe());
    return;
  }

  if (event.data?.type === "tanzim-query-build") {
    event.source?.postMessage({
      type: "tanzim-build-status",
      buildId: BUILD_ID,
      ready: true,
    });
  }
});

async function matchActiveOrOwned(request) {
  // Prefer the active build's cache so an older cache kept around for another
  // open tab's build can never shadow a freshly installed asset.
  const activeCache = await caches.open(CACHE_NAME);
  const activeMatch = await activeCache.match(request, { ignoreVary: true });
  if (activeMatch) return activeMatch;
  const keys = await caches.keys();
  for (const key of keys) {
    if (!key.startsWith(OWNED_CACHE_PREFIX) || key === CACHE_NAME) continue;
    const cache = await caches.open(key);
    if (!(await cache.match(scoped(`.__offline-ready-${key.slice(OWNED_CACHE_PREFIX.length)}`)))) continue;
    const match = await cache.match(request, { ignoreVary: true });
    if (match) return match;
  }
  return undefined;
}

async function matchCachedShell() {
  // A new navigation may use the fully installed waiting build. Open tabs keep
  // their original JS and the regular guarded activation/reload workflow.
  if (self.registration.waiting) {
    const index = await caches.open(INDEX_CACHE);
    const latest = await (await index.match(LATEST))?.text();
    if (latest && latest !== BUILD_ID) {
      const cache = await caches.open(OWNED_CACHE_PREFIX + latest);
      if (await cache.match(scoped(`.__offline-ready-${latest}`))) {
        const shell = await cache.match(scoped("index.html"), { ignoreVary: true });
        if (shell) return shell;
      }
    }
  }
  return (
    (await (await caches.open(CACHE_NAME)).match(scoped("index.html"), { ignoreVary: true })) ||
    Response.error()
  );
}

async function handleNavigationRequest(request) {
  if (self.navigator && self.navigator.onLine === false) {
    return matchCachedShell();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(request, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.ok) return response;
  } catch {
    // Fall back to cached shell on offline/timeout/network failure.
  } finally {
    clearTimeout(timer);
  }
  return matchCachedShell();
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  const scopePath = scopeUrl.pathname.endsWith("/")
    ? scopeUrl.pathname
    : `${scopeUrl.pathname}/`;
  const inScope = url.pathname.startsWith(scopePath);
  const relativePath = inScope ? url.pathname.slice(scopePath.length) : "";

  if (
    request.method !== "GET" ||
    url.origin !== scopeUrl.origin ||
    !inScope ||
    relativePath.startsWith("api/") ||
    relativePath.startsWith("uploads/")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  if (relativePath === "app-release.json") {
    event.respondWith(
      fetch(request, { cache: "no-store" }).catch(async () => {
        const activeCache = await caches.open(CACHE_NAME);
        return (await activeCache.match(request)) || Response.error();
      }),
    );
    return;
  }

  event.respondWith(
    // Vite preview and some CDNs add `Vary: Origin` to static files. Install
    // requests and module requests carry different Origin headers even though
    // the URL and public response are identical. These are same-origin,
    // non-API assets, so ignoring Vary prevents false offline cache misses.
    matchActiveOrOwned(request).then(async (cached) => {
      if (cached) return cached;

      try {
        const response = await fetch(request);
        if (response.ok && !response.headers.get("content-type")?.includes("text/html") && relativePath.startsWith("assets/")) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return Response.error();
      }
    }),
  );
});

self.addEventListener("sync", (event) => {
  if (event.tag !== "inventory-sync") return;

  // Credentials and the durable outbox live in the page context. Background
  // Sync is only a wake-up hint; it does not promise closed-app synchronization.
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: "inventory-sync" });
        }
      }),
  );
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data?.json() || {};
  } catch {
    payload = { body: event.data?.text() || "" };
  }
  const title = payload.title || "تنظیم";
  event.waitUntil(self.registration.showNotification(title, {
    body: payload.body || "",
    icon: scoped("pwa-icon-192.png"),
    badge: scoped("pwa-icon-96.png"),
    tag: payload.tag || "tanzim-notification",
    data: {
      url: payload.url || "./",
      notificationId: payload.notificationId || null,
    },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "./", scopeUrl);
  // Keep notification navigation inside the installed application scope.
  const scopePath = scopeUrl.pathname.endsWith("/") ? scopeUrl.pathname : `${scopeUrl.pathname}/`;
  if (target.origin !== scopeUrl.origin || !target.pathname.startsWith(scopePath)) {
    target.href = scopeUrl.href;
  }
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
    const existing = clients.find((client) => new URL(client.url).origin === target.origin);
    if (existing) {
      await existing.navigate(target.href);
      return existing.focus();
    }
    return self.clients.openWindow(target.href);
  }));
});
