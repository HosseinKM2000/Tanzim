import { useSyncExternalStore } from "react";
import { permissionManager } from "./permission-manager";

export function usePermissionManager() {
  return useSyncExternalStore(
    (listener) => permissionManager.subscribe(listener),
    () => permissionManager.getSnapshot(),
    () => permissionManager.getSnapshot(),
  );
}
