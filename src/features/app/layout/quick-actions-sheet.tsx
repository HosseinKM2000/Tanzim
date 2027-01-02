import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { track } from "@/shared/lib/analytics/track";
import {
  QUICK_ACTION_TONE_PALETTES,
  resolveQuickActionRoute,
  type QuickActionItem,
  type QuickActionRoute,
} from "./quick-actions.config";

const DRAG_CLOSE_THRESHOLD_PX = 80;
const DOUBLE_TAP_GUARD_MS = 400;

export type QuickActionsSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: readonly QuickActionItem[];
  onNavigate: (route: QuickActionRoute, action: QuickActionItem) => void;
  title?: string;
  featureFlags?: Record<string, boolean>;
};

export function QuickActionsSheet({
  open,
  onOpenChange,
  actions,
  onNavigate,
  title = "چه کاری انجام بدیم؟",
  featureFlags,
}: QuickActionsSheetProps) {
  const titleId = useId();
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartYRef = useRef<number | null>(null);
  const actionLockedRef = useRef(false);
  const actionLockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  const closeSheet = useCallback(() => {
    setDragOffset(0);
    setIsDragging(false);
    dragStartYRef.current = null;
    onOpenChange(false);
  }, [onOpenChange]);

  useEffect(() => {
    return () => {
      if (actionLockTimerRef.current !== null) {
        clearTimeout(actionLockTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      dragStartYRef.current = null;
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSheet();
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closeSheet]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    dragStartYRef.current = event.clientY;
    setIsDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore in environments where pointer capture is unavailable (e.g. unit tests).
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const delta = event.clientY - dragStartYRef.current;
    setDragOffset(delta > 0 ? delta : 0);
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const delta = event.clientY - dragStartYRef.current;
    dragStartYRef.current = null;
    setIsDragging(false);

    if (delta >= DRAG_CLOSE_THRESHOLD_PX) {
      closeSheet();
    } else {
      setDragOffset(0);
    }
  };

  const handleActionClick = (action: QuickActionItem) => {
    if (actionLockedRef.current) {
      return;
    }
    actionLockedRef.current = true;
    if (actionLockTimerRef.current !== null) {
      clearTimeout(actionLockTimerRef.current);
    }
    actionLockTimerRef.current = setTimeout(() => {
      actionLockedRef.current = false;
      actionLockTimerRef.current = null;
    }, DOUBLE_TAP_GUARD_MS);

    const targetRoute = resolveQuickActionRoute(action, featureFlags);
    closeSheet();
    track("quick_action", { id: action.id, route: targetRoute });
    onNavigate(targetRoute, action);
  };

  if (!open) return null;

  const content = (
    <div
      dir="rtl"
      className="quick-actions-sheet-portal fixed inset-0 z-[70] flex items-end justify-center sm:items-center"
      data-testid="quick-actions-sheet-backdrop-container"
    >
      <div
        className="quick-actions-sheet-backdrop fixed inset-0 bg-[var(--app-overlay)] backdrop-blur-[2px] transition-opacity duration-200"
        aria-hidden="true"
        data-testid="quick-actions-backdrop"
        onClick={closeSheet}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="quick-actions-sheet"
        style={{
          transform: dragOffset > 0 ? `translateY(${dragOffset}px)` : undefined,
          transition: isDragging ? "none" : "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className="
          quick-actions-sheet-panel
          relative z-10 flex max-h-[85dvh] w-full max-w-lg flex-col
          rounded-t-[20px] sm:rounded-[20px]
          border-t border-[var(--gray-a6)] sm:border
          bg-[var(--color-panel-solid)] text-[var(--gray-12)]
          shadow-[0_-12px_40px_var(--app-overlay)]
        "
      >
        <div className="flex flex-col px-5 pb-3">
          <div
            className="flex touch-none cursor-grab select-none justify-center pt-2.5 pb-3 active:cursor-grabbing"
            aria-hidden="true"
            data-testid="quick-actions-drag-handle"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
          >
            <div className="h-1.5 w-11 rounded-full bg-[var(--gray-a7)]" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <h2
              id={titleId}
              className="text-base font-bold tracking-tight"
            >
              {title}
            </h2>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={closeSheet}
              aria-label="بستن"
              className="
                inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full
                bg-[var(--gray-a3)] text-[var(--gray-11)] transition-transform duration-150
                hover:bg-[var(--gray-a5)] hover:text-[var(--gray-12)] active:scale-95
                focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-8)]
              "
            >
              <X size={18} strokeWidth={2.25} aria-hidden={true} />
            </button>
          </div>
        </div>

        <div
          className="
            min-h-0 flex-1 overflow-y-auto overscroll-contain
            px-4 pt-1
            pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]
          "
        >
          {actions.length > 0 ? (
            <div className="grid grid-cols-2 gap-3" data-testid="quick-actions-grid">
              {actions.map((action) => {
                const Icon = action.icon;
                const palette = QUICK_ACTION_TONE_PALETTES[action.tone];
                return (
                  <button
                    key={action.id}
                    type="button"
                    data-testid={`quick-action-${action.id}`}
                    onClick={() => handleActionClick(action)}
                    className="
                      group flex min-w-0 items-center gap-3
                      rounded-2xl border border-[var(--gray-a5)] bg-[var(--gray-a2)]
                      p-3 text-right
                      transition-all duration-150 ease-out
                      hover:border-[var(--gray-a7)] hover:bg-[var(--gray-a3)]
                      active:scale-[0.98]
                      focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-8)]
                    "
                  >
                    <span
                      className="
                        flex h-11 w-11 shrink-0 items-center justify-center
                        rounded-xl ring-1 ring-inset transition-transform duration-150
                        group-hover:scale-105
                      "
                      style={{
                        backgroundColor: `var(--${palette}-3)`,
                        color: `var(--${palette}-11)`,
                        "--tw-ring-color": `var(--${palette}-6)`,
                      } as React.CSSProperties}
                      aria-hidden="true"
                    >
                      <Icon size={22} strokeWidth={2} aria-hidden={true} />
                    </span>
                    <span className="min-w-0 flex-1 break-words text-[13px] font-bold leading-snug line-clamp-2">
                      {action.label}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-[var(--gray-a7)] bg-[var(--gray-a2)] p-6 text-center text-sm text-[var(--gray-11)]">
              عملیات سریعی برای سطح دسترسی فعلی شما فعال نیست.
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(content, document.getElementById("app-theme-portal-root") ?? document.body);
  }
  return content;
}
