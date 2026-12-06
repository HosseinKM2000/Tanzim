import { useEffect, useState } from "react";
import { Badge, Box, Card, Flex, Progress, Text } from "@radix-ui/themes";
import { Cross2Icon, RocketIcon } from "@radix-ui/react-icons";
import { Button } from "@/shared/ui/button/button";
import { useAuth } from "@/shared/auth/use-auth";
import { notifyToast } from "@/shared/lib/notifications/toast";

export type GuidedTourStep = {
  id: string;
  title: string;
  description: string;
  targetSelector?: string;
};

export const GUIDED_TOUR_STEPS: readonly GuidedTourStep[] = [
  {
    id: "dashboard",
    title: "نمای کلی داشبورد",
    description:
      "در اینجا خلاصه موجودی، کالاهای ناموجود، هشدارهای کمبود و ارزش کل انبار را به‌صورت لحظه‌ای می‌بینید.",
  },
  {
    id: "products",
    title: "ثبت و مدیریت محصولات",
    description:
      "از بخش محصولات می‌توانید به‌صورت دستی، از طریق فایل اکسل یا اسکن فاکتور محصولات خود را با بارکد و دسته‌بندی ثبت کنید.",
    targetSelector: 'a[href="/inventory"]',
  },
  {
    id: "invoices",
    title: "ثبت فاکتور خرید و فروش",
    description:
      "با ثبت فاکتور خرید یا فروش، موجودی کالاها به‌صورت خودکار به‌روزرسانی می‌شود و خروجی چاپی و PDF آماده است.",
    targetSelector: 'a[href="/invoices"]',
  },
  {
    id: "notifications",
    title: "مرکز اعلان‌ها و هشدارها",
    description:
      "هشدارهای کمبود موجودی، تکمیل پروفایل و دسترسی‌های موردنیاز از طریق آیکون زنگوله بالای صفحه همیشه در دسترس‌اند.",
    targetSelector: ".notification-trigger",
  },
  {
    id: "offline-security",
    title: "کارکرد آفلاین و امنیت",
    description:
      "تنظیم به‌صورت آفلاین هم کار می‌کند و تغییرات شما پس از اتصال به اینترنت همگام‌سازی می‌شوند. از بخش تنظیمات می‌توانید قفل برنامه و پشتیبان‌گیری را فعال کنید.",
    targetSelector: 'a[href="/setting"]',
  },
];

const START_TOUR_EVENT = "tanzim:start-guided-tour";

function storageKey(userId?: number, storeId?: number | null) {
  if (!userId) return null;
  return `tanzim:guided-tour:${userId}:${storeId ?? userId}`;
}

export function startGuidedTour() {
  window.dispatchEvent(new Event(START_TOUR_EVENT));
}

export function isGuidedTourCompleted(userId?: number, storeId?: number | null): boolean {
  const key = storageKey(userId, storeId);
  if (!key) return false;
  try {
    return localStorage.getItem(key) === "completed";
  } catch {
    return false;
  }
}

export function InteractiveGuidedTour({ active }: { active: boolean }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);

  useEffect(() => {
    if (!active) {
      setOpen(false);
      return;
    }
    const handleStart = () => {
      setStepIndex(0);
      setOpen(true);
    };
    window.addEventListener(START_TOUR_EVENT, handleStart);
    return () => window.removeEventListener(START_TOUR_EVENT, handleStart);
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const step = GUIDED_TOUR_STEPS[stepIndex];
    if (step?.targetSelector) {
      const target = document.querySelector<HTMLElement>(step.targetSelector);
      target?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "smooth" });
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, stepIndex]);

  if (!active || !open) return null;

  const step = GUIDED_TOUR_STEPS[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === GUIDED_TOUR_STEPS.length - 1;
  const progress = Math.round(((stepIndex + 1) / GUIDED_TOUR_STEPS.length) * 100);

  const finishTour = () => {
    const key = storageKey(user?.id, user?.store_id);
    if (key) {
      try {
        localStorage.setItem(key, "completed");
      } catch {
        // Ignore storage errors
      }
    }
    setOpen(false);
    notifyToast.success("تور راهنمای تنظیم با موفقیت به پایان رسید");
  };

  return (
    <Box
      role="dialog"
      aria-modal="true"
      aria-label="راهنمای تعاملی تنظیم"
      dir="rtl"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        padding: "1rem",
        background: "rgba(15, 12, 24, 0.45)",
        backdropFilter: "blur(3px)",
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <Card
        size="3"
        style={{
          width: "min(460px, 100%)",
          marginBottom: "max(1rem, env(safe-area-inset-bottom, 0px))",
        }}
      >
        <Flex direction="column" gap="3">
          <Flex justify="between" align="center" gap="2">
            <Flex align="center" gap="2">
              <RocketIcon />
              <Text weight="bold" size="3">
                راهنمای گام‌به‌گام تنظیم
              </Text>
              <Badge color="violet" variant="soft" radius="full">
                {(stepIndex + 1).toLocaleString("fa-IR")} از{" "}
                {GUIDED_TOUR_STEPS.length.toLocaleString("fa-IR")}
              </Badge>
            </Flex>
            <Button
              type="button"
              size="1"
              variant="ghost"
              color="gray"
              aria-label="بستن راهنما"
              onClick={() => setOpen(false)}
            >
              <Cross2Icon />
            </Button>
          </Flex>

          <Progress value={progress} size="1" color="violet" />

          <Box>
            <Text as="div" size="4" weight="bold">
              {step.title}
            </Text>
            <Text as="p" size="2" color="gray" mt="1">
              {step.description}
            </Text>
          </Box>

          <Flex justify="between" align="center" gap="2" wrap="wrap" pt="1">
            <Button
              type="button"
              size="2"
              variant="ghost"
              color="gray"
              onClick={() => setOpen(false)}
            >
              رد کردن تور
            </Button>
            <Flex gap="2">
              {!isFirst ? (
                <Button
                  type="button"
                  size="2"
                  variant="soft"
                  color="gray"
                  onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                >
                  قبلی
                </Button>
              ) : null}
              <Button
                type="button"
                size="2"
                onClick={() => {
                  if (isLast) finishTour();
                  else setStepIndex((i) => Math.min(GUIDED_TOUR_STEPS.length - 1, i + 1));
                }}
              >
                {isLast ? "پایان راهنما" : "مرحله بعد"}
              </Button>
            </Flex>
          </Flex>
        </Flex>
      </Card>
    </Box>
  );
}
