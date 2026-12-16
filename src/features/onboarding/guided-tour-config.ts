export const SPOTLIGHT_ATTRIBUTE = "data-spotlight-id";
export const GUIDED_TOUR_STATE_EVENT = "tanzim:guided-tour-state";

export type GuidedTourId =
  | "app-overview"
  | "products"
  | "product-form"
  | "product-import"
  | "invoices"
  | "page-actions";

export type GuidedTourPlacement = "auto" | "top" | "bottom" | "start" | "end";

export type GuidedTourStep = {
  id: string;
  target: string;
  title: string;
  description: string;
  placement?: GuidedTourPlacement;
  allowTargetInteraction?: boolean;
  fallback?: "skip" | "center";
};

export type GuidedTourDefinition = {
  id: GuidedTourId;
  title: string;
  steps: readonly GuidedTourStep[];
};

const spotlight = (id: string) => `[${SPOTLIGHT_ATTRIBUTE}="${id}"]`;

export const GUIDED_TOURS: Record<GuidedTourId, GuidedTourDefinition> = {
  "app-overview": {
    id: "app-overview",
    title: "شروع سریع تنظیم",
    steps: [
      {
        id: "dashboard",
        target: spotlight("dashboard-overview"),
        title: "نمای کلی مجموعه",
        description: "خلاصه موجودی، هشدارهای فوری و کارهای مهم مجموعه از این داشبورد در دسترس است.",
      },
      {
        id: "products",
        target: 'a[href="/inventory/list"]',
        title: "محصولات و موجودی",
        description: "ثبت تکی، ورود از اکسل، اسکن فاکتور و مدیریت موجودی از بخش محصولات شروع می‌شود.",
      },
      {
        id: "primary-quick-action",
        target: spotlight("primary-quick-action"),
        title: "ثبت سریع عملیات",
        description: "با دکمه پلاس اصلی، ثبت محصول، فاکتور و دیگر عملیات پرکاربرد را سریع شروع کنید.",
      },
      {
        id: "notifications",
        target: ".notification-trigger",
        title: "اعلان‌ها و هشدارها",
        description: "هشدار کمبود، وضعیت همگام‌سازی و پیام‌های مهم را از اینجا پیگیری کنید.",
      },
      {
        id: "settings",
        target: 'a[href="/setting"]',
        title: "تنظیمات و پشتیبان‌گیری",
        description: "ظاهر، امنیت، دسترسی‌ها و پشتیبان محلی مجموعه در تنظیمات مدیریت می‌شوند.",
      },
    ],
  },
  products: {
    id: "products",
    title: "راهنمای صفحه محصولات",
    steps: [
      {
        id: "add-methods",
        target: spotlight("products-add"),
        title: "روش‌های ثبت محصول",
        description: "برای ثبت دستی، ورود گروهی از اکسل یا استخراج اقلام از تصویر فاکتور، از این دکمه شروع کنید.",
      },
      {
        id: "filters",
        target: spotlight("products-filters"),
        title: "جست‌وجو و فیلتر",
        description: "محصول‌ها را با نام، دسته، برچسب، وضعیت کاتالوگ و ترتیب دلخواه محدود کنید.",
      },
      {
        id: "view-mode",
        target: spotlight("products-view-mode"),
        title: "چیدمان مناسب شما",
        description: "نمای شبکه‌ای، فشرده یا راحت را انتخاب کنید؛ انتخاب شما روی همین دستگاه حفظ می‌شود.",
      },
      {
        id: "swipe-card",
        target: spotlight("product-card"),
        title: "ویرایش سریع با کشیدن به چپ",
        description: "در موبایل کارت را به سمت چپ بکشید تا پنجره ویرایش سریع قیمت یا موجودی باز شود.",
        placement: "top",
      },
      {
        id: "select-card",
        target: spotlight("product-card"),
        title: "انتخاب یک یا چند محصول",
        description: "کارت را کمی نگه دارید تا حالت انتخاب فعال شود؛ سپس با لمس کارت‌های دیگر چند مورد را انتخاب کنید.",
        placement: "top",
      },
    ],
  },
  "product-form": {
    id: "product-form",
    title: "راهنمای فرم محصول",
    steps: [
      {
        id: "form-intro",
        target: spotlight("product-form"),
        title: "اطلاعات محصول",
        description: "نام و تعداد را وارد کنید؛ قیمت، دسته و تصویر اختیاری‌اند و پیش‌نویس فرم به‌صورت محلی حفظ می‌شود.",
      },
      {
        id: "form-tabs",
        target: spotlight("product-form-tabs"),
        title: "بخش‌های تکمیلی",
        description: "بارکد، برچسب، یادداشت، تنظیمات موجودی و هشدار کمبود در این بخش‌ها قرار دارند.",
      },
      {
        id: "form-submit",
        target: spotlight("product-form-submit"),
        title: "ثبت نهایی محصول",
        description: "پس از بازبینی اطلاعات، این اکشن اصلی محصول یا تغییرات آن را ثبت می‌کند.",
        placement: "top",
      },
    ],
  },
  "product-import": {
    id: "product-import",
    title: "راهنمای ورود گروهی محصولات",
    steps: [
      {
        id: "import-methods",
        target: spotlight("import-methods"),
        title: "انتخاب روش ورود",
        description: "بین فایل اکسل و تصویر یا دوربین جابه‌جا شوید؛ هر دو روش پیش از ثبت، مرحله بازبینی دارند.",
      },
      {
        id: "import-source",
        target: spotlight("import-source"),
        title: "افزودن منبع",
        description: "فایل یا تصویر را انتخاب کنید. داده استخراج‌شده هنوز ثبت نمی‌شود و ابتدا برای بازبینی نمایش داده خواهد شد.",
      },
      {
        id: "import-submit",
        target: spotlight("import-submit"),
        title: "ثبت اقلام بازبینی‌شده",
        description: "فقط ردیف‌های معتبر و انتخاب‌شده با این دکمه ثبت می‌شوند و پیشرفت عملیات بدون ترک صفحه نمایش داده می‌شود.",
        placement: "top",
      },
    ],
  },
  invoices: {
    id: "invoices",
    title: "راهنمای ثبت فاکتور",
    steps: [
      {
        id: "invoice-tabs",
        target: spotlight("invoice-tabs"),
        title: "ثبت یا مشاهده سوابق",
        description: "از این تب‌ها بین فرم ثبت فاکتور و فاکتورهای ثبت‌شده جابه‌جا شوید.",
      },
      {
        id: "invoice-submit",
        target: spotlight("invoice-submit"),
        title: "بازبینی پیش از ثبت قطعی",
        description: "این دکمه ابتدا خلاصه اثر فاکتور بر موجودی را نشان می‌دهد؛ ثبت نهایی فقط پس از تأیید شما انجام می‌شود.",
        placement: "top",
      },
    ],
  },
  "page-actions": {
    id: "page-actions",
    title: "راهنمای این صفحه",
    steps: [
      {
        id: "page-purpose",
        target: spotlight("page-guide"),
        title: "هدف این بخش",
        description: "این سربرگ کاربرد صفحه و محدوده اثری را که تغییرات شما خواهد داشت توضیح می‌دهد.",
        fallback: "center",
      },
      {
        id: "primary-action",
        target: spotlight("primary-form-action"),
        title: "اکشن اصلی فرم",
        description: "پس از بازبینی اطلاعات، این دکمه تغییرات فرم را ثبت می‌کند.",
        placement: "top",
      },
    ],
  },
};

export function contextualTourId(pathname: string): GuidedTourId {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/dashboard") return "app-overview";
  if (path === "/inventory" || path === "/inventory/list") return "products";
  if (path === "/inventory/add" || path === "/inventory/edit") return "product-form";
  if (path === "/tools/import") return "product-import";
  if (path === "/tools/invoices" || path === "/invoices") return "invoices";
  return "page-actions";
}

