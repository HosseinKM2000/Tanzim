import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCardSwipe } from "@/features/app/inventory/hooks/use-card-swipe";

function SwipeHarness({ onSwipe }: { onSwipe: () => void }) {
  const bindings = useCardSwipe(onSwipe);
  return (
    <div data-testid="card" {...bindings}>
      <img data-testid="image" alt="" />
    </div>
  );
}

function pointer(target: HTMLElement, type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    isPrimary: { value: true },
    pointerType: { value: "touch" },
  });
  fireEvent(target, event);
}

describe("mobile card swipe lifecycle", () => {
  afterEach(() => vi.useRealTimers());

  it("ignores a descendant lostpointercapture while the card owns the active gesture", () => {
    vi.useFakeTimers();
    const onSwipe = vi.fn();
    render(<SwipeHarness onSwipe={onSwipe} />);
    const card = screen.getByTestId("card");
    const image = screen.getByTestId("image");

    pointer(image, "pointerdown", 240, 100);
    pointer(image, "pointermove", 215, 102);
    pointer(image, "lostpointercapture", 215, 102);
    pointer(card, "pointermove", 145, 104);
    pointer(card, "pointerup", 145, 104);
    vi.runAllTimers();

    expect(onSwipe).toHaveBeenCalledTimes(1);
  });

  it("aborts rather than commits when the browser cancels the pointer for native scrolling", () => {
    vi.useFakeTimers();
    const onSwipe = vi.fn();
    render(<SwipeHarness onSwipe={onSwipe} />);
    const image = screen.getByTestId("image");

    pointer(image, "pointerdown", 240, 100);
    pointer(image, "pointermove", 145, 104);
    pointer(image, "pointercancel", 145, 104);
    vi.runAllTimers();

    expect(onSwipe).not.toHaveBeenCalled();
  });
});
