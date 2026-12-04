import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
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
        data-testid={desktop ? "desktop-quick-actions-trigger" : "quick-actions-trigger"}
        onClick={() => setOpen((prev) => !prev)}
        className={
          desktop
            ? "desktop-sidebar-add active:scale-95 transition-transform duration-150"
            : "app-bottom-navigation-add relative flex min-w-0 items-center justify-center"
        }
      >
        <span
          className={
            desktop
              ? "inline-flex items-center justify-center"
              : "app-bottom-navigation-add-button inline-flex h-16 w-16 items-center justify-center rounded-full ring-4 ring-white dark:ring-zinc-950 transition-transform duration-150 active:scale-95"
          }
          aria-hidden="true"
        >
          <Plus
            size={desktop ? 20 : 30}
            strokeWidth={2.5}
            className={`transition-transform duration-200 ${open && !desktop ? "rotate-45" : ""}`}
            aria-hidden={true}
          />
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
