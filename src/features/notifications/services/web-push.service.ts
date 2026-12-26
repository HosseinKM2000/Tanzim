import { getToken } from "@/shared/api/token-store";
import { getDeviceFingerprint } from "@/shared/lib/device/fingerprint";
import { notificationsApi } from "../notifications.api";

function decodeVapidKey(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob((value + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesToBase64Url(value: ArrayBuffer | null): string {
  if (!value) return "";
  const bytes = new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

class WebPushService {
  private syncing: Promise<boolean> | null = null;

  syncSubscription(): Promise<boolean> {
    if (this.syncing) return this.syncing;
    this.syncing = this.performSync().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async performSync(): Promise<boolean> {
    if (
      !getToken()
      || typeof window === "undefined"
      || !window.isSecureContext
      || typeof Notification === "undefined"
      || Notification.permission !== "granted"
      || !("serviceWorker" in navigator)
      || !("PushManager" in window)
    ) return false;

    const config = await notificationsApi.pushConfig();
    if (!config.enabled || !config.public_key) return false;

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeVapidKey(config.public_key),
      });
    }
    const key = subscription.getKey("p256dh");
    const auth = subscription.getKey("auth");
    if (!key || !auth) return false;

    await notificationsApi.savePushSubscription({
      endpoint: subscription.endpoint,
      p256dh: bytesToBase64Url(key),
      auth: bytesToBase64Url(auth),
      device_fingerprint: getDeviceFingerprint(),
    });
    return true;
  }
}

export const webPushService = new WebPushService();
