import { useRef, type MouseEvent, type PointerEvent } from "react";

const SWIPE_THRESHOLD = 56;
const CONTROL_SELECTOR = "button,a,input,select,textarea,[data-product-action]";

export function useCardSwipe(onSwipe: (() => void) | null) {
  const gesture = useRef<{ id: number; x: number; y: number; dragging: boolean } | null>(null);
  const suppressClick = useRef(false);

  const finish = (event: PointerEvent<HTMLElement>, released = false) => {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    gesture.current = null;
    const card = event.currentTarget;
    card.removeAttribute("data-swiping");
    card.style.removeProperty("--inventory-swipe-x");
    if (card.hasPointerCapture?.(active.id)) card.releasePointerCapture(active.id);
    if (released && active.dragging && active.x - event.clientX >= SWIPE_THRESHOLD) onSwipe?.();
  };

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      if (!onSwipe || (event.target instanceof Element && event.target.closest(CONTROL_SELECTOR))) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const active = gesture.current;
      if (!active || active.id !== event.pointerId) return;
      const distance = active.x - event.clientX;
      const vertical = Math.abs(active.y - event.clientY);
      if (!active.dragging) {
        if (Math.max(Math.abs(distance), vertical) < 14) return;
        if (distance <= vertical * 1.35) {
          finish(event);
          return;
        }
        active.dragging = true;
        suppressClick.current = true;
        event.currentTarget.setPointerCapture?.(active.id);
        event.currentTarget.setAttribute("data-swiping", "");
      }
      event.currentTarget.style.setProperty("--inventory-swipe-x", `${-Math.min(96, Math.max(0, distance))}px`);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => finish(event, true),
    onPointerCancel: finish,
    onLostPointerCapture: finish,
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (!gesture.current?.dragging) finish(event);
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
