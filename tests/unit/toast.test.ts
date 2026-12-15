import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { notifyToast } from "@/shared/lib/notifications/toast";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

describe("TZM-PRELAUNCH-FIX-001 central toast notification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    notifyToast.resetDedupeCache();
  });

  it("deduplicates identical rapid toasts within cooldown window", () => {
    notifyToast.error("خطا در ثبت اطلاعات");
    notifyToast.error("خطا در ثبت اطلاعات");
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("خطا در ثبت اطلاعات", expect.objectContaining({ duration: 6500 }));
  });

  it("announces offline saves as local info rather than server-synced success", () => {
    notifyToast.saved({ isOffline: true, onlineMessage: "ذخیره و همگام‌سازی شد" });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(1);

    notifyToast.saved({ isOffline: false, onlineMessage: "ذخیره و همگام‌سازی شد" });
    expect(toast.success).toHaveBeenCalledWith("ذخیره و همگام‌سازی شد", expect.any(Object));
  });
});
