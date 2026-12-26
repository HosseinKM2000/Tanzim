import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Cross2Icon, DownloadIcon, MixerHorizontalIcon, Share1Icon } from "@radix-ui/react-icons";
import { Box, Dialog, Flex, IconButton, Popover, Separator, Spinner, Text } from "@radix-ui/themes";

import { accessState } from "@/shared/access/access-state";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { useAuth } from "@/shared/auth/use-auth";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import type { Product } from "../types";
import { inventoryService } from "../services/inventory-service";
import {
  canShareFileNatively,
  createProductsCatalogPdf,
  triggerFileDownload,
} from "../services/products-pdf";

function useIsMobileViewport() {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 767px)").matches : false,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 767px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return isMobile;
}

export function ShareProductsMenu({
  products,
  categoryNames,
  categoryId,
  selectedProductIds,
}: {
  products: readonly Product[];
  categoryNames: ReadonlyMap<number, string>;
  categoryId: number | null;
  selectedProductIds?: ReadonlySet<number>;
}) {
  const navigate = useNavigate();
  const isMobile = useIsMobileViewport();
  const { user } = useAuth();
  useEntitlementAccess();

  const [open, setOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<"download" | "share" | null>(null);

  const canExport =
    accessState.hasStorePermission("products.view") &&
    accessState.hasStorePermission("tools.export") &&
    accessState.canUseTool("export");

  const storeName = user?.store_name?.trim() || "تنظیم";
  const exportCount = selectedProductIds?.size ?? products.length;
  const shareLabel = selectedProductIds ? "اشتراک‌گذاری محصولات انتخاب‌شده" : "دانلود و اشتراک‌گذاری فهرست محصولات";

  const ensureReadyForExport = (): boolean => {
    if (!canExport) {
      notifyToast.warning("دسترسی یا مجوز پلن برای دریافت خروجی محصولات فعال نیست.");
      return false;
    }
    if (exportCount === 0) {
      notifyToast.warning("محصولی در محدوده فعلی برای خروجی وجود ندارد.");
      return false;
    }
    if (busyAction !== null) return false;
    return true;
  };

  const preparePdf = async () => {
    const scope = captureSyncAccountContext();
    const exportProducts = selectedProductIds
      ? (await inventoryService.getAll({ include_hidden: true })).filter(product => !product.deleted_at && selectedProductIds.has(product.id))
      : products;
    assertSyncAccountCurrent(scope);
    if (exportProducts.length !== exportCount) throw new Error("فهرست محصولات انتخاب‌شده تغییر کرده است.");
    const file = await createProductsCatalogPdf({ products: exportProducts, categoryNames, storeName });
    assertSyncAccountCurrent(scope);
    return file;
  };

  const handleDownloadPdf = async () => {
    if (!ensureReadyForExport()) return;
    setBusyAction("download");
    try {
      const file = await preparePdf();
      triggerFileDownload(file);
      setOpen(false);
      notifyToast.success(`فایل PDF (${exportCount.toLocaleString("fa-IR")} محصول) دانلود شد.`);
    } catch {
      notifyToast.error("تولید فایل PDF با خطا مواجه شد.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSharePdf = async () => {
    if (!ensureReadyForExport()) return;
    setBusyAction("share");
    try {
      const file = await preparePdf();
      if (canShareFileNatively(file)) {
        try {
          await navigator.share({
            title: `فهرست محصولات ${storeName}`,
            files: [file],
          });
          setOpen(false);
          notifyToast.success("فهرست محصولات برای اشتراک‌گذاری آماده شد.");
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            setOpen(false);
            return;
          }
        }
      }
      triggerFileDownload(file);
      setOpen(false);
      notifyToast.info("مرورگر از اشتراک‌گذاری مستقیم فایل پشتیبانی نمی‌کند؛ فایل PDF دانلود شد.");
    } catch {
      notifyToast.error("آماده‌سازی فایل برای اشتراک‌گذاری ناموفق بود.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdvancedExport = () => {
    setOpen(false);
    void navigate({
      to: "/tools/export",
      search: categoryId != null ? { scope: "category", categoryId } : { scope: "all", categoryId: undefined },
    });
  };

  const triggerButton = (
    <IconButton
      type="button"
      size="2"
      variant="soft"
      color={selectedProductIds ? "teal" : "gray"}
      className="inventory-share-trigger h-10 w-10 shrink-0"
      data-spotlight-id="products-share"
      aria-label={shareLabel}
      title={shareLabel}
    >
      {busyAction ? <Spinner size="1" /> : <Share1Icon width="18" height="18" aria-hidden="true" />}
    </IconButton>
  );

  const menuContent = (
    <Flex direction="column" gap="2" dir="rtl">
      <Text size="1" color="gray">
        {exportCount > 0
          ? `${exportCount.toLocaleString("fa-IR")} ${selectedProductIds ? "محصول انتخاب‌شده" : "محصول در محدوده فعلی"}`
          : "محصولی در محدوده فعلی نیست"}
      </Text>

      <button
        type="button"
        disabled={busyAction !== null}
        onClick={() => void handleDownloadPdf()}
        className="flex w-full cursor-pointer items-start gap-3 rounded-xl border border-gray-200/80 p-3 text-right transition-colors hover:border-violet-400 hover:bg-violet-50/70 disabled:opacity-60 dark:border-gray-800 dark:hover:border-violet-700 dark:hover:bg-violet-950/30"
      >
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-600/15 text-violet-700 dark:text-violet-300">
          {busyAction === "download" ? <Spinner size="1" /> : <DownloadIcon width="18" height="18" />}
        </span>
        <Box className="min-w-0 flex-1">
          <Text size="2" weight="bold">دانلود PDF محصولات</Text>
          <Text as="div" size="1" color="gray" mt="1">
            دریافت مستقیم فایل استاندارد و قابل ارائه به مشتری.
          </Text>
        </Box>
      </button>

      <button
        type="button"
        disabled={busyAction !== null}
        onClick={() => void handleSharePdf()}
        className="flex w-full cursor-pointer items-start gap-3 rounded-xl border border-gray-200/80 p-3 text-right transition-colors hover:border-violet-400 hover:bg-violet-50/70 disabled:opacity-60 dark:border-gray-800 dark:hover:border-violet-700 dark:hover:bg-violet-950/30"
      >
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-600/15 text-violet-700 dark:text-violet-300">
          {busyAction === "share" ? <Spinner size="1" /> : <Share1Icon width="18" height="18" />}
        </span>
        <Box className="min-w-0 flex-1">
          <Text size="2" weight="bold">اشتراک‌گذاری محصولات</Text>
          <Text as="div" size="1" color="gray" mt="1">
            ارسال مستقیم PDF از طریق واتساپ، بله و سایر برنامه‌ها.
          </Text>
        </Box>
      </button>

      {!selectedProductIds && <><Separator size="4" my="1" />

      <button
        type="button"
        disabled={busyAction !== null}
        onClick={handleAdvancedExport}
        className="flex w-full cursor-pointer items-start gap-3 rounded-xl border border-gray-200/80 p-3 text-right transition-colors hover:border-violet-400 hover:bg-violet-50/70 disabled:opacity-60 dark:border-gray-800 dark:hover:border-violet-700 dark:hover:bg-violet-950/30"
      >
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-600/15 text-violet-700 dark:text-violet-300">
          <MixerHorizontalIcon width="18" height="18" />
        </span>
        <Box className="min-w-0 flex-1">
          <Text size="2" weight="bold">خروجی پیشرفته</Text>
          <Text as="div" size="1" color="gray" mt="1">
            انتخاب فرمت اکسل/CSV، ستون‌ها و تنظیمات کامل خروجی.
          </Text>
        </Box>
      </button></>}
    </Flex>
  );

  if (isMobile) {
    return (
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger>{triggerButton}</Dialog.Trigger>
        <Dialog.Content dir="rtl" className="app-bottom-sheet-dialog">
          <Flex align="center" justify="between" mb="3">
            <Dialog.Title size="4" mb="0">{shareLabel}</Dialog.Title>
            <Dialog.Close>
              <IconButton type="button" variant="soft" color="gray" aria-label="بستن">
                <Cross2Icon />
              </IconButton>
            </Dialog.Close>
          </Flex>
          {menuContent}
        </Dialog.Content>
      </Dialog.Root>
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger>{triggerButton}</Popover.Trigger>
      <Popover.Content dir="rtl" align="start" sideOffset={8} width="340px">
        <Text as="div" size="2" weight="bold" mb="1">{shareLabel}</Text>
        {menuContent}
      </Popover.Content>
    </Popover.Root>
  );
}
