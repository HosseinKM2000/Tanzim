import { describe, expect, it } from "vitest";
import type { User } from "@/features/auth/types";
import {
  managementNavigationItems,
  primaryNavigationItems,
  settingsNavigationItems,
  toolsNavigationItems,
  visibleNavigationItems,
} from "@/features/app/layout/navigation-items";
import {
  contextualBackFallback,
  contextualSection,
} from "@/shared/lib/navigation/contextual-back";
import { isPrimaryNavigationActive } from "@/shared/lib/navigation/is-path-active";

const standardUser: User = {
  id: 1,
  first_name: "Test",
  last_name: "User",
  username: "test-user",
  email: null,
  phone: null,
  industry_id: null,
  plan: "free",
  is_active: true,
  is_admin: false,
  role: "USER",
  is_system_admin: false,
  subscription_started_at: null,
  subscription_expires_at: null,
  created_at: "2026-01-01T00:00:00Z",
};

describe("navigation metadata", () => {
  it.each(["/inventory/list", "/inventory/add", "/inventory/edit"])(
    "keeps Products active on %s",
    (pathname) => {
      expect(isPrimaryNavigationActive(pathname, "/inventory/list")).toBe(true);
    },
  );

  it("keeps Settings in primary navigation and Management out of the bottom menu", () => {
    expect(primaryNavigationItems(standardUser).map((item) => item.to)).toEqual([
      "/dashboard",
      "/inventory/list",
      "/tools",
      "/setting",
    ]);
    expect(primaryNavigationItems({ ...standardUser, role: "ADMIN" }).map((item) => item.to)).toEqual([
      "/dashboard",
      "/inventory/list",
      "/tools",
      "/setting",
    ]);
  });

  it("separates personal subscription, tools, and administrative destinations", () => {
    expect(settingsNavigationItems.map((item) => item.to)).toEqual([
      "/setting/subscription",
      "/setting/profile",
      "/setting/profiles",
      "/setting/appearance",
      "/setting/security",
      "/setting/industry",
      "/setting/products",
      "/setting/personnel",
      "/setting/roles",
      "/setting/sync",
      "/setting/backup",
      "/setting/permissions",
      "/setting/update",
      "/setting/support",
    ]);
    expect(visibleNavigationItems(settingsNavigationItems, { ...standardUser, is_store_owner: true })[0]?.to).toBe("/setting/subscription");
    expect(toolsNavigationItems.map((item) => item.to)).toEqual([
      "/tools/invoices",
      "/tools/counterparties",
      "/tools/activity",
      "/tools/help",
      "/tools/import",
      "/tools/export",
      "/tools/labels",
      "/tools/categories",
      "/tools/catalog",
      "/tools/recovery",
    ]);
    expect(managementNavigationItems.map((item) => item.to)).toContain("/management/subscriptions");
    expect(managementNavigationItems.map((item) => item.to)).toContain("/management/config");
    expect(managementNavigationItems.map((item) => item.to)).toContain("/management/stores");
    expect(managementNavigationItems.map((item) => item.to)).toContain("/management/logs");
    expect(managementNavigationItems.map((item) => item.to)).toContain("/management/ai-usage");
    expect(visibleNavigationItems(managementNavigationItems, standardUser)).toEqual([]);
    expect(visibleNavigationItems(managementNavigationItems, { ...standardUser, is_admin: true })).toHaveLength(9);
    const administrator = { ...standardUser, is_admin: true, role: "ADMIN" as const, is_store_owner: false };
    expect(visibleNavigationItems(settingsNavigationItems, administrator).map((item) => item.to)).toContain("/setting/personnel");
    expect(visibleNavigationItems(settingsNavigationItems, administrator).map((item) => item.to)).toContain("/setting/roles");
    expect(visibleNavigationItems(toolsNavigationItems, administrator).map((item) => item.to)).toContain("/tools/activity");
    const toolRoutes = toolsNavigationItems.map((item) => item.to);
    expect(toolRoutes).not.toContain("/tools/scanner");
    expect(toolRoutes.indexOf("/tools/export")).toBe(toolRoutes.indexOf("/tools/import") + 1);
  });
});

describe("contextual page-guide back navigation", () => {
  it.each([
    ["/setting", "settings"],
    ["/setting/profile", "settings"],
    ["/tools", "tools"],
    ["/tools/export", "tools"],
    ["/dashboard", null],
    ["/management", "management"],
    ["/management/users", "management"],
  ])("scopes %s to %s", (pathname, section) => {
    expect(contextualSection(pathname)).toBe(section);
  });

  it.each([
    ["/setting", "/dashboard"],
    ["/setting/security", "/setting"],
    ["/tools", "/dashboard"],
    ["/tools/recovery", "/tools"],
    ["/management", "/dashboard"],
    ["/management/catalogs", "/management"],
  ])("provides a deterministic fallback from %s", (pathname, fallback) => {
    expect(contextualBackFallback(pathname)).toBe(fallback);
  });
});
