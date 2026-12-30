import { CAPABILITIES } from "@/shared/access/capabilities";

export type PlanFeatureOption = {
  key: string;
  label: string;
  description: string;
  group: "آفلاین و موجودی" | "داده و خروجی" | "ابری و تیمی";
};

export const PLAN_FEATURE_OPTIONS: readonly PlanFeatureOption[] = [
  { key: "inventory.read", label: "مشاهده موجودی", description: "دسترسی خواندن به فهرست و جزئیات کالاها", group: "آفلاین و موجودی" },
  { key: "inventory.write", label: "مدیریت محصولات", description: "ایجاد، ویرایش و حذف آفلاین‌محور محصولات", group: "آفلاین و موجودی" },
  { key: "categories.write", label: "مدیریت دسته‌بندی‌ها", description: "ایجاد و ویرایش دسته‌بندی‌های موجودی", group: "آفلاین و موجودی" },
  { key: "export.local", label: "خروجی آفلاین", description: "ساخت خروجی از داده‌های محلی دستگاه", group: "داده و خروجی" },
  { key: "export.server", label: "خروجی آنلاین", description: "ساخت خروجی کامل با پردازش سرور", group: "داده و خروجی" },
  { key: "backup", label: "پشتیبان‌گیری محلی", description: "ساخت و بازیابی فایل پشتیبان روی دستگاه", group: "داده و خروجی" },
  { key: "catalog.use", label: "کاتالوگ حوزه کاری", description: "استفاده از اقلام آماده کاتالوگ تا سقف طرح", group: "آفلاین و موجودی" },
  { key: "barcode.lookup", label: "اسکنر و جست‌وجوی بارکد", description: "اسکن و پیدا کردن کالای محلی", group: "آفلاین و موجودی" },
  { key: "invoices.purchase", label: "فاکتور خرید محلی", description: "ثبت، چاپ و خروجی فاکتور خرید روی دستگاه", group: "آفلاین و موجودی" },
  { key: "invoices.sale", label: "فاکتور فروش محلی", description: "ثبت، چاپ و خروجی فاکتور فروش روی دستگاه", group: "آفلاین و موجودی" },
  { key: "sync", label: "همگام‌سازی ابری", description: "ارسال عملیات و دریافت تاریخچه از سرور", group: "ابری و تیمی" },
  { key: "personnel", label: "کاربران تیم و نقش‌ها", description: "حساب مستقل، نقش و ثبت فعالیت برای هر همکار", group: "ابری و تیمی" },
  { key: CAPABILITIES.bulkEdit, label: "ویرایش گروهی", description: "نقطه پیکربندی آینده؛ اکنون بدون محدودیت تجاری فعال است", group: "آفلاین و موجودی" },
  { key: CAPABILITIES.labelsWrite, label: "مدیریت برچسب‌ها", description: "نقطه پیکربندی آینده برای برچسب‌های شخصی", group: "آفلاین و موجودی" },
  { key: CAPABILITIES.importXlsx, label: "ورود از اکسل", description: "نقطه پیکربندی آینده برای ورود گروهی محلی", group: "داده و خروجی" },
];

export const PLAN_LIMIT_OPTIONS = [
  { key: "inventory_items", label: "حداکثر تعداد کالا", description: "خالی به معنی نامحدود" },
  { key: "catalog_items", label: "حداکثر کالای کاتالوگی", description: "بخشی از سقف کل کالا و نه ظرفیتی جداگانه" },
  { key: "active_personnel", label: "حداکثر پرسنل فعال", description: "مالک در این عدد محاسبه نمی‌شود" },
  { key: "devices", label: "دستگاه فعال", description: "در همه طرح‌ها نامحدود؛ چندکاربره فقط با طرح تیم" },
  { key: "import_rows_per_file", label: "ردیف هر فایل اکسل", description: "خالی به معنی نامحدود؛ همچنان سقف تعداد کالا اعمال می‌شود" },
] as const;

export const FEATURE_LABELS = Object.fromEntries(
  PLAN_FEATURE_OPTIONS.map((option) => [option.key, option.label]),
) as Record<string, string>;

export function priceMinorToToman(value: number | null): number | null {
  return value == null ? null : value / 10;
}

export function tomanToPriceMinor(value: number | null): number | null {
  return value == null ? null : value * 10;
}

export function formatToman(value: number | null): string {
  const toman = priceMinorToToman(value);
  return toman == null ? "تعیین نشده" : `${new Intl.NumberFormat("fa-IR").format(toman)} تومان`;
}

export function formatPlanPrice(plan: { id: string; price_toman: number | null }): string {
  if (plan.id === "free") return "رایگان";
  if (plan.price_toman == null) return "قیمت طرح پولی تعیین نشده";
  return `${new Intl.NumberFormat("fa-IR").format(plan.price_toman)} تومان`;
}

export function sortPlansByPrice<T extends { id: string; price_toman: number | null }>(plans: readonly T[]): T[] {
  const comparablePrice = (plan: T) => plan.id === "free" ? 0 : (plan.price_toman ?? Number.POSITIVE_INFINITY);
  return plans.toSorted((first, second) => {
    const firstPrice = comparablePrice(first);
    const secondPrice = comparablePrice(second);
    if (firstPrice !== secondPrice) return firstPrice < secondPrice ? -1 : 1;
    if (first.id === "free") return -1;
    if (second.id === "free") return 1;
    return first.id.localeCompare(second.id, "fa");
  });
}

export const DEFAULT_ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT = 30;
export const DEFAULT_ANNUAL_TERM_DAYS = 365;

export type ResolvedCardPricing = {
  isPaid: boolean;
  billingCycle: "monthly" | "annual";
  regularToman: number | null;
  payableToman: number | null;
  monthlyEquivalentToman: number | null;
  savingsToman: number;
  discountPercent: number | null;
  discountKind: "none" | "first_month" | "first_annual" | "campaign" | "custom_offer";
  customOfferLabel?: string | null;
  customOfferExpiresAt?: string | null;
  termDays: number | null;
};

export type CustomOfferLike = {
  plan_id: string;
  billing_cycle: "monthly" | "annual";
  final_price_toman: number;
  discount_percent: number;
  label?: string | null;
  expires_at?: string | null;
};

type PricingPlanLike = {
  id: string;
  price_toman: number | null;
  first_month_price_toman?: number | null;
  discount_percent?: number | null;
  annual_price_toman?: number | null;
  annual_first_purchase_price_toman?: number | null;
  annual_discount_percent?: number | null;
  annual_term_days?: number | null;
  campaign_price_toman?: number | null;
  campaign_discount_percent?: number | null;
  duration?: number | null;
  duration_unit?: "day" | "month" | "year" | null;
};

function roundTo100Toman(value: number): number {
  return Math.round(value / 100) * 100;
}

export function resolvePlanCardPricing(
  plan: PricingPlanLike,
  options: {
    billingCycle: "monthly" | "annual";
    firstPurchaseEligible: boolean;
    campaignDiscounts?: Record<string, number> | null;
    customOffer?: CustomOfferLike | null;
  },
): ResolvedCardPricing {
  const { billingCycle, firstPurchaseEligible, campaignDiscounts, customOffer } = options;
  if (plan.id === "free") {
    return {
      isPaid: false,
      billingCycle,
      regularToman: 0,
      payableToman: 0,
      monthlyEquivalentToman: 0,
      savingsToman: 0,
      discountPercent: null,
      discountKind: "none",
      customOfferLabel: null,
      customOfferExpiresAt: null,
      termDays: null,
    };
  }

  const matchingCustom =
    customOffer &&
    customOffer.plan_id === plan.id &&
    customOffer.billing_cycle === billingCycle
      ? customOffer
      : null;

  if (billingCycle === "annual") {
    const regularAnnual =
      plan.annual_price_toman ?? (plan.price_toman != null ? plan.price_toman * 12 : null);
    const annualDiscountPercent =
      plan.annual_discount_percent ?? DEFAULT_ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT;
    const firstAnnual =
      plan.annual_first_purchase_price_toman ??
      (regularAnnual != null
        ? roundTo100Toman((regularAnnual * (100 - annualDiscountPercent)) / 100)
        : null);
    const campaignPct = campaignDiscounts?.[plan.id] ?? null;
    const campaignAnnual =
      regularAnnual != null && campaignPct && campaignPct > 0 && campaignPct < 100
        ? roundTo100Toman((regularAnnual * (100 - campaignPct)) / 100)
        : null;

    let payable = regularAnnual;
    let discountKind: ResolvedCardPricing["discountKind"] = "none";
    let discountPercent: number | null = null;
    let customOfferLabel: string | null = null;
    let customOfferExpiresAt: string | null = null;

    if (
      firstPurchaseEligible &&
      firstAnnual != null &&
      payable != null &&
      firstAnnual < payable
    ) {
      payable = firstAnnual;
      discountKind = "first_annual";
      discountPercent = annualDiscountPercent;
    }

    if (
      campaignAnnual != null &&
      payable != null &&
      campaignAnnual < payable &&
      campaignPct != null
    ) {
      payable = campaignAnnual;
      discountKind = "campaign";
      discountPercent = campaignPct;
    }

    if (
      matchingCustom &&
      payable != null &&
      matchingCustom.final_price_toman < payable
    ) {
      payable = matchingCustom.final_price_toman;
      discountKind = "custom_offer";
      discountPercent = matchingCustom.discount_percent;
      customOfferLabel = matchingCustom.label ?? "تخفیف ویژه اختصاصی";
      customOfferExpiresAt = matchingCustom.expires_at ?? null;
    }

    const savingsToman =
      regularAnnual != null && payable != null && payable < regularAnnual
        ? regularAnnual - payable
        : 0;
    const monthlyEquivalentToman = payable != null ? Math.floor(payable / 12) : null;

    return {
      isPaid: true,
      billingCycle: "annual",
      regularToman: regularAnnual,
      payableToman: payable,
      monthlyEquivalentToman,
      savingsToman,
      discountPercent,
      discountKind,
      customOfferLabel,
      customOfferExpiresAt,
      termDays: plan.annual_term_days ?? DEFAULT_ANNUAL_TERM_DAYS,
    };
  }

  const regularMonthly = plan.price_toman;
  let payable = regularMonthly;
  let discountKind: ResolvedCardPricing["discountKind"] = "none";
  let discountPercent: number | null = null;
  let customOfferLabel: string | null = null;
  let customOfferExpiresAt: string | null = null;

  if (
    firstPurchaseEligible &&
    plan.first_month_price_toman != null &&
    payable != null &&
    plan.first_month_price_toman < payable
  ) {
    payable = plan.first_month_price_toman;
    discountKind = "first_month";
    discountPercent =
      plan.discount_percent ??
      (regularMonthly ? Math.round(((regularMonthly - payable) * 100) / regularMonthly) : null);
  }

  if (
    plan.campaign_price_toman != null &&
    plan.campaign_discount_percent != null &&
    payable != null &&
    plan.campaign_price_toman < payable
  ) {
    payable = plan.campaign_price_toman;
    discountKind = "campaign";
    discountPercent = plan.campaign_discount_percent;
  }

  if (
    matchingCustom &&
    payable != null &&
    matchingCustom.final_price_toman < payable
  ) {
    payable = matchingCustom.final_price_toman;
    discountKind = "custom_offer";
    discountPercent = matchingCustom.discount_percent;
    customOfferLabel = matchingCustom.label ?? "تخفیف ویژه اختصاصی";
    customOfferExpiresAt = matchingCustom.expires_at ?? null;
  }

  const savingsToman =
    regularMonthly != null && payable != null && payable < regularMonthly
      ? regularMonthly - payable
      : 0;

  return {
    isPaid: true,
    billingCycle: "monthly",
    regularToman: regularMonthly,
    payableToman: payable,
    monthlyEquivalentToman: payable,
    savingsToman,
    discountPercent,
    discountKind,
    customOfferLabel,
    customOfferExpiresAt,
    termDays:
      plan.duration != null && plan.duration_unit
        ? plan.duration * ({ day: 1, month: 30, year: 365 }[plan.duration_unit])
        : 30,
  };
}
