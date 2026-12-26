import { accessState } from "@/shared/access/access-state";
import { isAdmin } from "@/shared/access/authorization";
import type { User } from "@/features/auth/types";
import type { Product } from "@/features/app/inventory/types";
import type { BackupStatus } from "@/features/backup/types";
import type { DashboardStats } from "../types";

export type RoadmapStepId =
  | "store_profile"
  | "categories"
  | "first_product"
  | "initial_stock"
  | "first_operation"
  | "backup_setup";

export type RoadmapStep = {
  id: RoadmapStepId;
  title: string;
  description: string;
  actionLabel: string;
  to: string;
  completed: boolean;
  isNext: boolean;
};

export type RoadmapPreferences = {
  dismissed: boolean;
  collapsed: boolean;
  completionToasted: boolean;
};

const PREFS_EVENT = "tanzim-roadmap-prefs-change";

function prefsKey(userId?: number | null, storeId?: number | null): string {
  return `tanzim-roadmap-prefs-v1:${userId ?? "anon"}:${storeId ?? "default"}`;
}

export function readRoadmapPrefs(userId?: number | null, storeId?: number | null): RoadmapPreferences {
  if (typeof window === "undefined") {
    return { dismissed: false, collapsed: false, completionToasted: false };
  }
  try {
    const raw = window.localStorage.getItem(prefsKey(userId, storeId));
    if (!raw) return { dismissed: false, collapsed: false, completionToasted: false };
    const parsed = JSON.parse(raw) as Partial<RoadmapPreferences>;
    return {
      dismissed: Boolean(parsed.dismissed),
      collapsed: Boolean(parsed.collapsed),
      completionToasted: Boolean(parsed.completionToasted),
    };
  } catch {
    return { dismissed: false, collapsed: false, completionToasted: false };
  }
}

export function writeRoadmapPrefs(
  patch: Partial<RoadmapPreferences>,
  userId?: number | null,
  storeId?: number | null,
): RoadmapPreferences {
  const next = { ...readRoadmapPrefs(userId, storeId), ...patch };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(prefsKey(userId, storeId), JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(PREFS_EVENT));
    } catch {
      // Ignore storage failures in restricted modes.
    }
  }
  return next;
}

export const ROADMAP_PREFS_EVENT = PREFS_EVENT;

export type DeriveRoadmapInput = {
  user: User | null | undefined;
  products: readonly Product[];
  categoriesCount: number;
  invoicesCount: number;
  backupStatus?: BackupStatus;
  stats?: DashboardStats;
};

export function deriveGettingStartedRoadmap(input: DeriveRoadmapInput): {
  steps: RoadmapStep[];
  completedCount: number;
  totalCount: number;
  progressPercent: number;
  allCompleted: boolean;
  isOperationallyEmpty: boolean;
} {
  const { user, products, categoriesCount, invoicesCount, backupStatus, stats } = input;
  const isOwner = Boolean(user && (user.is_store_owner !== false || isAdmin(user)));
  const isOperationallyEmpty = products.length === 0 && invoicesCount === 0;

  const rawSteps: Omit<RoadmapStep, "isNext">[] = [];

  if (isOwner) {
    const hasCustomName = Boolean(
      user?.first_name?.trim() && user.first_name.trim() !== "کاربر",
    );
    const hasCustomStore = Boolean(
      user?.store_name?.trim() && user.store_name.trim() !== "کاربر تنظیم",
    );
    rawSteps.push({
      id: "store_profile",
      title: "تکمیل مشخصات مجموعه",
      description: "نام و نام مجموعه خود را برای نمایش روی فاکتورها و گزارش‌ها تنظیم کنید.",
      actionLabel: "تکمیل اطلاعات",
      to: "/setting/profile",
      completed: hasCustomName && hasCustomStore,
    });
  }

  if (accessState.hasStorePermission("categories.manage") && accessState.canUseTool("categories")) {
    rawSteps.push({
      id: "categories",
      title: "آماده‌سازی دسته‌بندی‌ها",
      description: "دسته‌بندی‌های پیش‌فرض را بررسی یا دسته‌بندی اختصاصی کالاها را اضافه کنید.",
      actionLabel: "مدیریت دسته‌بندی",
      to: "/tools/categories",
      completed: categoriesCount > 0,
    });
  }

  if (accessState.hasStorePermission("products.create")) {
    rawSteps.push({
      id: "first_product",
      title: "افزودن اولین محصول",
      description: "اولین کالا را به‌صورت دستی، با اسکن بارکد یا ورود گروهی اکسل ثبت کنید.",
      actionLabel: "افزودن محصول",
      to: "/inventory/add",
      completed: products.length > 0,
    });
  }

  if (accessState.hasStorePermission("products.quantity.change")) {
    rawSteps.push({
      id: "initial_stock",
      title: "ثبت موجودی اولیه",
      description: "تعداد موجودی واقعی قفسه را برای حداقل یک کالا وارد کنید.",
      actionLabel: "تنظیم موجودی",
      to: products.length > 0 ? "/inventory/list" : "/inventory/add",
      completed: products.some((p) => (p.quantity ?? 0) > 0),
    });
  }

  if (
    accessState.hasStorePermission("invoices.view") ||
    accessState.hasStorePermission("invoices.post")
  ) {
    rawSteps.push({
      id: "first_operation",
      title: "ثبت اولین فاکتور یا عملیات",
      description: "اولین فاکتور فروش یا خرید خود را ثبت کنید تا گزارش‌ها فعال شوند.",
      actionLabel: "ثبت فاکتور",
      to: "/tools/invoices",
      completed: invoicesCount > 0 || (stats?.todayActionCount ?? 0) > 0,
    });
  }

  if (isOwner && backupStatus?.hasRecoverableData) {
    rawSteps.push({
      id: "backup_setup",
      title: "آماده‌سازی پشتیبان‌گیری",
      description: "ذخیره خودکار فایل پشتیبان را برای امنیت داده‌های مجموعه فعال کنید.",
      actionLabel: "تنظیم پشتیبان",
      to: "/setting/backup",
      completed: Boolean(backupStatus.settings?.onboardingCompleted),
    });
  }

  let foundNext = false;
  const steps: RoadmapStep[] = rawSteps.map((step) => {
    const isNext = !step.completed && !foundNext;
    if (isNext) foundNext = true;
    return { ...step, isNext };
  });

  const completedCount = steps.filter((s) => s.completed).length;
  const totalCount = steps.length;
  const progressPercent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100;
  const allCompleted = totalCount > 0 && completedCount === totalCount;

  return {
    steps,
    completedCount,
    totalCount,
    progressPercent,
    allCompleted,
    isOperationallyEmpty,
  };
}
