import { ExclamationTriangleIcon } from "@radix-ui/react-icons";
import { Link as RouterLink } from "@tanstack/react-router";

import "./auth-pages.css";

type LegalStatusPageProps = {
  kind: "terms" | "privacy";
};

const content = {
  terms: {
    title: "قوانین استفاده از تنظیم",
    description: "تنظیم برای ثبت موجودی، خرید و فروش و مدیریت همکاران فروشگاه استفاده می‌شود.",
    requirements: [
      "مالک فروشگاه دسترسی کارکنان را تعیین می‌کند. هر شخص باید با حساب خودش کار کند و کد ورود یا رمز خود را محرمانه نگه دارد.",
      "امکانات هر حساب به طرح اشتراک، حوزه فعالیت و نقش کاربر بستگی دارد. پیش از تأیید فاکتور، نام طرف حساب، تعداد، قیمت و جهت تغییر موجودی را بررسی کنید.",
      "پیش‌فاکتور موجودی را تغییر نمی‌دهد. خرید نهایی به موجودی اضافه می‌شود و فروش نهایی از آن کم می‌شود. کار آفلاین پس از اتصال برای بررسی به سرور فرستاده می‌شود.",
      "پیش از بارگذاری تصویر رسید یا ارسال سند برای مشتری، از اختیار خود برای استفاده از اطلاعات اشخاص مطمئن شوید. هر دارندهٔ لینک اشتراک می‌تواند تا زمان انقضا سند را ببیند.",
    ],
  },
  privacy: {
    title: "حریم خصوصی",
    description: "اطلاعات حساب برای ورود و اطلاعات عملیاتی برای ادارهٔ فروشگاه پردازش می‌شوند.",
    requirements: [
      "شماره موبایل و اطلاعات دستگاه برای ورود و امنیت حساب استفاده می‌شوند. برای ارسال کد، شماره و کد به ارائه‌دهندهٔ پیامک یا بله طبق انتخاب شما فرستاده می‌شود.",
      "کالا، قیمت، موجودی، فاکتور و طرف حساب در فضای فروشگاه نگهداری می‌شوند. اقدامات کاربران با شناسهٔ کاربر ثبت می‌شود. برای پایش سرویس، برخی رویدادهای ورود و خطا همراه با مشخصات حساب و دستگاه به گروه پشتیبانی در تلگرام فرستاده می‌شوند.",
      "برای کار آفلاین، بخشی از داده‌های فروشگاه و عملیات در انتظار روی همین دستگاه ذخیره می‌شود. پاک‌کردن داده‌های مرورگر می‌تواند کار همگام‌نشده را از بین ببرد.",
      "با انتخاب و ارسال عکس برای اسکن، تصویر برای استخراج اقلام به سرویس پردازش تصویر و در صورت نیاز سرویس بینایی هوش مصنوعی ارسال می‌شود. نتیجه را پیش از ثبت بررسی کنید.",
      "با اشتراک سند، نام طرف حساب، شرح کالاها، تعداد و قیمت به گیرنده منتقل می‌شود. برای درخواست بررسی، اصلاح یا حذف اطلاعات با مالک فروشگاه یا پشتیبانی تنظیم تماس بگیرید.",
    ],
  },
} as const;

export function LegalStatusPage({ kind }: LegalStatusPageProps) {
  const page = content[kind];
  return (
    <main className="auth-page legal-page" dir="rtl">
      <section className="legal-shell" aria-labelledby="legal-title">
        <p className="legal-kicker"><ExclamationTriangleIcon aria-hidden="true" /> نسخهٔ ۸ آذر ۱۴۰۵</p>
        <h1 id="legal-title" className="auth-page-title">{page.title}</h1>
        <p className="auth-page-description">{page.description}</p>
        <div className="auth-card legal-card">

          <ul>{page.requirements.map((item) => <li key={item}>{item}</li>)}</ul>
          <p>هنگام ساخت حساب، نسخهٔ پذیرفته‌شده و زمان پذیرش ثبت می‌شود.</p>
        </div>
        <nav className="legal-actions" aria-label="پیوندهای حساب و اسناد حقوقی">
          <RouterLink to="/auth/register">بازگشت به ساخت حساب</RouterLink>
          <RouterLink to={kind === "terms" ? "/legal/privacy" : "/legal/terms"}>{kind === "terms" ? "وضعیت حریم خصوصی" : "وضعیت قوانین استفاده"}</RouterLink>
        </nav>
      </section>
    </main>
  );
}
