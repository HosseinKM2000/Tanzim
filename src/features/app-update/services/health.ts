import { db } from "@/shared/lib/infrastructure/storage/db";
import { lastLocalWriteMs } from "@/shared/lib/infrastructure/storage/local-mutation-storage";
import { storagePersistenceService } from "@/shared/lib/infrastructure/storage/storage-persistence.service";

type CacheCheck = { build: string; total: number; stored: number; ready: boolean };

function inspect(worker: ServiceWorker) {
  return new Promise<CacheCheck | null>((resolve) => {
    const channel = new MessageChannel();
    const finish = (result: CacheCheck | null) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 6000);
    channel.port1.onmessage = ({ data }) => finish(data);
    try {
      worker.postMessage({ type: "tanzim-inspect-offline" }, [channel.port2]);
    } catch { finish(null); }
  });
}

async function checkFiles() {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration?.active || !navigator.serviceWorker.controller) return null;
  const worker = registration.waiting ?? registration.active;
  const result = await inspect(worker);
  return result && { ...result, waiting: worker === registration.waiting };
}

async function queueCounts(user?: number, store?: number | null) {
  if (!user || !store) return null;
  let pending = 0;
  let blocked = 0;
  await db.syncQueue.where("ownerUserId").equals(user).each(item => {
    if (item.storeId !== store) return;
    if (["conflict", "fatal_error", "dead_letter"].includes(item.status)) blocked++;
    else pending++;
  });
  return { pending, blocked };
}

export async function readHealth(user?: number, store?: number | null) {
  const [files, persistence, space, queue] = await Promise.all([
    checkFiles().catch(() => null),
    storagePersistenceService.status(),
    (async () => navigator.storage?.estimate?.())().catch(() => null),
    queueCounts(user, store).catch(() => null),
  ]);
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return {
    files, queue, persistent: persistence.persisted,
    quota: space?.quota ?? null, usage: space?.usage ?? null,
    loadMs: navigation?.loadEventEnd ? Math.round(navigation.loadEventEnd) : null,
    writeMs: lastLocalWriteMs(),
  };
}

export type Health = Awaited<ReturnType<typeof readHealth>>;

// Whitelist diagnostic values only. Never serialize the user, queue or server response.
export function healthReport(data: Health, online: boolean, version: string, build: string, published?: string) {
  return JSON.stringify({
    checkedAt: new Date().toISOString(), version, build, published: published ?? null, online,
    offlineBuild: data.files?.build ?? null, ready: data.files?.ready ?? null,
    cached: data.files?.stored ?? null, expected: data.files?.total ?? null,
    persistent: data.persistent, usageBytes: data.usage, quotaBytes: data.quota,
    pending: data.queue?.pending ?? null, blocked: data.queue?.blocked ?? null,
    loadMs: data.loadMs, writeMs: data.writeMs,
  }, null, 2);
}
