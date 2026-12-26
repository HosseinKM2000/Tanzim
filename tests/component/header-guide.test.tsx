import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const guide = vi.hoisted(() => ({ start: vi.fn(), markUsed: vi.fn(), used: false }));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: "/tools" } }),
}));

vi.mock("@/shared/auth/use-auth", () => ({
  useAuth: () => ({ user: { id: 42, store_id: 84 } }),
}));

vi.mock("@/features/onboarding/guided-tour", () => ({
  startGuidedTour: guide.start,
  markGuidedTourLauncherUsed: guide.markUsed,
  hasUsedGuidedTourLauncher: () => guide.used,
}));

vi.mock("@/features/notifications/components/notification-panel", () => ({
  NotificationPanel: () => <button type="button">اعلان‌ها</button>,
}));

vi.mock("@/features/backup/components/backup-shortcut", () => ({
  BackupShortcut: () => <button type="button">پشتیبان</button>,
}));

vi.mock("@/features/subscription-experience/subscription-experience", () => ({
  SubscriptionRestrictionDialog: () => null,
}));

vi.mock("@/features/app/layout/connection-status", () => ({ default: () => <span>آنلاین</span> }));

import Header from "@/features/app/layout/header";

const appStyles = readFileSync(resolve("src/style/index.css"), "utf8");

describe("header guide launcher", () => {
  beforeEach(() => {
    guide.used = false;
    guide.start.mockReset();
    guide.markUsed.mockReset();
  });

  it("is a background-free rightmost icon that stops pulsing after its first click", () => {
    const { container } = render(<Header />);
    const button = screen.getByRole("button", { name: "راهنمای تعاملی این صفحه" });
    const actions = container.querySelector(".app-header-right");

    expect(actions?.lastElementChild).toBe(button);
    expect(button).toHaveAttribute("data-unused", "true");
    expect(button).toHaveClass("app-header-guide");
    expect(appStyles).toMatch(/\.app-header-guide\s*\{[^}]*color:\s*var\(--gray-11\)/s);
    expect(appStyles).toMatch(/@keyframes app-guide-golden-pulse\s*\{[^}]*color:\s*var\(--gray-11\)[^}]*\}[^}]*color:\s*var\(--color-secondary-4\)/s);

    fireEvent.click(button);

    expect(guide.markUsed).toHaveBeenCalledWith(42, 84);
    expect(guide.start).toHaveBeenCalledOnce();
    expect(button).toHaveAttribute("data-unused", "false");
  });
});
