import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ActivityLogIcon } from "@radix-ui/react-icons";
import { ArchiveRestore, Check, ChevronLeft, CircleHelp, CloudOff, Download, Gauge, HardDrive, Layers, RefreshCw, ShieldCheck, Wifi, WifiOff, Wrench } from "lucide-react";
import { PageGuide } from "@/features/app/layout/page-guide";
import { useAuth } from "@/shared/auth/use-auth";
import { useOnline, useSyncStatus } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { useAppUpdate } from "../hooks/use-app-update";
import { appUpdateService } from "../services/app-update.service";
import { healthReport, readHealth } from "../services/health";
import "./health.css";

const number = (value: number) => value.toLocaleString("fa-IR", { maximumFractionDigits: 1 });
function bytes(n: number) {
  return n >= 2 ** 30 ? number(n / 2 ** 30) + " گیگابایت" : number(n / 2 ** 20) + " مگابایت";
}
function duration(ms: number | null | undefined) {
  if (ms == null) return "هنوز ثبت نشده";
  return ms >= 1000 ? number(ms / 1000) + " ثانیه" : number(ms) + " میلی‌ثانیه";
}

export function HealthPage() {
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => root.current?.scrollIntoView({ block: "start", behavior: "instant" }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const { user } = useAuth();
  const online = useOnline();
  const sync = useSyncStatus();
  const update = useAppUpdate();
  const [repairing, setRepairing] = useState(false);
  const [notice, setNotice] = useState("");
  const { data, isFetching, refetch, dataUpdatedAt } = useQuery({
    queryKey: ["device-health", user?.id, user?.store_id, online, sync.pending, sync.state],
    queryFn: () => readHealth(user?.id, user?.store_id),
    networkMode: "always", gcTime: 0, retry: false, refetchOnMount: "always",
  });
  const files = data?.files;
  useEffect(() => {
    const worker = navigator.serviceWorker;
    const refresh = () => { void refetch(); };
    worker?.addEventListener("controllerchange", refresh);
    return () => worker?.removeEventListener("controllerchange", refresh);
  }, [refetch]);
  const queue = data?.queue;
  const published = update.release?.build_id;
  const different = published && published !== update.currentBuildId;
  const busy = repairing || isFetching;
  const ratio = files?.total ? Math.round(files.stored / files.total * 100) : null;
  const used = data?.usage != null && data.quota ? Math.min(100, data.usage / data.quota * 100) : null;
  const symbol = files?.ready ? <Check /> : files ? <CloudOff /> : <CircleHelp />;
  const heading = !data && isFetching ? "در حال بررسی فایل‌ها…"
    : files?.ready ? "فایل‌های آفلاین آماده‌اند"
    : files ? "ذخیرهٔ آفلاین کامل نیست" : "آمادگی آفلاین مشخص نیست";
  const hint = !import.meta.env.PROD ? "بررسی فایل‌ها در نسخهٔ منتشرشده فعال است."
    : files?.ready ? files.waiting ? "نسخهٔ جدید ذخیره شده است. برای فعال‌سازی به بروزرسانی بروید."
      : "برای باز کردن دوبارهٔ برنامه به اینترنت نیاز ندارید. بعضی امکانات همچنان آنلاین هستند."
    : !online ? "پس از اتصال به اینترنت، فایل‌های برنامه را ترمیم کنید."
    : files ? "با ترمیم، فایل‌های جاافتاده دوباره دریافت می‌شوند."
    : "اگر تازه برنامه را باز کرده‌اید، کمی صبر کنید و دوباره بررسی کنید.";

  async function repair() {
    setRepairing(true);
    setNotice("");
    try {
      await appUpdateService.saveOffline();
      const result = await refetch();
      setNotice(result.data?.files?.ready ? "فایل‌های برنامه ذخیره و بررسی شدند."
        : "ذخیره انجام شد. پس از فعال‌سازی نسخه دوباره بررسی کنید.");
    } catch {
      setNotice("ترمیم کامل نشد. اتصال و فضای خالی دستگاه را بررسی کنید و دوباره تلاش کنید.");
    } finally { setRepairing(false); }
  }

  function download() {
    if (!data) return;
    const report = healthReport(data, online, update.currentVersion, update.currentBuildId, published);
    const url = URL.createObjectURL(new Blob([report], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.download = "tanzim-health.json";
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section ref={root} dir="rtl" className="device-health">
    <PageGuide section="تنظیمات" sectionTo="/setting" title="سلامت عملکرد و وضعیت آفلاین"
      icon={ActivityLogIcon} description="پیش از قطع اینترنت، فایل‌های برنامه و تغییرات ذخیره‌شده روی همین دستگاه را بررسی کنید." />
    <div className="dh-summary" data-state={files?.ready ? "ready" : files ? "partial" : "unknown"}>
      <div className="dh-ring" aria-hidden="true">
        <svg viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="44" />
          <circle cx="50" cy="50" r="44" pathLength="100" strokeDasharray={String(ratio ?? 0) + " 100"} />
        </svg>
        {symbol}
      </div>
      <div className="dh-summary-copy" aria-live="polite">
        <span className="dh-connection">{online ? <Wifi /> : <WifiOff />}{online ? "آنلاین" : "آفلاین"}
          {!!dataUpdatedAt && <span>بررسی در {new Date(dataUpdatedAt).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" })}</span>}
        </span>
        <h2>{heading}</h2>
        {files && <strong>{number(files.stored)} از {number(files.total)} فایل روی دستگاه</strong>}
        <p>{hint}</p>
      </div>
      <button className="dh-action" disabled={busy} onClick={() => {
        setNotice("");
        void refetch();
        if (online) void appUpdateService.checkForUpdate();
      }}><RefreshCw />{isFetching ? "در حال بررسی" : "بررسی دوباره"}</button>
    </div>

    <div className="dh-grid">
      <article>
        <h3><ArchiveRestore />تغییرات این فروشگاه</h3>
        <strong>{queue ? queue.pending ? number(queue.pending) + " تغییر در صف" : "صف ارسال خالی است" : "صف قابل بررسی نیست"}</strong>
        <p>{queue?.blocked ? number(queue.blocked) + " تغییر نیاز به بررسی دارد."
          : queue?.pending ? "تا پایان ارسال، داده‌های مرورگر را پاک نکنید."
          : queue ? "تغییری در انتظار ارسال از این حساب نیست." : "در بخش همگام‌سازی وضعیت ارسال را بررسی کنید."}</p>
        <Link to="/setting/sync">مشاهدهٔ همگام‌سازی<ChevronLeft /></Link>
      </article>
      <article>
        <h3><HardDrive />فضای مرورگر</h3>
        <strong>{used != null && data ? bytes(data.usage!) + " از " + bytes(data.quota!) : "ظرفیت نامشخص"}</strong>
        {used != null && <meter aria-label="سهم مصرف‌شده از فضای مرورگر" min={0} max={100} value={used} />}
        <p>{used != null && used >= 90 ? "سهم فضای این سایت رو به پایان است. پیش از پاک‌سازی، پشتیبان بگیرید." : "برآورد مرورگر از فضای مصرفی و سهم این برنامه روی دستگاه."}</p>
        <Link to="/setting/permissions"><ShieldCheck />{data?.persistent == null ? "بررسی مجوز ذخیره‌سازی" : data.persistent ? "ذخیره‌سازی پایدار فعال است" : "ذخیره‌سازی پایدار فعال نیست"}<ChevronLeft /></Link>
      </article>
      <article>
        <h3><Gauge />سرعت روی این دستگاه</h3>
        <dl>
          <div><dt>بارگذاری صفحه</dt><dd>{duration(data?.loadMs)}</dd></div>
          <div><dt>آخرین ذخیرهٔ محلی</dt><dd>{duration(data?.writeMs)}</dd></div>
        </dl>
        <p>زمان‌ها مربوط به همین تب هستند. زمان ذخیره پس از یک تغییر محلی نمایش داده می‌شود.</p>
      </article>
      <article>
        <h3><Layers />نسخهٔ برنامه</h3>
        <strong>نسخهٔ <bdi>{update.currentVersion}</bdi></strong>
        <p>{!online ? "برای بررسی نسخهٔ منتشرشده به اینترنت متصل شوید." : different ? "ساخت فعال با نسخهٔ منتشرشده فرق دارد." : published ? "شناسهٔ ساخت با آخرین بررسی مطابقت دارد." : "نسخهٔ منتشرشده هنوز بررسی نشده است."}</p>
        <details><summary>شناسه‌های ساخت</summary>
          <div>فعال <bdi>{update.currentBuildId || "نامشخص"}</bdi></div>
          <div>آفلاین <bdi>{files?.build ?? "نامشخص"}</bdi></div>
          <div>آخرین انتشار شناخته‌شده <bdi>{published ?? "نامشخص"}</bdi></div>
        </details>
        <Link to="/setting/update">بروزرسانی برنامه<ChevronLeft /></Link>
      </article>
    </div>
    <div className="dh-tools">
      <div><h3><Wrench />ترمیم فایل‌های آفلاین</h3>
        <p>فایل‌های برنامه را بدون حذف اطلاعات فروشگاه و صف تغییرات ذخیره می‌کند. {!online && "برای ترمیم به اینترنت متصل شوید."}</p>
        <p role="status">{notice}</p>
      </div>
      <button className="dh-action" disabled={!online || busy || !import.meta.env.PROD || !navigator.serviceWorker} onClick={repair}>
        <RefreshCw />{repairing ? "در حال ترمیم…" : "ترمیم فایل‌ها"}
      </button>
    </div>
    <div className="dh-tools">
      <div><h3><Download />گزارش برای پشتیبانی</h3>
        <p>فقط وضعیت فنی و تعداد تغییرات در فایل ذخیره می‌شود. هیچ گزارشی خودکار ارسال نمی‌شود.</p>
      </div>
      <button className="dh-action" disabled={busy || !data} onClick={download}><Download />دریافت گزارش</button>
    </div>
  </section>;
}
