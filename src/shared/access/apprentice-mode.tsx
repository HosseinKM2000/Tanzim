import { useCallback, useSyncExternalStore } from "react";
import { IconButton, Tooltip } from "@radix-ui/themes";
import { Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";

const STORAGE_KEY = "tanzim_apprentice_mode";
const EVENT_NAME = "tanzim:apprentice-mode-change";

let cachedValue: boolean | null = null;

function getSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  if (cachedValue === null) {
    cachedValue = window.localStorage.getItem(STORAGE_KEY) === "true";
  }
  return cachedValue;
}

function getServerSnapshot(): boolean {
  return false;
}

function subscribe(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => {
    cachedValue = window.localStorage.getItem(STORAGE_KEY) === "true";
    callback();
  };
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener("storage", handler);
  };
}

export function isApprenticeModeActive(): boolean {
  return getSnapshot();
}

export function setApprenticeMode(enabled: boolean): void {
  if (typeof window === "undefined") return;
  cachedValue = enabled;
  window.localStorage.setItem(STORAGE_KEY, enabled ? "true" : "false");
  window.dispatchEvent(new CustomEvent(EVENT_NAME));
}

export function toggleApprenticeMode(): boolean {
  const next = !getSnapshot();
  setApprenticeMode(next);
  return next;
}

export function useApprenticeMode() {
  const isApprenticeMode = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const toggle = useCallback(() => {
    const next = toggleApprenticeMode();
    if (next) {
      toast.info("حالت شاگرد فعال شد (قیمت خرید و حاشیه سود پنهان شدند)", {
        duration: 3000,
      });
    } else {
      toast.success("حالت شاگرد غیرفعال شد (قیمت‌های خرید نمایان شدند)", {
        duration: 3000,
      });
    }
  }, []);

  return {
    isApprenticeMode,
    toggleApprenticeMode: toggle,
    setApprenticeMode,
  };
}

export function ApprenticeModeToggle() {
  const { isApprenticeMode, toggleApprenticeMode: handleToggle } = useApprenticeMode();

  return (
    <Tooltip
      content={
        isApprenticeMode
          ? "حالت شاگرد فعال است: قیمت خرید و حاشیه سود پنهان هستند (برای نمایش کلیک کنید)"
          : "فعال‌سازی حالت شاگرد (پنهان‌سازی سریع قیمت خرید جلوی مشتری یا شاگرد)"
      }
    >
      <IconButton
        type="button"
        size="2"
        variant={isApprenticeMode ? "solid" : "soft"}
        color={isApprenticeMode ? "amber" : "gray"}
        onClick={handleToggle}
        aria-label={
          isApprenticeMode
            ? "غیرفعال‌سازی حالت شاگرد"
            : "فعال‌سازی حالت شاگرد"
        }
        className="apprentice-mode-toggle transition-all"
      >
        {isApprenticeMode ? (
          <EyeOff size={17} strokeWidth={2.2} />
        ) : (
          <Eye size={17} strokeWidth={2} />
        )}
      </IconButton>
    </Tooltip>
  );
}
