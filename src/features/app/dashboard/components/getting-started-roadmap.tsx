import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  CheckCircledIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Cross2Icon,
  RocketIcon,
} from "@radix-ui/react-icons";
import { Badge, Box, Card, Flex, IconButton, Progress, Text } from "@radix-ui/themes";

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
    setPrefs(readRoadmapPrefs(userId, storeId));
    const syncPrefs = () => setPrefs(readRoadmapPrefs(userId, storeId));
    window.addEventListener(ROADMAP_PREFS_EVENT, syncPrefs);
    return () => window.removeEventListener(ROADMAP_PREFS_EVENT, syncPrefs);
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
      const updated = writeRoadmapPrefs({ completionToasted: true }, userId, storeId);
      setPrefs(updated);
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
          <RocketIcon /> نمایش نقشه راه شروع فعالیت ({roadmap.completedCount.toLocaleString("fa-IR")} از{" "}
          {roadmap.totalCount.toLocaleString("fa-IR")})
        </Button>
      </Box>
    );
  }

  return (
    <Card size="3" variant="surface" mb="4" dir="rtl" className="border border-violet-200/80 dark:border-violet-800/60">
      <Flex direction="column" gap="3">
        <Flex align="start" justify="between" gap="3" wrap="wrap">
          <Flex align="center" gap="2" className="min-w-0 flex-1">
            <Flex align="center" justify="center" className="h-9 w-9 shrink-0 rounded-xl bg-violet-600/15 text-violet-700 dark:text-violet-300" aria-hidden="true">
              <RocketIcon width="18" height="18" />
            </Flex>
            <Box className="min-w-0 flex-1">
              <Flex align="center" gap="2" wrap="wrap">
                <Text size="3" weight="bold">نقشه راه شروع فعالیت</Text>
                <Badge size="1" color="violet" variant="soft" radius="full">
                  {roadmap.completedCount.toLocaleString("fa-IR")} از{" "}
                  {roadmap.totalCount.toLocaleString("fa-IR")}
                </Badge>
                <Button
                  type="button"
                  size="1"
                  variant="ghost"
                  color="violet"
                  onClick={() => startGuidedTour()}
                >
                  راهنمای تعاملی
                </Button>
              </Flex>
              <Text as="div" size="1" color="gray" mt="1">
                {roadmap.isOperationallyEmpty
                  ? "برای شروع کار با تنظیم، مراحل زیر را انجام دهید تا داشبورد با داده‌های واقعی فعال شود."
                  : "مراحل باقی‌مانده را تکمیل کنید تا تمام گزارش‌ها و امکانات مجموعه آماده شوند."}
              </Text>
            </Box>
          </Flex>

          <Flex align="center" gap="1">
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              aria-label={prefs.collapsed ? "باز کردن نقشه راه" : "جمع کردن نقشه راه"}
              onClick={() =>
                setPrefs(writeRoadmapPrefs({ collapsed: !prefs.collapsed }, userId, storeId))
              }
            >
              {prefs.collapsed ? <ChevronDownIcon /> : <ChevronUpIcon />}
            </IconButton>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              aria-label="بستن نقشه راه"
              onClick={() => setPrefs(writeRoadmapPrefs({ dismissed: true }, userId, storeId))}
            >
              <Cross2Icon />
            </IconButton>
          </Flex>
        </Flex>

        <Progress value={roadmap.progressPercent} color="violet" size="2" />

        {!prefs.collapsed ? (
          <Flex direction="column" gap="2" mt="1">
            {roadmap.steps.map((step) => (
              <Box
                key={step.id}
                className={`rounded-xl border p-3 transition-colors ${
                  step.isNext
                    ? "border-violet-400 bg-violet-50/70 dark:border-violet-600 dark:bg-violet-950/30"
                    : step.completed
                      ? "border-emerald-200/70 bg-emerald-50/40 dark:border-emerald-900/50 dark:bg-emerald-950/20"
                      : "border-gray-200/70 dark:border-gray-800"
                }`}
              >
                <Flex align="center" justify="between" gap="3" wrap="wrap">
                  <Flex align="start" gap="2" className="min-w-0 flex-1">
                    <Box className="mt-0.5 shrink-0">
                      {step.completed ? (
                        <CheckCircledIcon width="18" height="18" className="text-emerald-600" />
                      ) : (
                        <span
                          className={`inline-block h-4 w-4 rounded-full border-2 ${
                            step.isNext ? "border-violet-600" : "border-gray-400"
                          }`}
                        />
                      )}
                    </Box>
                    <Box className="min-w-0 flex-1">
                      <Flex align="center" gap="2" wrap="wrap">
                        <Text
                          size="2"
                          weight="bold"
                          className={step.completed ? "line-through opacity-75" : ""}
                        >
                          {step.title}
                        </Text>
                        {step.isNext ? (
                          <Badge size="1" color="violet" variant="solid" radius="full">
                            مرحله بعدی پیشنهادی
                          </Badge>
                        ) : null}
                      </Flex>
                      <Text as="div" size="1" color="gray" mt="1">
                        {step.description}
                      </Text>
                    </Box>
                  </Flex>

                  {!step.completed ? (
                    step.id === "first_product" ? (
                      <AddProductMenu label={step.actionLabel} size="2" />
                    ) : (
                      <Button
                        asChild
                        size="2"
                        variant={step.isNext ? "solid" : "soft"}
                        color={step.isNext ? "violet" : "gray"}
                      >
                        <Link to={step.to}>{step.actionLabel}</Link>
                      </Button>
                    )
                  ) : null}
                </Flex>
              </Box>
            ))}
          </Flex>
        ) : null}
      </Flex>
    </Card>
  );
}
