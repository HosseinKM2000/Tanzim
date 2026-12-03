import { toast, type ExternalToast } from "sonner";

type ToastKind = "success" | "error" | "warning" | "info";

const RECENT_TTL_MS = 1800;
const recentToasts = new Map<string, number>();

function cleanExpired(now: number) {
  for (const [key, ts] of recentToasts.entries()) {
    if (now - ts > RECENT_TTL_MS) {
      recentToasts.delete(key);
    }
  }
}

function show(kind: ToastKind, message: string, options?: ExternalToast) {
  const normalized = message.trim();
  if (!normalized) return;

  const dedupeKey = `${kind}:${options?.id ?? normalized}`;
  const now = Date.now();
  cleanExpired(now);

  const lastAt = recentToasts.get(dedupeKey);
  if (lastAt && now - lastAt < RECENT_TTL_MS) {
    return;
  }
  recentToasts.set(dedupeKey, now);

  const toastOptions: ExternalToast = {
    id: options?.id ?? dedupeKey,
    ...options,
  };

  if (kind === "success") return toast.success(normalized, toastOptions);
  if (kind === "error") return toast.error(normalized, toastOptions);
  if (kind === "warning") return toast.warning(normalized, toastOptions);
  return toast.info(normalized, toastOptions);
}

export const notifyToast = {
  success: (message: string, options?: ExternalToast) => show("success", message, options),
  error: (message: string, options?: ExternalToast) => show("error", message, options),
  warning: (message: string, options?: ExternalToast) => show("warning", message, options),
  info: (message: string, options?: ExternalToast) => show("info", message, options),
  /**
   * Announces persistence outcome truthfully: online saves confirm completion,
   * while offline writes inform the user that data is queued locally.
   */
  saved: (params: { isOffline: boolean; onlineMessage: string; offlineMessage?: string }) => {
    if (params.isOffline) {
      return show(
        "info",
        params.offlineMessage ?? "تغییرات به‌صورت محلی ذخیره شد و پس از اتصال به اینترنت همگام می‌شود.",
      );
    }
    return show("success", params.onlineMessage);
  },
  resetDedupeCache: () => recentToasts.clear(),
};
