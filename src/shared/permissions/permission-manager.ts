import { toast } from "sonner";
import { webPushService } from "@/features/notifications/services/web-push.service";

export type DevicePermissionId = "notifications" | "camera" | "persistent_storage";

export type DevicePermissionStatus =
  | "not_requested"
  | "granted"
  | "denied"
  | "prompt"
  | "unsupported"
  | "restricted"
  | "unknown";

export type PermissionDescriptor = {
  id: DevicePermissionId;
  title: string;
  benefit: string;
  featureName: string;
  deniedGuide: string;
  status: DevicePermissionStatus;
  dismissed: boolean;
};

export type PermissionSnapshot = {
  permissions: Record<DevicePermissionId, PermissionDescriptor>;
  onboardingDismissed: boolean;
  initialized: boolean;
};

const STORAGE_KEY = "tanzim-device-permissions-v1";

type PersistedDevicePrefs = {
  onboardingDismissed?: boolean;
  dismissedIds?: Partial<Record<DevicePermissionId, boolean>>;
  requestedIds?: Partial<Record<DevicePermissionId, boolean>>;
};

const PERMISSION_META: Record<
  DevicePermissionId,
  Omit<PermissionDescriptor, "status" | "dismissed">
> = {
  notifications: {
    id: "notifications",
    title: "اعلان‌های دستگاه",
    featureName: "هشدارهای موجودی، بروزرسانی و یادآوری‌های کسب‌وکار",
    benefit: "برای دریافت هشدار اتمام موجودی کالاها و اطلاع‌رسانی‌های مهم روی همین دستگاه.",
    deniedGuide:
      "در تنظیمات مرورگر یا گوشی، بخش دسترسی‌های سایت (Site Settings > Notifications) را باز کرده و اعلان‌ها را برای تنظیم مجاز کنید.",
  },
  camera: {
    id: "camera",
    title: "دسترسی به دوربین",
    featureName: "اسکنر بارکد و ثبت تصویر فاکتور",
    benefit: "برای اسکن سریع بارکد کالاها و عکاسی از فاکتورهای کاغذی بدون نیاز به بارکدخوان.",
    deniedGuide:
      "در تنظیمات مرورگر (آیکون قفل کنار آدرس سایت > Permissions > Camera) یا تنظیمات گوشی، دسترسی دوربین را فعال کنید.",
  },
  persistent_storage: {
    id: "persistent_storage",
    title: "فضای ذخیره‌سازی پایدار",
    featureName: "حفظ داده‌های آفلاین و کاتالوگ محلی",
    benefit: "احتمال پاک شدن داده‌های آفلاین و صف همگام‌سازی توسط مرورگر هنگام کمبود حافظه را کاهش می‌دهد.",
    deniedGuide:
      "مرورگر به‌طور خودکار این دسترسی را مدیریت می‌کند؛ نصب نسخه PWA یا استفاده مداوم از برنامه به پایداری حافظه کمک می‌کند.",
  },
};

function readPrefs(): PersistedDevicePrefs {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedDevicePrefs;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writePrefs(prefs: PersistedDevicePrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage failures in restricted private modes.
  }
}

function mapPermissionApiState(state: PermissionState): DevicePermissionStatus {
  if (state === "granted") return "granted";
  if (state === "denied") return "denied";
  return "prompt";
}

async function detectNotificationStatus(wasRequested: boolean): Promise<DevicePermissionStatus> {
  if (typeof window === "undefined" || typeof Notification === "undefined") {
    return "unsupported";
  }
  if (!window.isSecureContext) {
    return "restricted";
  }
  const perm = Notification.permission;
  if (perm === "granted") return "granted";
  if (perm === "denied") return "denied";

  if (navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({ name: "notifications" as PermissionName });
      return mapPermissionApiState(status.state);
    } catch {
      // Fall back to Notification.permission === "default".
    }
  }
  return wasRequested ? "prompt" : "not_requested";
}

async function detectCameraStatus(wasRequested: boolean): Promise<DevicePermissionStatus> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return "unsupported";
  }
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return "restricted";
  }
  if (navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({ name: "camera" as PermissionName });
      if (status.state === "granted") return "granted";
      if (status.state === "denied") return "denied";
      return wasRequested ? "prompt" : "not_requested";
    } catch {
      // Safari / Firefox do not always support permissions.query({ name: "camera" }).
      return "unknown";
    }
  }
  return "unknown";
}

async function detectPersistentStorageStatus(wasRequested: boolean): Promise<DevicePermissionStatus> {
  if (typeof navigator === "undefined" || !navigator.storage?.persisted) {
    return "unsupported";
  }
  try {
    const persisted = await navigator.storage.persisted();
    if (persisted) return "granted";
    if (!navigator.storage.persist) return "unsupported";
    return wasRequested ? "prompt" : "not_requested";
  } catch {
    return "unknown";
  }
}

class PermissionManager {
  private listeners = new Set<() => void>();
  private snapshot: PermissionSnapshot;
  private lifecycleBound = false;
  private refreshing: Promise<PermissionSnapshot> | null = null;

  constructor() {
    const prefs = readPrefs();
    this.snapshot = {
      initialized: false,
      onboardingDismissed: Boolean(prefs.onboardingDismissed),
      permissions: {
        notifications: {
          ...PERMISSION_META.notifications,
          status: "unknown",
          dismissed: Boolean(prefs.dismissedIds?.notifications),
        },
        camera: {
          ...PERMISSION_META.camera,
          status: "unknown",
          dismissed: Boolean(prefs.dismissedIds?.camera),
        },
        persistent_storage: {
          ...PERMISSION_META.persistent_storage,
          status: "unknown",
          dismissed: Boolean(prefs.dismissedIds?.persistent_storage),
        },
      },
    };
  }

  private emit() {
    this.listeners.forEach((listener) => listener());
  }

  private bindLifecycle() {
    if (this.lifecycleBound || typeof window === "undefined") return;
    this.lifecycleBound = true;

    const recheck = () => {
      void this.refreshStatuses();
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") recheck();
    });
  }

  getSnapshot(): PermissionSnapshot {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.bindLifecycle();
    this.listeners.add(listener);
    if (!this.snapshot.initialized) {
      void this.refreshStatuses();
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  async refreshStatuses(): Promise<PermissionSnapshot> {
    if (this.refreshing) return this.refreshing;

    this.refreshing = (async () => {
      const prefs = readPrefs();
      const req = prefs.requestedIds ?? {};
      const [notifStatus, camStatus, storageStatus] = await Promise.all([
        detectNotificationStatus(Boolean(req.notifications)),
        detectCameraStatus(Boolean(req.camera)),
        detectPersistentStorageStatus(Boolean(req.persistent_storage)),
      ]);

      this.snapshot = {
        initialized: true,
        onboardingDismissed: Boolean(prefs.onboardingDismissed),
        permissions: {
          notifications: {
            ...PERMISSION_META.notifications,
            status: notifStatus,
            dismissed: notifStatus === "granted" ? false : Boolean(prefs.dismissedIds?.notifications),
          },
          camera: {
            ...PERMISSION_META.camera,
            status: camStatus,
            dismissed: camStatus === "granted" ? false : Boolean(prefs.dismissedIds?.camera),
          },
          persistent_storage: {
            ...PERMISSION_META.persistent_storage,
            status: storageStatus,
            dismissed: storageStatus === "granted" ? false : Boolean(prefs.dismissedIds?.persistent_storage),
          },
        },
      };
      this.emit();
      if (notifStatus === "granted") {
        void webPushService.syncSubscription().catch(() => undefined);
      }
      return this.snapshot;
    })().finally(() => {
      this.refreshing = null;
    });

    return this.refreshing;
  }

  async requestPermission(id: DevicePermissionId): Promise<DevicePermissionStatus> {
    const prefs = readPrefs();
    const requestedIds = { ...(prefs.requestedIds ?? {}), [id]: true };
    const dismissedIds = { ...(prefs.dismissedIds ?? {}) };
    writePrefs({ ...prefs, requestedIds });

    let nextStatus: DevicePermissionStatus = "unknown";

    if (id === "notifications") {
      if (typeof Notification === "undefined") {
        nextStatus = "unsupported";
      } else if (!window.isSecureContext) {
        nextStatus = "restricted";
      } else {
        try {
          const result = await Notification.requestPermission();
          nextStatus = result === "granted" ? "granted" : result === "denied" ? "denied" : "prompt";
        } catch {
          nextStatus = "unknown";
        }
      }
    } else if (id === "camera") {
      if (!navigator.mediaDevices?.getUserMedia) {
        nextStatus = "unsupported";
      } else if (!window.isSecureContext) {
        nextStatus = "restricted";
      } else {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: "environment" } },
          });
          stream.getTracks().forEach((track) => track.stop());
          nextStatus = "granted";
        } catch (err) {
          const name = err instanceof DOMException ? err.name : "";
          if (name === "NotAllowedError" || name === "PermissionDeniedError") {
            nextStatus = "denied";
          } else if (name === "NotFoundError" || name === "OverconstrainedError") {
            nextStatus = "unsupported";
          } else {
            nextStatus = "unknown";
          }
        }
      }
    } else if (id === "persistent_storage") {
      if (!navigator.storage?.persist) {
        nextStatus = "unsupported";
      } else {
        try {
          const granted = await navigator.storage.persist();
          nextStatus = granted ? "granted" : "prompt";
        } catch {
          nextStatus = "unknown";
        }
      }
    }

    if (nextStatus === "granted") {
      dismissedIds[id] = false;
      toast.success(`دسترسی «${PERMISSION_META[id].title}» فعال شد.`);
      if (id === "notifications") {
        void webPushService.syncSubscription().catch(() => {
          toast.warning("دسترسی اعلان فعال شد، اما اتصال اعلان‌های خارج برنامه کامل نشد؛ بعداً دوباره تلاش می‌شود.");
        });
      }
    } else if (nextStatus === "denied") {
      dismissedIds[id] = true;
      toast.warning(`دسترسی «${PERMISSION_META[id].title}» مسدود است؛ می‌توانید از تنظیمات مرورگر آن را فعال کنید.`);
    } else if (nextStatus === "unsupported" || nextStatus === "restricted") {
      toast.info(`این مرورگر یا محیط از دسترسی «${PERMISSION_META[id].title}» پشتیبانی نمی‌کند.`);
    } else {
      dismissedIds[id] = true;
      toast.info(`درخواست «${PERMISSION_META[id].title}» تکمیل نشد و در مرکز اعلان‌ها باقی می‌ماند.`);
    }

    writePrefs({ ...prefs, requestedIds, dismissedIds });
    await this.refreshStatuses();
    return nextStatus;
  }

  dismissPermission(id: DevicePermissionId): void {
    const prefs = readPrefs();
    const dismissedIds = { ...(prefs.dismissedIds ?? {}), [id]: true };
    writePrefs({ ...prefs, dismissedIds });
    this.snapshot = {
      ...this.snapshot,
      permissions: {
        ...this.snapshot.permissions,
        [id]: { ...this.snapshot.permissions[id], dismissed: true },
      },
    };
    this.emit();
  }

  dismissOnboarding(): void {
    const prefs = readPrefs();
    const dismissedIds = { ...(prefs.dismissedIds ?? {}) };
    for (const key of Object.keys(this.snapshot.permissions) as DevicePermissionId[]) {
      const p = this.snapshot.permissions[key];
      if (p.status === "not_requested" || p.status === "prompt" || p.status === "unknown" || p.status === "denied") {
        dismissedIds[key] = true;
      }
    }
    writePrefs({ ...prefs, onboardingDismissed: true, dismissedIds });
    this.snapshot = {
      ...this.snapshot,
      onboardingDismissed: true,
      permissions: {
        notifications: { ...this.snapshot.permissions.notifications, dismissed: Boolean(dismissedIds.notifications) },
        camera: { ...this.snapshot.permissions.camera, dismissed: Boolean(dismissedIds.camera) },
        persistent_storage: {
          ...this.snapshot.permissions.persistent_storage,
          dismissed: Boolean(dismissedIds.persistent_storage),
        },
      },
    };
    this.emit();
  }
}

export const permissionManager = new PermissionManager();
