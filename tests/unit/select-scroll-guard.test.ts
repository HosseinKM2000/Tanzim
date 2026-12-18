import { describe, expect, it, vi } from "vitest";
import { installSelectScrollGuard } from "@/shared/ui/select-scroll-guard";

describe("selectScrollGuard", () => {
  it("closes open select/popover on outside wheel or touchmove", () => {
    installSelectScrollGuard();
    const content = document.createElement("div");
    content.className = "rt-SelectContent";
    content.setAttribute("data-state", "open");
    document.body.appendChild(content);

    const onKeyDown = vi.fn();
    document.addEventListener("keydown", onKeyDown);

    document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect((onKeyDown.mock.calls[0][0] as KeyboardEvent).key).toBe("Escape");

    // Scrolling inside the open menu itself should not close it
    content.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    expect(onKeyDown).toHaveBeenCalledTimes(1);

    document.removeEventListener("keydown", onKeyDown);
    content.remove();
  });
});
