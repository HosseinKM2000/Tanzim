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

async function manifestAssets() {
  const response = await fetch(scoped(".vite/manifest.json"), {
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Vite manifest is unavailable");

  const manifest = await response.json();
  const assets = new Set();
  for (const entry of Object.values(manifest)) {
    for (const file of [entry.file, ...(entry.css || []), ...(entry.assets || [])]) {
      if (file) assets.add(scoped(file));
    }
  }
  if (assets.size === 0) throw new Error("Vite manifest has no application assets");
  return [...assets];
}

async function precacheApplication() {
  const cache = await caches.open(CACHE_NAME);
  const resources = [...APP_SHELL, ...(await manifestAssets())];

  // Installation is all-or-nothing. Activating a shell whose hashed route
  // chunks are missing would make offline deep links fail with a blank page.
  // Fetch every resource fresh (bypassing the HTTP cache) before committing
  // anything so a new service worker never caches a stale previous shell.
  const responses = await Promise.all(
    resources.map(async (resource) => {
      const response = await fetch(new Request(resource, { cache: "reload" }));
      if (!response.ok) {
        throw new Error(`Precache failed for ${resource}: ${response.status}`);
      }
      return [resource, response];
    }),
  );
  for (const [resource, response] of responses) {
    await cache.put(resource, response);
  }
  await cache.put(
    READY_MARKER,
    new Response(JSON.stringify({ cache: CACHE_NAME, resources: resources.length }), {
      headers: { "content-type": "application/json" },
    }),
  );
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
  event.waitUntil(precacheApplication());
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
    const match = await cache.match(request, { ignoreVary: true });
    if (match) return match;
  }
  return undefined;
}

async function matchCachedShell() {
  return (
    (await matchActiveOrOwned(scoped("index.html"))) ||
    (await matchActiveOrOwned(scoped("./"))) ||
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
        if (response.ok) {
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
