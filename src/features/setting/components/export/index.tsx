import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { useSyncStatus } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { Button } from "@/shared/ui/button/button";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { DownloadIcon, FaceIcon } from "@radix-ui/react-icons";
import { Box, Callout, Flex, Separator, Text } from "@radix-ui/themes";
import { useState } from "react";
import { toast } from "sonner";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { accessState } from "@/shared/access/access-state";
import { useAuth } from "@/shared/auth/use-auth";
import { isAdmin } from "@/shared/access/authorization";

import {
  exportService,
  type ExportFormat,
  type ExportScope,
} from "../../services/export.service";
import DataScope from "./data-scope";
import FormatCads from "./file-format";

const ExportTools = ({
  initialScope = "all",
  initialCategoryId = null,
}: {
  initialScope?: ExportScope;
  initialCategoryId?: number | null;
}) => {
  const online = useOnline();
  useEntitlementAccess();
  const { user } = useAuth();
  const localAllowed = isAdmin(user) || accessState.canUse("export.local");
  const serverAllowed = isAdmin(user) || accessState.canUse("export.server");

  const { pending } = useSyncStatus();

  const [format, setFormat] = useState<ExportFormat>("xlsx");

  const [scope, setScope] = useState<ExportScope>(initialScope);

  const [categoryId, setCategoryId] = useState<number | null>(initialCategoryId);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const [busy, setBusy] = useState<"local" | "server" | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<"local" | "server" | null>(null);

  const options = { format, scope, categoryId, selectedIds };
  const selectionValid =
    (scope !== "category" || categoryId != null) &&
    (scope !== "selected" || selectedIds.length > 0);

  const run = async (source: "local" | "server") => {
    setBusy(source);

    try {
      if (source === "local") {
        const count = await exportService.exportLocal(options);

        toast.success(`${count} محصول از داده های محلی خروجی گرفته شد`);
      } else {
        await exportService.exportServer(options);

        toast.success("خروجی سرور دریافت شد");
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "خروجی گرفتن ناموفق بود",
      );
    } finally {
      setBusy(null);
      setPendingConfirmation(null);
    }
  };

  const confirmationCopy = pendingConfirmation === "server"
    ? {
        title: "خروجی از داده‌های سرور گرفته شود؟",
        description: "آخرین اطلاعات تأییدشده فروشگاه از سرور دریافت می‌شود و فایل خروجی روی دستگاه شما دانلود خواهد شد.",
        source: "اطلاعات تأییدشده روی سرور",
        note: "این کار به اینترنت نیاز دارد و هیچ اطلاعاتی را تغییر نمی‌دهد یا حذف نمی‌کند.",
      }
    : {
        title: "خروجی از داده‌های محلی گرفته شود؟",
        description: "از اطلاعاتی که الان روی همین دستگاه دارید فایل خروجی ساخته و دانلود می‌شود.",
        source: "اطلاعات ذخیره‌شده روی همین دستگاه",
        note: "این کار بدون تغییر یا حذف اطلاعات انجام می‌شود.",
      };

  return (
    <Box mt={"6"}>
      <Callout.Root>
        <Callout.Icon>
          <FaceIcon />
        </Callout.Icon>
        <Callout.Text size={"2"} className="text-right">
          می توانید قبل از گرفتن لیست محصولات, نوع فایل خروجی و بازه محصولات
          مدنظر را انتخاب کنید.
        </Callout.Text>
      </Callout.Root>
      <Separator size={"4"} mt={"3"} />
      <FormatCads value={format} onChange={setFormat} />
      <DataScope
        scope={scope}
        onScopeChange={setScope}
        categoryId={categoryId}
        onCategoryChange={setCategoryId}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
      />

      {pending > 0 && (
        <Callout.Root color="amber" mt={"5"} dir="rtl">
          <Callout.Text size={"2"}>
            {pending} تغییر هنوز همگام نشده است؛ خروجی محلی و خروجی سرور می
            توانند متفاوت باشند.
          </Callout.Text>
        </Callout.Root>
      )}

      <Flex mt={"5"} direction={"column"} gapY={"3"}>
        <Button
          disabled={!localAllowed || !selectionValid}
          loading={busy === "local"}
          onClick={() => setPendingConfirmation("local")}
        >
          <DownloadIcon />
          خروجی داده های محلی
        </Button>

        <Button
          variant="soft"
          disabled={!online || !serverAllowed || !selectionValid}
          loading={busy === "server"}
          onClick={() => setPendingConfirmation("server")}
        >
          <DownloadIcon />
          خروجی داده های سرور
        </Button>

        <Text size={"1"} color="gray" className="text-right">
          {scope === "selected" &&
            `${selectedIds.length.toLocaleString("fa-IR")} محصول انتخاب شده است. `}
          {online
            ? serverAllowed
              ? "خروجی همین دستگاه برای دسترسی سریع آماده می‌شود؛ خروجی آنلاین بر پایه آخرین اطلاعات تأییدشده مجموعه است."
              : localAllowed ? "خروجی سرور در طرح فعلی فعال نیست؛ خروجی محلی همچنان در دسترس است." : "قابلیت خروجی در طرح فعلی فعال نیست."
            : localAllowed ? "در حالت آفلاین فقط خروجی داده های محلی در دسترس است." : "قابلیت خروجی در طرح فعلی فعال نیست."}
        </Text>
      </Flex>

      <ConfirmDialog
        open={pendingConfirmation !== null}
        onOpenChange={(open) => {
          if (!open) setPendingConfirmation(null);
        }}
        title={confirmationCopy.title}
        description={confirmationCopy.description}
        icon={<DownloadIcon width="22" height="22" />}
        details={
          <Box className="export-confirm-summary">
            <Text as="span" size="1" color="gray">مبنای فایل خروجی</Text>
            <Text as="span" size="2" weight="bold">{confirmationCopy.source}</Text>
            <Text as="p" size="1" color="gray">{confirmationCopy.note}</Text>
          </Box>
        }
        confirmLabel="تأیید و گرفتن خروجی"
        cancelLabel="فعلاً نه"
        loading={busy !== null}
        disabled={busy !== null}
        onConfirm={() => {
          if (pendingConfirmation) void run(pendingConfirmation);
        }}
      />
    </Box>
  );
};

export default ExportTools;
