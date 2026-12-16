import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ExportTools from "@/features/setting/components/export";

const { exportLocal, exportServer } = vi.hoisted(() => ({
  exportLocal: vi.fn(),
  exportServer: vi.fn(),
}));

vi.mock("@/features/setting/services/export.service", () => ({
  exportService: { exportLocal, exportServer },
}));

vi.mock("@/shared/lib/infrastructure/sync/use-sync-status", () => ({
  useOnline: () => true,
  useSyncStatus: () => ({ pending: 0 }),
}));

vi.mock("@/shared/access/use-entitlement", () => ({
  useEntitlementAccess: () => undefined,
}));

vi.mock("@/shared/access/access-state", () => ({
  accessState: { canUse: () => true },
}));

vi.mock("@/shared/auth/use-auth", () => ({
  useAuth: () => ({ user: null }),
}));

vi.mock("@/shared/access/authorization", () => ({
  isAdmin: () => false,
}));

vi.mock("@/features/setting/components/export/file-format", () => ({
  default: () => <div>انتخاب فرمت</div>,
}));

vi.mock("@/features/setting/components/export/data-scope", () => ({
  default: () => <div>انتخاب محدوده</div>,
}));

describe("ExportTools confirmations", () => {
  beforeEach(() => {
    exportLocal.mockReset().mockResolvedValue(1);
    exportServer.mockReset().mockResolvedValue(undefined);
  });

  it("does not export local data until the user confirms", async () => {
    render(<Theme><ExportTools /></Theme>);

    fireEvent.click(screen.getByRole("button", { name: /خروجی داده های محلی/ }));

    expect(exportLocal).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("همین دستگاه");

    fireEvent.click(screen.getByRole("button", { name: "فعلاً نه" }));
    expect(exportLocal).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /خروجی داده های محلی/ }));
    fireEvent.click(screen.getByRole("button", { name: "تأیید و گرفتن خروجی" }));

    await waitFor(() => expect(exportLocal).toHaveBeenCalledTimes(1));
    expect(exportServer).not.toHaveBeenCalled();
  });

  it("does not export server data until the user confirms", async () => {
    render(<Theme><ExportTools /></Theme>);

    fireEvent.click(screen.getByRole("button", { name: /خروجی داده های سرور/ }));

    expect(exportServer).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("آخرین اطلاعات تأییدشده");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("به اینترنت نیاز دارد");

    fireEvent.click(screen.getByRole("button", { name: "تأیید و گرفتن خروجی" }));

    await waitFor(() => expect(exportServer).toHaveBeenCalledTimes(1));
    expect(exportLocal).not.toHaveBeenCalled();
  });
});
