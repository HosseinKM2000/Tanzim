import { beforeEach, describe, expect, it, vi } from "vitest";
import { notificationService } from "@/features/notifications/services/notification.service";
import { permissionManager, type PermissionSnapshot } from "@/shared/permissions/permission-manager";

function makeSnapshot(overrides: Partial<PermissionSnapshot> = {}): PermissionSnapshot {
  const base = permissionManager.getSnapshot();
  return {
    ...base,
    initialized: true,
    ...overrides,
  };
}

describe("TZM-PRELAUNCH-FIX-021 permission manager & persistent notifications", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("derives persistent non-duplicate notifications only for dismissed or denied supported permissions", () => {
    const snap = makeSnapshot();
    snap.permissions.notifications.status = "prompt";
    snap.permissions.notifications.dismissed = true;
    snap.permissions.camera.status = "denied";
    snap.permissions.camera.dismissed = false;
    snap.permissions.persistent_storage.status = "unsupported";
    snap.permissions.persistent_storage.dismissed = true;

    const list = notificationService.derivePermissions(snap);
    expect(list.map((i) => i.id)).toEqual(["permission-notifications", "permission-camera"]);
    expect(list.every((i) => i.kind === "permission_required")).toBe(true);
  });

  it("automatically removes permission reminder once real status becomes granted", () => {
    const snap = makeSnapshot();
    snap.permissions.notifications.status = "granted";
    snap.permissions.notifications.dismissed = false;
    snap.permissions.camera.status = "granted";
    snap.permissions.camera.dismissed = false;
    snap.permissions.persistent_storage.status = "granted";
    snap.permissions.persistent_storage.dismissed = false;

    expect(notificationService.derivePermissions(snap)).toEqual([]);
  });

  it("requests Notification permission only when invoked and updates real status", async () => {
    const requestPermission = vi.fn().mockResolvedValue("granted");
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    vi.stubGlobal("Notification", { permission: "default", requestPermission });

    const result = await permissionManager.requestPermission("notifications");
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(result).toBe("granted");

    vi.unstubAllGlobals();
  });
});
