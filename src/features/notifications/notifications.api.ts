import { apiFetch } from "@/shared/api/client";

export type NotificationKind = "info" | "success" | "warning" | "promo";

export type UserNotificationItem = {
  id: number;
  title: string;
  body: string;
  kind: NotificationKind;
  action_url: string | null;
  action_label: string | null;
  is_broadcast: boolean;
  is_read: boolean;
  created_at: string | null;
  expires_at: string | null;
};

export type AdminNotificationItem = {
  id: number;
  user_id: number | null;
  target_label: string;
  title: string;
  body: string;
  kind: NotificationKind;
  action_url: string | null;
  action_label: string | null;
  read_count: number;
  created_at: string | null;
  expires_at: string | null;
};

export type SendNotificationPayload = {
  title: string;
  body: string;
  kind: NotificationKind;
  action_url?: string | null;
  action_label?: string | null;
  broadcast: boolean;
  user_ids: number[];
  expires_in_days?: number | null;
};

export type PushConfig = {
  enabled: boolean;
  public_key: string | null;
};

export type PushSubscriptionPayload = {
  endpoint: string;
  p256dh: string;
  auth: string;
  device_fingerprint: string;
};

export const notificationsApi = {
  listMine(unreadOnly = true) {
    const qs = unreadOnly ? "?unread_only=true" : "";
    return apiFetch<{ items: UserNotificationItem[]; unread_count: number }>(`/notifications/me${qs}`);
  },
  markRead(id: number) {
    return apiFetch<{ ok: boolean; id: number }>(`/notifications/${id}/read`, { method: "POST" });
  },
  markAllRead() {
    return apiFetch<{ ok: boolean; marked: number }>("/notifications/read-all", { method: "POST" });
  },
  pushConfig() {
    return apiFetch<PushConfig>("/notifications/push/config");
  },
  savePushSubscription(payload: PushSubscriptionPayload) {
    return apiFetch<{ ok: boolean }>("/notifications/push/subscription", {
      method: "PUT",
      json: payload,
    });
  },
  adminList(limit = 50) {
    return apiFetch<{ items: AdminNotificationItem[] }>(`/admin/notifications?limit=${limit}`);
  },
  adminSend(payload: SendNotificationPayload) {
    return apiFetch<{ ok: boolean; created_count: number; ids: number[] }>("/admin/notifications", {
      method: "POST",
      json: payload,
    });
  },
  adminDelete(id: number) {
    return apiFetch<{ ok: boolean; id: number }>(`/admin/notifications/${id}`, { method: "DELETE" });
  },
};
