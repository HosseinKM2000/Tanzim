import { appLogger } from "@/lib/logger-sdk";

const API_BASE_URL =
  import.meta.env.VITE_API_URL ?? "http://localhost:8000/api";

type RemoteLogItem = {
  level: "info" | "warn" | "error" | "critical";
  source: string;
  event: string;
  message: string;
  request_id?: string;
  path?: string;
  status_code?: number;
  details?: Record<string, unknown>;
};

const queue: RemoteLogItem[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let handlersInstalled = false;

function scheduleFlush() {
  if (flushTimer || typeof window === "undefined") return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushRemoteLogs();
  }, 1_500);
}

export async function flushRemoteLogs() {
  if (flushing || queue.length === 0 || typeof fetch === "undefined") return;
  flushing = true;
  const batch = queue.splice(0, 20);
  try {
    await fetch(`${API_BASE_URL}/logs/client`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: batch }),
      keepalive: true,
    });
  } catch {
    // Re-queue up to 20 items silently if offline; never throw from logger.
    queue.unshift(...batch.slice(0, Math.max(0, 20 - queue.length)));
  } finally {
    flushing = false;
    if (queue.length > 0) scheduleFlush();
  }
}

export function enqueueRemoteLog(item: RemoteLogItem) {
  if (item.path === "/logs/client" || item.path?.includes("/logs/ingest")) return;
  if (queue.length >= 50) queue.shift();
  queue.push(item);
  scheduleFlush();

  // Also bridge to Central Multi-Tenant AppLogger
  appLogger.log({
    level: item.level,
    category: item.source || "frontend",
    action: item.event,
    title: item.event,
    message: item.message,
    metadata: {
      ...item.details,
      status_code: item.status_code,
      request_id: item.request_id,
    },
    context: {
      path: item.path || (typeof window !== "undefined" ? window.location.pathname : undefined),
    },
  });
}

export function logAppOperation(
  action: string,
  title: string,
  details?: Record<string, unknown>,
  category = "operation",
  storeId?: number | null,
  phone?: string | null,
  level: "info" | "warn" | "error" = "info",
) {
  appLogger.log({
    level,
    category,
    action,
    title,
    message: typeof details?.message === "string" ? details.message : undefined,
    storeId,
    phone,
    metadata: details,
  });
}

export function isBenignBrowserError(message: string | null | undefined): boolean {
  if (!message) return false;
  return (
    message.includes("ResizeObserver loop completed with undelivered notifications") ||
    message.includes("ResizeObserver loop limit exceeded") ||
    message.includes("Failed to update a ServiceWorker") ||
    message.includes("Failed to register a ServiceWorker")
  );
}

export function installRemoteErrorHandlers() {
  if (handlersInstalled || typeof window === "undefined") return;
  handlersInstalled = true;

  window.addEventListener("error", (event) => {
    // iOS Safari content blockers / autofill scripts emit opaque cross-origin
    // "Script error." events with empty filename and line 0.
    if (
      event.message === "Script error." &&
      !event.filename &&
      event.lineno === 0 &&
      event.colno === 0 &&
      !event.error
    ) {
      return;
    }
    // Benign browser layout notification (common on iOS WebKit with Radix overlays).
    if (isBenignBrowserError(event.message)) {
      return;
    }
    enqueueRemoteLog({
      level: "error",
      source: "frontend",
      event: "window.error",
      message: event.message || "Unhandled window error",
      path: window.location.pathname,
      details: {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        stack: event.error instanceof Error ? event.error.stack?.slice(0, 500) : undefined,
      },
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason instanceof Error
      ? event.reason.message
      : String(event.reason ?? "Unhandled promise rejection");
    if (isBenignBrowserError(reason)) {
      return;
    }
    enqueueRemoteLog({
      level: "error",
      source: "frontend",
      event: "window.unhandledrejection",
      message: reason.slice(0, 500),
      path: window.location.pathname,
    });
  });
}
