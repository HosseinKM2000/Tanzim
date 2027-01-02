import { useRefreshProductsFromServer } from "@/features/setting/mutations/use-product-refresh";
import { getCategories } from "@/features/setting/api/categories.api";
import { categoryStorage } from "@/shared/lib/infrastructure/storage/category-storage";
import { queueService } from "@/shared/lib/infrastructure/sync/queue.service";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { categoryKeys } from "@/features/setting/query/query-keys";
import { Button } from "@/shared/ui/button/button";
import { CheckCircledIcon, ReloadIcon, TrashIcon } from "@radix-ui/react-icons";
import { Badge, Box, Callout, Card, Flex, Text } from "@radix-ui/themes";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { PageGuide } from "@/features/app/layout/page-guide";

export default function ProductSettings() {
  const online = useOnline();
  const queryClient = useQueryClient();
  const refresh = useRefreshProductsFromServer();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const recoveryQuery = useQuery({
    queryKey: ["recovery-queue-summary"],
    queryFn: async () => {
      const [all, pairs, dupCategories, invoiceCancels] = await Promise.all([
        queueService.getAll(),
        queueService.findCancelledCreateDeletePairs(),
        queueService.findDuplicateCategoryErrors(),
        queueService.findIdempotentInvoiceCancelConflicts(),
      ]);
      return {
        total: all.length,
        pairCount: pairs.pairCount,
        pairRows: pairs.rowIds.length,
        dupCategoryCount: dupCategories.length,
        invoiceCancelCount: invoiceCancels.length,
      };
    },
  });

  const handleClearNeutralPairs = async () => {
    setBusyAction("pairs");
    try {
      const res = await queueService.clearCancelledCreateDeletePairs();
      await recoveryQuery.refetch();
      void syncService.sync();
      toast.success(
        res.pairCount > 0
          ? `${res.pairCount.toLocaleString("fa-IR")} جفت خنثی (${res.removedRows.toLocaleString("fa-IR")} ردیف) پاک‌سازی شد.`
          : "جفت خنثی‌شده‌ای برای پاک‌سازی وجود نداشت.",
      );
    } catch {
      toast.error("پاک‌سازی جفت‌های خنثی انجام نشد.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleReconcileCategories = async () => {
    setBusyAction("categories");
    try {
      const remote = await getCategories();
      if (remote.length > 0) {
        await categoryStorage.replaceAll(remote);
        await queryClient.invalidateQueries({ queryKey: categoryKeys.all });
      }
      const res = await queueService.reconcileDuplicateCategoriesWithServer(remote);
      await recoveryQuery.refetch();
      void syncService.sync();
      toast.success(
        res.matchedCount > 0
          ? `${res.matchedCount.toLocaleString("fa-IR")} دسته‌بندی تکراری با سرور تطبیق داده شد.`
          : "دسته‌بندی تکراری منطبق با سرور پیدا نشد.",
      );
    } catch {
      toast.error("دریافت دسته‌بندی‌ها از سرور و تطبیق ناموفق بود.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryInvoiceCancels = async () => {
    setBusyAction("invoices");
    try {
      const count = await queueService.retryIdempotentInvoiceCancelConflicts();
      if (count > 0) {
        await syncService.sync();
      }
      await recoveryQuery.refetch();
      toast.success(
        count > 0
          ? `${count.toLocaleString("fa-IR")} مورد ابطال فاکتور دوباره همگام‌سازی شد.`
          : "موردی برای همگام‌سازی مجدد وجود نداشت.",
      );
    } catch {
      toast.error("همگام‌سازی مجدد ابطال فاکتورها ناموفق بود.");
    } finally {
      setBusyAction(null);
    }
  };

  const summary = recoveryQuery.data;
  const hasQuickFixes = Boolean(
    summary && (summary.pairCount > 0 || summary.dupCategoryCount > 0 || summary.invoiceCancelCount > 0),
  );

  return (
    <Box className="space-y-5" dir="rtl">
      <PageGuide section="ابزارها" sectionTo="/tools" title="بازیابی" description="کارهای در انتظار را بررسی کنید و تازه‌ترین اطلاعات تأییدشده مجموعه را دوباره دریافت کنید." icon={ReloadIcon} helpTopic="recovery" />

      {!online && (
        <Callout.Root color="amber">
          <Callout.Text>
            برای دریافت آخرین اطلاعات از سرور، اتصال اینترنت لازم است.
          </Callout.Text>
        </Callout.Root>
      )}

      {hasQuickFixes && summary && (
        <Card className="w-full space-y-4">
          <Flex justify="between" align="center" gap="3" wrap="wrap">
            <Box>
              <Text as="div" size="4" weight="bold">رفع موارد گیرکرده در صف همگام‌سازی</Text>
              <Text as="div" size="2" color="gray" mt="1">
                این اقدامات فقط ردیف‌های خنثی یا از قبل ثبت‌شده روی سرور را تعیین تکلیف می‌کنند و به داده‌های تاییدشده آسیبی نمی‌زنند.
              </Text>
            </Box>
            <Badge color="amber" variant="soft" size="2">
              {summary.total.toLocaleString("fa-IR")} ردیف در صف
            </Badge>
          </Flex>

          {summary.pairCount > 0 && (
            <Flex
              direction={{ initial: "column", sm: "row" }}
              justify="between"
              align={{ initial: "stretch", sm: "center" }}
              gap="3"
              className="border-t border-foreground/10 pt-3"
            >
              <Box>
                <Text as="div" size="3" weight="medium">
                  جفت‌های خنثی (ساخت ردشده + حذف بعدی): {summary.pairCount.toLocaleString("fa-IR")} مورد ({summary.pairRows.toLocaleString("fa-IR")} ردیف)
                </Text>
                <Text as="div" size="2" color="gray" mt="1">
                  مواردی که ساخت اولیه‌شان روی سرور انجام نشده و بعداً خودتان آن‌ها را حذف کرده‌اید.
                </Text>
              </Box>
              <Button
                className="min-h-11 shrink-0"
                color="amber"
                variant="soft"
                loading={busyAction === "pairs"}
                disabled={busyAction !== null}
                onClick={() => void handleClearNeutralPairs()}
              >
                <TrashIcon />
                پاک‌سازی جفت‌های خنثی
              </Button>
            </Flex>
          )}

          {summary.dupCategoryCount > 0 && (
            <Flex
              direction={{ initial: "column", sm: "row" }}
              justify="between"
              align={{ initial: "stretch", sm: "center" }}
              gap="3"
              className="border-t border-foreground/10 pt-3"
            >
              <Box>
                <Text as="div" size="3" weight="medium">
                  دسته‌بندی‌های تکراری (موجود روی سرور): {summary.dupCategoryCount.toLocaleString("fa-IR")} مورد
                </Text>
                <Text as="div" size="2" color="gray" mt="1">
                  این دسته‌بندی‌ها از قبل روی سرور ثبت شده‌اند؛ با تطبیق، نسخه سرور جایگزین می‌شود.
                </Text>
              </Box>
              <Button
                className="min-h-11 shrink-0"
                variant="soft"
                disabled={!online || busyAction !== null}
                loading={busyAction === "categories"}
                onClick={() => void handleReconcileCategories()}
              >
                <CheckCircledIcon />
                تطبیق با دسته موجود سرور
              </Button>
            </Flex>
          )}

          {summary.invoiceCancelCount > 0 && (
            <Flex
              direction={{ initial: "column", sm: "row" }}
              justify="between"
              align={{ initial: "stretch", sm: "center" }}
              gap="3"
              className="border-t border-foreground/10 pt-3"
            >
              <Box>
                <Text as="div" size="3" weight="medium">
                  ابطال تکراری فاکتور: {summary.invoiceCancelCount.toLocaleString("fa-IR")} مورد
                </Text>
                <Text as="div" size="2" color="gray" mt="1">
                  این فاکتورها قبلاً روی سرور ابطال شده‌اند و اکنون بدون تغییر دوباره موجودی قابل همگام‌سازی هستند.
                </Text>
              </Box>
              <Button
                className="min-h-11 shrink-0"
                variant="soft"
                disabled={!online || busyAction !== null}
                loading={busyAction === "invoices"}
                onClick={() => void handleRetryInvoiceCancels()}
              >
                <ReloadIcon />
                همگام‌سازی مجدد ابطال فاکتور
              </Button>
            </Flex>
          )}
        </Card>
      )}

      <Card className="recovery-refresh-panel w-full">
        <Flex
          direction={{ initial: "column", sm: "row" }}
          justify="between"
          align={{ initial: "stretch", sm: "center" }}
          gap="4"
        >
          <Box>
            <Text as="div" size="4" weight="bold">به‌روزرسانی محصولات از سرور</Text>
            <Text as="div" size="2" color="gray" mt="2">
              ابتدا کارهای در انتظار بررسی می‌شوند و سپس تازه‌ترین اطلاعات تأییدشده مجموعه دریافت می‌شود. تا پایان این کار صفحه را نبندید.
            </Text>
          </Box>
          <Button
            className="min-h-11 shrink-0"
            disabled={!online}
            loading={refresh.isPending}
            onClick={() => setConfirmOpen(true)}
          >
            <ReloadIcon />
            تازه‌سازی اطلاعات
          </Button>
        </Flex>
      </Card>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="محصولات تازه‌سازی شوند؟"
        description="کارهای در انتظار بررسی می‌شوند و تازه‌ترین اطلاعات تأییدشده مجموعه دریافت می‌شود. تا پایان این کار صفحه را نبندید."
        confirmLabel="تازه‌سازی"
        variant="warning"
        loading={refresh.isPending}
        onConfirm={() =>
          refresh.mutate(undefined, { onSuccess: () => setConfirmOpen(false) })
        }
      />
    </Box>
  );
}
