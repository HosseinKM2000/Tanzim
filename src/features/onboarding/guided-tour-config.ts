export const SPOTLIGHT_ATTRIBUTE = "data-spotlight-id";
export const GUIDED_TOUR_STATE_EVENT = "tanzim:guided-tour-state";

export type GuidedTourId =
  | "app-overview"
  | "tools-overview"
  | "settings-overview"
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
  visibleTargetsOnly?: boolean;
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
  "tools-overview": {
    id: "tools-overview",
    title: "گشت کوتاه ابزارها",
    visibleTargetsOnly: true,
    steps: [
      { id: "tools-intro", target: spotlight("page-guide"), title: "جعبه‌ابزار کار شما", description: "اینجا همه کارهای کمکی فروشگاه جمع شده تا سریع‌تر ثبت کنید، مرتب کنید و گزارش بگیرید." },
      { id: "tools-invoices", target: spotlight("tools-invoices"), title: "فاکتورها", description: "خرید و فروش را ثبت کنید تا موجودی کالاها همان لحظه درست و حساب‌شده به‌روز شود." },
      { id: "tools-counterparties", target: spotlight("tools-counterparties"), title: "طرف‌حساب‌ها", description: "اسم مشتری‌ها و فروشنده‌ها را یکجا نگه دارید تا معامله‌های بعدی راحت‌تر ثبت شوند." },
      { id: "tools-activity", target: spotlight("tools-activity"), title: "فعالیت مجموعه", description: "ببینید چه کسی چه کاری انجام داده و کدام تغییر قبول یا رد شده است." },
      { id: "tools-help", target: spotlight("tools-help"), title: "راهنمای برنامه", description: "اگر جایی گیر کردید، توضیح ساده هر بخش و مسیر انجام کارها را از اینجا ببینید." },
      { id: "tools-import", target: spotlight("tools-import"), title: "ورودی گروهی", description: "کالاهای زیاد را با فایل اکسل یا عکس فاکتور یکجا وارد کنید و وقت کمتری بگذارید." },
      { id: "tools-export", target: spotlight("tools-export"), title: "خروجی گرفتن", description: "از اطلاعات فروشگاه فایل بگیرید تا برای حسابداری، گزارش یا نگهداری همراهتان باشد." },
      { id: "tools-labels", target: spotlight("tools-labels"), title: "برچسب‌ها", description: "روی کالاها برچسب دلخواه بزنید تا جنس‌های پرفروش، فصلی یا ویژه را زود پیدا کنید." },
      { id: "tools-categories", target: spotlight("tools-categories"), title: "دسته‌ها", description: "کالاها را قفسه‌بندی کنید تا پیدا کردن و مدیریت جنس‌ها برایتان ساده‌تر شود." },
      { id: "tools-catalog", target: spotlight("tools-catalog"), title: "کاتالوگ آماده", description: "از اطلاعات آماده کالاهای صنف خودتان استفاده کنید و محصول را با دردسر کمتر بسازید." },
      { id: "tools-recovery", target: spotlight("tools-recovery"), title: "بازیابی اطلاعات", description: "اگر اطلاعات دستگاه عقب افتاد یا به مشکل خورد، نسخه درست فروشگاه را دوباره هماهنگ کنید." },
    ],
  },
  "settings-overview": {
    id: "settings-overview",
    title: "گشت کوتاه تنظیمات",
    visibleTargetsOnly: true,
    steps: [
      { id: "settings-intro", target: spotlight("page-guide"), title: "فرمان دست شماست", description: "اطلاعات حساب، ظاهر برنامه، امنیت و دسترسی همکارها را از همین صفحه تنظیم کنید." },
      { id: "settings-subscription", target: spotlight("settings-subscription"), title: "اشتراک", description: "طرح فعال، زمان باقی‌مانده و امکاناتی که در اختیار دارید را اینجا ببینید." },
      { id: "settings-profile", target: spotlight("settings-profile"), title: "پروفایل", description: "نام خودتان و مشخصات اصلی مجموعه را اینجا ببینید و به‌روز کنید." },
      { id: "settings-profiles", target: spotlight("settings-profiles"), title: "کسب‌وکارهای شما", description: "اگر چند مجموعه دارید، پروفایل تازه بسازید و بین کسب‌وکارها جابه‌جا شوید." },
      { id: "settings-appearance", target: spotlight("settings-appearance"), title: "ظاهر برنامه", description: "رنگ و اندازه نمایش را طوری بچینید که کار روزانه برای چشم‌تان راحت‌تر باشد." },
      { id: "settings-security", target: spotlight("settings-security"), title: "امنیت", description: "رمز عبور و قفل دستگاه را مدیریت کنید تا اطلاعات فروشگاه دست آدم مطمئن بماند." },
      { id: "settings-industry", target: spotlight("settings-industry"), title: "حوزه کاری", description: "صنف مجموعه را مشخص کنید تا ابزارها و کاتالوگ مناسب کار خودتان را ببینید." },
      { id: "settings-personnel", target: spotlight("settings-personnel"), title: "پرسنل", description: "همکارها را اضافه یا غیرفعال کنید و وضعیت دسترسی هر نفر را ببینید." },
      { id: "settings-roles", target: spotlight("settings-roles"), title: "نقش‌ها", description: "مشخص کنید هر همکار چه کارهایی را می‌تواند ببیند یا انجام دهد." },
      { id: "settings-sync", target: spotlight("settings-sync"), title: "همگام‌سازی", description: "ببینید تغییرها به سرور رسیده‌اند یا کاری در صف و منتظر اینترنت مانده است." },
      { id: "settings-local-backup", target: spotlight("settings-local-backup"), title: "فایل پشتیبان", description: "یک نسخه از داده‌های کاری روی همین دستگاه نگه دارید تا خیالتان راحت‌تر باشد." },
      { id: "settings-app-update", target: spotlight("settings-app-update"), title: "به‌روزرسانی برنامه", description: "نسخه تازه برنامه و امکانات جدید را بررسی کنید و به‌روز بمانید." },
      { id: "settings-support", target: spotlight("settings-support"), title: "پشتیبانی و تماس", description: "برای گزارش مشکل، پرسیدن سؤال یا پیشنهاد بهتر شدن برنامه از اینجا با ما در تماس باشید." },
    ],
  },
  products: {
    id: "products",
    title: "راهنمای صفحه محصولات",
    visibleTargetsOnly: true,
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
        id: "filter-button",
        target: spotlight("products-filter-button"),
        title: "باز کردن فیلترها",
        description: "در نمایش موبایل با این دکمه فیلترها را باز کنید و نتیجه‌ها را سریع‌تر محدود کنید.",
      },
      {
        id: "share-products",
        target: spotlight("products-share"),
        title: "اشتراک‌گذاری محصولات",
        description: "از محصولات محدوده فعلی یا موارد انتخاب‌شده فایل بسازید و آن را به اشتراک بگذارید.",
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
  if (path === "/tools") return "tools-overview";
  if (path === "/setting") return "settings-overview";
  if (path === "/inventory" || path === "/inventory/list") return "products";
  if (path === "/inventory/add" || path === "/inventory/edit") return "product-form";
  if (path === "/tools/import") return "product-import";
  if (path === "/tools/invoices" || path === "/invoices") return "invoices";
  return "page-actions";
}

export function automaticTourId(pathname: string): GuidedTourId | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/dashboard") return "app-overview";
  if (path === "/tools") return "tools-overview";
  if (path === "/setting") return "settings-overview";
  return null;
}

