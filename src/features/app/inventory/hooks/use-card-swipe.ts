import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

const SWIPE_THRESHOLD = 56;
const CONTROL_SELECTOR = "button,a,input,select,textarea,[data-product-action]";

export function useCardSwipe(onSwipe: (() => void) | null) {
  const gesture = useRef<{ id: number; x: number; y: number; lastX: number; dragging: boolean } | null>(null);
  const suppressClick = useRef(false);
  const pendingSwipe = useRef<number | null>(null);

  useEffect(() => () => {
    if (pendingSwipe.current !== null) window.clearTimeout(pendingSwipe.current);
  }, []);

  const scheduleSwipe = () => {
    if (pendingSwipe.current !== null) window.clearTimeout(pendingSwipe.current);
    pendingSwipe.current = window.setTimeout(() => {
      pendingSwipe.current = null;
      onSwipe?.();
    }, 0);
  };

  const finish = (event: PointerEvent<HTMLElement>, complete = false, useReleasePosition = false) => {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    if (useReleasePosition) active.lastX = event.clientX;
    const completed = complete && active.dragging && active.x - active.lastX >= SWIPE_THRESHOLD;
    gesture.current = null;
    const card = event.currentTarget;
    card.removeAttribute("data-swiping");
    card.style.removeProperty("--inventory-swipe-x");
    if (card.hasPointerCapture?.(active.id)) card.releasePointerCapture(active.id);
    if (completed) scheduleSwipe();
  };

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      if (!onSwipe || (event.target instanceof Element && event.target.closest(CONTROL_SELECTOR))) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, dragging: false };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const active = gesture.current;
      if (!active || active.id !== event.pointerId) return;
      const distance = active.x - event.clientX;
      const vertical = Math.abs(active.y - event.clientY);
      active.lastX = event.clientX;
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
    onPointerUp: (event: PointerEvent<HTMLElement>) => finish(event, true, true),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => finish(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => finish(event, true),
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
