import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ImportCommitProgress } from "@/features/import-workflow/import-commit-progress";

describe("ImportCommitProgress", () => {
  it("keeps a reserved hidden slot before an import starts", () => {
    const { container } = render(<ImportCommitProgress phase="idle" done={0} total={4} />);
    expect(container.querySelector(".import-commit-progress-slot")).toBeInTheDocument();
    expect(container.querySelector(".import-commit-progress")).toHaveAttribute("data-visible", "false");
  });

  it("announces determinate progress and completion", () => {
    const { rerender } = render(<ImportCommitProgress phase="running" done={2} total={4} />);
    expect(screen.getByRole("progressbar", { name: "پیشرفت افزودن محصولات" })).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("۲ از ۴ محصول پردازش شده است")).toBeVisible();

    rerender(<ImportCommitProgress phase="complete" done={4} total={4} message="۴ محصول ثبت شد." />);
    expect(screen.getByText("افزودن محصولات کامل شد")).toBeVisible();
    expect(screen.getByText("۴ محصول ثبت شد.")).toBeVisible();
  });
});
