import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveGettingStartedRoadmap,
  readRoadmapPrefs,
  writeRoadmapPrefs,
} from "@/features/app/dashboard/services/getting-started-roadmap";
import type { User } from "@/features/auth/types";
import type { Product } from "@/features/app/inventory/types";

vi.mock("@/shared/access/access-state", () => ({
  accessState: {
    hasStorePermission: vi.fn((perm: string) => perm !== "forbidden.perm"),
    canUseTool: vi.fn(() => true),
  },
}));

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 10,
    store_id: 20,
    first_name: "کاربر",
    last_name: "تنظیم",
    username: "09120000000",
    email: null,
    phone: "09120000000",
    industry_id: 1,
    plan: "free",
    is_active: true,
    is_admin: false,
    role: "USER",
    is_system_admin: false,
    subscription_started_at: null,
    subscription_expires_at: null,
    created_at: "2026-12-04T00:00:00Z",
    is_store_owner: true,
    store_name: "کاربر تنظیم",
    ...overrides,
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    quantity: 5,
    price: 100000,
    ...overrides,
  } as Product;
}

describe("TZM-PRELAUNCH-FIX-002 getting started roadmap", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("identifies empty store and marks first incomplete step as recommended next", () => {
    const res = deriveGettingStartedRoadmap({
      user: makeUser(),
      products: [],
      categoriesCount: 0,
      invoicesCount: 0,
    });

    expect(res.isOperationallyEmpty).toBe(true);
    expect(res.completedCount).toBe(0);
    expect(res.steps[0]?.id).toBe("store_profile");
    expect(res.steps[0]?.isNext).toBe(true);
  });

  it("derives completion from real store data and advances next step", () => {
    const res = deriveGettingStartedRoadmap({
      user: makeUser({ first_name: "علی", store_name: "فروشگاه علی" }),
      products: [makeProduct({ quantity: 5 })],
      categoriesCount: 3,
      invoicesCount: 1,
    });

    expect(res.isOperationallyEmpty).toBe(false);
    expect(res.allCompleted).toBe(true);
    expect(res.progressPercent).toBe(100);
  });

  it("excludes owner-only steps for non-owner staff", () => {
    const res = deriveGettingStartedRoadmap({
      user: makeUser({ is_store_owner: false }),
      products: [],
      categoriesCount: 1,
      invoicesCount: 0,
    });

    expect(res.steps.some((s) => s.id === "store_profile")).toBe(false);
    expect(res.steps.some((s) => s.id === "backup_setup")).toBe(false);
  });

  it("partitions roadmap preferences per user and store", () => {
    writeRoadmapPrefs({ dismissed: true }, 10, 20);
    expect(readRoadmapPrefs(10, 20).dismissed).toBe(true);
    expect(readRoadmapPrefs(10, 21).dismissed).toBe(false);
  });
});
