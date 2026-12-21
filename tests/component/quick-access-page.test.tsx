import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/features/auth/types";

const state = vi.hoisted(() => ({
  online: true,
  user: null as User | null,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...props}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ history: { canGoBack: () => false, back: vi.fn() } }),
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: "/tools" } }),
}));

vi.mock("@/shared/auth/use-auth", () => ({
  useAuth: () => ({ user: state.user }),
}));

vi.mock("@/shared/lib/infrastructure/sync/use-sync-status", () => ({
  useOnline: () => state.online,
}));

import { QuickAccessPage } from "@/features/app/layout/quick-access-page";
import {
  managementNavigationItems,
  settingsNavigationItems,
  toolsNavigationItems,
} from "@/features/app/layout/navigation-items";
import { CubeIcon } from "@radix-ui/react-icons";

const user: User = {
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

describe("quick-access navigation", () => {
  beforeEach(() => {
    state.user = user;
    state.online = true;
  });

  it("renders semantic links to dedicated Settings pages", () => {
    render(
      <QuickAccessPage
        title="تنظیمات"
        description="تنظیمات حساب"
        items={settingsNavigationItems}
      />,
    );

    expect(screen.getByRole("navigation", { name: "تنظیمات" })).toBeVisible();
    expect(screen.getByRole("link", { name: /پروفایل اطلاعات حساب/ })).toHaveAttribute("href", "/setting/profile");
    expect(screen.getByRole("link", { name: /امنیت/ })).toHaveAttribute("href", "/setting/security");
    expect(screen.getByRole("link", { name: /اشتراک/ })).toHaveAttribute("href", "/setting/subscription");
    expect(screen.getByRole("link", { name: /همگام‌سازی/ })).toHaveAttribute("href", "/setting/sync");
    expect(screen.getByRole("link", { name: /نقش‌ها/ })).toHaveAttribute("href", "/setting/roles");
  });

  it("renders top content before the section navigation", () => {
    render(
      <QuickAccessPage
        title="تنظیمات"
        description="تنظیمات حساب"
        items={settingsNavigationItems}
        topContent={<div data-testid="settings-banner">بنر اشتراک</div>}
      />,
    );

    const banner = screen.getByTestId("settings-banner");
    const navigation = screen.getByRole("navigation", { name: "تنظیمات" });
    expect(banner.compareDocumentPosition(navigation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("hides admin entries from standard users and exposes them to administrators", () => {
    const { rerender } = render(
      <QuickAccessPage title="مدیریت" description="مدیریت سامانه" items={managementNavigationItems} />,
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);

    state.user = { ...user, role: "ADMIN" };
    rerender(
      <QuickAccessPage title="مدیریت" description="مدیریت سامانه" items={managementNavigationItems} />,
    );
    expect(screen.getByRole("link", { name: /مدیریت اشتراک‌ها/ })).toHaveAttribute(
      "href",
      "/management/subscriptions",
    );
  });

  it("keeps navigation available offline and exposes concise context for each destination", () => {
    state.online = false;
    render(
      <QuickAccessPage
        title="تنظیمات"
        description="تنظیمات حساب"
        items={settingsNavigationItems}
      />,
    );

    expect(screen.queryByText("نیازمند اینترنت")).not.toBeInTheDocument();
    expect(screen.getByText("اطلاعات حساب و نام مجموعه")).toBeVisible();
    expect(screen.getAllByText("آنلاین").length).toBeGreaterThan(0);
    expect(screen.getAllByText("روی دستگاه").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /ظاهر/ })).toBeVisible();
  });

  it("marks visible tool cards as ordered guided-tour targets", () => {
    render(
      <QuickAccessPage
        title="ابزارها"
        description="ابزارهای فروشگاه"
        items={toolsNavigationItems}
        icon={CubeIcon}
        sectionTo="/tools"
      />,
    );

    expect(screen.getByRole("link", { name: /فعالیت مجموعه/ })).toHaveAttribute("data-spotlight-id", "tools-activity");
    expect(screen.getByRole("link", { name: /راهنمای برنامه/ })).toHaveAttribute("data-spotlight-id", "tools-help");
  });
});
