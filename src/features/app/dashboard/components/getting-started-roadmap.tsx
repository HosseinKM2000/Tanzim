import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BookOpen, Boxes, Building2, CheckCircle2, ChevronLeft, Clock3, Database, Play, ReceiptText, Rocket, Sparkles, X, CloudUpload, Package } from "lucide-react";
import { Box, Text } from "@radix-ui/themes";

import { Button } from "@/shared/ui/button/button";
import { AddProductMenu } from "@/features/app/inventory/components/add-product-menu";
import { useAuth } from "@/shared/auth/use-auth";
import { useProducts } from "@/features/app/inventory/mutations/use-products";
import { useCategories } from "@/features/setting/mutations/use-categories";
import { useBackupStatus } from "@/features/backup/hooks/use-backup-status";
import { invoiceRepository } from "@/features/invoices/invoice-repository";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { startGuidedTour } from "@/features/onboarding/guided-tour";
import type { DashboardStats } from "../types";
import {
  deriveGettingStartedRoadmap,
  readRoadmapPrefs,
  ROADMAP_PREFS_EVENT,
  writeRoadmapPrefs,
} from "../services/getting-started-roadmap";
import "./getting-started-roadmap.css";

const stepIcons = {
  store_profile: Building2,
  categories: Boxes,
  first_product: Package,
  initial_stock: Database,
  first_operation: ReceiptText,
  backup_setup: CloudUpload,
};

export function GettingStartedRoadmap({ stats }: { stats?: DashboardStats }) {
  const { user } = useAuth();
  const userId = user?.id;
  const storeId = user?.store_id;

  const productsQuery = useProducts();
  const categoriesQuery = useCategories();
  const backupStatus = useBackupStatus();
  const invoicesQuery = useQuery({
    queryKey: ["roadmap-invoices", userId, storeId],
    queryFn: () => invoiceRepository.getAll().catch(() => []),
    enabled: Boolean(user),
  });

  const [prefs, setPrefs] = useState(() => readRoadmapPrefs(userId, storeId));

  useEffect(() => {
    let active = true;
    const syncPrefs = () => setPrefs(readRoadmapPrefs(userId, storeId));
    queueMicrotask(() => { if (active) syncPrefs(); });
    window.addEventListener(ROADMAP_PREFS_EVENT, syncPrefs);
    return () => {
      active = false;
      window.removeEventListener(ROADMAP_PREFS_EVENT, syncPrefs);
    };
  }, [userId, storeId]);

  const roadmap = useMemo(
    () =>
      deriveGettingStartedRoadmap({
        user,
        products: productsQuery.data ?? [],
        categoriesCount: categoriesQuery.data?.length ?? 0,
        invoicesCount: invoicesQuery.data?.length ?? 0,
        backupStatus,
        stats,
      }),
    [
      user,
      productsQuery.data,
      categoriesQuery.data,
      invoicesQuery.data,
      backupStatus,
      stats,
    ],
  );

  useEffect(() => {
    if (roadmap.allCompleted && !prefs.completionToasted) {
      writeRoadmapPrefs({ completionToasted: true }, userId, storeId);
      notifyToast.success("راه‌اندازی اولیه مجموعه با موفقیت تکمیل شد!");
    }
  }, [roadmap.allCompleted, prefs.completionToasted, userId, storeId]);

  if (roadmap.totalCount === 0) return null;
  if (roadmap.allCompleted && !roadmap.isOperationallyEmpty) return null;

  if (prefs.dismissed) {
    return (
      <Box mb="3" dir="rtl">
        <Button
          size="1"
          variant="soft"
          color="violet"
          onClick={() => setPrefs(writeRoadmapPrefs({ dismissed: false, collapsed: false }, userId, storeId))}
        >
          <Rocket size={16} /> نمایش نقشه راه شروع فعالیت ({roadmap.completedCount.toLocaleString("fa-IR")} از{" "}
          {roadmap.totalCount.toLocaleString("fa-IR")})
        </Button>
      </Box>
    );
  }

  return (
    <section className="getting-started" dir="rtl" aria-label="نقشه راه شروع فعالیت">
      <header className="getting-started__header">
        <span className="getting-started__rocket" aria-hidden="true"><Rocket /></span>
        <div className="getting-started__intro">
          <h2>نقشه راه شروع فعالیت</h2>
          <p>{roadmap.isOperationallyEmpty
            ? "برای شروع کار با تنظیم، مراحل زیر را انجام دهید تا داشبورد با داده‌های واقعی فعال شود."
            : "مراحل باقی‌مانده را تکمیل کنید تا تمام گزارش‌ها و امکانات مجموعه آماده شوند."}</p>
        </div>
        <div className="getting-started__header-actions">
          <button type="button" className="getting-started__guide" onClick={() => startGuidedTour("app-overview")}><Play size={16} />راهنمای تعاملی</button>
          <span className="getting-started__count">{roadmap.completedCount.toLocaleString("fa-IR")} از {roadmap.totalCount.toLocaleString("fa-IR")}</span>
        </div>
      </header>
      <div className="getting-started__progress" role="progressbar" aria-label="پیشرفت نقشه راه" aria-valuenow={roadmap.completedCount} aria-valuemin={0} aria-valuemax={roadmap.totalCount}>
        <div className="getting-started__segments" aria-hidden="true">{roadmap.steps.map((step) => <span key={step.id} data-completed={step.completed} />)}</div>
        <Text>پیشرفت: {roadmap.completedCount.toLocaleString("fa-IR")} از {roadmap.totalCount.toLocaleString("fa-IR")} مرحله ({roadmap.progressPercent.toLocaleString("fa-IR")}٪)</Text>
      </div>
      {!prefs.collapsed && <div className="getting-started__steps">
        {roadmap.steps.map((step, index) => {
          const Icon = stepIcons[step.id];
          return <div key={step.id} className="getting-started__step" data-state={step.isNext ? "next" : step.completed ? "done" : "pending"}>
            <span className="getting-started__number">{(index + 1).toLocaleString("fa-IR")}</span>
            <span className="getting-started__step-icon" aria-hidden="true"><Icon /></span>
            <div className="getting-started__step-copy"><h3>{step.title}</h3><p>{step.description}</p></div>
            {step.isNext && <span className="getting-started__suggestion"><Sparkles size={16} />مرحله بعدی پیشنهادی</span>}
            <div className="getting-started__step-action">
              {step.completed ? <span className="getting-started__done"><CheckCircle2 size={18} />تکمیل شده</span>
                : step.id === "first_product" ? <AddProductMenu label={step.actionLabel} size="2" />
                  : <Button asChild size="2" variant={step.isNext ? "solid" : "soft"} color={step.isNext ? "violet" : "gray"}><Link to={step.to}>{step.actionLabel}{step.isNext && <ChevronLeft size={17} />}</Link></Button>}
            </div>
          </div>;
        })}
      </div>}
      <footer className="getting-started__footer">
        <button type="button" onClick={() => setPrefs(writeRoadmapPrefs({ dismissed: true }, userId, storeId))}><X size={18} />بستن</button>
        <button type="button" onClick={() => setPrefs(writeRoadmapPrefs({ collapsed: !prefs.collapsed }, userId, storeId))}><Clock3 size={18} />{prefs.collapsed ? "نمایش مراحل" : "بعداً انجام می‌دهم"}</button>
        <button type="button" className="getting-started__help" onClick={() => startGuidedTour("app-overview")}><BookOpen size={18} />اجرای دوباره راهنما</button>
      </footer>
    </section>
  );
}
