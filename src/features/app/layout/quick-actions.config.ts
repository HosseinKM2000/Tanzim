import type { ComponentType } from "react";
import {
  AlertTriangle,
  Camera,
  FileSpreadsheet,
  FolderTree,
  PackagePlus,
  ReceiptText,
  Tag,
  Users,
} from "lucide-react";

import type { User } from "@/features/auth/types";
import { accessState, type EntitlementEvaluation } from "@/shared/access/access-state";
import { isAdmin } from "@/shared/access/authorization";
import type { DomainToolId } from "@/shared/access/tools";

export type QuickActionTone =
  | "emerald"
  | "blue"
  | "purple"
  | "orange"
  | "rose"
  | "indigo"
  | "amber"
  | "teal";

export type QuickActionIcon = ComponentType<{
  className?: string;
  size?: number | string;
  strokeWidth?: number;
  "aria-hidden"?: boolean;
}>;

export type QuickActionRoute =
  | "/inventory/add"
  | "/inventory/list"
  | "/tools/invoices"
  | "/tools/import"
  | "/tools/counterparties"
  | "/tools/categories"
  | "/tools/labels"
  | "/tools/catalog"
  | "/dashboard/products/low-stock"
  | "/dashboard/financial"
  | "/dashboard/reports";

export type QuickActionItem = {
  id: string;
  label: string;
  icon: QuickActionIcon;
  tone: QuickActionTone;
  route: QuickActionRoute;
  search?: Record<string, unknown>;
  featureFlag?: string;
  permission?: string;
  capabilities?: readonly string[];
  toolId?: DomainToolId;
  requiresWrite?: boolean;
  pilotRoute?: QuickActionRoute;
  pilotFeatureFlag?: string;
};

export type QuickActionToneStyles = {
  iconBg: string;
  iconText: string;
  ring: string;
};

export const QUICK_ACTION_TONE_STYLES: Record<QuickActionTone, QuickActionToneStyles> = {
  emerald: {
    iconBg: "bg-emerald-50 dark:bg-emerald-950/60",
    iconText: "text-emerald-600 dark:text-emerald-400",
    ring: "ring-emerald-200/70 dark:ring-emerald-800/50",
  },
  blue: {
    iconBg: "bg-sky-50 dark:bg-sky-950/60",
    iconText: "text-sky-600 dark:text-sky-400",
    ring: "ring-sky-200/70 dark:ring-sky-800/50",
  },
  purple: {
    iconBg: "bg-purple-50 dark:bg-purple-950/60",
    iconText: "text-purple-600 dark:text-purple-400",
    ring: "ring-purple-200/70 dark:ring-purple-800/50",
  },
  orange: {
    iconBg: "bg-orange-50 dark:bg-orange-950/60",
    iconText: "text-orange-600 dark:text-orange-400",
    ring: "ring-orange-200/70 dark:ring-orange-800/50",
  },
  rose: {
    iconBg: "bg-rose-50 dark:bg-rose-950/60",
    iconText: "text-rose-600 dark:text-rose-400",
    ring: "ring-rose-200/70 dark:ring-rose-800/50",
  },
  indigo: {
    iconBg: "bg-indigo-50 dark:bg-indigo-950/60",
    iconText: "text-indigo-600 dark:text-indigo-400",
    ring: "ring-indigo-200/70 dark:ring-indigo-800/50",
  },
  amber: {
    iconBg: "bg-amber-50 dark:bg-amber-950/60",
    iconText: "text-amber-600 dark:text-amber-400",
    ring: "ring-amber-200/70 dark:ring-amber-800/50",
  },
  teal: {
    iconBg: "bg-teal-50 dark:bg-teal-950/60",
    iconText: "text-teal-600 dark:text-teal-400",
    ring: "ring-teal-200/70 dark:ring-teal-800/50",
  },
};

export const QUICK_ACTIONS: readonly QuickActionItem[] = [
  {
    id: "add-product",
    label: "ثبت محصول",
    icon: PackagePlus,
    tone: "emerald",
    route: "/inventory/add",
    search: { catalogId: undefined },
    permission: "products.create",
    requiresWrite: true,
  },
  {
    id: "create-invoice",
    label: "ثبت فاکتور",
    icon: ReceiptText,
    tone: "orange",
    route: "/tools/invoices",
    permission: "invoices.view",
    capabilities: ["invoices.purchase", "invoices.sale"],
  },
  {
    id: "excel-import",
    label: "ورود اکسل",
    icon: FileSpreadsheet,
    tone: "purple",
    route: "/tools/import",
    search: { method: undefined },
    permission: "tools.import",
    toolId: "import",
  },
  {
    id: "camera-import",
    label: "ورود با دوربین",
    icon: Camera,
    tone: "teal",
    route: "/tools/import",
    search: { method: "camera" },
    permission: "tools.import",
    toolId: "import",
    requiresWrite: true,
  },
  {
    id: "categories",
    label: "دسته‌بندی‌ها",
    icon: FolderTree,
    tone: "indigo",
    route: "/tools/categories",
    permission: "categories.manage",
    toolId: "categories",
  },
  {
    id: "add-label",
    label: "افزودن برچسب",
    icon: Tag,
    tone: "blue",
    route: "/tools/labels",
    permission: "labels.manage",
    toolId: "labels",
    requiresWrite: true,
  },
  {
    id: "counterparties",
    label: "طرف‌حساب‌ها",
    icon: Users,
    tone: "rose",
    route: "/tools/counterparties",
    permission: "counterparties.view",
    capabilities: ["invoices.purchase", "invoices.sale"],
  },
  {
    id: "low-stock",
    label: "کمبود موجودی",
    icon: AlertTriangle,
    tone: "amber",
    route: "/dashboard/products/low-stock",
    permission: "products.view",
  },
] as const;

const FEATURE_FLAG_STORAGE_PREFIX = "tanzim:feature:";

export type FeatureFlagResolver = (flag: string) => boolean;

export function isFeatureFlagEnabled(
  flag: string,
  flags?: Record<string, boolean>,
): boolean {
  if (flags && flag in flags) {
    return Boolean(flags[flag]);
  }
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(`${FEATURE_FLAG_STORAGE_PREFIX}${flag}`);
      if (stored === "true" || stored === "1") return true;
      if (stored === "false" || stored === "0") return false;
    } catch {
      // Ignore storage access failures in private/sandboxed contexts.
    }
  }
  return false;
}

export type QuickActionFilterContext = {
  user: User | null | undefined;
  access?: EntitlementEvaluation;
  featureFlags?: Record<string, boolean>;
  hasPermission?: (permission: string) => boolean;
  canWrite?: () => boolean;
  canUseCapability?: (capability: string) => boolean;
  canUseTool?: (toolId: DomainToolId) => boolean;
};

export function filterQuickActions(
  items: readonly QuickActionItem[],
  context: QuickActionFilterContext,
): QuickActionItem[] {
  const administrator = isAdmin(context.user);
  const checkPermission = context.hasPermission ?? ((p: string) => accessState.hasStorePermission(p));
  const checkWrite = context.canWrite ?? (() => accessState.canWrite());
  const checkCapability = context.canUseCapability ?? ((cap: string) => accessState.canUse(cap));
  const checkTool = context.canUseTool ?? ((toolId: DomainToolId) => accessState.canUseTool(toolId));
  const blockedOffline = !administrator && Boolean(context.access?.requiresOnlineVerification);

  return items.filter((item) => {
    if (item.featureFlag && !isFeatureFlagEnabled(item.featureFlag, context.featureFlags)) {
      return false;
    }
    if (item.requiresWrite && (blockedOffline || !checkWrite())) {
      return false;
    }
    if (item.permission && !checkPermission(item.permission)) {
      return false;
    }
    if (
      item.capabilities
      && item.capabilities.length > 0
      && (blockedOffline || !item.capabilities.some((cap) => checkCapability(cap)))
    ) {
      return false;
    }
    if (item.toolId && (blockedOffline || !checkTool(item.toolId))) {
      return false;
    }
    return true;
  });
}

export function resolveQuickActionRoute(
  item: Pick<QuickActionItem, "route" | "pilotRoute" | "pilotFeatureFlag">,
  featureFlags?: Record<string, boolean>,
): QuickActionRoute {
  if (
    item.pilotRoute
    && item.pilotFeatureFlag
    && isFeatureFlagEnabled(item.pilotFeatureFlag, featureFlags)
  ) {
    return item.pilotRoute;
  }
  return item.route;
}
