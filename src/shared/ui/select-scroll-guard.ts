const TRIGGER_SELECTOR = '.rt-SelectTrigger, [role="combobox"]';
const OPEN_CONTENT_SELECTOR =
  '.rt-SelectContent[data-state="open"], .rt-PopperContent[data-state="open"]';
const CONTENT_CONTAINER_SELECTOR =
  ".rt-SelectContent, .rt-PopperContent, [data-radix-popper-content-wrapper]";

let installed = false;

/** Prevents accidental combobox opens during touch-scroll and closes open menus on outside scroll. */
export function installSelectScrollGuard() {
  if (installed || typeof document === "undefined") return;
  installed = true;

  let activeTouch: { startX: number; startY: number; moved: boolean } | null = null;

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType !== "touch") {
        activeTouch = null;
        return;
      }
      const target = event.target instanceof Element ? event.target.closest(TRIGGER_SELECTOR) : null;
      activeTouch = target ? { startX: event.clientX, startY: event.clientY, moved: false } : null;
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    "pointermove",
    (event) => {
      if (!activeTouch || event.pointerType !== "touch" || activeTouch.moved) return;
      if (
        Math.abs(event.clientX - activeTouch.startX) > 8 ||
        Math.abs(event.clientY - activeTouch.startY) > 8
      ) {
        activeTouch.moved = true;
      }
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    "click",
    (event) => {
      if (!activeTouch?.moved) {
        activeTouch = null;
        return;
      }
      const target = event.target instanceof Element ? event.target.closest(TRIGGER_SELECTOR) : null;
      activeTouch = null;
      if (target) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true },
  );

  const closeOnOutsideScroll = (event: Event) => {
    const openMenu = document.querySelector(OPEN_CONTENT_SELECTOR);
    if (!openMenu) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(CONTENT_CONTAINER_SELECTOR)) return;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  };

  document.addEventListener("wheel", closeOnOutsideScroll, { capture: true, passive: true });
  document.addEventListener("touchmove", closeOnOutsideScroll, { capture: true, passive: true });
}
