import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, beforeEach } from "vitest";
import { Theme } from "@radix-ui/themes";

import {
  ApprenticeModeToggle,
  isApprenticeModeActive,
  setApprenticeMode,
  toggleApprenticeMode,
} from "@/shared/access/apprentice-mode";

describe("Apprentice Privacy Mode", () => {
  beforeEach(() => {
    setApprenticeMode(false);
  });

  it("toggles state correctly in memory and storage", () => {
    expect(isApprenticeModeActive()).toBe(false);

    toggleApprenticeMode();
    expect(isApprenticeModeActive()).toBe(true);

    toggleApprenticeMode();
    expect(isApprenticeModeActive()).toBe(false);
  });

  it("renders ApprenticeModeToggle and responds to user click", () => {
    render(
      <Theme>
        <ApprenticeModeToggle />
      </Theme>
    );

    const toggleBtn = screen.getByRole("button", {
      name: /فعال‌سازی حالت شاگرد/i,
    });
    expect(toggleBtn).toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(isApprenticeModeActive()).toBe(true);

    expect(
      screen.getByRole("button", { name: /غیرفعال‌سازی حالت شاگرد/i })
    ).toBeInTheDocument();
  });
});
