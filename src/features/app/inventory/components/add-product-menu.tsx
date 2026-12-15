import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CameraIcon, Cross2Icon, FileTextIcon, PlusIcon, UploadIcon } from "@radix-ui/react-icons";
import { Badge, Box, Dialog, Flex, IconButton, Popover, Text } from "@radix-ui/themes";

import { Button } from "@/shared/ui/button/button";
import { accessState } from "@/shared/access/access-state";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { notifyToast } from "@/shared/lib/notifications/toast";

export type AddProductMethodId = "manual" | "excel" | "invoice_scan";

export type AddProductOption = {
  id: AddProductMethodId;
  title: string;
  description: string;
  to: "/inventory/add" | "/tools/import" | "/tools/invoices";
  enabled: boolean;
  disabledReason?: string;
};

export function getAddProductOptions(params: {
  isOffline: boolean;
  capacityFull?: boolean;
}): AddProductOption[] {
  const canWrite = accessState.canWrite();
  const canCreateProduct = canWrite && accessState.hasStorePermission("products.create");
  const canImportExcel =
    canWrite &&
    accessState.hasStorePermission("tools.import") &&
    accessState.canUseTool("import");
  const canScanInvoice =
    canWrite &&
    (accessState.hasStorePermission("invoices.post") ||
      accessState.hasStorePermission("invoices.view"));

  return [
    {
      id: "manual",
      title: "ثبت محصول",
      description: "افزودن محصول به‌صورت تکی و دستی.",
      to: "/inventory/add",
      enabled: canCreateProduct && !params.capacityFull,
      disabledReason: params.capacityFull
        ? "ظرفیت مجاز محصولات در طرح فعلی تکمیل شده است."
        : !canCreateProduct
          ? "دسترسی ثبت محصول برای نقش شما فعال نیست."
          : undefined,
    },
    {
      id: "excel",
      title: "ورود محصولات از اکسل",
      description: "ثبت گروهی محصولات با استفاده از فایل اکسل.",
      to: "/tools/import",
      enabled: canImportExcel && !params.capacityFull,
      disabledReason: params.capacityFull
        ? "ظرفیت مجاز محصولات در طرح فعلی تکمیل شده است."
        : !canImportExcel
          ? "دسترسی ورود گروهی اکسل در طرح یا نقش فعلی فعال نیست."
          : undefined,
    },
    {
      id: "invoice_scan",
      title: "اسکن فاکتور",
      description: "استخراج و ثبت اطلاعات محصولات از طریق اسکن فاکتور.",
      to: "/tools/invoices",
      enabled: canScanInvoice && !params.isOffline,
      disabledReason: params.isOffline
        ? "اسکن هوشمند فاکتور نیازمند اتصال اینترنت است."
        : !canScanInvoice
            ? "دسترسی ثبت فاکتور برای نقش شما فعال نیست."
            : undefined,
    },
  ];
}

function OptionIcon({ id }: { id: AddProductMethodId }) {
  if (id === "manual") return <PlusIcon width="18" height="18" />;
  if (id === "excel") return <UploadIcon width="18" height="18" />;
  return <CameraIcon width="18" height="18" />;
}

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

export function AddProductMenu({
  label = "افزودن محصول",
  size = "2",
  capacityFull = false,
}: {
  label?: string;
  size?: "1" | "2" | "3";
  capacityFull?: boolean;
}) {
  const navigate = useNavigate();
  const isMobile = useIsMobileViewport();
  useEntitlementAccess();
  const [open, setOpen] = useState(false);
  const [isOffline, setIsOffline] = useState(() => networkService.isOffline());

  useEffect(() => networkService.subscribe(() => setIsOffline(networkService.isOffline())), []);

  const options = getAddProductOptions({ isOffline, capacityFull });

  const handleSelect = (option: AddProductOption) => {
    if (!option.enabled) {
      if (capacityFull && option.id !== "invoice_scan" && accessState.canWrite() && accessState.hasStorePermission("products.create")) {
        setOpen(false);
        notifySubscriptionRestriction(new Error("INVENTORY_LIMIT_REACHED"));
        return;
      }
      notifyToast.warning(option.disabledReason ?? "امکان استفاده از این روش در حال حاضر وجود ندارد.");
      return;
    }
    setOpen(false);
    if (option.to === "/inventory/add") {
      void navigate({ to: "/inventory/add", search: { catalogId: undefined } });
    } else {
      void navigate({ to: option.to });
    }
  };

  const triggerButton = (
    <Button type="button" size={size} variant="solid" color="violet" className="shrink-0" data-spotlight-id="products-add">
      <PlusIcon width="16" height="16" aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );

  const listContent = (
    <Flex direction="column" gap="2" dir="rtl">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          onClick={() => handleSelect(option)}
          aria-disabled={!option.enabled}
          className={`flex w-full items-start gap-3 rounded-xl border p-3 text-right transition-colors ${
            option.enabled
              ? "cursor-pointer border-gray-200/80 hover:border-violet-400 hover:bg-violet-50/70 dark:border-gray-800 dark:hover:border-violet-700 dark:hover:bg-violet-950/30"
              : "cursor-not-allowed border-gray-200/50 opacity-60 dark:border-gray-800/50"
          }`}
        >
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-600/15 text-violet-700 dark:text-violet-300">
            <OptionIcon id={option.id} />
          </span>
          <Box className="min-w-0 flex-1">
            <Flex align="center" gap="2" wrap="wrap">
              <Text size="2" weight="bold">{option.title}</Text>
              {!option.enabled ? (
                <Badge size="1" color="amber" variant="soft" radius="full">
                  {option.id === "invoice_scan" && isOffline ? "نیازمند اینترنت" : "محدود"}
                </Badge>
              ) : null}
            </Flex>
            <Text as="div" size="1" color="gray" mt="1">
              {option.enabled ? option.description : (option.disabledReason ?? option.description)}
            </Text>
          </Box>
        </button>
      ))}
    </Flex>
  );

  if (isMobile) {
    return (
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger>{triggerButton}</Dialog.Trigger>
        <Dialog.Content dir="rtl" className="app-bottom-sheet-dialog">
          <Flex align="center" justify="between" mb="3">
            <Flex align="center" gap="2">
              <FileTextIcon width="18" height="18" />
              <Dialog.Title size="4" mb="0">انتخاب روش افزودن محصول</Dialog.Title>
            </Flex>
            <Dialog.Close>
              <IconButton type="button" variant="soft" color="gray" aria-label="بستن">
                <Cross2Icon />
              </IconButton>
            </Dialog.Close>
          </Flex>
          {listContent}
        </Dialog.Content>
      </Dialog.Root>
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger>{triggerButton}</Popover.Trigger>
      <Popover.Content dir="rtl" align="start" sideOffset={8} width="340px">
        <Text as="div" size="2" weight="bold" mb="2">انتخاب روش افزودن محصول</Text>
        {listContent}
      </Popover.Content>
    </Popover.Root>
  );
}
import { notifySubscriptionRestriction } from "@/shared/access/subscription-limit";
