import type { DevicePermissionId, DevicePermissionStatus } from "@/shared/permissions/permission-manager";

export type NotificationSeverity = "critical" | "warning" | "info";
export type InventoryNotificationKind = "out_of_stock" | "urgent_purchase" | "low_stock";

export type InventoryNotification = {
  id: string;
  productId: number;
  productName: string;
  kind: InventoryNotificationKind;
  severity: NotificationSeverity;
  title: string;
  description: string;
  context: string;
};

export type BackupNotificationKind =
  | "backup_not_configured"
  | "backup_permission_required"
  | "backup_failed"
  | "backup_manual_required";

export type BackupNotification = {
  id: string;
  kind: BackupNotificationKind;
  severity: NotificationSeverity;
  title: string;
  description: string;
  context: string;
  route: "/setting/backup";
};

export type UpdateNotification = {
  id: "app-update-ready";
  kind: "app_update_ready";
  severity: "info" | "warning" | "critical";
  title: string;
  description: string;
  context: string;
  route: "/setting/update";
};

export type ProfileNotification = {
  id: "profile-completion";
  kind: "profile_completion";
  severity: "info";
  title: string;
  description: string;
  context: string;
  route: "/setting/profile";
};

export type PermissionNotification = {
  id: `permission-${DevicePermissionId}`;
  kind: "permission_required";
  severity: "warning" | "info";
  permissionId: DevicePermissionId;
  permissionStatus: DevicePermissionStatus;
  title: string;
  description: string;
  context: string;
  deniedGuide: string;
};

export type ShagerdRecommendationNotification = {
  id: "shagerd-recommendation";
  kind: "shagerd_recommendation";
  severity: "info";
  title: string;
  description: string;
  context: string;
  externalUrl: string;
};

export type SubscriptionNotification = {
  id: string;
  kind: "subscription_expiry" | "subscription_capacity";
  severity: "warning" | "critical";
  title: string;
  description: string;
  context: string;
  route: "/setting/subscription";
  renew?: true;
};

export type BelowCostNotification = {
  id: "below-cost-review";
  kind: "below_cost_review";
  severity: "warning";
  count: number;
  title: string;
  description: string;
  context: string;
  route: "/dashboard/products/below-cost";
};

export type AppNotification =
  | InventoryNotification
  | BelowCostNotification
  | BackupNotification
  | UpdateNotification
  | ProfileNotification
  | SubscriptionNotification
  | PermissionNotification
  | ShagerdRecommendationNotification;
