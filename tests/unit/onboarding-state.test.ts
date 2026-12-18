import { describe, expect, it } from "vitest";
import { isOperationalShellReady, requiresIndustrySetup } from "@/shared/auth/onboarding-state";
import type { User } from "@/features/auth/types";

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 1,
    first_name: "علی",
    last_name: "محمدی",
    username: "ali",
    email: null,
    phone: "09123456789",
    industry_id: 2,
    plan: "free",
    is_active: true,
    is_admin: false,
    role: "USER",
    is_system_admin: false,
    subscription_started_at: null,
    subscription_expires_at: null,
    created_at: "2026-12-01T00:00:00Z",
    is_store_owner: true,
    ...overrides,
  };
}

describe("TZM-PRELAUNCH-FIX-027 onboarding & navigation guard", () => {
  it("hides operational navigation on auth, legal, and industry onboarding routes", () => {
    const completedUser = makeUser({ industry_id: 3 });

    for (const pathname of ["/auth/login", "/auth/register", "/auth/recovery", "/legal/privacy", "/industry", "/industry/", "/"]) {
      expect(
        isOperationalShellReady({
          isAuthenticated: true,
          loading: false,
          user: completedUser,
          pathname,
        }),
      ).toBe(false);
    }
  });

  it("hides operational navigation while auth is loading, unauthenticated, or user is null", () => {
    const completedUser = makeUser({ industry_id: 3 });

    expect(isOperationalShellReady({ isAuthenticated: false, loading: false, user: null, pathname: "/dashboard" })).toBe(false);
    expect(isOperationalShellReady({ isAuthenticated: true, loading: true, user: completedUser, pathname: "/dashboard" })).toBe(false);
    expect(isOperationalShellReady({ isAuthenticated: true, loading: false, user: null, pathname: "/dashboard" })).toBe(false);
  });

  it("blocks operational navigation when store owner has not completed industry setup", () => {
    const incompleteOwner = makeUser({ industry_id: null, is_store_owner: true });

    expect(requiresIndustrySetup(incompleteOwner)).toBe(true);
    expect(
      isOperationalShellReady({
        isAuthenticated: true,
        loading: false,
        user: incompleteOwner,
        pathname: "/dashboard",
      }),
    ).toBe(false);
  });

  it("enables operational navigation for completed owners, staff, and admins", () => {
    const completedOwner = makeUser({ industry_id: 5, is_store_owner: true });
    const staffMember = makeUser({ industry_id: null, is_store_owner: false });
    const adminUser = makeUser({ industry_id: null, is_admin: true, role: "ADMIN" });

    expect(requiresIndustrySetup(completedOwner)).toBe(false);
    expect(requiresIndustrySetup(staffMember)).toBe(false);
    expect(requiresIndustrySetup(adminUser)).toBe(false);

    for (const user of [completedOwner, staffMember, adminUser]) {
      expect(
        isOperationalShellReady({
          isAuthenticated: true,
          loading: false,
          user,
          pathname: "/dashboard",
        }),
      ).toBe(true);
    }
  });
});
