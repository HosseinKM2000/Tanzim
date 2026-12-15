import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouterState } from "@tanstack/react-router";
import { Cross2Icon, RocketIcon } from "@radix-ui/react-icons";

import { useAuth } from "@/shared/auth/use-auth";
import { notifyToast } from "@/shared/lib/notifications/toast";
import {
  contextualTourId,
  GUIDED_TOUR_STATE_EVENT,
  GUIDED_TOURS,
  type GuidedTourId,
  type GuidedTourPlacement,
} from "./guided-tour-config";
import "./guided-tour.css";

export type { GuidedTourDefinition, GuidedTourId, GuidedTourStep } from "./guided-tour-config";
export { GUIDED_TOURS } from "./guided-tour-config";

const START_TOUR_EVENT = "tanzim:start-guided-tour";
const STORAGE_VERSION = "v2";
const SPOTLIGHT_GAP = 7;
const TOOLTIP_GAP = 14;
const TOOLTIP_WIDTH = 360;

type TourStatus = "completed" | "skipped";
type TargetRect = { top: number; left: number; right: number; bottom: number; width: number; height: number };
type TooltipPosition = { top: number; left: number; placement: Exclude<GuidedTourPlacement, "auto"> };

function storageKey(userId?: number, storeId?: number | null, tourId: GuidedTourId = "app-overview") {
  if (!userId) return null;
  return `tanzim:guided-tour:${STORAGE_VERSION}:${userId}:${storeId ?? userId}:${tourId}`;
}

function legacyStorageKey(userId?: number, storeId?: number | null) {
  if (!userId) return null;
  return `tanzim:guided-tour:${userId}:${storeId ?? userId}`;
}

export function readGuidedTourStatus(
  userId?: number,
  storeId?: number | null,
  tourId: GuidedTourId = "app-overview",
): TourStatus | null {
  const key = storageKey(userId, storeId, tourId);
  if (!key || typeof window === "undefined") return null;
  try {
    const status = localStorage.getItem(key);
    if (status === "completed" || status === "skipped") return status;
    const legacyKey = legacyStorageKey(userId, storeId);
    if (tourId === "app-overview" && legacyKey && localStorage.getItem(legacyKey) === "completed") return "completed";
  } catch {
    // The guide remains usable when optional browser storage is unavailable.
  }
  return null;
}

function writeGuidedTourStatus(
  status: TourStatus,
  userId?: number,
  storeId?: number | null,
  tourId: GuidedTourId = "app-overview",
) {
  const key = storageKey(userId, storeId, tourId);
  if (!key || typeof window === "undefined") return;
  try {
    localStorage.setItem(key, status);
  } catch {
    // Completion persistence is best-effort in strict privacy modes.
  }
}

export function isGuidedTourCompleted(
  userId?: number,
  storeId?: number | null,
  tourId: GuidedTourId = "app-overview",
): boolean {
  return readGuidedTourStatus(userId, storeId, tourId) === "completed";
}

export function startGuidedTour(tourId?: GuidedTourId) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(START_TOUR_EVENT, { detail: { tourId } }));
}

function elementCanBeTarget(element: HTMLElement) {
  const style = window.getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
}

export function findSpotlightTarget(selector: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return [...document.querySelectorAll<HTMLElement>(selector)].find(elementCanBeTarget) ?? null;
}

function paddedRect(element: HTMLElement): TargetRect {
  const rect = element.getBoundingClientRect();
  const top = Math.max(5, rect.top - SPOTLIGHT_GAP);
  const left = Math.max(5, rect.left - SPOTLIGHT_GAP);
  const right = Math.min(window.innerWidth - 5, rect.right + SPOTLIGHT_GAP);
  const bottom = Math.min(window.innerHeight - 5, rect.bottom + SPOTLIGHT_GAP);
  return { top, left, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

export function calculateTooltipPosition(
  target: TargetRect | null,
  requested: GuidedTourPlacement = "auto",
  viewport = { width: window.innerWidth, height: window.innerHeight },
  tooltip = { width: Math.min(TOOLTIP_WIDTH, viewport.width - 24), height: 250 },
): TooltipPosition {
  const margin = 12;
  if (!target) {
    return {
      top: Math.max(margin, (viewport.height - tooltip.height) / 2),
      left: Math.max(margin, (viewport.width - tooltip.width) / 2),
      placement: "bottom",
    };
  }

  const room = {
    top: target.top,
    bottom: viewport.height - target.bottom,
    start: target.left,
    end: viewport.width - target.right,
  };
  const placement = requested === "auto"
    ? (room.bottom >= tooltip.height + TOOLTIP_GAP
        ? "bottom"
        : room.top >= tooltip.height + TOOLTIP_GAP
          ? "top"
          : room.end >= tooltip.width + TOOLTIP_GAP
            ? "end"
            : "start")
    : requested;

  let top = target.bottom + TOOLTIP_GAP;
  let left = target.left + (target.width - tooltip.width) / 2;
  if (placement === "top") top = target.top - tooltip.height - TOOLTIP_GAP;
  if (placement === "start") {
    top = target.top + (target.height - tooltip.height) / 2;
    left = target.left - tooltip.width - TOOLTIP_GAP;
  }
  if (placement === "end") {
    top = target.top + (target.height - tooltip.height) / 2;
    left = target.right + TOOLTIP_GAP;
  }

  return {
    top: Math.min(Math.max(margin, top), Math.max(margin, viewport.height - tooltip.height - margin)),
    left: Math.min(Math.max(margin, left), Math.max(margin, viewport.width - tooltip.width - margin)),
    placement,
  };
}

function blockingDialogIsOpen() {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')]
    .some((element) => !element.closest(".guided-tour-root") && elementCanBeTarget(element));
}

function focusableElements(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )];
}

export function InteractiveGuidedTour({ active }: { active: boolean }) {
  const { user } = useAuth();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [tourId, setTourId] = useState<GuidedTourId>("app-overview");
  const [open, setOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const [tooltipSize, setTooltipSize] = useState({ width: TOOLTIP_WIDTH, height: 250 });
  const tooltipRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const previousPathRef = useRef(pathname);

  const definition = GUIDED_TOURS[tourId];
  const step = definition.steps[stepIndex];

  const openTour = useCallback((nextTourId: GuidedTourId) => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTourId(nextTourId);
    setStepIndex(0);
    setTargetRect(null);
    setOpen(true);
  }, []);

  const dismiss = useCallback(() => {
    const current = readGuidedTourStatus(user?.id, user?.store_id, tourId);
    if (!current) writeGuidedTourStatus("skipped", user?.id, user?.store_id, tourId);
    setOpen(false);
  }, [tourId, user?.id, user?.store_id]);

  const finish = useCallback(() => {
    writeGuidedTourStatus("completed", user?.id, user?.store_id, tourId);
    setOpen(false);
    notifyToast.success("راهنمای تعاملی با موفقیت به پایان رسید");
  }, [tourId, user?.id, user?.store_id]);

  useEffect(() => {
    if (!active) return;
    const handleStart = (event: Event) => {
      const requested = (event as CustomEvent<{ tourId?: GuidedTourId }>).detail?.tourId;
      openTour(requested ?? contextualTourId(window.location.pathname));
    };
    window.addEventListener(START_TOUR_EVENT, handleStart);
    return () => window.removeEventListener(START_TOUR_EVENT, handleStart);
  }, [active, openTour]);

  useEffect(() => {
    if (!active || !user?.id || (pathname.replace(/\/+$/, "") || "/") !== "/dashboard") return;
    if (readGuidedTourStatus(user.id, user.store_id, "app-overview")) return;

    let stopped = false;
    let observer: MutationObserver | null = null;
    const tryStart = () => {
      if (stopped || blockingDialogIsOpen()) return false;
      const firstStep = GUIDED_TOURS["app-overview"].steps[0];
      if (firstStep.fallback !== "center" && !findSpotlightTarget(firstStep.target)) return false;
      openTour("app-overview");
      stopped = true;
      observer?.disconnect();
      return true;
    };
    const frame = window.requestAnimationFrame(() => {
      if (tryStart()) return;
      observer = new MutationObserver(() => { tryStart(); });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
    });
    return () => {
      stopped = true;
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [active, openTour, pathname, user?.id, user?.store_id]);

  useEffect(() => {
    if (previousPathRef.current !== pathname) {
      previousPathRef.current = pathname;
      setOpen(false);
    }
  }, [pathname]);

  useEffect(() => {
    if (!open) {
      previousFocusRef.current?.focus?.({ preventScroll: true });
      return;
    }
    const frame = window.requestAnimationFrame(() => tooltipRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-guided-tour-open", open);
    window.dispatchEvent(new CustomEvent(GUIDED_TOUR_STATE_EVENT, { detail: { open } }));
    return () => {
      document.documentElement.removeAttribute("data-guided-tour-open");
    };
  }, [open]);

  useEffect(() => {
    if (!open || !step) return;
    let target: HTMLElement | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let missingObserver: MutationObserver | null = null;
    let skipTimer: number | null = null;
    let disposed = false;

    const update = () => {
      if (!target || disposed) return;
      setTargetRect(paddedRect(target));
    };
    const attach = (nextTarget: HTMLElement) => {
      target = nextTarget;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ block: "center", inline: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
      update();
      window.requestAnimationFrame(update);
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(update);
        resizeObserver.observe(target);
      }
      window.addEventListener("resize", update, { passive: true });
      window.addEventListener("scroll", update, { passive: true, capture: true });
    };
    const locate = () => {
      const nextTarget = findSpotlightTarget(step.target);
      if (!nextTarget) return false;
      missingObserver?.disconnect();
      if (skipTimer !== null) window.clearTimeout(skipTimer);
      attach(nextTarget);
      return true;
    };

    if (!locate()) {
      const clearFrame = window.requestAnimationFrame(() => {
        if (!disposed) setTargetRect(null);
      });
      if (step.fallback === "center") return;
      missingObserver = new MutationObserver(locate);
      missingObserver.observe(document.body, { childList: true, subtree: true, attributes: true });
      skipTimer = window.setTimeout(() => {
        if (disposed || locate()) return;
        if (stepIndex >= definition.steps.length - 1) finish();
        else setStepIndex((current) => Math.min(definition.steps.length - 1, current + 1));
      }, 1800);
      return () => {
        disposed = true;
        window.cancelAnimationFrame(clearFrame);
        missingObserver?.disconnect();
        if (skipTimer !== null) window.clearTimeout(skipTimer);
      };
    }

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      if (skipTimer !== null) window.clearTimeout(skipTimer);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [definition.steps.length, finish, open, step, stepIndex]);

  useEffect(() => {
    if (!open || !tooltipRef.current) return;
    const element = tooltipRef.current;
    const update = () => {
      const rect = element.getBoundingClientRect();
      setTooltipSize({ width: rect.width || Math.min(TOOLTIP_WIDTH, window.innerWidth - 24), height: rect.height || 250 });
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, stepIndex]);

  const tooltipPosition = useMemo(
    () => calculateTooltipPosition(targetRect, step?.placement, undefined, tooltipSize),
    [step?.placement, targetRect, tooltipSize],
  );

  if (!active || !open || !step || typeof document === "undefined") return null;

  const isFirst = stepIndex === 0;
  const isLast = stepIndex === definition.steps.length - 1;
  const progress = ((stepIndex + 1) / definition.steps.length) * 100;
  const masks = targetRect
    ? [
        { inset: "0 0 auto 0", height: targetRect.top },
        { top: targetRect.bottom, right: 0, bottom: 0, left: 0 },
        { top: targetRect.top, left: 0, width: targetRect.left, height: targetRect.height },
        { top: targetRect.top, left: targetRect.right, right: 0, height: targetRect.height },
      ]
    : [{ inset: 0 }];

  const onDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
      return;
    }
    if (event.key !== "Tab" || !tooltipRef.current) return;
    const focusables = focusableElements(tooltipRef.current);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div className="guided-tour-root" dir="rtl">
      {masks.map((style, index) => (
        <button key={index} type="button" className="guided-tour-mask" style={style} aria-label="بستن راهنما" tabIndex={-1} onClick={dismiss} />
      ))}
      {targetRect ? <div className="guided-tour-spotlight" data-placement={tooltipPosition.placement} style={targetRect} aria-hidden="true" /> : null}
      {targetRect && !step.allowTargetInteraction ? <div className="guided-tour-target-shield" style={targetRect} aria-hidden="true" /> : null}

      <div
        ref={tooltipRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guided-tour-title"
        aria-describedby="guided-tour-description"
        className="guided-tour-tooltip"
        data-placement={tooltipPosition.placement}
        style={{ top: tooltipPosition.top, left: tooltipPosition.left }}
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
      >
        <div className="guided-tour-header">
          <span className="guided-tour-icon" aria-hidden="true"><RocketIcon /></span>
          <div className="guided-tour-heading">
            <span className="guided-tour-kicker">{definition.title}</span>
            <strong id="guided-tour-title">{step.title}</strong>
          </div>
          <button type="button" className="guided-tour-close" aria-label="بستن راهنما" onClick={dismiss}><Cross2Icon /></button>
        </div>

        <div className="guided-tour-progress" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
        <p id="guided-tour-description">{step.description}</p>

        <div className="guided-tour-footer">
          <span className="guided-tour-count">{(stepIndex + 1).toLocaleString("fa-IR")} از {definition.steps.length.toLocaleString("fa-IR")}</span>
          <div className="guided-tour-actions">
            <button type="button" className="guided-tour-skip" onClick={dismiss}>رد کردن</button>
            {!isFirst ? <button type="button" className="guided-tour-previous" onClick={() => setStepIndex((current) => Math.max(0, current - 1))}>قبلی</button> : null}
            <button
              type="button"
              className="guided-tour-next"
              onClick={() => {
                if (isLast) finish();
                else setStepIndex((current) => Math.min(definition.steps.length - 1, current + 1));
              }}
            >
              {isLast ? "پایان راهنما" : "بعدی"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
