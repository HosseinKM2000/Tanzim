import { useEffect, useRef, type KeyboardEvent } from "react";

export type PillTabItem<T extends string = string> = {
  id: T;
  label: string;
};

type PillTabsProps<T extends string = string> = {
  tabs: readonly PillTabItem<T>[];
  value: T;
  onValueChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
};

export function PillTabs<T extends string = string>({
  tabs,
  value,
  onValueChange,
  ariaLabel = "بخش‌های فرم",
  className = "",
}: PillTabsProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const activeButton = container.querySelector<HTMLButtonElement>(
      `[data-tab-id="${value}"]`,
    );
    activeButton?.scrollIntoView?.({
      inline: "nearest",
      block: "nearest",
      behavior: "smooth",
    });
  }, [value]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (tabs.length === 0) return;
    const isRtl =
      typeof document !== "undefined" &&
      (listRef.current?.closest("[dir]")?.getAttribute("dir") === "rtl" ||
        document.dir === "rtl");

    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = isRtl
        ? (index - 1 + tabs.length) % tabs.length
        : (index + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = isRtl
        ? (index + 1) % tabs.length
        : (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex == null) return;
    event.preventDefault();
    const nextTab = tabs[nextIndex];
    onValueChange(nextTab.id);
    const button = listRef.current?.querySelector<HTMLButtonElement>(
      `[data-tab-id="${nextTab.id}"]`,
    );
    button?.focus();
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`pill-tabs ${className}`.trim()}
    >
      {tabs.map((tab, index) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`pill-tab-${tab.id}`}
            data-tab-id={tab.id}
            aria-selected={selected}
            aria-controls={`pill-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            className="pill-tab"
            data-active={selected}
            onClick={() => onValueChange(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
