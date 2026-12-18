import { useEffect, useState, type ComponentType } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Cross2Icon, PlusIcon } from "@radix-ui/react-icons";
import { Dialog, IconButton } from "@radix-ui/themes";
import {
  ChevronLeft,
  Crown,
  FileSpreadsheet,
  LockKeyhole,
  PackagePlus,
  ScanLine,
} from "lucide-react";

import { accessState } from "@/shared/access/access-state";
import { notifySubscriptionRestriction } from "@/shared/access/subscription-limit";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { networkService } from "@/shared/lib/infrastructure/network/network-service";
import { notifyToast } from "@/shared/lib/notifications/toast";
import { Button } from "@/shared/ui/button/button";
import "./add-product-menu.css";

export type AddProductMethodId = "manual" | "excel" | "invoice_scan";
export type AddProductDisabledKind =
  | "plan"
  | "permission"
  | "offline"
  | "unavailable";
export type AddProductOption = {
  id: AddProductMethodId;
  title: string;
  description: string;
  to: "/inventory/add" | "/tools/import" | "/tools/invoices";
  enabled: boolean;
  disabledKind?: AddProductDisabledKind;
  disabledReason?: string;
};

export function getAddProductOptions({
  isOffline,
  capacityFull = false,
}: {
  isOffline: boolean;
  capacityFull?: boolean;
}): AddProductOption[] {
  const canWrite = accessState.canWrite();
  const canCreate = accessState.hasStorePermission("products.create");
  const canImport = accessState.hasStorePermission("tools.import");
  const importIncluded = accessState.canUse("import.xlsx");
  const importAvailable = accessState.isDomainToolEnabled("import");
  const invoiceIncluded =
    accessState.canUse("invoices.purchase") ||
    accessState.canUse("invoices.sale");
  const canInvoice =
    accessState.hasStorePermission("invoices.post") ||
    accessState.hasStorePermission("invoices.view");
  const capacityReason = "ظرفیت مجاز محصولات در پلن فعلی تکمیل شده است.";

  return [
    {
      id: "manual",
      title: "ثبت محصول",
      description: "افزودن محصول به‌صورت تکی و دستی",
      to: "/inventory/add",
      enabled: canWrite && canCreate && !capacityFull,
      disabledKind:
        capacityFull || !canWrite
          ? "plan"
          : !canCreate
            ? "permission"
            : undefined,
      disabledReason: capacityFull
        ? capacityReason
        : !canWrite
          ? "ثبت محصول در پلن فعلی فعال نیست."
          : !canCreate
            ? "نقش شما مجوز ثبت محصول را ندارد."
            : undefined,
    },
    {
      id: "excel",
      title: "ورود محصولات از اکسل",
      description: "ثبت گروهی محصولات با فایل اکسل",
      to: "/tools/import",
      enabled:
        canWrite &&
        canImport &&
        importIncluded &&
        importAvailable &&
        !capacityFull,
      disabledKind:
        capacityFull || !canWrite || !importIncluded
          ? "plan"
          : !importAvailable
            ? "unavailable"
            : !canImport
              ? "permission"
              : undefined,
      disabledReason: capacityFull
        ? capacityReason
        : !canWrite || !importIncluded
          ? "ورود گروهی اکسل در پلن فعلی شما فعال نیست."
          : !importAvailable
            ? "ابزار ورود اکسل در حال حاضر در دسترس نیست."
            : !canImport
              ? "نقش شما مجوز ورود گروهی محصولات را ندارد."
              : undefined,
    },
    {
      id: "invoice_scan",
      title: "اسکن فاکتور",
      description: "استخراج و ثبت اطلاعات محصولات از فاکتور کاغذی یا تصویر",
      to: "/tools/invoices",
      enabled: canWrite && invoiceIncluded && canInvoice && !isOffline,
      disabledKind:
        !canWrite || !invoiceIncluded
          ? "plan"
          : !canInvoice
            ? "permission"
            : isOffline
              ? "offline"
              : undefined,
      disabledReason:
        !canWrite || !invoiceIncluded
          ? "اسکن فاکتور در پلن فعلی شما فعال نیست."
          : !canInvoice
            ? "نقش شما مجوز استفاده از فاکتورها را ندارد."
            : isOffline
              ? "اسکن هوشمند فاکتور به اتصال اینترنت نیاز دارد."
              : undefined,
    },
  ];
}

const icons: Record<
  AddProductMethodId,
  ComponentType<{ size?: number; strokeWidth?: number }>
> = { manual: PackagePlus, excel: FileSpreadsheet, invoice_scan: ScanLine };
const statusLabel = (kind?: AddProductDisabledKind) =>
  kind === "plan"
    ? "ویژه پلن بالاتر"
    : kind === "offline"
      ? "نیازمند اینترنت"
      : kind === "permission"
        ? "بدون دسترسی"
        : kind === "unavailable"
          ? "موقتاً غیرفعال"
          : undefined;
const upgradeMessage = (options: AddProductOption[]) => {
  const locked = options.filter((option) => option.disabledKind === "plan");
  return locked.length === 0
    ? "برای استفاده حرفه‌ای‌تر از ابزارهای ورود محصول، پلن خود را ارتقا دهید."
    : locked.length === 1
      ? `برای استفاده از «${locked[0].title}»، پلن خود را ارتقا دهید.`
      : "برای دسترسی به ابزارهای محدودشده ورود محصول، پلن خود را ارتقا دهید.";
};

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
  useEntitlementAccess();
  const [open, setOpen] = useState(false);
  const [isOffline, setIsOffline] = useState(() => networkService.isOffline());
  useEffect(
    () =>
      networkService.subscribe(() => setIsOffline(networkService.isOffline())),
    [],
  );
  const options = getAddProductOptions({ isOffline, capacityFull });

  const select = (option: AddProductOption) => {
    if (!option.enabled) {
      if (capacityFull && option.id !== "invoice_scan") {
        setOpen(false);
        notifySubscriptionRestriction(new Error("INVENTORY_LIMIT_REACHED"));
        return;
      }
      notifyToast.warning(
        option.disabledReason ?? "این روش در حال حاضر در دسترس نیست.",
      );
      return;
    }
    setOpen(false);
    if (option.to === "/inventory/add")
      void navigate({ to: option.to, search: { catalogId: undefined } });
    else void navigate({ to: option.to });
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger>
        <Button
          type="button"
          size={size}
          variant="solid"
          color="violet"
          className="shrink-0"
          data-spotlight-id="products-add"
        >
          <PlusIcon aria-hidden="true" />
          <span>{label}</span>
        </Button>
      </Dialog.Trigger>
      <Dialog.Content
        dir="rtl"
        className="add-product-methods-dialog"
        aria-describedby="add-product-methods-description"
      >
        <header className="add-product-methods-header">
          <span className="add-product-methods-heading-icon" aria-hidden="true">
            <PackagePlus size={23} />
          </span>
          <div>
            <Dialog.Title className="add-product-methods-title">
              انتخاب روش افزودن محصول
            </Dialog.Title>
            <Dialog.Description
              id="add-product-methods-description"
              className="add-product-methods-subtitle"
            >
              روشی را انتخاب کنید که با حجم و نوع اطلاعات شما هماهنگ است.
            </Dialog.Description>
          </div>
          <Dialog.Close>
            <IconButton
              type="button"
              variant="soft"
              color="gray"
              radius="large"
              className="add-product-methods-close"
              aria-label="بستن"
            >
              <Cross2Icon width="20" height="20" />
            </IconButton>
          </Dialog.Close>
        </header>
        <div className="add-product-methods-list">
          {options.map((option) => {
            const MethodIcon = icons[option.id];
            const status = statusLabel(option.disabledKind);
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => select(option)}
                aria-disabled={!option.enabled}
                data-disabled-kind={option.disabledKind}
                className="add-product-method-card"
              >
                <span className="add-product-method-icon" aria-hidden="true">
                  <MethodIcon size={28} strokeWidth={1.8} />
                </span>
                <span className="add-product-method-copy">
                  <span className="add-product-method-title-row">
                    <strong>{option.title}</strong>
                    {status ? (
                      <span className="add-product-method-status">
                        {status}
                      </span>
                    ) : null}
                  </span>
                  <span className="add-product-method-description">
                    {option.enabled
                      ? option.description
                      : option.disabledReason}
                  </span>
                </span>
                <span className="add-product-method-action" aria-hidden="true">
                  {option.enabled ? (
                    <ChevronLeft size={22} />
                  ) : (
                    <LockKeyhole size={21} />
                  )}
                </span>
              </button>
            );
          })}
        </div>
        <aside className="add-product-upgrade-widget">
          <span className="add-product-upgrade-crown" aria-hidden="true">
            <Crown size={45} />
          </span>
          <div className="add-product-upgrade-copy">
            <strong>دسترسی به قابلیت‌های بیشتر</strong>
            <span>{upgradeMessage(options)}</span>
          </div>
          <button
            type="button"
            className="add-product-upgrade-button"
            onClick={() => {
              setOpen(false);
              void navigate({ to: "/setting/subscription" });
            }}
          >
            <Crown size={19} aria-hidden="true" />
            خرید یا ارتقای پلن
          </button>
        </aside>
      </Dialog.Content>
    </Dialog.Root>
  );
}
