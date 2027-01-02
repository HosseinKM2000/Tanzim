import { PrintOptions } from "./print-options";
import type { Layout } from "./invoice-template-pdf";
import { liveQuery } from "dexie";
import { productKeys } from "@/features/app/inventory/query/query-keys";
import { dashboardKeys } from "@/features/app/dashboard/query/dashboard-query-keys";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { ReceiptScan } from "./receipt-scan";
import { createProductInitialValues } from "@/features/app/inventory/form/product-form.initial";
import { inventoryService } from "@/features/app/inventory/services/inventory-service";
import { getCategories } from "@/features/setting/api/categories.api";
import { assertSyncAccountCurrent, captureSyncAccountContext } from "@/shared/lib/infrastructure/sync/sync-account-context";
import { toast } from "sonner";
import { MAX_PRODUCT_QUANTITY } from "@/features/app/inventory/domain/inventory-quantity";
import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import type { Product } from "@/features/app/inventory/types";
import { BulkProductPicker, ProductPicker } from "@/features/app/inventory/components/product-picker";
import { ProductImageDialog } from "@/features/app/inventory/components/product-image-dialog";
import { useQuickStockAdjustment } from "@/features/app/inventory/hooks/use-quick-stock-adjustment";
import { formatGroupedIntegerText, normalizeIntegerText } from "@/features/app/inventory/services/localized-integer";
import { BarcodeCaptureField } from "@/features/barcode/components/barcode-capture-field";
import { counterpartiesApi, counterpartyKeys } from "@/features/counterparties/api";
import { accessState } from "@/shared/access/access-state";
import { useEntitlementAccess } from "@/shared/access/use-entitlement";
import { notifySubscriptionRestriction } from "@/shared/access/subscription-limit";
import { formatJalaliDate, formatJalaliDateOnly, formatJalaliDateTime, parseJalaliDate } from "@/shared/lib/date/jalali";
import { JalaliDateField } from "@/shared/ui/date/jalali-date-field";
import { FieldMessage } from "@/shared/ui/form/field/field-message";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { syncStatusStore } from "@/shared/lib/infrastructure/sync/sync-status";
import { diagnosticErrorCode, userErrorMessage } from "@/shared/lib/presentation/user-error";
import { Button } from "@/shared/ui/button/button";
import { ConfirmDialog } from "@/shared/ui/dialog/confirm-dialog";
import { Form } from "@/shared/ui/form/form";
import { SelectInput } from "@/shared/ui/form/input/select-input";
import { CheckIcon, CubeIcon, FileTextIcon, MinusIcon, PlusIcon, ReaderIcon, Share2Icon } from "@radix-ui/react-icons";
import { Badge, Box, Card, Dialog, Flex, Heading, IconButton, Tabs, Text } from "@radix-ui/themes";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, CalendarDays, Check, ChevronDown, ChevronUp, CircleAlert, Clock3, Coins, Database, FileBadge, FileDown, FileSpreadsheet, Hash, ImageIcon, Info, Layers3, List, ListChecks, Package, Pencil, Printer, RotateCcw, Save, ScanLine, Share2, ShoppingCart, TriangleAlert, UserRound, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  clearContextualReturn,
  getContextualReturn,
  setContextualReturn,
} from "@/shared/lib/navigation/contextual-return";

import { lookupInvoiceBarcode } from "./invoice-barcode-selection";
import { sanitizeScannedValue } from "@/features/barcode/domain/barcode";
import { refreshInvoiceHistory } from "./invoice-history";
import { invoiceOutput } from "./invoice-output";
import { invoiceNumberFromSequence, invoiceSerial, nextInvoiceNumber, todayInvoiceDate, toPersianDigits } from "./invoice-number";
import { draftLinesForCurrentUnit } from "./invoice-draft";
import { convertPriceForUnit, productPackSize } from "./invoice-line-pricing";
import { parseInvoicePrice, validateInvoiceDraft, type InvoiceIssueKey, type InvoiceLineField, type InvoiceValidationMode } from "./invoice-validation";
import { invoiceRepository } from "./invoice-repository";
import { invoiceService } from "./invoice-service";
import { InvoiceReturnDialog, type InvoiceReturnDialogMode } from "./invoice-return-dialog";
import { inventoryEffectLabel, invoiceInventoryEffect, invoiceReturns } from "./invoice-return-projection";
import { archiveInvoice, saveInvoiceDraft, standaloneInvoice } from "./invoice-standalone";
import type { Invoice, InvoiceCommandLine } from "./types";
import "./invoice-tabs.css";
import { canonicalToDisplay, formatMoney, priceDisplayUnit, priceUnitLabel } from "@/shared/lib/money/money";
import { useResolvedImage } from "@/shared/lib/infrastructure/media/useImage";
import { usePersistentDraft } from "@/shared/lib/drafts/use-persistent-draft";
import { PageGuide } from "@/features/app/layout/page-guide";

type DraftLine = { scannedName?: string; suggestedProductId?: number; categoryId?: number; productId: string; quantity: string; price: string; priceSuggested?: boolean; unit: "unit" | "pack" };
type InvoiceDraftPayload = {
  type: "purchase" | "sale";
  title: string;
  invoiceDate: string;
  counterparty: string;
  counterpartyId: number | null;
  lines: DraftLine[];
  quoteId?: number;
  invoiceSequence?: string;
  documentCode?: string;
  priceUnit: string;
};
type OutputAction = "download" | "print" | "share" | "link" | "spreadsheet";
const emptyLine = (): DraftLine => ({ productId: "", quantity: "1", price: "", unit: "unit" });
const hasLineInput = (line: DraftLine) => Boolean(line.productId || line.scannedName || line.price || line.quantity !== "1" || line.unit !== "unit");
const number = (value: number) => new Intl.NumberFormat("fa-IR").format(value);
const toman = (value: number | null) => value == null ? "قابل مشاهده نیست" : formatMoney(value);
const displayPrice = (value: number | null | undefined) => value == null ? "" : String(canonicalToDisplay(value));
const canonicalPrice = (value: string) => parseInvoicePrice(value);
const currentInvoiceDate = () => formatJalaliDate(new Date());
const canUseInvoiceOutput = (invoice: Invoice) => accessState.canUse(`invoices.${invoice.invoice_type}`)
  && accessState.hasStorePermission(invoice.invoice_type === "purchase" ? "products.purchase_price.view" : "products.sale_price.view")
  && (["draft", "archived", "proforma", "accepted", "cancelled"].includes(invoice.status) || (invoice.status === "pending" && accessState.user()?.store_operating_mode === "solo"));

function InvoiceLineImage({ product, name, onPreview }: { product?: Product; name: string; onPreview(): void }) {
  const imagePath = product?.image_url?.startsWith("local://")
    ? product.image_url
    : product?.media_preview_url ?? product?.image_url ?? product?.catalog_product?.image_url ?? null;
  const resolved = useResolvedImage(imagePath);
  return (
    <button type="button" className="invoice-line-media" data-has-image={Boolean(resolved.src) || undefined} aria-label={`نمایش تصویر ${name || "محصول"}`} title="برای دیدن تصویر بزرگ کلیک کنید" disabled={!product} onClick={onPreview}>
      {resolved.src
        ? <img src={resolved.src} alt="" loading="lazy" />
        : <ImageIcon aria-hidden="true" />}
    </button>
  );
}

const INVOICE_STEPPER_HOLD = {
  holdDelayMs: 280,
  repeatDelayMs: 105,
  minRepeatDelayMs: 32,
  repeatSpeedUp: 0.82,
} as const;

function InvoiceQuantityButton({ delta, label, onStep }: { delta: -1 | 1; label: string; onStep(): void }) {
  const adjustment = useQuickStockAdjustment({
    onRepeat: onStep,
    onFinish: () => undefined,
    ...INVOICE_STEPPER_HOLD,
  });
  return <button
    type="button"
    aria-label={label}
    title="برای تغییر سریع نگه دارید"
    data-pressing={adjustment.pressing || undefined}
    data-repeating={adjustment.repeating || undefined}
    {...adjustment.holdProps}
  >{delta === 1 ? <PlusIcon /> : <MinusIcon />}</button>;
}

const fieldLabels: Record<InvoiceLineField, string> = {
  product: "نام کالا",
  quantity: "تعداد",
  unit: "واحد",
  price: "قیمت هر واحد",
  description: "شرح کالا",
};

function issueElementId(key: InvoiceIssueKey) {
  if (key === "title") return "invoice-title";
  if (key === "date") return "invoice-date";
  if (key === "lines-empty") return "invoice-add-first-product";
  if (key === "lines-limit") return "invoice-validation-summary";
  const match = /^line-(\d+)-(.+)$/.exec(key);
  return match ? `invoice-line-${match[1]}-${match[2]}` : "invoice-validation-summary";
}

function issueLocationLabel(key: InvoiceIssueKey) {
  if (key === "title") return "عنوان فاکتور";
  if (key === "date") return "تاریخ فاکتور";
  if (key === "lines-empty" || key === "lines-limit") return "ردیف‌های فاکتور";
  const match = /^line-(\d+)-(.+)$/.exec(key);
  if (!match) return "فاکتور";
  const label = fieldLabels[match[2] as InvoiceLineField] ?? "ردیف";
  return `ردیف ${number(Number(match[1]) + 1)} · ${label}`;
}

function InvoiceQuantityStepper({ index, value, onStep, onChange, onBlur, invalid = false, warning = false, describedBy }: {
  index: number;
  value: string;
  onStep(delta: -1 | 1): void;
  onChange(value: string): void;
  onBlur?: () => void;
  invalid?: boolean;
  warning?: boolean;
  describedBy?: string;
}) {
  return <div className="invoice-stepper">
    <InvoiceQuantityButton delta={1} label={`یک واحد بیشتر برای ردیف ${index + 1}`} onStep={() => onStep(1)} />
    <input
      id={`invoice-line-${index}-quantity`}
      aria-label={`تعداد ردیف ${index + 1}`}
      type="number"
      min="1"
      max={MAX_PRODUCT_QUANTITY}
      step="1"
      value={value}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      data-field-warning={warning ? "true" : undefined}
      onBlur={onBlur}
      onChange={(event) => onChange(event.target.value)}
    />
    <InvoiceQuantityButton delta={-1} label={`یک واحد کمتر برای ردیف ${index + 1}`} onStep={() => onStep(-1)} />
  </div>;
}

const INVOICE_STATUS_META = {
  draft: { label: "پیش‌نویس", icon: FileTextIcon },
  archived: { label: "بایگانی محلی · بدون تغییر موجودی", icon: FileTextIcon },
  proforma: { label: "پیش‌فاکتور", icon: FileTextIcon },
  accepted: { label: "تأییدشده", icon: Check },
  cancelled: { label: "باطل‌شده", icon: X },
  pending: { label: "در انتظار همگام‌سازی", icon: Clock3 },
  cancel_pending: { label: "لغو در انتظار", icon: Clock3 },
  rejected: { label: "پذیرفته‌نشده", icon: CircleAlert },
  conflict: { label: "نیازمند بررسی", icon: CircleAlert },
} as const;

export function InvoicesPage() {
  const access = useEntitlementAccess();
  const online = useOnline();
  const queryClient = useQueryClient();
  const canPost = accessState.hasStorePermission("invoices.post");
  const canView = !access.requiresOnlineVerification && accessState.hasStorePermission("invoices.view");
  const canPurchase = canView && accessState.canUse("invoices.purchase") && accessState.hasStorePermission("products.purchase_price.view");
  const canSale = canView && accessState.canUse("invoices.sale") && accessState.hasStorePermission("products.sale_price.view");
  const canEdit = canPurchase || canSale;
  const [tab, setTab] = useState("create");
  const activeTab = canEdit ? tab : "history";
  const tabListRef = useRef<HTMLDivElement>(null);
  const parties = useQuery({
    queryKey: counterpartyKeys.all,
    queryFn: counterpartiesApi.list,
    enabled: online && accessState.hasStorePermission("counterparties.view"),
  });
  const [products, setProducts] = useState<Product[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [selectedType, setSelectedType] = useState<"purchase" | "sale" | null>(null);
  const [quoteId, setQuoteId] = useState<number>();
  const [title, setTitle] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(currentInvoiceDate);
  const [invoiceSequenceOverride, setInvoiceSequenceOverride] = useState("");
  const [documentCodeOverride, setDocumentCodeOverride] = useState("");
  const invoiceDateIso = parseJalaliDate(invoiceDate);
  const [counterparty, setCounterparty] = useState("");
  const [counterpartyId, setCounterpartyId] = useState<number | null>(null);
  const [previewProduct, setPreviewProduct] = useState<Product | null>(null);
  const [simpleView, setSimpleView] = useState(true);
  const [collapsedLines, setCollapsedLines] = useState<Record<number, boolean>>({});
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [barcode, setBarcode] = useState("");
  const [hardwareScannerActive, setHardwareScannerActive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outputBusy, setOutputBusy] = useState<number | null>(null);
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [shareDraftOpen, setShareDraftOpen] = useState(false);
  const [successInvoice, setSuccessInvoice] = useState<Invoice | null>(null);
  const [attemptedMode, setAttemptedMode] = useState<InvoiceValidationMode | null>(null);
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const commitInFlight = useRef(false);

  const type: Invoice["invoice_type"] = selectedType === "sale" && canSale
    ? "sale"
    : selectedType === "purchase" && canPurchase
      ? "purchase"
      : canSale ? "sale" : "purchase";

  const draft = usePersistentDraft<InvoiceDraftPayload>({
    formType: "invoice_editor",
    schemaVersion: 1,
    enabled: canEdit,
    isMeaningful: (payload) => Boolean(
      payload.title.trim()
      || payload.counterparty.trim()
      || payload.lines.some(hasLineInput)
      || payload.quoteId != null
      || payload.invoiceDate !== currentInvoiceDate()
    ),
    onRestore: (payload) => {
      if (!(payload.type === "sale" ? canSale : canPurchase)) return;
      setSelectedType(payload.type);
      setTitle(payload.title ?? "");
      setInvoiceDate(typeof payload.invoiceDate === "string" && parseJalaliDate(payload.invoiceDate)
        ? payload.invoiceDate
        : currentInvoiceDate());
      setCounterparty(payload.counterparty ?? "");
      setCounterpartyId(payload.counterpartyId ?? null);
      setLines(draftLinesForCurrentUnit(payload.lines ?? [], payload.priceUnit));
      setQuoteId(payload.quoteId);
      setInvoiceSequenceOverride(payload.invoiceSequence ?? "");
      setDocumentCodeOverride(payload.documentCode ?? "");
      setCollapsedLines({});
      setAttemptedMode(null);
      setTouchedFields({});
    },
  });
  const draftReady = draft.ready;
  const scheduleDraftSave = draft.scheduleSave;

  const load = async () => {
    try { await refreshInvoiceHistory(); } catch { /* local history remains available */ }
    const [storedProducts, storedInvoices] = await Promise.all([inventoryRepository.getAll(), invoiceRepository.getAll()]);
    setProducts(storedProducts.filter((item) => !item.deleted_at && !item.is_hidden));
    setInvoices(storedInvoices);
  };
  useEffect(() => {
    let active = true;
    void refreshInvoiceHistory().catch(() => undefined)
      .then(() => Promise.all([inventoryRepository.getAll(), invoiceRepository.getAll()]))
      .then(([storedProducts, storedInvoices]) => {
        if (!active) return;
        setProducts(storedProducts.filter((item) => !item.deleted_at && !item.is_hidden));
        setInvoices(storedInvoices);
      });
    return () => { active = false; };
  }, [access.requiresOnlineVerification]);

  // Reload the local projection whenever a background sync settles so cards
  // and the return dialog immediately reflect an applied or rolled back return.
  useEffect(() => {
    const initial = syncStatusStore.get();
    let lastSignature = `${initial.state}:${initial.lastSyncedAt ?? ""}:${initial.pending}`;
    return syncStatusStore.subscribe(() => {
      const status = syncStatusStore.get();
      const signature = `${status.state}:${status.lastSyncedAt ?? ""}:${status.pending}`;
      if (signature === lastSignature) return;
      lastSignature = signature;
      if (status.state === "syncing" || status.state === "idle") return;
      void load().catch(() => undefined);
    });
  }, [access.requiresOnlineVerification]);

  const categories = useQuery({ queryKey: ["receipt-categories", accessState.user()?.id, accessState.user()?.store_id],
    queryFn: getCategories, enabled: online && lines.some(line => Boolean(line.scannedName)) });
  const approvedCategories = (categories.data ?? []).filter(item => item.is_active !== false && item.origin !== "custom" && item.approval_status !== "proposed");
  async function createScannedProduct(index: number) {
    const row = lines[index];
    if (!row.scannedName?.trim() || row.productId || commitInFlight.current || type !== "purchase") return;
    commitInFlight.current = true; setBusy(true);
    try {
      const scope = captureSyncAccountContext();
      const initial = createProductInitialValues();
      initial.catalog_product.name = row.scannedName.trim();
      const price = canonicalPrice(row.price);
      if (price !== null && (!Number.isSafeInteger(price) || price < 0)) throw new Error("قیمت نامعتبر است.");
      const category = approvedCategories.find(item => item.id === row.categoryId);
      const product = await inventoryService.create({ ...initial, custom_label: initial.catalog_product.name,
        category_id: category?.id ?? null, quantity: 0, price_missing: true, purchase_price: price });
      assertSyncAccountCurrent(scope);
      setProducts(items => [...items.filter(item => item.id !== product.id), product]);
      updateLine(index, { productId: String(product.id) });
      toast.success("کالا ثبت شد. تعداد هنگام تأیید نهایی فاکتور اضافه می‌شود.");
    } catch (cause) { toast.error(userErrorMessage(cause, "ساخت کالا انجام نشد.")); }
    finally { commitInFlight.current = false; setBusy(false); }
  }

  useEffect(() => {
    const subscription = liveQuery(() => invoiceRepository.getAll()).subscribe({
      next: rows => { setInvoices(rows); setSuccessInvoice(current => current ? rows.find(row => row.id === current.id) ?? current : null); },
      error: () => { /* The next account mount reopens its local history. */ },
    });
    return () => subscription.unsubscribe();
  }, []);

  const total = useMemo(() => lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.price) || 0), 0), [lines]);
  const totalItems = useMemo(() => lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0), [lines]);
  const documentLines = lines.map((line) => {
    const product = products.find((item) => item.id === Number(line.productId));
    return {
      product_id: product?.id ?? null,
      product_name: line.scannedName?.trim() || product?.custom_label || product?.catalog_product?.name || "",
      quantity: Number(line.quantity),
      unit: line.unit === "pack" ? "بسته" as const : "عدد" as const,
      pack_size: line.unit === "pack" && product?.catalog_product?.is_packaged ? product.catalog_product.pack_size ?? null : null,
      unit_price: canonicalPrice(line.price),
    };
  });
  const documentValidation = useMemo(
    () => validateInvoiceDraft({ title, invoiceDate, lines }, { products, type, mode: "archive" }),
    [title, invoiceDate, lines, products, type],
  );
  const postValidation = useMemo(
    () => validateInvoiceDraft({ title, invoiceDate, lines }, { products, type, mode: "post" }),
    [title, invoiceDate, lines, products, type],
  );
  const documentReady = documentValidation.valid;
  const stockReady = canPost && postValidation.valid;
  const activeValidation = attemptedMode === "post" ? postValidation : documentValidation;
  const nextSerial = useMemo(
    () => nextInvoiceNumber(invoices, { invoice_type: type, invoice_date: invoiceDateIso ?? todayInvoiceDate() }),
    [invoices, type, invoiceDateIso],
  );
  const invoiceSequence = nextSerial.split("-").pop() ?? nextSerial;
  const effectiveInvoiceNumber = invoiceNumberFromSequence(nextSerial, invoiceSequenceOverride || invoiceSequence);
  const effectiveDocumentCode = documentCodeOverride.trim() || effectiveInvoiceNumber;
  const invoiceSerialPreview = toPersianDigits(effectiveDocumentCode);
  const summaryWarnings = useMemo(() => {
    const fieldOrder: readonly InvoiceLineField[] = ["product", "quantity", "unit", "price", "description"];
    return activeValidation.warnings.byLine.flatMap((warnings, index) =>
      fieldOrder.flatMap((field) => {
        const message = warnings[field];
        return message ? [{ location: `ردیف ${number(index + 1)} · ${fieldLabels[field]}`, message }] : [];
      }),
    );
  }, [activeValidation]);
  const dirty = Boolean(title || counterparty || barcode || invoiceSequenceOverride || documentCodeOverride || invoiceDate !== currentInvoiceDate() || lines.some(hasLineInput));
  const markTouched = (key: string) => setTouchedFields((current) => current[key] ? current : { ...current, [key]: true });
  const resetValidationFeedback = () => { setAttemptedMode(null); setTouchedFields({}); };
  const prepareAction = (mode: InvoiceValidationMode) => {
    setAttemptedMode(mode);
    const validation = mode === "post" ? postValidation : documentValidation;
    if (validation.valid) return true;
    if (validation.issues.some((issue) => issue.key.startsWith("line-"))) {
      setSimpleView(false);
      setCollapsedLines({});
    }
    const firstIssue = validation.issues[0];
    if (firstIssue) {
      const targetId = issueElementId(firstIssue.key);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const target = document.getElementById(targetId) ?? document.getElementById("invoice-validation-summary");
          target?.focus({ preventScroll: true });
          target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
        });
      });
    }
    return false;
  };
  const documentInput: Parameters<typeof archiveInvoice>[0] = {
    invoice_type: type, title, invoice_date: invoiceDateIso ?? undefined, invoice_number: effectiveInvoiceNumber,
    document_code: effectiveDocumentCode, counterparty_id: counterpartyId, counterparty, lines: documentLines,
  };
  const stockEffectIds = new Set<number>();
  for (const line of documentLines) {
    if (line.product_id !== null) stockEffectIds.add(line.product_id);
  }
  const stockEffectSummary = stockEffectIds.size === 0
    ? "موجودی تغییر نمی‌کند"
    : type === "purchase"
      ? `موجودی ${number(stockEffectIds.size)} قلم کالا افزایش می‌یابد`
      : `موجودی ${number(stockEffectIds.size)} قلم کالا کاهش می‌یابد`;
  const invoicePartyName = counterparty.trim()
    || parties.data?.find((party) => party.id === counterpartyId)?.name
    || "بدون طرف حساب";

  const updateLine = (index: number, patch: Partial<DraftLine>) => setLines((current) => current.map((line, position) => position === index ? { ...line, ...patch } : line));
  const changeUnit = (index: number, nextUnit: DraftLine["unit"]) => setLines((current) => current.map((line, position) => {
    if (position !== index || line.unit === nextUnit) return line;
    const product = products.find((item) => item.id === Number(line.productId));
    return {
      ...line,
      unit: nextUnit,
      price: convertPriceForUnit(line.price, line.unit, nextUnit, productPackSize(product)),
    };
  }));
  const toggleLineCollapsed = (index: number) => setCollapsedLines((current) => ({ ...current, [index]: !current[index] }));
  const removeLine = (index: number) => {
    setLines((current) => current.filter((_, position) => position !== index));
    setCollapsedLines((current) => {
      const next: Record<number, boolean> = {};
      for (const [key, collapsed] of Object.entries(current)) {
        const position = Number(key);
        if (!collapsed) continue;
        if (position < index) next[position] = true;
        else if (position > index) next[position - 1] = true;
      }
      return next;
    });
  };
  const selectProduct = (index: number, value: string) => {
    const product = products.find((item) => item.id === Number(value));
    const line = lines[index];
    const previousProduct = products.find((item) => item.id === Number(line.productId));
    const suggested = type === "purchase" ? product?.purchase_price : product?.sale_price;
    const packSize = productPackSize(product);
    const nextUnit: DraftLine["unit"] = line.unit === "pack" && packSize == null ? "unit" : line.unit;
    const useSuggestion = line.priceSuggested || line.price === "";
    let price = line.price;
    if (useSuggestion) {
      price = displayPrice(suggested);
      if (nextUnit === "pack") price = convertPriceForUnit(price, "unit", "pack", packSize);
    } else if (nextUnit !== line.unit) {
      price = convertPriceForUnit(line.price, line.unit, nextUnit, productPackSize(previousProduct));
    }
    updateLine(index, {
      productId: value,
      unit: nextUnit,
      price,
      priceSuggested: Boolean(useSuggestion && suggested != null),
    });
  };
  const addSelectedProducts = (values: string[]) => setLines((current) => [
    ...current,
    ...values.map((value) => {
      const product = products.find((item) => item.id === Number(value));
      const suggested = type === "purchase" ? product?.purchase_price : product?.sale_price;
      return { ...emptyLine(), productId: value, price: displayPrice(suggested), priceSuggested: suggested != null };
    }),
  ]);
  const changeQuantity = (index: number, delta: number) => setLines((current) => {
    let changed = false;
    const next = current.map((line, position) => {
      if (position !== index) return line;
      const previous = Number(line.quantity) || 1;
      const quantity = Math.min(MAX_PRODUCT_QUANTITY, Math.max(1, previous + delta));
      if (quantity === Number(line.quantity)) return line;
      changed = true;
      return { ...line, quantity: String(quantity) };
    });
    return changed ? next : current;
  });
  const setInvoiceType = (next: "purchase" | "sale") => {
    setSelectedType(next);
  };
  const chooseCounterparty = (value: string) => {
    setCounterparty(value);
    const matches = (parties.data ?? []).filter((item) => item.name === value);
    setCounterpartyId(matches.length === 1 ? matches[0].id : null);
  };
  const buildPayload = (): InvoiceCommandLine[] => lines.map((line) => {
    const product = products.find((item) => item.id === Number(line.productId));
    return {
      product_id: Number(line.productId),
      ...(line.scannedName?.trim() ? { product_name: line.scannedName.trim() } : {}),
      quantity: Number(line.quantity),
      unit: line.unit,
      pack_size: line.unit === "pack" ? product?.catalog_product?.pack_size ?? null : null,
      unit_price: canonicalPrice(line.price) ?? Number.NaN,
    };
  });

  const findBarcode = async (scanned = barcode) => {
    const normalized = sanitizeScannedValue(scanned);
    if (!normalized) return;
    setBarcode("");
    try {
      const result = await lookupInvoiceBarcode(normalized, products, type);
      if (result.kind === "unknown") throw new Error("محصولی با این بارکد پیدا نشد");
      if (result.kind === "ambiguous") throw new Error("این بارکد چند محصول دارد؛ محصول را دستی انتخاب کنید.");
      if (result.kind === "retired") throw new Error("این بارکد بازنشسته شده و نمی‌تواند ردیف فاکتور را انتخاب کند.");
      const scannedProductId = String(result.product.id);
      const existing = lines.findIndex((line) => line.productId === scannedProductId && line.unit === "unit");
      const empty = lines.findIndex((line) => !hasLineInput(line));
      const target = existing >= 0 ? existing : empty >= 0 ? empty : lines.length;
      const price = type === "purchase" ? result.product.purchase_price : result.product.sale_price;
      const scannedCount = result.barcode.scan_quantity || 1;
      setLines(current => {
        const index = current.findIndex(line => line.productId === scannedProductId && line.unit === "unit");
        if (index >= 0) return current.map((line, position) => position === index
          ? { ...line, quantity: String((Number(line.quantity) || 0) + scannedCount) } : line);
        const blank = current.findIndex(line => !hasLineInput(line));
        const scanned = { ...emptyLine(), quantity: String(scannedCount), productId: scannedProductId, price: displayPrice(price), priceSuggested: price != null };
        return blank < 0 ? [...current, scanned] : current.map((line, position) => position === blank ? scanned : line);
      });
      setHighlightedLine(target); setTimeout(() => setHighlightedLine(null), 1600);
      setError(null); setErrorCode(null);
    } catch (cause) {
      setError(userErrorMessage(cause, "خواندن بارکد انجام نشد."));
      setErrorCode(diagnosticErrorCode(cause));
      setBarcode(current => current || normalized);
    }
  };

  const commit = async (archive = false) => {
    if (commitInFlight.current || (archive ? !canPost || !documentReady || !title.trim() || quoteId != null : !stockReady)) return;
    commitInFlight.current = true;
    setBusy(true); setError(null); setErrorCode(null);
    try {
      const invoice = archive ? await archiveInvoice(documentInput)
        : await invoiceService.post({ ...documentInput, lines: buildPayload() }, { quoteId });
      if (!archive) {
        void queryClient.invalidateQueries({ queryKey: productKeys.all });
        void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
        if (online && accessState.canUse("sync")) void syncService.sync().catch(() => undefined);
      }
      setReviewOpen(false); setSuccessInvoice(invoice); setQuoteId(undefined);
      await draft.clearDraft();
      setTitle(""); setCounterparty(""); setCounterpartyId(null); setInvoiceDate(currentInvoiceDate()); setInvoiceSequenceOverride(""); setDocumentCodeOverride(""); setLines([]); setCollapsedLines({}); setBarcode("");
      resetValidationFeedback();
      await load();
    } catch (cause) {
      setReviewOpen(false);
      setError(userErrorMessage(cause, "ثبت فاکتور انجام نشد."));
      setErrorCode(diagnosticErrorCode(cause));
    } finally { commitInFlight.current = false; setBusy(false); }
  };
  const [pendingOutput, setPendingOutput] = useState<{invoice: Invoice; action: "print"|"share"|"download"} | null>(null);
  const [preferences, setPreferences] = useState<{user:number;store:number;layout:Layout}>();
  const runOutput = async (invoice: Invoice, action: OutputAction, layout?: Layout) => {
    if (!layout && action !== "spreadsheet" && action !== "link") {
      setPendingOutput({ invoice, action });
      return;
    }
    setOutputBusy(invoice.id); setError(null); setErrorCode(null);
    try { await invoiceOutput[action](invoice, layout); }
    catch (cause) { setError(userErrorMessage(cause, "ساخت سند انجام نشد.")); setErrorCode(diagnosticErrorCode(cause)); }
    finally { setOutputBusy(null); }
  };
  const exportDraft = async (action: "download" | "spreadsheet" | "share") => {
    if (!prepareAction("draft")) return;
    try { await runOutput(standaloneInvoice(documentInput, "draft"), action); }
    catch (cause) { setError(userErrorMessage(cause, "ساخت سند انجام نشد.")); }
  };

  const resetDraft = () => {
    setQuoteId(undefined); setSelectedType(null);
    setTitle(""); setCounterparty(""); setCounterpartyId(null); setInvoiceDate(currentInvoiceDate()); setInvoiceSequenceOverride(""); setDocumentCodeOverride(""); setLines([]); setCollapsedLines({}); setBarcode("");
    setError(null); setErrorCode(null);
    resetValidationFeedback();
    void draft.clearDraft();
  };
  const saveDraft = async () => {
    if (!prepareAction("draft") || busy) return;
    setBusy(true); setError(null); setErrorCode(null);
    try {
      const currentDraftId = quoteId != null && invoices.find((item) => item.id === quoteId)?.status === "draft" ? quoteId : undefined;
      await saveInvoiceDraft(documentInput, currentDraftId);
      await draft.clearDraft();
      setQuoteId(undefined); setSelectedType(null); setTitle(""); setCounterparty(""); setCounterpartyId(null);
      setInvoiceDate(currentInvoiceDate()); setInvoiceSequenceOverride(""); setDocumentCodeOverride(""); setLines([]); setCollapsedLines({}); setBarcode(""); resetValidationFeedback();
      await load(); setTab("history"); toast.success("فاکتور با وضعیت «پیش‌نویس» ذخیره شد.");
    } catch (cause) {
      setError(userErrorMessage(cause, "ذخیره پیش‌نویس انجام نشد.")); setErrorCode(diagnosticErrorCode(cause));
    } finally { setBusy(false); }
  };
  const openQuote = (quote: Invoice) => {
    setTab("create");
    tabListRef.current?.scrollIntoView({ block: "start" });
    setQuoteId(quote.id); setTitle(quote.title); setSelectedType(quote.invoice_type);
    setInvoiceDate(quote.invoice_date ? formatJalaliDateOnly(quote.invoice_date) : formatJalaliDate(quote.posted_at));
    setInvoiceSequenceOverride(quote.invoice_number?.split("-").pop() ?? "");
    setDocumentCodeOverride(quote.document_code ?? quote.invoice_number ?? "");
    setCounterparty(quote.counterparty ?? ""); setCounterpartyId(quote.counterparty_id ?? null);
    setCollapsedLines({});
    setLines(quote.lines.map(row => ({ productId: row.product_id == null ? "" : String(row.product_id),
      scannedName: row.product_name, quantity: String(row.quantity),
      price: displayPrice(row.unit_price), unit: row.unit === "بسته" ? "pack" : "unit" })));
    resetValidationFeedback();
  };
  const openCorrectionInvoice = (source: Invoice) => {
    setTab("create");
    tabListRef.current?.scrollIntoView({ block: "start" });
    setQuoteId(undefined);
    setSelectedType(source.invoice_type);
    setTitle(`${source.title} - اصلاحی`.slice(0, 200));
    setInvoiceDate(currentInvoiceDate());
    setInvoiceSequenceOverride("");
    setDocumentCodeOverride("");
    setCounterparty(source.counterparty ?? "");
    setCounterpartyId(source.counterparty_id ?? null);
    setCollapsedLines({});
    setLines(source.lines.map(row => ({
      productId: row.product_id == null ? "" : String(row.product_id),
      scannedName: row.product_name,
      quantity: String(row.quantity),
      price: displayPrice(row.unit_price),
      unit: row.unit === "بسته" ? "pack" : "unit",
    })));
    resetValidationFeedback();
    setSuccessInvoice(null);
    setError(null); setErrorCode(null);
  };

  const navigate = useNavigate();
  const canManageCounterparties = online && accessState.hasStorePermission("counterparties.manage");

  useEffect(() => {
    if (!draftReady) return;
    const contextual = getContextualReturn();
    if (!contextual || contextual.entityType !== "counterparty" || contextual.createdEntityId == null) return;
    clearContextualReturn();
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setCounterpartyId(contextual.createdEntityId!);
      if (contextual.createdEntityName) setCounterparty(contextual.createdEntityName);
    });
    return () => { active = false; };
  }, [draftReady]);

  useEffect(() => {
    if (!canEdit || !draftReady || !dirty) return;
    scheduleDraftSave({ type, title, invoiceDate, invoiceSequence: invoiceSequenceOverride, documentCode: documentCodeOverride, counterparty, counterpartyId, lines, quoteId, priceUnit: priceDisplayUnit() });
  }, [canEdit, draftReady, dirty, type, title, invoiceDate, invoiceSequenceOverride, documentCodeOverride, counterparty, counterpartyId, lines, quoteId, scheduleDraftSave]);

  const startAddCounterparty = () => {
    void draft.flushSave({ type, title, invoiceDate, invoiceSequence: invoiceSequenceOverride, documentCode: documentCodeOverride, counterparty, counterpartyId, lines, quoteId, priceUnit: priceDisplayUnit() });
    setContextualReturn({
      entityType: "counterparty",
      returnTo: "/tools/invoices",
      field: "counterparty_id",
      prefillName: counterparty.trim() || undefined,
    });
    void navigate({ to: "/tools/counterparties" });
  };

  const errorNotice = error ? <Box className="invoice-form-error" role="alert"><Text as="p" color="red">{error}</Text>{errorCode ? <details className="sync-diagnostic"><summary>جزئیات برای پشتیبانی</summary><code dir="ltr">{errorCode}</code></details> : null}</Box> : null;
  const titleError = documentValidation.errors.title;
  const showTitleError = Boolean(titleError) && (attemptedMode !== null || touchedFields.title === true);
  const dateError = documentValidation.errors.date;
  const showDateError = Boolean(dateError) && (attemptedMode !== null || touchedFields.date === true);

  return <Box dir="rtl" className="invoice-page mx-auto w-full">
    <PageGuide section="ابزارها" sectionTo="/tools" title="فاکتورها" description="فاکتور خرید یا فروش را با پیش‌نویس پایدار تکمیل، ثبت و پیگیری کنید." icon={FileTextIcon} helpTopic="invoices" />
    {!canPurchase && !canSale ? <Card><Heading size="4">فاکتورهای تاریخی</Heading><Text as="p" mt="2">ثبت فاکتور در طرح یا نقش فعلی فعال نیست؛ سوابق قبلی برای مشاهده باقی می‌مانند.</Text>
      {canView && canPost && access.status === "active" && !accessState.canUse("invoices.sale") && !accessState.canUse("invoices.purchase") &&
        <Button type="button" variant="soft" mt="2" onClick={() => notifySubscriptionRestriction(new Error("CAPABILITY_REQUIRED:invoices.sale"))}>بررسی دسترسی فاکتور فروش</Button>}
    </Card> : null}
    <Tabs.Root value={activeTab} onValueChange={setTab} dir="rtl">
      <Tabs.List ref={tabListRef} className="invoice-tabs" aria-label="بخش‌های فاکتور" data-spotlight-id="invoice-tabs">
        <Tabs.Trigger value="create" disabled={!canEdit}><PlusIcon aria-hidden="true" /> ایجاد و ثبت فاکتور</Tabs.Trigger>
        <Tabs.Trigger value="history"><ReaderIcon aria-hidden="true" /> فاکتورهای ثبت‌شده</Tabs.Trigger>
      </Tabs.List>
      {canEdit && <Tabs.Content value="create" forceMount hidden={activeTab !== "create"} className="invoice-editor-tab">
      <Form noValidate onSubmit={(event) => { event.preventDefault(); if (!prepareAction("post")) return; setReviewOpen(true); }} isSubmitting={busy} isDirty={dirty} className="invoice-create-layout">
        <main className="invoice-editor">
          <Card size="3" className="invoice-panel invoice-basics">
            <div className="invoice-basic-field invoice-type-field">
              <span className="invoice-field-label"><Package aria-hidden="true" /> نوع فاکتور</span>
              <div className="invoice-type-switch" role="group" aria-label="نوع فاکتور">
                <button type="button" data-active={type === "sale"} aria-pressed={type === "sale"} disabled={!canSale} onClick={() => setInvoiceType("sale")}><ShoppingCart aria-hidden="true" />فروش</button>
                <button type="button" data-active={type === "purchase"} aria-pressed={type === "purchase"} disabled={!canPurchase} onClick={() => setInvoiceType("purchase")}><CubeIcon aria-hidden="true" />خرید</button>
              </div>
            </div>
            <label className="invoice-basic-field invoice-title-field">
              <span className="invoice-field-label"><FileTextIcon aria-hidden="true" /> عنوان فاکتور <b>*</b></span>
              <input
                id="invoice-title"
                aria-label="عنوان فاکتور"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                onBlur={() => markTouched("title")}
                required
                maxLength={200}
                aria-invalid={showTitleError || undefined}
                aria-describedby={showTitleError ? "invoice-title-error" : undefined}
                placeholder={type === "sale" ? "مثلاً فروش حضوری" : "مثلاً خرید روزانه"}
              />
              <FieldMessage id="invoice-title-error" variant="error">{showTitleError ? titleError : null}</FieldMessage>
            </label>
            <div className="invoice-basic-field invoice-counterparty-field">
              <span className="invoice-field-label"><UserRound aria-hidden="true" /> {type === "sale" ? "مشتری / طرف حساب" : "تأمین‌کننده / طرف حساب"} <small>(اختیاری)</small></span>
              <Flex gap="2" align="center">
                <Box className="grow">
                  <SelectInput
                    size="3"
                    value={
                      counterpartyId != null
                        ? String(counterpartyId)
                        : counterparty
                          ? "__legacy__"
                          : "none"
                    }
                    onValueChange={(value) => {
                      if (value === "none") {
                        setCounterpartyId(null);
                        setCounterparty("");
                        return;
                      }
                      if (value === "__legacy__") return;
                      const selected = (parties.data ?? []).find((item) => String(item.id) === value);
                      if (selected) {
                        setCounterpartyId(selected.id);
                        setCounterparty(selected.name);
                      }
                    }}
                    options={[
                      { label: "بدون طرف حساب", value: "none" },
                      ...(counterpartyId == null && counterparty
                        ? [{ label: counterparty, value: "__legacy__" }]
                        : []),
                      ...(parties.data ?? []).map((item) => ({
                        label: `${item.name} (${item.kind === "organization" ? "مجموعه" : "فرد"})`,
                        value: String(item.id),
                      })),
                    ]}
                  />
                </Box>
                {canManageCounterparties ? (
                  <Button type="button" size="2" variant="soft" onClick={startAddCounterparty} leftIcon={<PlusIcon />}>
                    افزودن
                  </Button>
                ) : null}
              </Flex>
            </div>
            <div className="invoice-basic-field invoice-date-field">
              <JalaliDateField
                id="invoice-date"
                label="تاریخ فاکتور"
                required
                value={invoiceDate}
                onChange={setInvoiceDate}
                onBlur={() => markTouched("date")}
                error={showDateError ? dateError : undefined}
              />
              <small>پیش‌فرض: امروز شمسی</small>
            </div>
            <label className="invoice-basic-field invoice-number-field">
              <span className="invoice-field-label"><Hash aria-hidden="true" /> شماره فاکتور</span>
              <input aria-label="شماره فاکتور" inputMode="numeric" dir="ltr" maxLength={12} value={toPersianDigits(invoiceSequenceOverride || invoiceSequence)} onChange={(event) => setInvoiceSequenceOverride(event.target.value.replace(/[^0-9۰-۹]/g, ""))} />
              <small>پیش‌فرض بعد از ذخیره هر سند افزایش می‌یابد.</small>
            </label>
            <label className="invoice-basic-field invoice-code-field">
              <span className="invoice-field-label"><FileBadge aria-hidden="true" /> کد سند</span>
              <input aria-label="کد سند" dir="ltr" maxLength={64} value={documentCodeOverride || effectiveInvoiceNumber} onChange={(event) => setDocumentCodeOverride(event.target.value)} />
              <small>قابل ویرایش؛ در خروجی سند نمایش داده می‌شود.</small>
            </label>
          </Card>

          <Card size="3" className="invoice-panel invoice-products-panel">
            <div className="invoice-products-heading">
              <Heading size="5"><Boxes /> کالاهای فاکتور</Heading>
              <div className="invoice-products-heading-actions">
                <Badge color="violet" size="2"><CubeIcon /><span className="invoice-count-desktop">{number(lines.length)} قلم کالا</span><span className="invoice-count-mobile">{number(lines.length)} ردیف</span></Badge>
                <Button type="button" variant="soft" color="gray" className="invoice-view-toggle" aria-pressed={simpleView} onClick={() => setSimpleView((current) => !current)}>
                  {simpleView ? <Pencil aria-hidden="true" /> : <List aria-hidden="true" />}
                  {simpleView ? "ویرایش" : "نمایش ساده"}
                </Button>
              </div>
            </div>
            {accessState.canUse("barcode.lookup") && accessState.hasStorePermission("barcodes.lookup") ? <div className="invoice-scanner-status">
              <div className="invoice-scanner-copy"><ScanLine aria-hidden="true" /><span><strong>اسکنر بارکدخوان {hardwareScannerActive ? "فعال است" : "غیرفعال است"}</strong><small>{hardwareScannerActive ? "بارکد محصول را اسکن کنید تا مستقیم به فاکتور اضافه شود." : "برای دریافت بارکد، اسکنر را فعال کنید."}</small></span></div>
              <button type="button" className="invoice-hardware-toggle" data-active={hardwareScannerActive} aria-pressed={hardwareScannerActive} onClick={() => setHardwareScannerActive((current) => !current)}><span aria-hidden="true" />{hardwareScannerActive ? "اسکنر فعال" : "فعال‌کردن اسکنر"}</button>
            </div> : null}
            <div className="invoice-products-toolbar">
              {accessState.canUse("barcode.lookup") && accessState.hasStorePermission("barcodes.lookup") ? <div className="invoice-product-search"><BarcodeCaptureField key={`${accessState.user()?.id}:${accessState.user()?.store_id}`} value={barcode} onValueChange={setBarcode} onScan={(value) => void findBarcode(value)} disabled={!hardwareScannerActive} cameraLabel="اسکن بارکد" placeholder="بارکد محصول را وارد یا اسکن کنید…"/></div> : null}
              <div className="invoice-table-actions">
                {online && canPost && <ReceiptScan type={type} onRead={scan => {
                  if (!title) setTitle(scan.invoice_no ? `فاکتور ${type === "sale" ? "فروش" : "خرید"} ${scan.invoice_no}` : `فاکتور ${type === "sale" ? "فروش" : "خرید"} اسکن‌شده`);
                  const scannedParty = type === "sale" ? (scan.buyer_name || scan.supplier_name) : scan.supplier_name;
                  if (!counterparty && scannedParty) chooseCounterparty(scannedParty);
                  setLines(current => [...current.filter(hasLineInput), ...scan.lines.map(row => ({
                    productId: row.matched_product_id && (row.match_score ?? 0) >= 0.72 ? String(row.matched_product_id) : "",
                    suggestedProductId: row.matched_product_id ?? undefined, scannedName: row.name_raw, categoryId: row.suggested_category_id,
                    quantity: String(row.quantity), price: displayPrice(row.unit_price), unit: row.unit === "pack" ? "pack" as const : "unit" as const,
                  }))]);
                }} />}
                <BulkProductPicker products={products} excludedIds={lines.map((line) => line.productId).filter(Boolean)} onConfirm={addSelectedProducts} triggerLabel="افزودن محصول" />
              </div>
            </div>
            {simpleView ? <div className="invoice-simple-view">
              {lines.length === 0 ? <div className="invoice-products-empty invoice-simple-empty">
                <Boxes aria-hidden="true" />
                <Heading size="4">هنوز محصولی به فاکتور اضافه نشده است</Heading>
                <Text as="p" color="gray">محصولات موردنظر را انتخاب کنید تا ردیف‌های فاکتور آماده شوند.</Text>
                <Flex gap="2" wrap="wrap" justify="center">
                  <BulkProductPicker id="invoice-add-first-product" products={products} onConfirm={addSelectedProducts} triggerLabel="افزودن محصول" />
                </Flex>
              </div> : <>
                <div className="invoice-simple-lines" role="table" aria-label="خلاصهٔ اقلام فاکتور">
                  <div className="invoice-simple-row invoice-simple-head" role="row">
                    <span role="columnheader">نام محصول</span>
                    <span role="columnheader">تعداد</span>
                    <span role="columnheader">قیمت هر واحد</span>
                    <span role="columnheader">قیمت کل</span>
                  </div>
                  {lines.map((line, index) => {
                    const product = products.find((item) => item.id === Number(line.productId));
                    const productName = line.scannedName?.trim() || product?.custom_label || product?.catalog_product?.name || "محصول انتخاب نشده";
                    const lineTotal = (Number(line.quantity) || 0) * (Number(line.price) || 0);
                    return <div key={index} className="invoice-simple-row" role="row" data-simple-line={index}>
                      <span className="invoice-simple-name" role="cell">{productName}</span>
                      <span className="invoice-simple-qty" role="cell">{number(Number(line.quantity) || 0)} {line.unit === "pack" ? "بسته" : "عدد"}</span>
                      <span className="invoice-simple-price" role="cell">{number(Number(line.price) || 0)} {priceUnitLabel()}</span>
                      <strong className="invoice-simple-total" role="cell">{number(lineTotal)} {priceUnitLabel()}</strong>
                    </div>;
                  })}
                </div>
                <div className="invoice-add-actions invoice-simple-add">
                  <BulkProductPicker products={products} excludedIds={lines.map((line) => line.productId).filter(Boolean)} onConfirm={addSelectedProducts} triggerLabel="افزودن محصول" />
                </div>
              </>}
            </div> : <>
            <div className="invoice-lines-header" aria-hidden="true"><span>ردیف</span><span>محصول</span><span>تعداد</span><span>واحد</span><span>قیمت هر واحد ({priceUnitLabel()})</span><span>جمع ردیف ({priceUnitLabel()})</span><span /></div>
            {lines.length === 0 ? <div className="invoice-products-empty">
              <Boxes aria-hidden="true" />
              <Heading size="4">هنوز محصولی به فاکتور اضافه نشده است</Heading>
              <Text as="p" color="gray">محصولات موردنظر را انتخاب کنید تا ردیف‌های فاکتور آماده شوند.</Text>
              <Flex gap="2" wrap="wrap" justify="center">
                <BulkProductPicker id="invoice-add-first-product" products={products} onConfirm={addSelectedProducts} triggerLabel="افزودن محصول" />
              </Flex>
            </div> : null}
            <div className="invoice-lines">{lines.map((line, index) => {
              const product = products.find((item) => item.id === Number(line.productId));
              const suggestion = products.find((item) => item.id === line.suggestedProductId);
              const lineTotal = (Number(line.quantity) || 0) * (Number(line.price) || 0);
              const productName = line.scannedName?.trim() || product?.custom_label || product?.catalog_product?.name || "محصول انتخاب نشده";
              const collapsed = Boolean(collapsedLines[index]);
              const lineErrors = activeValidation.errors.byLine[index] ?? {};
              const lineWarnings = activeValidation.warnings.byLine[index] ?? {};
              const touchedKey = (field: InvoiceLineField) => `line:${index}:${field}`;
              const fieldError = (field: InvoiceLineField) => {
                const message = lineErrors[field];
                return message && (attemptedMode !== null || touchedFields[touchedKey(field)]) ? message : undefined;
              };
              const fieldWarning = (field: InvoiceLineField) => fieldError(field) ? undefined : lineWarnings[field];
              const productError = fieldError("product");
              const productWarning = fieldWarning("product");
              const quantityError = fieldError("quantity");
              const quantityWarning = fieldWarning("quantity");
              const unitError = fieldError("unit");
              const unitWarning = fieldWarning("unit");
              const priceError = fieldError("price");
              const priceWarning = fieldWarning("price");
              const descriptionError = fieldError("description");
              const descriptionWarning = fieldWarning("description");
              const fieldIds = (field: InvoiceLineField) => ({
                error: `invoice-line-${index}-${field}-error`,
                warning: `invoice-line-${index}-${field}-warning`,
              });
              const describedBy = (field: InvoiceLineField, error?: string, warning?: string) =>
                error ? fieldIds(field).error : warning ? fieldIds(field).warning : undefined;
              return <article key={index} className="invoice-line" data-highlighted={highlightedLine === index} data-invoice-line={index} data-collapsed={collapsed ? "true" : "false"} data-invalid={activeValidation.errors.byLine[index] && Object.keys(lineErrors).length > 0 && attemptedMode !== null ? "true" : undefined} tabIndex={-1}>
                {collapsed ? <div className="invoice-line-collapsed">
                  <span className="invoice-line-collapsed-index">ردیف {number(index + 1)}</span>
                  <span className="invoice-line-collapsed-name">{productName}</span>
                  <span className="invoice-line-collapsed-meta">{number(Number(line.quantity) || 0)} {line.unit === "pack" ? "بسته" : "عدد"} × {number(Number(line.price) || 0)} {priceUnitLabel()}</span>
                  <strong className="invoice-line-collapsed-total">{number(lineTotal)} {priceUnitLabel()}</strong>
                  <button type="button" className="invoice-line-collapse" aria-label={`بزرگ‌کردن کارت ردیف ${index + 1}`} title="بزرگ‌کردن کارت" aria-expanded={false} onClick={() => toggleLineCollapsed(index)}><ChevronDown aria-hidden="true" /></button>
                </div> : <>
                <div className="invoice-line-top">
                  <button type="button" className="invoice-line-collapse" aria-label={`کوچک‌کردن کارت ردیف ${index + 1}`} title="کوچک‌کردن کارت" aria-expanded={true} onClick={() => toggleLineCollapsed(index)}><ChevronUp aria-hidden="true" /></button>
                  <div className="invoice-line-index" title={`ردیف ${number(index + 1)}`}><span>ردیف {number(index + 1)}</span></div>
                  <label className="invoice-line-product" data-invalid={productError ? "true" : undefined} data-field-warning={productWarning ? "true" : undefined}>
                    <span>نام کالا <b aria-hidden="true">*</b></span>
                    <div className="invoice-product-choice">
                      <ProductPicker
                        id={`invoice-line-${index}-product`}
                        products={products}
                        value={line.productId}
                        label={`محصول ردیف ${index + 1}`}
                        invalid={Boolean(productError)}
                        describedBy={describedBy("product", productError, productWarning)}
                        onChange={(value) => { selectProduct(index, value); markTouched(touchedKey("product")); }}
                      />
                    </div>
                    <FieldMessage id={fieldIds("product").error} variant="error">{productError}</FieldMessage>
                    <FieldMessage id={fieldIds("product").warning} variant="warning">{productWarning}</FieldMessage>
                  </label>
                  <div className="invoice-line-quantity-group">
                    <label className="invoice-line-quantity" data-field-warning={quantityWarning ? "true" : undefined}>
                      <span>تعداد</span>
                      <InvoiceQuantityStepper
                        index={index}
                        value={line.quantity}
                        onStep={(delta) => changeQuantity(index, delta)}
                        onChange={(value) => updateLine(index, { quantity: value })}
                        onBlur={() => markTouched(touchedKey("quantity"))}
                        invalid={Boolean(quantityError)}
                        warning={Boolean(quantityWarning)}
                        describedBy={describedBy("quantity", quantityError, quantityWarning)}
                      />
                      <FieldMessage id={fieldIds("quantity").error} variant="error">{quantityError}</FieldMessage>
                      <FieldMessage id={fieldIds("quantity").warning} variant="warning">{quantityWarning}</FieldMessage>
                    </label>
                    <label className="invoice-line-unit">
                      <span>واحد</span>
                      <SelectInput
                        value={line.unit}
                        onValueChange={(value) => { changeUnit(index, value as DraftLine["unit"]); markTouched(touchedKey("unit")); }}
                        options={[
                          { value: "unit", label: "عدد" },
                          ...((!product || line.unit === "pack" || productPackSize(product) != null) ? [{ value: "pack", label: "بسته" }] : []),
                        ]}
                        triggerProps={{
                          id: `invoice-line-${index}-unit`,
                          "aria-label": `واحد ردیف ${index + 1}`,
                          "aria-invalid": Boolean(unitError) || undefined,
                          "aria-describedby": describedBy("unit", unitError, unitWarning),
                          "data-field-warning": unitWarning ? "true" : undefined,
                          onBlur: () => markTouched(touchedKey("unit")),
                          className: "invoice-line-unit-select",
                        }}
                      />
                      <FieldMessage id={fieldIds("unit").error} variant="error">{unitError}</FieldMessage>
                      <FieldMessage id={fieldIds("unit").warning} variant="warning">{unitWarning}</FieldMessage>
                    </label>
                  </div>
                  <label className="invoice-line-price">
                    <span>قیمت هر واحد ({priceUnitLabel()})</span>
                    <div className="invoice-price-control">
                      <Coins />
                      <input
                        id={`invoice-line-${index}-price`}
                        aria-label={`قیمت ردیف ${index + 1}`}
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        value={formatGroupedIntegerText(line.price)}
                        aria-invalid={Boolean(priceError) || undefined}
                        aria-describedby={describedBy("price", priceError, priceWarning)}
                        data-field-warning={priceWarning ? "true" : undefined}
                        onBlur={() => markTouched(touchedKey("price"))}
                        onChange={(event) => updateLine(index, { price: normalizeIntegerText(event.target.value).replace(/^0+(?=\d)/, ""), priceSuggested: false })}
                        required
                        placeholder="وارد کنید…"
                      />
                    </div>
                    <FieldMessage id={fieldIds("price").error} variant="error">{priceError}</FieldMessage>
                    <FieldMessage id={fieldIds("price").warning} variant="warning">{priceWarning}</FieldMessage>
                  </label>
                  <InvoiceLineImage product={product} name={productName} onPreview={() => { if (product) setPreviewProduct(product); }} />
                </div>
                <div className="invoice-line-bottom">
                  <div className="invoice-scan-review">
                    <label>
                      <span>شرح کالا</span>
                      <input
                        id={`invoice-line-${index}-description`}
                        maxLength={200}
                        value={line.scannedName ?? ""}
                        placeholder={product?.custom_label || product?.catalog_product?.name || "شرح کالا یا خدمت"}
                        aria-invalid={Boolean(descriptionError) || undefined}
                        aria-describedby={describedBy("description", descriptionError, descriptionWarning)}
                        data-field-warning={descriptionWarning ? "true" : undefined}
                        onBlur={() => markTouched(touchedKey("description"))}
                        onChange={e => updateLine(index, { scannedName: e.target.value })}
                      />
                      <FieldMessage id={fieldIds("description").error} variant="error">{descriptionError}</FieldMessage>
                      <FieldMessage id={fieldIds("description").warning} variant="warning">{descriptionWarning}</FieldMessage>
                    </label>
                    {!line.productId && suggestion && <Button type="button" variant="soft" onClick={() => selectProduct(index, String(suggestion.id))}>تأیید کالای پیشنهادی: {suggestion.custom_label || suggestion.catalog_product?.name}</Button>}
                    {!line.productId && line.scannedName?.trim() && canPost && type === "purchase" && accessState.hasStorePermission("products.create") && <>
                      <label>دستهٔ حوزه <SelectInput value={line.categoryId == null ? undefined : String(line.categoryId)} placeholder="بدون دسته" onValueChange={value => updateLine(index, {categoryId: Number(value) || undefined})}
                        options={approvedCategories.map(c => ({ value: String(c.id), label: c.name }))} /></label>
                      <Button type="button" disabled={busy} variant="soft" onClick={() => void createScannedProduct(index)}>تأیید ساخت کالا با موجودی صفر</Button>
                    </>}
                  </div>
                  <div className="invoice-line-total">
                    <span className="invoice-line-total-copy"><small>قیمت کل</small><strong>{number(lineTotal)} {priceUnitLabel()}</strong></span>
                    <span className="invoice-line-total-icon" aria-hidden="true"><Coins /></span>
                  </div>
                  <span className="invoice-line-rule" aria-hidden="true" />
                  <span className="invoice-line-divider" aria-hidden="true" />
                  <IconButton type="button" color="red" variant="soft" className="invoice-line-delete" aria-label={`حذف ردیف ${index + 1}`} onClick={() => removeLine(index)}><X aria-hidden="true" /></IconButton>
                </div>
                </>}
              </article>;
            })}</div>
            {lines.length > 0 ? <div className="invoice-add-actions">
              <BulkProductPicker products={products} excludedIds={lines.map((line) => line.productId).filter(Boolean)} onConfirm={addSelectedProducts} triggerLabel="افزودن محصول" />
            </div> : null}
            <div className="invoice-table-totals"><span><Package /> جمع اقلام این صفحه: <b>{number(totalItems)}</b></span><span><Database /> جمع مبلغ این صفحه: <b>{number(total)} {priceUnitLabel()}</b></span></div>
            </>}
          </Card>
        </main>

        <aside className="invoice-summary"><Card size="3" className="invoice-summary-card">
          <header className="invoice-summary-header">
            <Heading size="5" className="invoice-summary-title"><ListChecks aria-hidden="true" /> خلاصه فاکتور</Heading>
            <p className="invoice-summary-hint"><Info aria-hidden="true" /> پس از بررسی، فاکتور را ثبت نهایی کنید.</p>
          </header>
          <div className="invoice-summary-overview">
            <dl className="invoice-summary-stats">
              <div className="invoice-stat-tile"><dt><Database aria-hidden="true" /> تعداد ردیف‌ها</dt><dd>{number(lines.length)}</dd></div>
              <div className="invoice-stat-tile"><dt><Package aria-hidden="true" /> تعداد کل کالاها</dt><dd>{number(totalItems)}</dd></div>
              <div className="invoice-stat-tile invoice-summary-total"><dt><Coins aria-hidden="true" /> جمع کل</dt><dd>{number(total)} <small>{priceUnitLabel()}</small></dd></div>
            </dl>
            {canPost && <Button type="submit" className="invoice-submit" data-spotlight-id="invoice-submit" disabled={busy}><CheckIcon aria-hidden="true" /> بررسی و ثبت نهایی</Button>}
          </div>
          {attemptedMode !== null && activeValidation.issues.length > 0 ? <div className="invoice-validation-note invoice-summary-alert" id="invoice-validation-summary" role="status" tabIndex={-1}>
            <TriangleAlert aria-hidden="true" />
            <div className="invoice-summary-alert-copy">
              <strong>{number(activeValidation.issues.length)} مورد برای اصلاح لازم است</strong>
              <span>ابتدا {issueLocationLabel(activeValidation.issues[0].key)} را بررسی کنید: {activeValidation.issues[0].message}</span>
            </div>
          </div> : null}
          {summaryWarnings.length > 0 ? <div className="invoice-warning-note invoice-summary-alert" id="invoice-validation-warnings" role="status">
            <TriangleAlert aria-hidden="true" />
            <div className="invoice-summary-alert-copy">
              <strong>{number(summaryWarnings.length)} هشدار برای بررسی</strong>
              <span>{summaryWarnings[0].location}: {summaryWarnings[0].message}{summaryWarnings.length > 1 ? ` و ${number(summaryWarnings.length - 1)} هشدار دیگر` : ""}</span>
            </div>
          </div> : null}
          <div className="invoice-summary-actions invoice-document-actions">
            <Button type="button" variant="soft" disabled={outputBusy !== null} onClick={() => void exportDraft("download")}><FileDown aria-hidden="true" /> دانلود PDF</Button>
            <Button type="button" variant="soft" disabled={outputBusy !== null} onClick={() => void exportDraft("spreadsheet")}><FileSpreadsheet aria-hidden="true" /> دانلود Excel</Button>
            {canPost && quoteId == null && <Button type="button" variant="soft" className="invoice-archive-action" disabled={busy} onClick={() => { if (prepareAction("archive")) void commit(true); }}><Database aria-hidden="true" /> بایگانی محلی بدون تغییر موجودی</Button>}
          </div>
          <div className="invoice-summary-actions invoice-summary-footer">
            <Button type="button" variant="soft" className="invoice-draft-save" disabled={busy} onClick={() => void saveDraft()}><Save aria-hidden="true" /> ذخیره برای ادامه بعداً</Button>
            <Button type="button" variant="soft" className="invoice-draft-share" disabled={outputBusy !== null || busy} onClick={() => { if (prepareAction("draft")) setShareDraftOpen(true); }}><Share2 aria-hidden="true" /> اشتراک فاکتور</Button>
            <Button type="button" variant="soft" className="invoice-cancel-action" onClick={resetDraft}><X aria-hidden="true" /> انصراف</Button>
          </div>
        </Card></aside>
        {errorNotice}
      </Form>
      </Tabs.Content>}

      <Tabs.Content value="history">
        {errorNotice}
        <InvoiceHistory onQuote={openQuote} onCorrect={openCorrectionInvoice} canEdit={canEdit && !access.requiresOnlineVerification} invoices={invoices} canOutput={!access.requiresOnlineVerification && accessState.hasStorePermission("invoices.view")} outputBusy={outputBusy} onOutput={runOutput} onReload={load} onError={(cause) => { setError(userErrorMessage(cause, "لغو فاکتور انجام نشد.")); setErrorCode(diagnosticErrorCode(cause)); }}/>
      </Tabs.Content>
    </Tabs.Root>
    <ConfirmDialog open={reviewOpen} onOpenChange={setReviewOpen} title="تأیید ثبت فاکتور" description={type === "purchase" ? "با تأیید نهایی، اقلام خرید به موجودی اضافه می‌شود." : "با تأیید نهایی، اقلام فروش از موجودی کم می‌شود."} confirmLabel="تأیید و ثبت" variant="warning" loading={busy} disabled={!stockReady} details={<div className="invoice-confirm-summary">
      <dl className="invoice-confirm-stats">
        <div className="invoice-confirm-stat">
          <dt>تعداد ردیف‌ها</dt>
          <dd>{number(lines.length)}</dd>
        </div>
        <div className="invoice-confirm-stat">
          <dt>تعداد کل اقلام</dt>
          <dd>{number(totalItems)}</dd>
        </div>
        <div className="invoice-confirm-stat invoice-confirm-stat-total">
          <dt>جمع کل فاکتور</dt>
          <dd><b>{number(total)}</b><small>{priceUnitLabel()}</small></dd>
        </div>
      </dl>
      <dl className="invoice-confirm-meta">
        <div><dt>نوع فاکتور</dt><dd>{type === "purchase" ? "خرید" : "فروش"}</dd></div>
        <div><dt>شماره فاکتور</dt><dd>{invoiceSerialPreview}</dd></div>
        <div><dt>تاریخ فاکتور</dt><dd>{invoiceDate || "—"}</dd></div>
        <div><dt>طرف حساب</dt><dd>{invoicePartyName}</dd></div>
        <div><dt>اثر موجودی</dt><dd>{stockEffectSummary}</dd></div>
        {title.trim() ? <div><dt>عنوان فاکتور</dt><dd>{title.trim()}</dd></div> : null}
      </dl>
    </div>} onConfirm={() => void commit()}/>
    {pendingOutput && <PrintOptions {...pendingOutput} initial={preferences && preferences.user === pendingOutput.invoice.local_user_id && preferences.store === pendingOutput.invoice.local_store_id ? preferences.layout : undefined} close={() => setPendingOutput(null)} apply={layout => {
      if (pendingOutput.invoice.local_user_id && pendingOutput.invoice.local_store_id) setPreferences({user:pendingOutput.invoice.local_user_id,store:pendingOutput.invoice.local_store_id,layout});
      setPendingOutput(null);
      void runOutput(pendingOutput.invoice, pendingOutput.action, layout);
    }} />}
    <ConfirmDialog open={shareDraftOpen} onOpenChange={setShareDraftOpen} title="اشتراک پیش‌نویس" description="این فاکتور هنوز ثبت نهایی نشده است. پیش‌نویس برای مشتری ارسال شود؟" confirmLabel="اشتراک پیش‌نویس" loading={outputBusy !== null} onConfirm={() => { setShareDraftOpen(false); void exportDraft("share"); }}/>
    <ProductImageDialog product={previewProduct} onOpenChange={(open) => { if (!open) setPreviewProduct(null); }} />
    <Dialog.Root open={successInvoice !== null} onOpenChange={(open) => { if (!open) setSuccessInvoice(null); }}><Dialog.Content dir="rtl" maxWidth="520px" className="invoice-success-dialog"><div className="invoice-success-icon"><CheckIcon /></div><Dialog.Title>{successInvoice?.status === "archived" ? "فاکتور روی دستگاه بایگانی شد" : "فاکتور ثبت شد"}</Dialog.Title><Dialog.Description>{successInvoice?.status === "archived" ? "موجودی تغییر نکرده است." : successInvoice?.status === "pending" ? "فاکتور در انتظار همگام‌سازی است." : "نسخهٔ سند را دریافت کنید یا برای مشتری بفرستید."}</Dialog.Description>{successInvoice ? <><div className="invoice-success-summary"><span>{successInvoice.title}</span><b>{toman(successInvoice.total_amount)}</b></div><Flex gap="2" mt="4" wrap="wrap" justify="center" className="invoice-success-actions"><Button variant="soft" className="invoice-success-action invoice-success-action-pdf" onClick={() => void runOutput(successInvoice, "download")} loading={outputBusy === successInvoice.id}><FileTextIcon /> PDF</Button><Button variant="soft" className="invoice-success-action invoice-success-action-print" onClick={() => void runOutput(successInvoice, "print")}><ReaderIcon /> چاپ</Button><Button variant="soft" className="invoice-success-action invoice-success-action-sheet" onClick={() => void runOutput(successInvoice, "spreadsheet")}>اکسل</Button><Button variant="soft" className="invoice-success-action invoice-success-action-share" onClick={() => void runOutput(successInvoice, "share")}><Share2Icon /> ارسال PDF</Button>{successInvoice.status === "accepted" && <Button variant="soft" className="invoice-success-action invoice-success-action-link" onClick={() => void runOutput(successInvoice, "link")}>لینک مشتری (۷ روز)</Button>}</Flex></> : null}<Dialog.Close><Button mt="4" variant="soft" color="red" className="invoice-success-close">بستن</Button></Dialog.Close></Dialog.Content></Dialog.Root>
  </Box>;
}
function InvoiceHistory({ invoices, canOutput, canEdit, outputBusy, onOutput, onReload, onError, onQuote, onCorrect }: {
  invoices: Invoice[];
  canEdit: boolean;
  onQuote: (invoice: Invoice) => void;
  onCorrect: (invoice: Invoice) => void;
  canOutput: boolean;
  outputBusy: number | null;
  onOutput: (invoice: Invoice, action: OutputAction) => Promise<void>;
  onReload: () => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [dialog, setDialog] = useState<{ invoiceId: number; mode: InvoiceReturnDialogMode; session: number } | null>(null);
  const activeInvoice = dialog ? invoices.find((item) => item.id === dialog.invoiceId) ?? null : null;
  const openManager = (invoice: Invoice, mode: InvoiceReturnDialogMode) => setDialog((current) => ({ invoiceId: invoice.id, mode, session: (current?.session ?? 0) + 1 }));
  return <section className="invoice-history">
    <div className="invoice-history-heading"><Layers3 /><Heading as="h2" size="5">تاریخچه فاکتورها</Heading></div>
    <div className="invoice-history-grid">{invoices.length ? invoices.map((invoice) => <InvoiceHistoryCard onQuote={onQuote} onCorrect={onCorrect} onManage={openManager} key={invoice.id} invoice={invoice} canEdit={canEdit} canOutput={canOutput} outputBusy={outputBusy} onOutput={onOutput} onReload={onReload} onError={onError} />) : <div className="invoice-history-empty"><FileTextIcon /><strong>هنوز فاکتوری ثبت نشده است</strong><span>فاکتورهای ثبت‌شده در این بخش نمایش داده می‌شوند.</span></div>}</div>
    {dialog && activeInvoice ? <InvoiceReturnDialog
      key={`${dialog.invoiceId}:${dialog.mode}:${dialog.session}`}
      open
      onOpenChange={(open) => { if (!open) setDialog(null); }}
      invoice={activeInvoice}
      mode={dialog.mode}
      canCorrect={canEdit}
      onCompleted={onReload}
      onCorrect={onCorrect}
    /> : null}
  </section>;
}

function InvoiceHistoryCard({ invoice, canOutput, canEdit, outputBusy, onOutput, onReload, onError, onQuote, onCorrect, onManage }: {
  invoice: Invoice;
  canEdit: boolean;
  onQuote: (invoice: Invoice) => void;
  onCorrect: (invoice: Invoice) => void;
  onManage: (invoice: Invoice, mode: InvoiceReturnDialogMode) => void;
  canOutput: boolean;
  outputBusy: number | null;
  onOutput: (invoice: Invoice, action: OutputAction) => Promise<void>;
  onReload: () => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [deleteDraftOpen, setDeleteDraftOpen] = useState(false);
  const [deletingDraft, setDeletingDraft] = useState(false);
  const access = useEntitlementAccess();
  const status = INVOICE_STATUS_META[invoice.status] ?? { label: "در انتظار", icon: Clock3 };
  const StatusIcon = status.icon;
  const dateTime = formatJalaliDateTime(invoice.posted_at).split(" ");
  const date = invoice.invoice_date ? formatJalaliDateOnly(invoice.invoice_date) : dateTime[0] ?? "—";
  const time = dateTime[1] ?? "—";
  const serial = toPersianDigits(invoiceSerial(invoice));
  const mayOutput = !access.requiresOnlineVerification && canOutput && canUseInvoiceOutput(invoice);
  const effect = invoiceInventoryEffect(invoice);
  const documents = invoiceReturns(invoice);
  const pendingCount = documents.filter((item) => item.status === "pending").length;
  const rejectedCount = documents.filter((item) => item.status === "rejected").length;
  const appliedCount = documents.filter((item) => item.status === "applied").length;
  const hasReturnPermission = accessState.hasStorePermission("invoices.return");
  const hasCancelPermission = accessState.hasStorePermission("invoices.cancel");
  const typeCapable = !access.requiresOnlineVerification && accessState.canUse(`invoices.${invoice.invoice_type}`) && accessState.hasStorePermission("invoices.view");
  const localEditable = ["draft", "proforma", "archived"].includes(invoice.status);
  const canManage = typeCapable && !["conflict", "rejected"].includes(invoice.status) && (effect === "not_applied"
    ? (localEditable && hasCancelPermission) || (invoice.status === "cancelled" && (hasReturnPermission || hasCancelPermission))
    : (hasReturnPermission || hasCancelPermission));
  const canCorrectInvoice = canEdit && typeCapable && accessState.hasStorePermission("invoices.post")
    && ["accepted", "pending", "cancelled"].includes(invoice.status)
    && ["applied", "partially_reversed", "fully_reversed"].includes(effect);
  const showCustomerLink = invoice.status === "accepted" && mayOutput;
  const pairLinkWithCorrect = showCustomerLink && canCorrectInvoice;

  return <article className="invoice-history-card" data-status={invoice.status} data-effect={effect}>
    <div className="invoice-history-card-main">
      <div className="invoice-history-identity"><strong>{invoice.title}</strong><span><ShoppingCart />{invoice.invoice_type === "purchase" ? "خرید" : "فروش"}</span></div>
      <div className="invoice-history-meta"><span><Hash />سریال: {serial}</span><span><CalendarDays />{date}<b>{time}</b></span><span><UserRound />طرف حساب: {invoice.counterparty || "بدون طرف حساب"}</span></div>
      <div className="invoice-history-amount"><span><Coins />جمع:</span><strong>{toman(invoice.total_amount)}</strong></div>
      <div className="invoice-history-status"><StatusIcon />{status.label}</div>
    </div>
    <div className="invoice-history-signals">
      <span className="invoice-history-effect" data-effect={effect}>{inventoryEffectLabel(effect)}</span>
      {documents.length ? <span className="invoice-history-returns" data-pending={pendingCount > 0 ? "true" : undefined}>
        {number(appliedCount + pendingCount)} سند مرجوعی
        {pendingCount ? ` · ${number(pendingCount)} در انتظار همگام‌سازی` : ""}
        {rejectedCount ? ` · ${number(rejectedCount)} ردشده` : ""}
      </span> : null}
      {pendingCount ? <span className="invoice-history-pending"><Clock3 aria-hidden="true" />در انتظار تأیید سرور</span> : null}
    </div>
    {(mayOutput || canManage || canCorrectInvoice || invoice.status === "draft") ? <div className="invoice-history-actions" data-has-link={showCustomerLink ? "true" : undefined} data-link-pair={pairLinkWithCorrect ? "true" : undefined}>
      {mayOutput ? <>
        <Button className="invoice-history-download" type="button" loading={outputBusy === invoice.id} onClick={() => void onOutput(invoice, "download")}><FileDown /> دریافت PDF</Button>
        <Button className="invoice-history-spreadsheet" type="button" variant="soft" onClick={() => void onOutput(invoice, "spreadsheet")}><FileSpreadsheet /> اکسل</Button>
        <Button className="invoice-history-print" type="button" variant="soft" onClick={() => void onOutput(invoice, "print")}><Printer /> چاپ</Button>
        <Button className="invoice-history-share" type="button" variant="soft" onClick={() => void onOutput(invoice, "share")}><Share2 /> ارسال PDF</Button>
        {showCustomerLink && <Button className="invoice-history-link" type="button" variant="soft" onClick={() => void onOutput(invoice, "link")}><FileBadge /> لینک مشتری (۷ روز)</Button>}
      </> : null}
      {invoice.status === "draft" && mayOutput && <Button className="invoice-history-edit" type="button" onClick={() => onQuote(invoice)}><Pencil /> اصلاح فاکتور</Button>}
      {invoice.status === "draft" && <Button className="invoice-history-delete-draft" type="button" color="gray" variant="soft" disabled={deletingDraft} onClick={() => setDeleteDraftOpen(true)}><X /> حذف پیش‌نویس</Button>}
      {(invoice.status === "proforma" || invoice.status === "archived") && mayOutput && accessState.hasStorePermission("invoices.post") && <Button className="invoice-history-apply" type="button" onClick={() => onQuote(invoice)}><Database /> بازبینی برای اعمال موجودی</Button>}
      {canCorrectInvoice ? <Button className="invoice-history-correct" type="button" variant="soft" onClick={() => { if (effect === "fully_reversed") onCorrect(invoice); else onManage(invoice, "correction"); }}><Pencil /> {effect === "fully_reversed" ? "ساخت فاکتور اصلاحی" : "اصلاح فاکتور"}</Button> : null}
      {canManage ? <Button className="invoice-history-manage" type="button" variant="soft" color="gray" onClick={() => onManage(invoice, "manage")}><RotateCcw /> مدیریت مرجوعی و لغو</Button> : null}
    </div> : null}
    <ConfirmDialog
      open={deleteDraftOpen}
      onOpenChange={setDeleteDraftOpen}
      title="حذف پیش‌نویس"
      description="این پیش‌نویس برای همیشه از ذخیره‌های این دستگاه حذف شود؟"
      confirmLabel="حذف پیش‌نویس"
      variant="danger"
      loading={deletingDraft}
      onConfirm={() => {
        if (deletingDraft) return;
        setDeletingDraft(true);
        void invoiceRepository.deleteDraft(invoice.id)
          .then(() => { setDeleteDraftOpen(false); return onReload(); })
          .catch(onError)
          .finally(() => setDeletingDraft(false));
      }}
    />
  </article>;
}
