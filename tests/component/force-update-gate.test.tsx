import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUpdateSnapshot } from "@/features/app-update/types";

const mocks = vi.hoisted(() => ({
  update: null as AppUpdateSnapshot | null,
  check: vi.fn(),
  activate: vi.fn(),
  reload: vi.fn(),
}));

vi.mock("@/features/app-update/hooks/use-app-update", () => ({ useAppUpdate: () => mocks.update }));
vi.mock("@/features/app-update/services/app-update.service", () => ({
  releaseMatchesInstalled: () => false,
  appUpdateService: { checkForUpdate: mocks.check, activateUpdate: mocks.activate, reloadUpdate: mocks.reload },
}));

import { ForceUpdateGate } from "@/features/app-update/components/force-update-gate";

describe("force update gate", () => {
  beforeEach(() => {
    mocks.check.mockReset();
    mocks.activate.mockReset();
    mocks.reload.mockReset();
    mocks.update = {
      status: "deferred",
      currentVersion: "0.11.0",
      currentBuildId: "0.11.0-test",
      release: {
        version: "0.12.0",
        released_at: "2026-10-21T00:00:00+03:30",
        title: "نسخه تازه تنظیم",
        summary: "بهبودهای تازه",
        features: [],
        force: true,
        priority: "critical",
      },
      lastCheckedAt: "2026-10-21T00:00:00+03:30",
      canInstall: false,
      reloadRequired: true,
      error: "نسخه جدید در تب دیگری فعال شد. پس از ذخیره کارهای این تب، آن را بازنشانی کنید.",
    };
  });

  it("shows an enabled reload button instead of a blocked install when another tab activated the update", () => {
    render(<ForceUpdateGate />);
    const reload = screen.getByRole("button", { name: /بازنشانی برنامه/ });
    expect(reload).toBeEnabled();
    expect(screen.queryByRole("button", { name: /نصب و ادامه/ })).not.toBeInTheDocument();
    fireEvent.click(reload);
    expect(mocks.reload).toHaveBeenCalledOnce();
  });
});
