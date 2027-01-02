import { Cross1Icon, DownloadIcon } from "@radix-ui/react-icons";
import { Dialog, Flex, IconButton, Tooltip } from "@radix-ui/themes";
import { useEffect, useState } from "react";
import { Bell, Headphones, Layers3, Monitor, Smartphone, Zap } from "lucide-react";
import { Button } from "@/shared/ui/button/button";
import { useAuth } from "@/shared/auth/use-auth";

type InstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const INSTALL_PROMOTION_DISMISSED_KEY = "tanzim-pwa-install-promotion-dismissed-v1";

function isStandalone() {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

function isIosBrowser() {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function wasDismissed() {
  try {
    return localStorage.getItem(INSTALL_PROMOTION_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

function recordDismissal() {
  try {
    localStorage.setItem(INSTALL_PROMOTION_DISMISSED_KEY, "1");
  } catch {
    // The promotion remains harmless if browser privacy settings block storage.
  }
}

export function usePwaInstallPrompt() {
  const [promptEvent, setPromptEvent] = useState<InstallPromptEvent | null>(null);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [installed, setInstalled] = useState(isStandalone);
  const [dismissed, setDismissed] = useState(wasDismissed);

  useEffect(() => {
    const capturePrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as InstallPromptEvent);
    };
    const markInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
      setDismissed(true);
    };
    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", markInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", markInstalled);
    };
  }, []);

  const iosInstructionsAvailable = isIosBrowser() && !installed;

  const install = async () => {
    if (!promptEvent) {
      setInstructionsOpen(true);
      return;
    }
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice;
    } catch {
      setInstructionsOpen(true);
    } finally {
      setPromptEvent(null);
    }
  };

  const dismiss = () => {
    recordDismissal();
    setDismissed(true);
  };

  return {
    available: !installed && !dismissed && Boolean(promptEvent || iosInstructionsAvailable),
    canPromptInstall: !installed,
    hasNativePrompt: Boolean(promptEvent),
    isIos: iosInstructionsAvailable,
    instructionsOpen,
    setInstructionsOpen,
    install,
    dismiss,
  };
}

type PwaInstallController = ReturnType<typeof usePwaInstallPrompt>;

type Props = {
  presentation?: "icon" | "menu";
  controller: PwaInstallController;
};

export function PwaInstallButton({
  presentation = "icon",
  controller,
}: Props) {
  if (presentation === "icon" && !controller.available) return null;
  if (presentation === "menu" && !controller.canPromptInstall) return null;

  const { instructionsOpen, setInstructionsOpen, install } = controller;

  return (
    <Dialog.Root open={instructionsOpen} onOpenChange={setInstructionsOpen}>
      {presentation === "menu" ? (
        <Button
          size="3"
          color="violet"
          variant="soft"
          className="pwa-install-menu-button mt-3 min-h-12 w-full! justify-start!"
          aria-label="افزودن برنامه به دستگاه"
          onClick={() => { void install(); }}
        >
          <DownloadIcon width="20" height="20" />
          افزودن برنامه به دستگاه
        </Button>
      ) : (
        <Tooltip content="افزودن تنظیم به دستگاه">
          <IconButton
            size="3"
            color="violet"
            variant="soft"
            aria-label="افزودن برنامه به دستگاه"
            onClick={() => { void install(); }}
          >
            <DownloadIcon />
          </IconButton>
        </Tooltip>
      )}
      <Dialog.Content maxWidth="420px" dir="rtl">
        <Dialog.Title>نصب نسخه اپلیکیشن (PWA)</Dialog.Title>
        <Dialog.Description>
          {controller.isIos
            ? "برای نصب تنظیم روی آیفون و آیپد (iOS) مراحل زیر را انجام دهید:"
            : "در منوی مرورگر (سه نقطه بالای صفحه در Chrome یا Edge) گزینه «Install app» یا «Add to Home screen» را انتخاب کنید تا تنظیم با آیکون اختصاصی روی دستگاه نصب شود."}
        </Dialog.Description>
        {controller.isIos && (
          <ol className="mt-3 list-decimal pr-5 space-y-1 text-sm leading-6">
            <li>صفحه را در مرورگر <strong>Safari</strong> باز کنید.</li>
            <li>از نوار Safari یا منوی صفحه، <strong>Share</strong> را باز کنید.</li>
            <li>اگر <strong>Add to Home Screen</strong> دیده نمی‌شود، در انتهای فهرست <strong>Edit Actions</strong> را بررسی کنید.</li>
            <li><strong>Add to Home Screen</strong> را بزنید، در صورت نمایش <strong>Open as Web App</strong> را روشن کنید و <strong>Add</strong> را بزنید.</li>
            <li>تنظیم را یک‌بار از آیکون روی صفحه اصلی باز کنید.</li>
          </ol>
        )}
        <Flex justify="end" mt="5">
          <Dialog.Close><Button>متوجه شدم</Button></Dialog.Close>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** A compact first-entry promotion; the native browser prompt remains click-driven. */
export function PwaInstallPromotion({ visible = true }: { visible?: boolean } = {}) {
  const controller = usePwaInstallPrompt();

  if (!visible || !controller.available) return null;

  return (
    <Dialog.Root
      open={controller.instructionsOpen}
      onOpenChange={controller.setInstructionsOpen}
    >
      <div className="pwa-install-promotion-backdrop fixed inset-0 z-[60]" dir="rtl">
        <aside
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
          aria-describedby="pwa-install-description"
          className="pwa-install-promotion"
        >
          <button
            type="button"
            aria-label="بستن پیشنهاد نصب"
            className="pwa-install-promotion-close"
            onClick={controller.dismiss}
          >
            <Cross1Icon />
          </button>

          <header className="pwa-install-promotion-header">
            <span className="pwa-install-brand">تنظیم</span>
            <div>
              <h2 id="pwa-install-title">تنظیم را به دستگاه خود اضافه کنید</h2>
              <p id="pwa-install-description">سریع‌تر وارد شوید و حتی با اینترنت ناپایدار، کارهایتان را ادامه دهید.</p>
            </div>
          </header>

          <div className="pwa-install-promotion-body">
            <div className="pwa-install-device" aria-hidden="true">
              <Monitor className="pwa-install-device-desktop" />
              <Smartphone className="pwa-install-device-mobile" />
              <span className="pwa-install-device-app"><Layers3 /></span>
              <span className="pwa-install-device-alert"><Bell /></span>
            </div>

            <div className="pwa-install-benefits" aria-label="مزایای نصب برنامه">
              <div className="pwa-install-benefit">
                <span><Zap /></span>
                <div><strong>اجرای سریع و روان</strong><small>ورود مستقیم، بدون باز کردن مرورگر</small></div>
              </div>
              <div className="pwa-install-benefit">
                <span><Layers3 /></span>
                <div><strong>دسترسی مطمئن‌تر</strong><small>ادامه کار با پشتیبانی بهتر از حالت آفلاین</small></div>
              </div>
              <div className="pwa-install-benefit">
                <span><Headphones /></span>
                <div><strong>همیشه در دسترس</strong><small>همان تجربه تنظیم روی موبایل و دسکتاپ</small></div>
              </div>
            </div>
          </div>

          <div className="pwa-install-promotion-actions">
            <Button size="3" onClick={() => { void controller.install(); }} className="pwa-install-primary-action">
              <DownloadIcon />
              نصب برنامه
            </Button>
            <Button size="3" variant="outline" color="gray" onClick={controller.dismiss} className="pwa-install-later-action">
              بعداً
            </Button>
          </div>
        </aside>
      </div>
      <Dialog.Content maxWidth="420px" dir="rtl">
        <Dialog.Title>نصب تنظیم روی آیفون و آیپد (iOS)</Dialog.Title>
        <Dialog.Description>
          تنظیم به‌صورت وب‌اپلیکیشن (PWA) بدون نیاز به اپ‌استور روی آیفون نصب می‌شود:
        </Dialog.Description>
        <ol className="mt-3 list-decimal pr-5 space-y-1 text-sm leading-6">
          <li>این آدرس را در مرورگر <strong>Safari</strong> باز کنید.</li>
          <li>آیکون اشتراک‌گذاری (<strong>Share</strong>) را در پایین صفحه لمس کنید.</li>
          <li>گزینه <strong>Add to Home Screen</strong> و سپس <strong>Add</strong> را بزنید.</li>
        </ol>
        <Flex justify="end" mt="5">
          <Dialog.Close><Button>متوجه شدم</Button></Dialog.Close>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** Keeps the deferred browser event alive across authenticated route-layout changes. */
export function AuthenticatedPwaInstallPromotion() {
  const { user } = useAuth();
  return <PwaInstallPromotion visible={Boolean(user)} />;
}
