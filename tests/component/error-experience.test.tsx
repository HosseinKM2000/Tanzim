import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/shared/lib/notifications/toast", () => ({
  notifyToast: { error: mocks.error },
}));

import { ErrorExperience } from "@/shared/ui/error/error-experience";

describe("ErrorExperience", () => {
  beforeEach(() => {
    mocks.error.mockReset();
  });

  it("announces a newly rendered error and scrolls it into view when needed", async () => {
    render(<ErrorExperience />);
    const scrollIntoView = vi.fn();
    const notice = document.createElement("div");
    notice.setAttribute("role", "alert");
    notice.textContent = "بارگذاری تصویر انجام نشد";
    notice.scrollIntoView = scrollIntoView;
    notice.getBoundingClientRect = () => ({ top: 900, bottom: 950 } as DOMRect);

    act(() => document.body.appendChild(notice));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("بارگذاری تصویر انجام نشد"));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
  });

  it("does not move the page when the error is already visible", async () => {
    render(<ErrorExperience />);
    const scrollIntoView = vi.fn();
    const notice = document.createElement("div");
    notice.dataset.errorNotice = "true";
    notice.textContent = "نام محصول الزامی است";
    notice.scrollIntoView = scrollIntoView;
    notice.getBoundingClientRect = () => ({ top: 120, bottom: 160 } as DOMRect);

    act(() => document.body.appendChild(notice));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("نام محصول الزامی است"));
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
