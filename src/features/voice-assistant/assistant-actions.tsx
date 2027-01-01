import { useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { accessState } from "@/shared/access/access-state";
import {
  captureSyncAccountContext,
  assertSyncAccountCurrent,
} from "@/shared/lib/infrastructure/sync/sync-account-context";
import {
  toolsNavigationItems,
  settingsNavigationItems,
  visibleNavigationItems,
} from "@/features/app/layout/navigation-items";
import { useCreateLabel } from "../setting/mutations/use-labels";
import { useCreateCategory } from "../setting/mutations/use-categories";
import { backupService } from "../backup/services/backup-service";

const destinations = [
  [/فاکتور|پیش فاکتور/, "/tools/invoices", "فاکتورها"],
  [
    /طرف حساب|مشتری|تامین کننده|تأمین کننده/,
    "/tools/counterparties",
    "طرف‌حساب‌ها",
  ],
  [/برچسب|لیبل/, "/tools/labels", "برچسب‌ها"],
  [/دسته بندی|دسته ها/, "/tools/categories", "دسته‌ها"],
  [
    /ورود اطلاعات|ورودی اکسل|ایمپورت|وارد کردن/,
    "/tools/import",
    "ورود اطلاعات",
  ],
  [/خروجی|اکسل|اکسپورت/, "/tools/export", "خروجی اطلاعات"],
  [/بارکد|اسکنر/, "/tools/scanner", "اسکنر"],
  [/کاتالوگ/, "/tools/catalog", "کاتالوگ"],
  [/فعالیت مجموعه|تاریخچه فعالیت/, "/tools/activity", "فعالیت مجموعه"],
  [/راهنمای برنامه/, "/tools/help", "راهنمای برنامه"],
  [
    /ظاهر برنامه|حالت شب|تم تاریک|واحد قیمت/,
    "/setting/appearance",
    "ظاهر و واحد قیمت",
  ],
  [/همگام سازی|سینک/, "/setting/sync", "همگام‌سازی"],
  [/شناسه محصول/, "/setting/products", "شناسه محصول"],
  [/پشتیبانی/, "/setting/support", "پشتیبانی"],
  [/سلامت برنامه|وضعیت آفلاین/, "/setting/health", "سلامت برنامه"],
  [/گزارش مالی/, "/dashboard/financial", "گزارش مالی"],
  [/گزارش ها|گزارشات/, "/dashboard/reports", "گزارش‌ها"],
  [/داشبورد/, "/dashboard", "داشبورد"],
  [/لیست محصولات|فهرست کالاها/, "/inventory/list", "محصولات"],
  [/فرم افزودن کالا/, "/inventory/add", "افزودن کالا"],
] as const;
type Route = (typeof destinations)[number][1];
type Plan = {
  kind:
    | "analyze"
    | "export"
    | "label"
    | "category"
    | "backup"
    | "open"
    | "blocked";
  title: string;
  route?: Route;
  name?: string;
  format?: "csv" | "xlsx";
  low?: boolean;
};
export function planCommand(raw: string): Plan | null {
  const text = raw
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[\s‌]+/g, " ")
    .trim();
  if (
    /رمز|گذرواژه|امنیت|مجوز|دسترسی|نقش کاربر|پرسنل|ورود به حساب|حذف حساب|کد تایید|کد تأیید|توکن|بازیابی|password|otp/i.test(
      text,
    )
  )
    return {
      kind: "blocked",
      title: "امور امنیتی و بازیابی از طریق دستیار انجام نمی‌شوند.",
    };
  if (/(?:نکن|نگیر|نساز|انجام نده|نمی خوام|نمی خواهم|لغو کن)/.test(text))
    return { kind: "blocked", title: "درخواستی اجرا نشد." };
  if (
    /(?:خروجی|دانلود|فایل).*(?:اکسل|csv|سی اس وی)|(?:اکسل|csv|سی اس وی).*(?:بگیر|بده|دانلود)/i.test(
      text,
    ) &&
    !/فاکتور|ورود|سرور|مشتری|طرف حساب/.test(text)
  ) {
    const low = /کم موجود|کمبود/.test(text);
    const format = /csv|سی اس وی/i.test(text) ? "csv" : "xlsx";
    return {
      kind: "export",
      route: "/tools/export",
      format,
      low,
      title:
        "دانلود " +
        (format === "csv" ? "CSV" : "اکسل") +
        " از " +
        (low ? "کالاهای کم‌موجود" : "همه کالاهای محلی") +
        " این فروشگاه",
    };
  }
  if (/بک ?آپ|بک ?اپ|پشتیبان(?!ی)|backup/i.test(text))
    return {
      kind: "backup",
      title: "دانلود یک نسخه از داده‌های فروشگاه روی این دستگاه",
    };
  const match = text.match(
    /(برچسب|لیبل|دسته بندی|دسته)(?: کارت)?(?: جدید)?(?: به نام| به اسم| با نام)?(.*)/,
  );
  if (match && /بساز|ایجاد|اضافه|تعریف|ساخت/.test(text)) {
    const label = !match[1].startsWith("دسته");
    return {
      kind: label ? "label" : "category",
      title: label ? "ایجاد برچسب" : "ایجاد دسته",
      name: match[2]
        .replace(/(?: رو| را)? ?(?:بساز|ایجاد|اضافه|تعریف).*$/, "")
        .trim(),
    };
  }
  const dest = destinations.find(([pattern]) => pattern.test(text));
  return dest
    ? { kind: "open", route: dest[1], title: "باز کردن بخش " + dest[2] }
    : null;
}
export type Proposal = {
  plan: Plan;
  account: ReturnType<typeof captureSyncAccountContext>;
  text: string;
};
export function ActionCard({
  proposal,
  close,
  done,
  analyze,
  working,
  setWorking,
}: {
  proposal: Proposal;
  close: () => void;
  done: () => void;
  analyze: () => void;
  working: boolean;
  setWorking: (v: boolean) => void;
}) {
  const { plan, account, text } = proposal;
  const [name, setName] = useState(plan.name ?? "");
  const [message, setMessage] = useState("");
  const [complete, finish] = useState(false);
  const lock = useRef(false);
  const label = useCreateLabel(),
    category = useCreateCategory(),
    navigate = useNavigate();
  const needsName = plan.kind === "label" || plan.kind === "category";
  const path =
    plan.kind === "label"
      ? "/tools/labels"
      : plan.kind === "category"
        ? "/tools/categories"
        : plan.kind === "backup"
          ? "/setting/backup"
          : plan.route;
  function allowed() {
    const user = accessState.user();
    if (plan.kind === "analyze") return Boolean(user);
    if (!user || !path) return false;
    const items = [...toolsNavigationItems, ...settingsNavigationItems];
    if (path === "/tools/scanner")
      return (
        accessState.canUseTool("scanner") &&
        accessState.hasStorePermission("barcodes.lookup")
      );
    if (path.startsWith("/tools/") || path.startsWith("/setting/"))
      return visibleNavigationItems(items, user, accessState.evaluate()).some(
        (item) => item.to === path,
      );
    return true;
  }
  async function submit() {
    if (lock.current || complete || !allowed() || (needsName && !name.trim()))
      return;
    lock.current = true;
    setWorking(true);
    setMessage("");
    try {
      assertSyncAccountCurrent(account);
      if (plan.kind === "analyze") {
        analyze();
        return;
      }
      if (plan.kind === "export") {
        const { exportService } =
          await import("../setting/services/export.service");
        assertSyncAccountCurrent(account);
        if (!allowed()) throw Error();
        await exportService.exportLocal({
          format: plan.format ?? "xlsx",
          scope: plan.low ? "low_stock" : "all",
        });
      }
      if (plan.kind === "open" && plan.route) {
        await navigate({ to: plan.route });
        done();
        return;
      }
      if (plan.kind === "backup") await backupService.downloadCopy();
      if (plan.kind === "label") await label.mutateAsync({ name: name.trim() });
      if (plan.kind === "category")
        await category.mutateAsync({ name: name.trim(), description: "" });
      finish(true);
      setMessage(
        plan.kind === "backup" || plan.kind === "export"
          ? "درخواست دانلود ارسال شد. پوشه دانلودها را بررسی کنید."
          : "ثبت شد • " + name.trim(),
      );
    } catch {
      setMessage(
        "انجام عملیات تأیید نشد. پیش از تلاش دوباره، دسترسی و نتیجه را در برنامه بررسی کنید.",
      );
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }
  return (
    <section className="voice-result voice-task">
      <div className="voice-user-message">{text}</div>
      <strong>{plan.title}</strong>
      {plan.kind !== "blocked" && !allowed() ? (
        <p>دسترسی به این بخش برای حساب فعلی فعال نیست.</p>
      ) : null}
      {needsName && !complete && allowed() && (
        <label className="voice-field">
          نام پیشنهادی
          <span className="voice-input">
            <input
              value={name}
              disabled={working}
              onChange={(e) => setName(e.target.value)}
              placeholder="نام را وارد کنید"
            />
          </span>
        </label>
      )}
      {plan.kind === "open" && (
        <p>فقط صفحه باز می‌شود. انتخاب جزئیات و ثبت نهایی در همان صفحه است.</p>
      )}
      <div role="status">{message}</div>
      <div className="voice-preview__actions">
        <button
          type="button"
          className="voice-btn voice-btn--ghost"
          disabled={working}
          onClick={close}
        >
          {complete || !allowed() ? "بستن" : "انصراف"}
        </button>
        {allowed() && !complete && (
          <button
            type="button"
            className="voice-btn voice-btn--confirm"
            disabled={working || (needsName && !name.trim())}
            onClick={submit}
          >
            {working
              ? "در حال انجام…"
              : plan.kind === "open"
                ? "تأیید و باز کردن"
                : plan.kind === "analyze"
                  ? "تأیید و بررسی"
                  : plan.kind === "backup" || plan.kind === "export"
                    ? "تأیید و دانلود"
                    : "تأیید و ثبت"}
          </button>
        )}
      </div>
    </section>
  );
}
