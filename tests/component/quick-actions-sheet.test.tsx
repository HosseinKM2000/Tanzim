import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QUICK_ACTIONS,
  filterQuickActions,
  resolveQuickActionRoute,
  type QuickActionItem,
} from "@/features/app/layout/quick-actions.config";
import { QuickActionsSheet } from "@/features/app/layout/quick-actions-sheet";
import { QuickActions } from "@/features/app/layout/quick-actions";
import { subscribeAnalytics, type AnalyticsEvent } from "@/shared/lib/analytics/track";
import type { User } from "@/features/auth/types";

const mockNavigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
}));

const ownerUser: User = {
  id: 1,
  username: "owner",
  is_active: true,
  is_store_owner: true,
  store_id: 1,
  store_permissions: [
    "products.create",
    "products.view",
    "invoices.view",
    "invoices.post",
    "tools.import",
    "counterparties.view",
    "categories.manage",
  ],
} as User;

vi.mock("@/shared/auth/use-auth", () => ({
  useAuth: () => ({
    user: ownerUser,
    loading: false,
    isAuthenticated: true,
  }),
}));

vi.mock("@/shared/access/use-entitlement", () => ({
  useEntitlementAccess: () => ({
    status: "active",
    requiresOnlineVerification: false,
    entitlement: null,
  }),
}));

describe("QuickActionsSheet & config-driven filtering", () => {
  const analyticsEvents: AnalyticsEvent[] = [];
  let unsubscribe: (() => void) | null = null;

  beforeEach(() => {
    analyticsEvents.length = 0;
    mockNavigate.mockReset();
    unsubscribe = subscribeAnalytics((event) => {
      analyticsEvents.push(event);
    });
  });

  afterEach(() => {
    unsubscribe?.();
    unsubscribe = null;
  });

  it("opens from the central + button with RTL sheet, friendly header, and 2-column grid", () => {
    const customActions: QuickActionItem[] = [
      { ...QUICK_ACTIONS[0], permission: undefined, requiresWrite: false },
      { ...QUICK_ACTIONS[1], permission: undefined, capabilities: undefined },
    ];

    render(<QuickActions items={customActions} />);

    const trigger = screen.getByRole("button", { name: "عملیات سریع" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("data-spotlight-id");
    expect(trigger.querySelector(".app-bottom-navigation-add-button")).toHaveAttribute(
      "data-spotlight-id",
      "primary-quick-action",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("چه کاری انجام بدیم؟")).toBeInTheDocument();
    expect(screen.getByTestId("quick-actions-grid")).toHaveClass("grid-cols-2");
    expect(screen.getByTestId("quick-action-add-product")).toBeInTheDocument();
    expect(screen.getByTestId("quick-action-create-invoice")).toBeInTheDocument();
  });

  it("uses the complete quick-action button as the desktop spotlight target", () => {
    render(<QuickActions desktop items={[]} />);

    expect(screen.getByTestId("desktop-quick-actions-trigger")).toHaveAttribute(
      "data-spotlight-id",
      "primary-quick-action",
    );
  });

  it("closes via close button, backdrop click, Escape key, and downward drag", () => {
    const onOpenChange = vi.fn();
    const onNavigate = vi.fn();

    const { rerender } = render(
      <QuickActionsSheet
        open
        onOpenChange={onOpenChange}
        actions={QUICK_ACTIONS.slice(0, 2)}
        onNavigate={onNavigate}
      />,
    );

    const closeButton = screen.getByRole("button", { name: "بستن" });
    const handle = screen.getByTestId("quick-actions-drag-handle");
    // The drag surface captures the pointer, so it must not wrap the button.
    expect(handle).not.toContainElement(closeButton);
    fireEvent.click(closeButton);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    fireEvent.click(screen.getByTestId("quick-actions-backdrop"));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(handle, { clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 220, pointerId: 1 });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    rerender(
      <QuickActionsSheet
        open={false}
        onOpenChange={onOpenChange}
        actions={QUICK_ACTIONS.slice(0, 2)}
        onNavigate={onNavigate}
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes immediately, tracks analytics, navigates, and guards against double-taps", () => {
    const onOpenChange = vi.fn();
    const onNavigate = vi.fn();

    render(
      <QuickActionsSheet
        open
        onOpenChange={onOpenChange}
        actions={[QUICK_ACTIONS[0]]}
        onNavigate={onNavigate}
      />,
    );

    const card = screen.getByTestId("quick-action-add-product");
    fireEvent.click(card);
    fireEvent.click(card);

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith("/inventory/add", QUICK_ACTIONS[0]);
    expect(analyticsEvents).toHaveLength(1);
    expect(analyticsEvents[0]).toMatchObject({
      name: "quick_action",
      payload: { id: "add-product", route: "/inventory/add" },
    });
  });

  it("filters actions dynamically by permission, featureFlag, capabilities, and toolId (deny by default)", () => {
    const items: QuickActionItem[] = [
      { ...QUICK_ACTIONS[0] },
      {
        ...QUICK_ACTIONS.find((item) => item.id === "excel-import")!,
        id: "pilot-voice",
        label: "ثبت صوتی",
        featureFlag: "voice_quick_entry",
        permission: undefined,
      },
      {
        ...QUICK_ACTIONS.find((item) => item.id === "counterparties")!,
        id: "restricted-unknown",
        permission: "unknown.secret.permission",
      },
    ];

    const restricted = filterQuickActions(items, {
      user: { ...ownerUser, is_store_owner: false, store_permissions: ["products.create"] },
      featureFlags: { voice_quick_entry: false },
      hasPermission: (perm) => perm === "products.create",
      canWrite: () => true,
      canUseCapability: () => true,
      canUseTool: () => true,
    });

    expect(restricted.map((item) => item.id)).toEqual(["add-product"]);

    const withFlag = filterQuickActions(items, {
      user: ownerUser,
      featureFlags: { voice_quick_entry: true },
      hasPermission: (perm) => perm === "products.create",
      canWrite: () => true,
      canUseCapability: () => true,
      canUseTool: () => true,
    });

    expect(withFlag.map((item) => item.id)).toEqual(["add-product", "pilot-voice"]);
  });

  it("resolves pilotRoute when pilotFeatureFlag is enabled and tracks the resolved route", () => {
    const pilotAction: QuickActionItem = {
      ...QUICK_ACTIONS.find((item) => item.id === "low-stock")!,
      pilotRoute: "/dashboard/reports",
      pilotFeatureFlag: "financial_reports_v2",
    };

    expect(resolveQuickActionRoute(pilotAction, { financial_reports_v2: false })).toBe("/dashboard/products/low-stock");
    expect(resolveQuickActionRoute(pilotAction, { financial_reports_v2: true })).toBe("/dashboard/reports");

    const onOpenChange = vi.fn();
    const onNavigate = vi.fn();

    render(
      <QuickActionsSheet
        open
        onOpenChange={onOpenChange}
        actions={[pilotAction]}
        onNavigate={onNavigate}
        featureFlags={{ financial_reports_v2: true }}
      />,
    );

    fireEvent.click(screen.getByTestId("quick-action-low-stock"));

    expect(onNavigate).toHaveBeenCalledWith("/dashboard/reports", pilotAction);
    expect(analyticsEvents[0]).toMatchObject({
      name: "quick_action",
      payload: { id: "low-stock", route: "/dashboard/reports" },
    });
  });

  it("keeps the requested order and opens the camera tab directly", () => {
    expect(QUICK_ACTIONS.map(item => item.id)).toEqual([
      "add-product", "create-invoice", "excel-import", "camera-import", "categories", "add-label", "counterparties", "low-stock",
    ]);
    const camera = QUICK_ACTIONS.find(item => item.id === "camera-import")!;
    render(<QuickActions items={[{ ...camera, permission: undefined, toolId: undefined, requiresWrite: false }]} />);
    fireEvent.click(screen.getByRole("button", { name: "عملیات سریع" }));
    fireEvent.click(screen.getByRole("button", { name: "ورود با دوربین" }));
    expect(mockNavigate).toHaveBeenCalledWith({ to: "/tools/import", search: { method: "camera" } });
  });
});
