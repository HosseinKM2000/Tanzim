import ExportTools from "@/features/setting/components/export";
import type { ExportScope } from "@/features/setting/services/export.service";
import { Box } from "@radix-ui/themes";
import { createFileRoute } from "@tanstack/react-router";
import { DownloadIcon } from "@radix-ui/react-icons";
import { PageGuide } from "@/features/app/layout/page-guide";

type ExportSearch = {
  scope?: ExportScope;
  categoryId?: number;
};

export const Route = createFileRoute("/tools/export")({
  validateSearch: (search: Record<string, unknown>): ExportSearch => ({
    scope:
      search.scope === "category" || search.scope === "low_stock" || search.scope === "selected" || search.scope === "all"
        ? search.scope
        : undefined,
    categoryId:
      typeof search.categoryId === "number"
        ? search.categoryId
        : typeof search.categoryId === "string" && search.categoryId.trim() !== "" && Number.isFinite(Number(search.categoryId))
          ? Number(search.categoryId)
          : undefined,
  }),
  component: ExportPage,
});

function ExportPage() {
  const { scope, categoryId } = Route.useSearch();
  return (
    <Box dir="rtl">
      <PageGuide
        section="ابزارها"
        sectionTo="/tools"
        title="خروجی"
        description="محدوده اطلاعات را انتخاب کنید و فایل مناسب گزارش، انتقال یا بررسی را دریافت کنید."
        icon={DownloadIcon}
        helpTopic="files"
      />
      <ExportTools initialScope={scope ?? "all"} initialCategoryId={categoryId ?? null} />
    </Box>
  );
}
