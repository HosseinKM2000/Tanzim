import { useProducts } from "@/features/app/inventory/mutations/use-products";
import { useBackupStatus } from "@/features/backup/hooks/use-backup-status";
import { useMemo } from "react";
import { notificationService } from "../services/notification.service";
import { useAppUpdate } from "@/features/app-update/hooks/use-app-update";
import { useMe } from "@/features/auth/mutations/use-register";
import { usePermissionManager } from "@/shared/permissions/use-permission-manager";
import { useSubscriptionUsage } from "@/features/subscription-experience/use-subscription-usage";
import { subscriptionNotifications } from "@/features/subscription-experience/subscription-notifications";

export function useNotifications() {
  const products = useProducts();
  const backupStatus = useBackupStatus();
  const appUpdate = useAppUpdate();
  const me = useMe();
  const permissionSnapshot = usePermissionManager();
  const subscription = useSubscriptionUsage();
  const otherNotifications = useMemo(
    () => [
      ...notificationService.derivePermissions(permissionSnapshot),
      ...notificationService.deriveBackup(backupStatus),
      ...notificationService.deriveUpdate(appUpdate),
      ...notificationService.deriveShagerdRecommendation(me.data),
      ...notificationService.deriveProfile(me.data),
      ...notificationService.derive(products.data ?? []),
    ],
    [appUpdate, backupStatus, me.data, permissionSnapshot, products.data],
  );
  const notifications = [...subscriptionNotifications(subscription), ...otherNotifications];

  return {
    notifications,
    count: notifications.length,
    isLoading: products.isLoading,
    isError: products.isError,
  };
}
