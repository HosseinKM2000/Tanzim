import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { PlusIcon } from "@radix-ui/react-icons";
import { useNavigate } from "@tanstack/react-router";

import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { useAuth } from "@/shared/auth/use-auth";
import {
  QUICK_ACTIONS,
  filterQuickActions,
  type QuickActionItem,
  type QuickActionRoute,
} from "./quick-actions.config";
import { QuickActionsSheet } from "./quick-actions-sheet";

export type QuickActionsProps = {
  desktop?: boolean;
  items?: readonly QuickActionItem[];
  featureFlags?: Record<string, boolean>;
};

export function QuickActions({
  desktop = false,
  items = QUICK_ACTIONS,
  featureFlags,
}: QuickActionsProps) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const access = useEntitlementAccess();
  const { user } = useAuth();

  const visibleActions = useMemo(
    () => filterQuickActions(items, { user, access, featureFlags }),
    [items, user, access, featureFlags],
  );

  const handleNavigate = (route: QuickActionRoute, action: QuickActionItem) => {
    void navigate({
      to: route,
      ...(action.search ? { search: action.search as never } : {}),
    });
  };

  return (
    <>
      <button
        type="button"
        aria-label="عملیات سریع"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-spotlight-id={desktop ? "primary-quick-action" : undefined}
        data-testid={desktop ? "desktop-quick-actions-trigger" : "quick-actions-trigger"}
        onClick={() => setOpen((prev) => !prev)}
        className={
          desktop
            ? "desktop-sidebar-add active:scale-95 transition-transform duration-150"
            : "app-bottom-navigation-add relative min-w-0"
        }
      >
        <span
          className={
            desktop
              ? "inline-flex items-center justify-center"
              : "app-bottom-navigation-add-button"
          }
          data-spotlight-id={desktop ? undefined : "primary-quick-action"}
          aria-hidden="true"
        >
          {desktop ? (
            <Plus size={20} strokeWidth={2.5} className="transition-transform duration-200" aria-hidden={true} />
          ) : (
            <PlusIcon width={32} height={32} aria-hidden={true} />
          )}
        </span>
        {desktop && <span className="desktop-sidebar-label">عملیات سریع</span>}
      </button>

      <QuickActionsSheet
        open={open}
        onOpenChange={setOpen}
        actions={visibleActions}
        onNavigate={handleNavigate}
        featureFlags={featureFlags}
      />
    </>
  );
}
