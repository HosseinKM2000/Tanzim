import { fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUpdateSnapshot } from "@/features/app-update/types";
import currentRelease from "../../public/app-release.json";

const mocks = vi.hoisted(() => ({
  update: null as AppUpdateSnapshot | null,
  canUse: vi.fn(),
  check: vi.fn(),
  activate: vi.fn(),
  reload: vi.fn(),
}));

vi.mock("@/features/app-update/hooks/use-app-update", () => ({ useAppUpdate: () => mocks.update }));
vi.mock("@/features/app-update/services/app-update.service", () => ({
  appUpdateService: { checkForUpdate: mocks.check, activateUpdate: mocks.activate, reloadUpdate: mocks.reload },
}));
vi.mock("@/shared/access/use-entitlement", () => ({
  useEntitlementAccess: () => ({ requiresOnlineVerification: false }),
}));
vi.mock("@/shared/access/access-state", () => ({ accessState: { canUse: mocks.canUse } }));
vi.mock("@/features/app/layout/page-guide", () => ({
  PageGuide: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { AppUpdatePage } from "@/features/app-update/components/app-update-page";

describe("app update settings", () => {
  beforeEach(() => {
    mocks.canUse.mockReset();
    mocks.canUse.mockImplementation((capability: string) => capability === "inventory.write");
    mocks.update = {
      status: "ready",
      currentVersion: "0.11.0",
      currentBuildId: "0.11.0-test",
      release: {
        version: "0.12.0",
        released_at: "2026-10-21T00:00:00+03:30",
        title: "نسخه تازه تنظیم",
        summary: "بهبودهای تازه",
        features: [
          { title: "موجودی", description: "کنترل موجودی", capability: "inventory.write" },
          { title: "بارکد", description: "مدیریت بارکد", capability: "barcode.manage" },
        ],
      },
      lastCheckedAt: "2026-10-21T00:00:00+03:30",
      canInstall: true,
      error: null,
    };
  });

  it("shows the ready release and evaluates features against verified subscription access", () => {
    render(<Theme><AppUpdatePage /></Theme>);
    expect(screen.getByRole("heading", { name: "بروزرسانی برنامه" })).toBeInTheDocument();
    expect(screen.getByText("۰.۱۱.۰")).toBeInTheDocument();
    expect(screen.getByText("۰.۱۲.۰")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /نصب نسخه جدید/ })).toBeEnabled();
    expect(screen.getByText("فعال در طرح شما")).toBeInTheDocument();
    expect(screen.getByText("نیازمند طرح بالاتر")).toBeInTheDocument();
  });

  it("offers an enabled reload when another tab already activated the new build", () => {
    mocks.update = {
      ...mocks.update!,
      status: "deferred",
      canInstall: false,
      reloadRequired: true,
      error: "نسخه جدید در تب دیگری فعال شد. پس از ذخیره کارهای این تب، آن را بازنشانی کنید.",
    };
    render(<Theme><AppUpdatePage /></Theme>);
    const reload = screen.getByRole("button", { name: /بازنشانی برنامه/ });
    expect(reload).toBeEnabled();
    expect(screen.queryByRole("button", { name: /نصب نسخه جدید/ })).not.toBeInTheDocument();
    fireEvent.click(reload);
    expect(mocks.reload).toHaveBeenCalledOnce();
  });

  it("shows notes for the active build before a remote release has been fetched", () => {
    mocks.update = { ...mocks.update!, currentVersion: currentRelease.version, release: null };
    render(<Theme><AppUpdatePage /></Theme>);
    expect(screen.getByText("قابلیت‌ها و بهبودهای نسخه فعال")).toBeInTheDocument();
    expect(screen.getByText(currentRelease.title)).toBeInTheDocument();
    expect(screen.getByText(currentRelease.features[0].title)).toBeInTheDocument();
  });
});
