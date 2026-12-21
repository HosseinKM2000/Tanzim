import { Theme } from "@radix-ui/themes";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { JalaliDateField } from "@/shared/ui/date/jalali-date-field";

describe("JalaliDateField", () => {
  it("uses one calendar icon and opens the shared picker from the field or icon", async () => {
    const user = userEvent.setup();
    render(<Theme><JalaliDateField id="date" label="تاریخ" value="1405/09/28" onChange={vi.fn()} /></Theme>);

    const input = document.getElementById("date");
    expect(input).toBeInstanceOf(HTMLInputElement);
    const calendarButton = screen.getByRole("button", { name: "بازکردن تقویم" });
    expect(screen.getAllByRole("button", { name: "بازکردن تقویم" })).toHaveLength(1);

    await user.click(input!);
    expect(screen.getByRole("button", { name: "شمسی" })).toBeVisible();
    await user.keyboard("{Escape}");

    await user.click(calendarButton);
    expect(screen.getByRole("button", { name: "میلادی" })).toBeVisible();
  });

  it("keeps the parent value in Jalali digits while picking in Gregorian mode", async () => {
    const user = userEvent.setup();
    render(<Theme><JalaliDateField id="date" label="تاریخ" value="۱۴۰۳/۱۰/۱۲" onChange={vi.fn()} /></Theme>);

    await user.click(document.getElementById("date")!);
    await user.click(screen.getByRole("button", { name: "میلادی" }));
    expect(document.getElementById("date")).toHaveValue("2025/01/01");

    await user.click(screen.getByRole("button", { name: "1 ژانویه" }));
    await user.click(screen.getByRole("button", { name: "بازکردن تقویم" }));
    await user.click(screen.getByRole("button", { name: "شمسی" }));
    expect(document.getElementById("date")).toHaveValue("۱۴۰۳/۱۰/۱۲");
  });
});
