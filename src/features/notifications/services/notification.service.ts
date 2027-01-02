import type { Product } from "@/features/app/inventory/types";
import type { BackupStatus } from "@/features/backup/types";
import type { BackupNotification, BelowCostNotification, InventoryNotification, UpdateNotification } from "../types";
import { isSellingBelowCost } from "@/features/app/dashboard/services/dashboard-selectors";
import type { AppUpdateSnapshot } from "@/features/app-update/types";
import { releaseMatchesInstalled } from "@/features/app-update/services/app-update.service";
import { backupErrorMessage } from "@/features/backup/services/backup-error";
import type { User } from "@/features/auth/types";
import type {
  ProfileNotification,
  PermissionNotification,
  ShagerdRecommendationNotification,
} from "../types";
import type { PermissionSnapshot } from "@/shared/permissions/permission-manager";

function productName(product: Product): string {
  return product.custom_label?.trim() || product.catalog_product?.name?.trim() || "محصول بدون نام";
}

function deriveProductNotification(product: Product): InventoryNotification | null {
  if (product.deleted_at || product.is_hidden) return null;

  const name = productName(product);
  const base = {
    id: `inventory-alert-${product.id}`,
    productId: product.id,
    productName: name,
    context: `موجودی فعلی: ${product.quantity.toLocaleString("fa-IR")}`,
  };

  if (product.quantity <= 0 || product.status === "out_of_stock") {
    return {
      ...base,
      kind: "out_of_stock",
      severity: "critical",
      title: "عدم موجودی",
      description: `محصول «${name}» ناموجود شده است.`,
    };
  }

  if (
    product.low_stock_alert &&
    product.low_stock_threshold > 0 &&
    product.quantity <= product.low_stock_threshold
  ) {
    return {
      ...base,
      kind: "urgent_purchase",
      severity: "critical",
      title: "نیاز به خرید فوری",
      description: `موجودی «${name}» به حد بحرانی خرید رسیده است.`,
      context: `${base.context} · حد هشدار: ${product.low_stock_threshold.toLocaleString("fa-IR")}`,
    };
  }

  if (product.status === "low_stock") {
    return {
      ...base,
      kind: "low_stock",
      severity: "warning",
      title: "کمبود موجودی",
      description: `موجودی «${name}» کمتر از حد مطلوب است.`,
      context: `${base.context} · حد هشدار: ${product.low_stock_threshold.toLocaleString("fa-IR")}`,
    };
  }

  return null;
}

export const notificationService = {
  derivePermissions(snapshot: PermissionSnapshot): PermissionNotification[] {
    if (!snapshot.initialized) return [];
    const results: PermissionNotification[] = [];
    for (const item of Object.values(snapshot.permissions)) {
      if (item.status === "granted" || item.status === "unsupported" || item.status === "restricted") {
        continue;
      }
      results.push({
        id: `permission-${item.id}`,
        kind: "permission_required",
        severity: item.status === "denied" ? "warning" : "info",
        permissionId: item.id,
        permissionStatus: item.status,
        title: `دسترسی نیازمند تأیید: ${item.title}`,
        description: item.benefit,
        context:
          item.status === "denied"
            ? "این دسترسی در مرورگر مسدود شده است؛ برای استفاده کامل از قابلیت‌ها راهنما را ببینید."
            : "تا زمان فعال‌سازی واقعی روی این دستگاه در فهرست باقی می‌ماند.",
        deniedGuide: item.deniedGuide,
      });
    }
    return results;
  },
  deriveShagerdRecommendation(user: User | null | undefined): ShagerdRecommendationNotification[] {
    if (!user || user.is_system_admin) return [];
    const storeText = `${user.store_name ?? ""} ${user.username ?? ""}`
      .replace(/ي/g, "ی")
      .replace(/ك/g, "ک")
      .toLocaleLowerCase("fa-IR");
    const retailKeywords = [
      "پت",
      "شاپ",
      "تنقلات",
      "خواربار",
      "سوپر",
      "مارکت",
      "غذایی",
      "بقالی",
      "شیرینی",
      "پروتئین",
      "آجیل",
      "خشکبار",
      "لبنیات",
      "عطاری",
      "پخش",
      "میوه",
    ];
    const matchesKeyword = retailKeywords.some((kw) => storeText.includes(kw));
    const matchesRetailIndustry = user.industry_id === 15;
    if (!matchesKeyword && !matchesRetailIndustry) return [];
    return [
      {
        id: "shagerd-recommendation",
        kind: "shagerd_recommendation",
        severity: "info",
        title: "پیشنهاد ویژه برای فروشگاه شما: اپلیکیشن شاگرد",
        description:
          "برای مدیریت سریع‌تر فروش روزانه، صندوق، کالاهای پرفروش و مشتریان فروشگاه‌هایی مثل پت‌شاپ، خواربار و تنقلات، اپلیکیشن «شاگرد» مخصوص کسب‌وکار شما طراحی شده است.",
        context: "مشاهده و شروع رایگان در shagerdapp.ir",
        externalUrl: "https://shagerdapp.ir",
      },
    ];
  },
  deriveProfile(user: User | null | undefined): ProfileNotification[] {
    if (!user || user.is_system_admin || user.is_store_owner !== true) return [];
    const incomplete = [user.first_name, user.last_name, user.phone, user.email]
      .some((value) => !value?.trim());
    if (!incomplete) return [];
    return [{
      id: "profile-completion",
      kind: "profile_completion",
      severity: "info",
      title: "پروفایل شما کامل نیست",
      description: "نام، نام خانوادگی و راه‌های تماس را در پروفایل خود تکمیل کنید.",
      context: "این یادآوری مانع استفاده از برنامه نمی‌شود.",
      route: "/setting/profile",
    }];
  },
  deriveUpdate(update: AppUpdateSnapshot): UpdateNotification[] {
    const release = update.release;
    const forced = Boolean(release?.force);
    const ready = ["ready", "deferred", "applying"].includes(update.status);
    if (!ready && !forced) return [];
    if (
      release
      && releaseMatchesInstalled(release, update.currentVersion, update.currentBuildId)
    ) {
      return [];
    }
    return [{
      id: "app-update-ready",
      kind: "app_update_ready",
      severity: forced || release?.priority === "critical" || release?.priority === "important"
        ? "critical"
        : "info",
      title: forced ? "بروزرسانی اجباری تنظیم" : "نسخه جدید تنظیم آماده است",
      description: release?.summary ?? "آخرین نسخه برنامه برای نصب روی این دستگاه آماده شده است.",
      context: release ? `نسخه ${release.version}` : "برای مشاهده جزئیات، بخش بروزرسانی را باز کنید.",
      route: "/setting/update",
    }];
  },
  deriveBelowCost(products: readonly Product[]): BelowCostNotification[] {
    const flagged = products.filter((product) => !product.deleted_at && !product.is_hidden && isSellingBelowCost(product));
    if (flagged.length === 0) return [];
    const sampleNames = flagged.slice(0, 3).map((item) => `«${productName(item)}»`).join("، ");
    const extraCount = flagged.length - 3;
    const summary = extraCount > 0
      ? `${sampleNames} و ${extraCount.toLocaleString("fa-IR")} کالای دیگر`
      : sampleNames;
    return [{
      id: "below-cost-review",
      kind: "below_cost_review",
      severity: "warning",
      count: flagged.length,
      title: "نیازمند بررسی: فروش زیر قیمت خرید",
      description: `قیمت فروش ${flagged.length.toLocaleString("fa-IR")} کالا کمتر از قیمت خرید ثبت شده است (${summary}).`,
      context: "اگر این قیمت‌گذاری عمدی نیست، پیش از فروش آن را بررسی و اصلاح کنید.",
      route: "/dashboard/products/below-cost",
    }];
  },
  derive(products: readonly Product[]): InventoryNotification[] {
    return products
      .map(deriveProductNotification)
      .filter((item): item is InventoryNotification => item !== null)
      .sort((left, right) => {
        if (left.severity !== right.severity) return left.severity === "critical" ? -1 : 1;
        return left.productName.localeCompare(right.productName, "fa");
      });
  },

  deriveBackup(status: BackupStatus): BackupNotification[] {
    const settings = status.settings;
    if (!status.hasRecoverableData) return [];

    const notifications: BackupNotification[] = [];
    if (settings?.lastFailure) {
      notifications.push({
        id: "backup-failed",
        kind: "backup_failed",
        severity: "critical",
        title: "ذخیره فایل پشتیبان ناموفق بود",
        description: "آخرین تلاش برای نوشتن فایل پشتیبان کامل نشد.",
        context: backupErrorMessage(new Error(settings.lastFailure)),
        route: "/setting/backup",
      });
    }

    if (settings?.handle && settings.mode !== "manual" && settings.permission !== "granted") {
      notifications.push({
        id: "backup-permission-required",
        kind: "backup_permission_required",
        severity: "warning",
        title: "دسترسی فایل پشتیبان نیاز به تأیید دارد",
        description: "مرورگر هنوز اجازهٔ نوشتن در مقصد پشتیبان را تأیید نکرده است.",
        context: "تنظیمات فایل پشتیبان را باز کنید و مقصد را دوباره متصل کنید.",
        route: "/setting/backup",
      });
    } else if (!status.dirty) return notifications;
    else if (!settings?.onboardingCompleted) {
      notifications.push({
        id: "backup-not-configured",
        kind: "backup_not_configured",
        severity: "warning",
        title: "فایل پشتیبان راه‌اندازی نشده است",
        description: "تغییرات قابل بازیابی این حساب هنوز در یک فایل محلی ذخیره نشده‌اند.",
        context: "برای انتخاب مقصد، تنظیمات فایل پشتیبان را باز کنید.",
        route: "/setting/backup",
      });
    } else if (settings.mode === "manual") {
      notifications.push({
        id: "backup-manual-required",
        kind: "backup_manual_required",
        severity: "warning",
        title: "ذخیره دستی فایل پشتیبان لازم است",
        description: "در این مرورگر، ذخیره خودکار فایل پشتیبان پشتیبانی نمی‌شود.",
        context: "برای دریافت نسخه تازه، ذخیره را به‌صورت دستی آغاز کنید.",
        route: "/setting/backup",
      });
    } else if (settings.permission !== "granted") {
      notifications.push({
        id: "backup-permission-required",
        kind: "backup_permission_required",
        severity: "warning",
        title: "دسترسی فایل پشتیبان نیاز به تأیید دارد",
        description: "مرورگر بدون اقدام مستقیم شما اجازه نوشتن در مقصد را نمی‌دهد.",
        context: "تنظیمات فایل پشتیبان را باز کنید و مقصد را دوباره متصل کنید.",
        route: "/setting/backup",
      });
    }
    return notifications;
  },
};
