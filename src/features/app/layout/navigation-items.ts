import type { User } from "@/features/auth/types";
import { isAdmin } from "@/shared/access/authorization";
import { accessState, type EntitlementEvaluation } from "@/shared/access/access-state";
import type { DomainToolId } from "@/shared/access/tools";
import { ActivityLogIcon, ArchiveIcon, BellIcon, BookmarkIcon, ChatBubbleIcon, ClipboardIcon, CubeIcon, DashboardIcon, DownloadIcon, FileTextIcon, GearIcon, LayersIcon, LockClosedIcon, MixIcon, MixerHorizontalIcon, PersonIcon, QuestionMarkCircledIcon, ReloadIcon, StarIcon, TokensIcon, UploadIcon } from "@radix-ui/react-icons";
import type { ComponentType } from "react";

export type NavigationGroup = "primary" | "settings" | "tools" | "management";
export type NavigationRoute = "/dashboard" | "/inventory/list" | "/setting" | "/setting/products" | "/setting/sync" | "/setting/health" | "/setting/update" | "/setting/profile" | "/setting/profiles" | "/setting/security" | "/setting/appearance" | "/setting/backup" | "/setting/catalog-images" | "/setting/industry" | "/setting/subscription" | "/setting/personnel" | "/setting/roles" | "/setting/support" | "/tools" | "/tools/invoices" | "/tools/counterparties" | "/tools/scanner" | "/tools/categories" | "/tools/export" | "/tools/catalog" | "/tools/recovery" | "/tools/import" | "/tools/labels" | "/tools/help" | "/tools/activity" | "/management" | "/management/subscriptions" | "/management/users" | "/management/stores" | "/management/config" | "/management/logs" | "/management/ai-usage" | "/management/notifications" | "/management/catalogs" | "/management/industries";
type NavigationIcon = ComponentType<{ width?: number | string; height?: number | string }>;

export type NavigationItem = { id: string; label: string; description?: string; to: NavigationRoute | "/setting/permissions"; icon: NavigationIcon; group: NavigationGroup; adminOnly?: boolean; ownerOnly?: boolean; storePermission?: string; capabilities?: string[]; requiresOnline?: boolean; toolId?: DomainToolId };

const basePrimaryNavigationItems = [
  { id: "dashboard", label: "داشبورد", to: "/dashboard", icon: DashboardIcon, group: "primary" },
  { id: "inventory", label: "محصولات", to: "/inventory/list", icon: MixIcon, group: "primary" },
  { id: "tools", label: "ابزارها", to: "/tools", icon: CubeIcon, group: "primary" },
  { id: "settings", label: "تنظیمات", to: "/setting", icon: GearIcon, group: "primary" },
] as const satisfies readonly NavigationItem[];

export const settingsNavigationItems = [
  { id: "subscription", label: "اشتراک", description: "طرح، محدودیت‌ها و وضعیت اشتراک مجموعه", to: "/setting/subscription", icon: StarIcon, group: "settings", ownerOnly: true, requiresOnline: true },
  { id: "profile", label: "پروفایل", description: "اطلاعات حساب و نام مجموعه", to: "/setting/profile", icon: PersonIcon, group: "settings", requiresOnline: true },
  { id: "profiles", label: "پروفایل‌ها و کسب‌وکارها", description: "ایجاد و جابه‌جایی بین حداکثر ۳ پروفایل", to: "/setting/profiles", icon: LayersIcon, group: "settings", requiresOnline: true },
  { id: "appearance", label: "ظاهر و واحد قیمت", description: "رنگ، حالت نمایش و ریال یا تومان", to: "/setting/appearance", icon: MixerHorizontalIcon, group: "settings" },
  { id: "security", label: "امنیت", description: "تغییر رمز عبور و تنظیمات امنیتی", to: "/setting/security", icon: LockClosedIcon, group: "settings", requiresOnline: true },
  { id: "industry", label: "حوزه کاری", description: "انتخاب حوزه فعالیت حساب", to: "/setting/industry", icon: CubeIcon, group: "settings", requiresOnline: true },
  { id: "product-identification", label: "شناسه محصول", description: "سیاست SKU، بارکد و سازگاری داده‌های فعلی", to: "/setting/products", icon: TokensIcon, group: "settings", ownerOnly: true, requiresOnline: true },
  { id: "personnel", label: "پرسنل", description: "اعضا، وضعیت دسترسی و ظرفیت مجموعه", to: "/setting/personnel", icon: PersonIcon, group: "settings", ownerOnly: true, requiresOnline: true },
  { id: "roles", label: "نقش‌ها", description: "نقش‌های مجموعه و مجوزهای هر نقش", to: "/setting/roles", icon: LockClosedIcon, group: "settings", ownerOnly: true, requiresOnline: true },
  { id: "sync", label: "همگام‌سازی", description: "وضعیت اتصال، صف تغییرات، آخرین رویدادها و خطاهای همگام‌سازی", to: "/setting/sync", icon: ReloadIcon, group: "settings" },
  { id: "local-backup", label: "فایل پشتیبان محلی", description: "ذخیره و بازیابی نسخه کامل داده‌ها روی همین دستگاه", to: "/setting/backup", icon: ArchiveIcon, group: "settings", ownerOnly: true },
  { id: "device-permissions", label: "دسترسی‌ها", description: "مدیریت مجوز دوربین، اعلان‌ها و ذخیره‌سازی روی این دستگاه", to: "/setting/permissions", icon: LockClosedIcon, group: "settings" },
  { id: "offline-health", label: "سلامت عملکرد و وضعیت آفلاین", description: "بررسی فایل‌های آفلاین، فضای مرورگر و سرعت ذخیره تغییرات", to: "/setting/health", icon: ActivityLogIcon, group: "settings" },
  { id: "app-update", label: "بروزرسانی", description: "بررسی و نصب آخرین نسخه برنامه و مشاهده امکانات تازه", to: "/setting/update", icon: DownloadIcon, group: "settings" },
  { id: "support", label: "پشتیبانی و تماس", description: "تماس تلفنی، گزارش مشکل و پیشنهاد بهبود", to: "/setting/support", icon: ChatBubbleIcon, group: "settings" },
] as const satisfies readonly NavigationItem[];

export const toolsNavigationItems = [
  { id: "invoices", storePermission: "invoices.view", capabilities: ["invoices.purchase", "invoices.sale"], label: "فاکتورها", description: "ثبت اتمیک خرید و فروش و تاریخچه غیرقابل‌ویرایش", to: "/tools/invoices", icon: FileTextIcon, group: "tools" },
  { id: "counterparties", storePermission: "counterparties.view", capabilities: ["invoices.purchase", "invoices.sale"], label: "طرف‌حساب‌ها", description: "افراد و مجموعه‌های طرف معامله خرید و فروش", to: "/tools/counterparties", icon: PersonIcon, group: "tools", requiresOnline: true },
  { id: "activity", label: "فعالیت مجموعه", description: "تغییرات تأییدشده و ردشده با نام انجام‌دهنده", to: "/tools/activity", icon: ActivityLogIcon, group: "tools", ownerOnly: true, requiresOnline: true },
  { id: "help", label: "راهنمای برنامه", description: "راهنمای کوتاه و مرحله‌به‌مرحله همه بخش‌های برنامه", to: "/tools/help", icon: QuestionMarkCircledIcon, group: "tools" },
  { id: "import", toolId: "import", storePermission: "tools.import", label: "ورودی", description: "ورود گروهی محصولات از اکسل، دوربین یا فایل تصویر", to: "/tools/import", icon: UploadIcon, group: "tools" },
  { id: "export", toolId: "export", storePermission: "tools.export", label: "خروجی", description: "تهیه فایل از داده‌های محلی یا خروجی سرور", to: "/tools/export", icon: DownloadIcon, group: "tools" },
  { id: "labels", toolId: "labels", storePermission: "labels.manage", label: "برچسب‌ها", description: "ساخت برچسب‌های شخصی و اختصاص چند برچسب به هر محصول", to: "/tools/labels", icon: BookmarkIcon, group: "tools" },
  { id: "categories", toolId: "categories", storePermission: "categories.manage", label: "دسته‌ها", description: "مدیریت دسته‌بندی‌های موجودی، با پشتیبانی آفلاین", to: "/tools/categories", icon: LayersIcon, group: "tools" },
  { id: "catalog", toolId: "catalog", storePermission: "tools.catalog", label: "کاتالوگ", description: "مرور محصولات حوزه کاری و مدیریت بسته‌های خانواده آفلاین", to: "/tools/catalog", icon: ClipboardIcon, group: "tools" },
  { id: "recovery", toolId: "recovery", label: "بازیابی", description: "همگام‌سازی تغییرات و تطبیق دوباره با نسخه سرور", to: "/tools/recovery", icon: ReloadIcon, group: "tools", requiresOnline: true },
] as const satisfies readonly NavigationItem[];

export const managementNavigationItems = [
  { id: "platform-config", label: "تنظیمات کل و OTP", description: "کنترل ورود با پیامک، ثبت‌نام و اتصال تلگرام", to: "/management/config", icon: GearIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "stores", label: "فروشگاه‌ها و کسب‌وکارها", description: "فهرست فروشگاه‌ها، آمار کالاها و ارزش موجودی", to: "/management/stores", icon: MixIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "platform-logs", label: "لاگ‌های سیستم و تلگرام", description: "مشاهده لاگ‌های زنده سرور و گزارش‌های لحظه‌ای", to: "/management/logs", icon: ActivityLogIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "ai-usage", label: "مصرف و هزینه پردازش صدا و تصویر", description: "گزارش مصرف ۲۴ ساعته DongiGPT، سهمیه و هزینه", to: "/management/ai-usage", icon: CubeIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "notifications", label: "نوتیفیکیشن داخل اپ", description: "ارسال اعلان و پیام مستقیم به داشبورد کاربران", to: "/management/notifications", icon: BellIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "users", label: "کاربران", description: "حساب‌ها، نقش‌ها و وضعیت دسترسی", to: "/management/users", icon: LockClosedIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "subscription-management", label: "مدیریت اشتراک‌ها", description: "طرح‌ها، قابلیت‌ها و مشترکان", to: "/management/subscriptions", icon: StarIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "catalog-management", label: "مدیریت کاتالوگ", description: "محصولات مشترک حوزه‌های کاری", to: "/management/catalogs", icon: ClipboardIcon, group: "management", adminOnly: true, requiresOnline: true },
  { id: "industry-management", label: "مدیریت حوزه‌ها", description: "ایجاد و نگهداری حوزه‌های کاری", to: "/management/industries", icon: MixerHorizontalIcon, group: "management", adminOnly: true, requiresOnline: true },
] as const satisfies readonly NavigationItem[];

export function visibleNavigationItems(
  items: readonly NavigationItem[],
  user: User | null | undefined,
  access?: EntitlementEvaluation,
) {
  const administrator = isAdmin(user);
  return items.filter((item) =>
    (!item.adminOnly || administrator)
    && (!item.ownerOnly || administrator || user?.is_store_owner !== false)
    && (!item.storePermission || accessState.hasStorePermission(item.storePermission))
    && (!item.capabilities || ((administrator || !access?.requiresOnlineVerification) && item.capabilities.some((key) => accessState.canUse(key))))
    && (!item.toolId || ((administrator || !access?.requiresOnlineVerification) && accessState.canUseTool(item.toolId)))
  );
}
export function primaryNavigationItems(user: User | null | undefined) { void user; return [...basePrimaryNavigationItems]; }
