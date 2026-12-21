import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Dialog } from "@radix-ui/themes";
import { ArrowRight, Check, CircleAlert, Clock3, FileText, History, Info, Minus, Plus, RotateCcw, TriangleAlert, Undo2, X } from "lucide-react";
import { Button } from "@/shared/ui/button/button";
import { inventoryRepository } from "@/features/app/inventory/services/inventory.repository";
import { accessState } from "@/shared/access/access-state";
import { formatJalaliDateTime } from "@/shared/lib/date/jalali";
import { useOnline } from "@/shared/lib/infrastructure/sync/use-sync-status";
import { syncService } from "@/shared/lib/infrastructure/sync/sync-service";
import { diagnosticErrorCode, userErrorMessage } from "@/shared/lib/presentation/user-error";
import { normalizeIntegerText } from "@/features/app/inventory/services/localized-integer";
import { invoiceService, RETURN_REASON_MAX_LENGTH, RETURN_NOTE_MAX_LENGTH } from "./invoice-service";
import { invoiceSerial, toPersianDigits } from "./invoice-number";
import {
  inventoryEffectLabel,
  invoiceInventoryEffect,
  invoiceReturns,
  lineRemainingBase,
  lineReturnedBase,
} from "./invoice-return-projection";
import type { Invoice, InvoiceInventoryEffect, InvoiceLine, InvoiceReturn } from "./types";

export type InvoiceReturnDialogMode = "manage" | "correction";
type Step = "summary" | "partial" | "cancel" | "confirm" | "result";
type ReturnAction = "return" | "cancel";

type StockPreview = Record<number, { before: number; after: number } | null>;

export type InvoiceReturnDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: Invoice | null;
  mode: InvoiceReturnDialogMode;
  canCorrect?: boolean;
  onCompleted?: () => void | Promise<void>;
  onCorrect?: (invoice: Invoice) => void;
};

const number = (value: number) => new Intl.NumberFormat("fa-IR").format(value);

const KIND_LABEL: Record<InvoiceReturn["kind"], string> = {
  partial: "مرجوعی جزئی",
  full: "لغو کامل",
  void: "باطل‌سازی محلی",
};
const STATUS_LABEL: Record<InvoiceReturn["status"], string> = {
  pending: "در انتظار همگام‌سازی",
  applied: "ثبت‌شده",
  rejected: "ردشده",
};

function linePackSize(line: InvoiceLine) {
  return line.unit === "بسته" && line.pack_size && line.pack_size > 1 ? line.pack_size : 1;
}
function lineUnitLabel(line: InvoiceLine) {
  return line.unit === "بسته" && linePackSize(line) > 1 ? "بسته" : line.unit;
}
function maxReturnUnits(line: InvoiceLine) {
  const pack = linePackSize(line);
  return Math.floor(lineRemainingBase(line) / pack);
}
function formatBaseQuantity(line: InvoiceLine, base: number) {
  const pack = linePackSize(line);
  if (pack > 1 && base % pack === 0) return `${number(base / pack)} ${line.unit}`;
  return `${number(base)} عدد پایه`;
}
function formatLineUnits(line: InvoiceLine, units: number) {
  return `${number(units)} ${lineUnitLabel(line)}`;
}
function returnDate(document: InvoiceReturn) {
  const value = document.client_occurred_at || document.created_at;
  if (!value) return "—";
  try { return formatJalaliDateTime(value); } catch { return "—"; }
}
function returnQuantitySummary(document: InvoiceReturn) {
  return document.lines.map((line) => `${line.product_name} × ${number(line.quantity)}`).join("، ");
}

function ReturnHistory({ documents }: { documents: InvoiceReturn[] }) {
  if (!documents.length) {
    return <div className="invoice-return-empty"><History aria-hidden="true" /><span>هنوز سند مرجوعی یا لغوی برای این فاکتور ثبت نشده است.</span></div>;
  }
  const ordered = [...documents].sort((first, second) => {
    const firstTime = first.created_at ?? first.client_occurred_at ?? "";
    const secondTime = second.created_at ?? second.client_occurred_at ?? "";
    return firstTime.localeCompare(secondTime) || String(first.document_code).localeCompare(String(second.document_code));
  });
  return <ol className="invoice-return-history" aria-label="تاریخچه اسناد مرجوعی و لغو">
    {ordered.map((document) => <li key={document.operation_id || document.id} className="invoice-return-history-item" data-status={document.status}>
      <div className="invoice-return-history-head">
        <strong dir="ltr">{toPersianDigits(document.document_code)}</strong>
        <span className="invoice-return-kind" data-kind={document.kind}>{KIND_LABEL[document.kind] ?? document.kind}</span>
        <span className="invoice-return-doc-status" data-status={document.status}>{STATUS_LABEL[document.status] ?? document.status}</span>
      </div>
      <div className="invoice-return-history-meta">
        <span><Clock3 aria-hidden="true" />{returnDate(document)}</span>
      </div>
      {document.lines.length ? <p className="invoice-return-history-lines">{returnQuantitySummary(document)}</p> : null}
      {document.reason ? <p className="invoice-return-history-reason"><b>دلیل:</b> {document.reason}</p> : null}
      {document.note ? <p className="invoice-return-history-note"><b>یادداشت:</b> {document.note}</p> : null}
      {document.status === "rejected" && document.error ? <p className="invoice-return-history-error" role="status"><CircleAlert aria-hidden="true" />ثبت این سند ناموفق بود: {document.error}</p> : null}
    </li>)}
  </ol>;
}

function EffectBadge({ effect }: { effect: InvoiceInventoryEffect }) {
  return <span className="invoice-return-effect" data-effect={effect}>{inventoryEffectLabel(effect)}</span>;
}

export function InvoiceReturnDialog({ open, onOpenChange, invoice, mode, canCorrect = false, onCompleted, onCorrect }: InvoiceReturnDialogProps) {
  const online = useOnline();
  const [step, setStep] = useState<Step>("summary");
  const [action, setAction] = useState<ReturnAction | null>(null);
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [reasonTouched, setReasonTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [result, setResult] = useState<{ invoice: Invoice; returnDocument: InvoiceReturn } | null>(null);
  const [stockSnapshot, setStockSnapshot] = useState<{ key: string; preview: StockPreview } | null>(null);
  const inFlightRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // The dialog is mounted fresh for every open (see InvoiceHistory), so the
  // initial state below is already clean and does not need a reset effect.

  useEffect(() => {
    if (!open) return;
    const handle = requestAnimationFrame(() => {
      bodyRef.current?.scrollTo({ top: 0 });
      headingRef.current?.focus();
    });
    return () => cancelAnimationFrame(handle);
  }, [open, step]);

  const effect = invoice ? invoiceInventoryEffect(invoice) : "not_applied";
  const documents = invoice ? invoiceReturns(invoice) : [];
  const liveInvoice = result && invoice && invoice.id === result.invoice.id ? invoice : result?.invoice ?? invoice;
  const lines = useMemo(() => (invoice?.lines ?? []).filter((line): line is InvoiceLine & { product_id: number } => line.product_id != null), [invoice]);
  const remainingLines = useMemo(() => lines.filter((line) => lineRemainingBase(line) > 0), [lines]);
  const hasRemaining = remainingLines.length > 0;

  const canReturn = Boolean(invoice) && accessState.hasStorePermission("invoices.return") && (invoice ? accessState.canUse(`invoices.${invoice.invoice_type}`) : false);
  const canCancel = Boolean(invoice) && accessState.hasStorePermission("invoices.cancel") && (invoice ? accessState.canUse(`invoices.${invoice.invoice_type}`) : false);
  const notAppliedEditable = effect === "not_applied" && Boolean(invoice) && ["draft", "proforma", "archived"].includes(invoice!.status);
  const team = accessState.user()?.store_operating_mode === "team";
  const teamOffline = team && (!online || !navigator.locks);

  const quantityErrors = useMemo(() => {
    const errors: Record<number, string> = {};
    if (step !== "partial" && step !== "confirm") return errors;
    for (const line of lines) {
      if (action !== "return") continue;
      const raw = quantities[line.product_id] ?? "0";
      const units = Number(normalizeIntegerText(raw) || "0");
      const max = maxReturnUnits(line);
      if (!Number.isSafeInteger(units) || units < 0) errors[line.product_id] = "تعداد باید عدد صحیح نامنفی باشد.";
      else if (units > max) errors[line.product_id] = `حداکثر ${formatLineUnits(line, max)} قابل مرجوع است.`;
    }
    return errors;
  }, [action, lines, quantities, step]);

  const selectedItems = useMemo(() => {
    if (!invoice) return [];
    if (action === "cancel") {
      return remainingLines.map((line) => ({
        product_id: line.product_id,
        line,
        units: Math.floor(lineRemainingBase(line) / linePackSize(line)),
        base_quantity: lineRemainingBase(line),
      })).filter((item) => item.base_quantity > 0);
    }
    if (action !== "return") return [];
    return lines.flatMap((line) => {
      const raw = quantities[line.product_id] ?? "0";
      const units = Number(normalizeIntegerText(raw) || "0");
      const max = maxReturnUnits(line);
      if (!Number.isSafeInteger(units) || units <= 0 || units > max) return [];
      return [{ product_id: line.product_id, line, units, base_quantity: units * linePackSize(line) }];
    });
  }, [action, invoice, lines, quantities, remainingLines]);

  const selectionKey = selectedItems.map((item) => `${item.product_id}:${item.base_quantity}`).join("|");

  useEffect(() => {
    if (step !== "confirm" || !invoice?.id) return;
    let active = true;
    const key = `${invoice.id}:${step}:${selectionKey}`;
    void Promise.all(selectedItems.map(async (item) => {
      const product = await inventoryRepository.get(item.product_id);
      const delta = invoice.invoice_type === "purchase" ? -item.base_quantity : item.base_quantity;
      return [item.product_id, product ? { before: product.quantity, after: product.quantity + delta } : null] as const;
    })).then((entries) => { if (active) setStockSnapshot({ key, preview: Object.fromEntries(entries) }); })
      .catch(() => { if (active) setStockSnapshot({ key, preview: {} }); });
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, invoice?.id, invoice?.invoice_type, selectionKey]);

  if (!invoice) return null;

  const previewKey = `${invoice.id}:${step}:${selectionKey}`;
  const stockPreview: StockPreview | null = step === "confirm" && stockSnapshot?.key === previewKey ? stockSnapshot.preview : null;

  const trimmedReason = reason.trim();
  const reasonError = !trimmedReason ? "دلیل مرجوعی یا لغو را وارد کنید." : trimmedReason.length > RETURN_REASON_MAX_LENGTH ? `دلیل حداکثر ${number(RETURN_REASON_MAX_LENGTH)} نویسه است.` : null;
  const noteTooLong = note.trim().length > RETURN_NOTE_MAX_LENGTH;
  const reasonValid = reasonError === null && !noteTooLong;
  const fullyReversedAfter = selectedItems.length > 0 && lines.every((line) => {
    const selected = selectedItems.find((item) => item.product_id === line.product_id);
    return lineRemainingBase(line) - (selected?.base_quantity ?? 0) === 0;
  });
  const fullOperation = action === "cancel" || fullyReversedAfter;
  const partialValid = selectedItems.length > 0 && Object.keys(quantityErrors).length === 0 && reasonValid;
  const cancelValid = reasonValid;
  const requiresStockPreview = effect !== "not_applied";
  const stockReady = !requiresStockPreview || (stockPreview !== null && selectedItems.every((item) => stockPreview[item.product_id] != null));
  const stockMissing = requiresStockPreview && stockPreview !== null && selectedItems.some((item) => stockPreview[item.product_id] == null);

  const resetActionState = () => {
    setError(null);
    setErrorCode(null);
    setReasonTouched(false);
    setBusy(false);
    inFlightRef.current = false;
  };
  const startPartial = () => {
    resetActionState();
    setAction("return");
    setQuantities(Object.fromEntries(lines.map((line) => [line.product_id, "0"])));
    setReason("");
    setNote("");
    setStep("partial");
  };
  const startCancel = () => {
    resetActionState();
    setAction("cancel");
    setReason("");
    setNote("");
    setStep("cancel");
  };
  const setQuantity = (line: InvoiceLine & { product_id: number }, value: string) => {
    setQuantities((current) => ({
      ...current,
      [line.product_id]: normalizeIntegerText(value).replace(/[^\d]/g, "").replace(/^0+(?=\d)/, ""),
    }));
  };
  const stepLine = (line: InvoiceLine & { product_id: number }, delta: number) => {
    const max = maxReturnUnits(line);
    const current = Number(normalizeIntegerText(quantities[line.product_id] ?? "0") || "0");
    const next = Math.min(max, Math.max(0, (Number.isSafeInteger(current) ? current : 0) + delta));
    setQuantities((values) => ({ ...values, [line.product_id]: String(next) }));
  };
  const selectAllRemaining = () => {
    setQuantities(Object.fromEntries(lines.map((line) => [line.product_id, remainingLines.includes(line) ? String(maxReturnUnits(line)) : "0"])));
  };
  const submit = async () => {
    if (inFlightRef.current || busy) return;
    if (action === "return" && !partialValid) return;
    if (action === "cancel" && !cancelValid) return;
    if (selectedItems.length === 0) return;
    if (teamOffline) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const operationId = crypto.randomUUID();
      const options = { reason: trimmedReason, note: note.trim() || null, operationId };
      const outcome = action === "cancel"
        ? await invoiceService.cancel(invoice.id, options)
        : await invoiceService.returnItems(invoice.id, selectedItems.map((item) => ({ product_id: item.product_id, base_quantity: item.base_quantity })), options);
      setResult(outcome);
      setStep("result");
      void Promise.resolve(onCompleted?.()).catch(() => undefined);
      if (online && accessState.canUse("sync")) void syncService.sync().catch(() => undefined);
    } catch (cause) {
      setError(userErrorMessage(cause, action === "cancel" ? "لغو فاکتور انجام نشد." : "ثبت مرجوعی انجام نشد."));
      setErrorCode(diagnosticErrorCode(cause));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  const title = step === "summary" ? (mode === "correction" ? "اصلاح فاکتور با سند مرجوعی" : "مدیریت مرجوعی و لغو فاکتور")
    : step === "partial" ? "مرجوعی تعدادی از اقلام"
    : step === "cancel" ? "لغو کامل فاکتور"
    : step === "confirm" ? "تأیید نهایی"
    : "نتیجه ثبت سند";
  const description = step === "summary"
    ? (mode === "correction"
      ? "فاکتور اعمال‌شده تغییرناپذیر است؛ ابتدا اقلام یا مقادیر لازم را با سند مرجوعی برگردانید تا سپس فاکتور جدیدی از روی آن ساخته شود."
      : "مرجوعی جزئی یا لغو کامل فاکتور را با ثبت سند مستقل و قابل پیگیری انجام دهید.")
    : step === "partial" ? "برای هر قلم مقدار مرجوعی این مرحله را مشخص کنید؛ مقدار پیش‌فرض صفر است."
    : step === "cancel" ? "تمام مقادیر باقی‌مانده اقلام فاکتور در یک سند لغو کامل مرجوع می‌شوند."
    : step === "confirm" ? "پیش از ثبت نهایی، اقلام و اثر آن‌ها روی موجودی را بررسی کنید."
    : "سند مرجوعی یا لغو با موفقیت ایجاد شد.";

  const reasonField = (idPrefix: string) => <div className="invoice-return-fields">
    <label className="invoice-return-field" data-invalid={reasonTouched && Boolean(reasonError) ? "true" : undefined}>
      <span>دلیل {action === "cancel" ? "لغو" : "مرجوعی"} <b aria-hidden="true">*</b></span>
      <textarea
        id={`${idPrefix}-reason`}
        aria-label="دلیل مرجوعی یا لغو"
        aria-required="true"
        aria-invalid={reasonTouched && Boolean(reasonError) || undefined}
        aria-describedby={reasonTouched && reasonError ? `${idPrefix}-reason-error` : undefined}
        rows={2}
        maxLength={RETURN_REASON_MAX_LENGTH}
        placeholder={action === "cancel" ? "مثلاً: ثبت اشتباه فاکتور خرید" : "مثلاً: مرجوعی کالای معیوب توسط مشتری"}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        onBlur={() => setReasonTouched(true)}
      />
      <small className="invoice-return-field-hint">دلیل الزامی است و در تاریخچه سند ثبت می‌شود.</small>
      {reasonTouched && reasonError ? <small className="invoice-return-field-error" id={`${idPrefix}-reason-error`} role="alert">{reasonError}</small> : null}
    </label>
    <label className="invoice-return-field" data-invalid={noteTooLong ? "true" : undefined}>
      <span>یادداشت <small>(اختیاری)</small></span>
      <textarea
        id={`${idPrefix}-note`}
        aria-label="یادداشت مرجوعی"
        rows={2}
        maxLength={RETURN_NOTE_MAX_LENGTH}
        placeholder="توضیح تکمیلی برای پیگیری بعدی"
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {noteTooLong ? <small className="invoice-return-field-error" role="alert">یادداشت حداکثر {number(RETURN_NOTE_MAX_LENGTH)} نویسه است.</small> : null}
    </label>
  </div>;

  const goToConfirm = () => {
    if (action === "return" && !partialValid) return;
    if (action === "cancel" && !cancelValid) return;
    setError(null);
    setErrorCode(null);
    setStep("confirm");
  };

  const footer = (() => {
    const closeDialog = () => onOpenChange(false);
    if (step === "summary") {
      return <div className="invoice-return-footer-actions is-centered">
        <Button type="button" variant="soft" className="invoice-return-close-action" onClick={closeDialog}>بستن</Button>
      </div>;
    }
    if (step === "partial" || step === "cancel") {
      return <div className="invoice-return-footer-actions">
        <Button type="button" variant="soft" color="gray" onClick={() => { setError(null); setStep("summary"); }}><ArrowRight aria-hidden="true" /> بازگشت</Button>
        <Button
          type="button"
          className="invoice-return-next"
          disabled={(step === "partial" ? !partialValid : !cancelValid) || busy}
          onClick={goToConfirm}
        >ادامه و تأیید</Button>
      </div>;
    }
    if (step === "confirm") {
      const cta = action === "cancel"
        ? (notAppliedEditable ? "تأیید لغو محلی فاکتور" : "تأیید لغو کامل فاکتور")
        : `تأیید مرجوعی ${number(selectedItems.length)} قلم`;
      const disabled = busy || teamOffline || selectedItems.length === 0 || (action === "return" ? !partialValid : !cancelValid) || !stockReady;
      return <div className="invoice-return-footer-actions">
        <Button type="button" variant="soft" color="gray" disabled={busy} onClick={() => { setError(null); setStep(action === "cancel" ? "cancel" : "partial"); }}><ArrowRight aria-hidden="true" /> بازگشت</Button>
        <Button type="button" variant="solid" className="invoice-return-confirm" disabled={disabled} loading={busy} onClick={() => void submit()}>
          {action === "cancel" ? <Undo2 aria-hidden="true" /> : <RotateCcw aria-hidden="true" />}{cta}
        </Button>
      </div>;
    }
    const correctionInvoice = liveInvoice ?? invoice;
    const canBuildCorrection = mode === "correction" && canCorrect && Boolean(onCorrect);
    return <div className={`invoice-return-footer-actions is-result${canBuildCorrection ? " has-next" : ""}`}>
      <Button type="button" variant="soft" className="invoice-return-close-action" onClick={closeDialog}>بستن</Button>
      {canBuildCorrection && onCorrect ? <Button type="button" variant="solid" className="invoice-return-correct-next" onClick={() => { onCorrect(correctionInvoice); onOpenChange(false); }}>
        <FileText aria-hidden="true" /> ساخت فاکتور اصلاحی
      </Button> : null}
    </div>;
  })();

  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next && busy) return; onOpenChange(next); }}>
    <Dialog.Content
      dir="rtl"
      maxWidth="760px"
      className="invoice-return-dialog"
      onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
      onPointerDownOutside={(event) => { if (busy) event.preventDefault(); }}
      onInteractOutside={(event) => { if (busy) event.preventDefault(); }}
    >
      <header className="invoice-return-header">
        <div className="invoice-return-header-copy">
          <Dialog.Title ref={headingRef} tabIndex={-1} className="invoice-return-title">{title}</Dialog.Title>
          <Dialog.Description className="invoice-return-description">{description}</Dialog.Description>
        </div>
        <button type="button" className="invoice-return-close" title="بستن" aria-label="بستن پنجره مرجوعی" disabled={busy} onClick={() => onOpenChange(false)}><X aria-hidden="true" /></button>
      </header>

      <div className="invoice-return-body" ref={bodyRef}>
        {error ? <div className="invoice-return-alert invoice-return-alert-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <div><span>{error}</span>{errorCode ? <details className="sync-diagnostic"><summary>جزئیات برای پشتیبانی</summary><code dir="ltr">{errorCode}</code></details> : null}</div>
        </div> : null}

        {step === "summary" ? <>
          <section className="invoice-return-summary" aria-label="خلاصه فاکتور">
            <div className="invoice-return-summary-head">
              <div className="invoice-return-summary-title">
                <strong>{invoice.title}</strong>
                <span>{invoice.invoice_type === "purchase" ? "فاکتور خرید" : "فاکتور فروش"} · سریال {toPersianDigits(invoiceSerial(invoice))}</span>
              </div>
              <div className="invoice-return-summary-badges">
                <EffectBadge effect={effect} />
                <Badge color={effect === "fully_reversed" ? "gray" : effect === "partially_reversed" ? "amber" : effect === "not_applied" ? "gray" : "green"} variant="soft">
                  {effect === "applied" ? "اعمال‌شده روی موجودی" : effect === "partially_reversed" ? "مرجوعی جزئی" : effect === "fully_reversed" ? "کامل مرجوع شده" : "بدون اثر موجودی"}
                </Badge>
              </div>
            </div>
            <dl className="invoice-return-summary-meta">
              <div><dt>اقلام</dt><dd>{number(invoice.lines.length)} قلم</dd></div>
              <div><dt>قابل مرجوع</dt><dd>{number(remainingLines.length)} قلم</dd></div>
              <div><dt>اسناد ثبت‌شده</dt><dd>{number(documents.filter((item) => item.status !== "rejected").length)} سند</dd></div>
              <div><dt>طرف حساب</dt><dd>{invoice.counterparty || "بدون طرف حساب"}</dd></div>
            </dl>
          </section>

          {mode === "correction" ? <div className="invoice-return-alert invoice-return-alert-info" role="note">
            <Info aria-hidden="true" />
            <div>
              <strong>فاکتور اصلی تغییر نمی‌کند</strong>
              <span>برای اصلاح فاکتور اعمال‌شده، ابتدا اقلام یا مقادیر موردنظر را با سند مرجوعی برگردانید؛ سپس فاکتور جدیدی از روی این فاکتور برای ثبت اصلاح‌شده ساخته می‌شود.</span>
            </div>
          </div> : null}

          {teamOffline ? <div className="invoice-return-alert invoice-return-alert-warning" role="status">
            <TriangleAlert aria-hidden="true" />
            <div><strong>نیاز به اتصال اینترنت</strong><span>در حالت تیمی، مرجوعی و لغو فاکتور فقط با اتصال اینترنت و همگام‌سازی با سرور انجام می‌شود.</span></div>
          </div> : null}

          <section className="invoice-return-summary-actions" aria-label="عملیات موجود">
            {effect === "not_applied" ? (notAppliedEditable ? <>
              <div className="invoice-return-note"><Info aria-hidden="true" /><span>این فاکتور هرگز روی موجودی اعمال نشده است. لغو آن محلی و بدون تغییر موجودی ثبت می‌شود.</span></div>
              {canCancel ? <button type="button" className="invoice-return-choice" data-choice="cancel" onClick={startCancel}>
                <span className="invoice-return-choice-icon" aria-hidden="true"><Undo2 /></span>
                <span className="invoice-return-choice-copy"><strong>لغو کامل فاکتور</strong><small>لغو محلی بدون تغییر موجودی و بدون ارسال به سرور</small></span>
                <ArrowRight aria-hidden="true" className="invoice-return-choice-arrow" />
              </button> : <p className="invoice-return-note">برای لغو این فاکتور به مجوز «لغو فاکتور» نیاز دارید.</p>}
            </> : <p className="invoice-return-note">{invoice.status === "cancelled" ? "این فاکتور به‌صورت محلی لغو شده است." : "برای این فاکتور عملیات مرجوعی یا لغوی قابل انجام نیست."}</p>) : hasRemaining ? <>
              {canReturn ? <button type="button" className="invoice-return-choice" data-choice="return" onClick={startPartial}>
                <span className="invoice-return-choice-icon" aria-hidden="true"><RotateCcw /></span>
                <span className="invoice-return-choice-copy"><strong>مرجوعی تعدادی از اقلام</strong><small>انتخاب قلم و تعداد مشخص برای برگشت به موجودی</small></span>
                <ArrowRight aria-hidden="true" className="invoice-return-choice-arrow" />
              </button> : null}
              {canCancel ? <button type="button" className="invoice-return-choice" data-choice="cancel" onClick={startCancel}>
                <span className="invoice-return-choice-icon" aria-hidden="true"><Undo2 /></span>
                <span className="invoice-return-choice-copy"><strong>لغو کامل فاکتور</strong><small>مرجوعی همه مقادیر باقی‌مانده اقلام در یک سند کامل</small></span>
                <ArrowRight aria-hidden="true" className="invoice-return-choice-arrow" />
              </button> : null}
              {!canReturn && !canCancel ? <p className="invoice-return-note">برای مرجوعی یا لغو این فاکتور به مجوز مناسب نیاز دارید.</p> : null}
            </> : <div className="invoice-return-note invoice-return-note-done"><Check aria-hidden="true" /><span>همه اقلام این فاکتور مرجوع شده‌اند و مقدار باقی‌مانده‌ای وجود ندارد.</span></div>}
            {mode === "correction" && canCorrect && !hasRemaining && onCorrect ? <Button type="button" variant="solid" className="invoice-return-correct-next" onClick={() => { onCorrect(liveInvoice ?? invoice); onOpenChange(false); }}><FileText aria-hidden="true" /> ساخت فاکتور اصلاحی</Button> : null}
          </section>

          <section className="invoice-return-history-section" aria-label="تاریخچه مرجوعی و لغو">
            <h3><History aria-hidden="true" /> تاریخچه اسناد مرجوعی و لغو</h3>
            <ReturnHistory documents={documents} />
          </section>
        </> : null}

        {step === "partial" ? <>
          <div className="invoice-return-table-toolbar">
            <span>{number(remainingLines.length)} قلم دارای مقدار قابل مرجوع</span>
            <Button type="button" variant="soft" size="2" className="invoice-return-select-all" onClick={selectAllRemaining}><Check aria-hidden="true" /> انتخاب همه مقادیر باقی‌مانده</Button>
          </div>
          <div className="invoice-return-table-wrap">
            <table className="invoice-return-table">
              <thead>
                <tr>
                  <th scope="col">نام کالا</th>
                  <th scope="col">تعداد اصلی</th>
                  <th scope="col">قبلاً مرجوع‌شده</th>
                  <th scope="col">قابل مرجوع</th>
                  <th scope="col">مرجوعی این مرحله</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => {
                  const returned = lineReturnedBase(line);
                  const remaining = lineRemainingBase(line);
                  const max = maxReturnUnits(line);
                  const units = Number(normalizeIntegerText(quantities[line.product_id] ?? "0") || "0");
                  const rowError = quantityErrors[line.product_id];
                  const complete = remaining <= 0;
                  return <tr key={line.product_id} data-product-id={line.product_id} data-complete={complete ? "true" : undefined} data-invalid={rowError ? "true" : undefined}>
                    <th scope="row" data-label="نام کالا"><span className="invoice-return-line-name">{line.product_name}</span>{complete ? <span className="invoice-return-complete-tag">کامل مرجوع شده</span> : null}</th>
                    <td data-label="تعداد اصلی">{formatBaseQuantity(line, line.base_quantity)}</td>
                    <td data-label="قبلاً مرجوع‌شده">{number(returned)} عدد پایه</td>
                    <td data-label="قابل مرجوع">{number(remaining)} عدد پایه</td>
                    <td data-label="مرجوعی این مرحله">
                      {complete ? <span className="invoice-return-row-done">{formatLineUnits(line, 0)}</span> : <div className="invoice-return-stepper">
                        <button type="button" className="invoice-return-stepper-decrement" aria-label={`کاهش مرجوعی ${line.product_name}`} disabled={!units || units <= 0} onClick={() => stepLine(line, -1)}><Minus aria-hidden="true" /></button>
                        <label className="invoice-return-stepper-value">
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            autoComplete="off"
                            enterKeyHint="done"
                            dir="ltr"
                            aria-label={`مرجوعی این مرحله ${line.product_name}`}
                            aria-invalid={Boolean(rowError) || undefined}
                            aria-describedby={rowError ? `invoice-return-error-${line.product_id}` : undefined}
                            value={quantities[line.product_id] ?? "0"}
                            onChange={(event) => setQuantity(line, event.target.value)}
                            onFocus={(event) => event.currentTarget.select()}
                            onKeyDown={(event) => {
                              if (event.key === "ArrowUp") { event.preventDefault(); stepLine(line, 1); }
                              else if (event.key === "ArrowDown") { event.preventDefault(); stepLine(line, -1); }
                            }}
                            onBlur={() => { if ((quantities[line.product_id] ?? "") === "") setQuantities((values) => ({ ...values, [line.product_id]: "0" })); }}
                          />
                          <span className="invoice-return-stepper-unit">{lineUnitLabel(line)}</span>
                        </label>
                        <button type="button" className="invoice-return-stepper-increment" aria-label={`افزایش مرجوعی ${line.product_name}`} disabled={units >= max} onClick={() => stepLine(line, 1)}><Plus aria-hidden="true" /></button>
                      </div>}
                      {rowError ? <small className="invoice-return-field-error" id={`invoice-return-error-${line.product_id}`} role="alert">{rowError}</small> : null}
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          {!remainingLines.length ? <div className="invoice-return-note invoice-return-note-done"><Check aria-hidden="true" /><span>همه اقلام این فاکتور کامل مرجوع شده‌اند.</span></div> : null}
          {reasonField("invoice-return-partial")}
        </> : null}

        {step === "cancel" ? <>
          {effect === "not_applied" ? <div className="invoice-return-note"><Info aria-hidden="true" /><span>این فاکتور روی موجودی اعمال نشده است؛ لغو آن فقط وضعیت سند را باطل می‌کند و موجودی هیچ کالایی تغییر نمی‌کند.</span></div>
            : <div className="invoice-return-cancel-summary">
              <strong>اقلامی که در این لغو برگردانده می‌شوند:</strong>
              <ul>
                {remainingLines.map((line) => <li key={line.product_id}>
                  <span>{line.product_name}</span>
                  <b>{formatBaseQuantity(line, lineRemainingBase(line))} · {invoice.invoice_type === "purchase" ? "کاهش موجودی" : "افزایش موجودی"}</b>
                </li>)}
              </ul>
              <small>پس از ثبت، همه مقادیر باقی‌مانده صفر می‌شوند و وضعیت فاکتور «کامل مرجوع شده» خواهد بود.</small>
            </div>}
          {reasonField("invoice-return-cancel")}
        </> : null}

        {step === "confirm" ? <>
          <div className={`invoice-return-confirm-kind ${fullOperation ? "is-full" : "is-partial"}`}>
            <span className="invoice-return-choice-icon" aria-hidden="true">{action === "cancel" ? <Undo2 /> : <RotateCcw />}</span>
            <div>
              <strong>{action === "cancel" ? (effect === "not_applied" ? "لغو محلی کامل فاکتور" : "لغو کامل فاکتور") : fullOperation ? "مرجوعی کامل باقی‌مانده اقلام" : "مرجوعی جزئی"}</strong>
              <small>{effect === "not_applied" ? "بدون تغییر موجودی" : `${number(selectedItems.length)} قلم · ${fullOperation ? "کامل" : "جزئی"} · ${invoice.invoice_type === "purchase" ? "کاهش موجودی" : "افزایش موجودی"}`}</small>
            </div>
          </div>
          <div className="invoice-return-confirm-list" role="list" aria-label="اقلام و اثر موجودی">
            {selectedItems.map((item) => {
              const preview = stockPreview?.[item.product_id];
              const delta = invoice.invoice_type === "purchase" ? -item.base_quantity : item.base_quantity;
              return <div className="invoice-return-confirm-row" role="listitem" key={item.product_id}>
                <div className="invoice-return-confirm-name">
                  <strong>{item.line.product_name}</strong>
                  <span>{formatBaseQuantity(item.line, item.base_quantity)}{linePackSize(item.line) > 1 ? ` (${formatLineUnits(item.line, item.units)})` : ""}</span>
                </div>
                <div className="invoice-return-confirm-stock">
                  {effect === "not_applied" ? <span className="invoice-return-stock-none">بدون تغییر موجودی</span>
                    : preview ? <>
                      <span dir="ltr">{number(preview.before)} → {number(preview.after)}</span>
                      <b data-direction={delta < 0 ? "down" : "up"}>{delta < 0 ? "کاهش موجودی" : "افزایش موجودی"} ({number(Math.abs(delta))})</b>
                    </> : stockPreview === null ? <span>در حال بررسی موجودی…</span> : <span className="invoice-return-stock-missing"><TriangleAlert aria-hidden="true" />موجودی کالا در دسترس نیست.</span>}
                </div>
              </div>;
            })}
          </div>
          {effect === "not_applied" ? <div className="invoice-return-note"><Info aria-hidden="true" /><span>این فاکتور اعمال‌نشده است؛ با لغو آن موجودی هیچ کالایی تغییر نمی‌کند.</span></div> : stockMissing ? <div className="invoice-return-alert invoice-return-alert-warning" role="alert"><TriangleAlert aria-hidden="true" /><div>موجودی یکی از کالاها در دستگاه پیدا نشد؛ صفحه را تازه‌سازی کنید و دوباره تلاش کنید.</div></div> : null}
          {teamOffline ? <div className="invoice-return-alert invoice-return-alert-warning" role="status"><TriangleAlert aria-hidden="true" /><div><strong>نیاز به اتصال اینترنت</strong><span>در حالت تیمی ثبت نهایی فقط با اتصال اینترنت امکان‌پذیر است.</span></div></div> : null}
          {!online && !teamOffline && effect !== "not_applied" && !fullOperation ? <div className="invoice-return-alert invoice-return-alert-info" role="status">
            <Info aria-hidden="true" />
            <div><strong>اتصال اینترنت برقرار نیست</strong><span>سند در صف همگام‌سازی این دستگاه ذخیره می‌شود و پس از اتصال به‌صورت خودکار با سرور همگام می‌شود.</span></div>
          </div> : null}
          {effect !== "not_applied" && fullOperation ? <div className={`invoice-return-alert ${teamOffline ? "invoice-return-alert-info" : "invoice-return-alert-warning"}`} role="status">
            <TriangleAlert aria-hidden="true" />
            <div><strong>این عملیات همه مقادیر باقی‌مانده را برمی‌گرداند</strong><span>پس از ثبت، فاکتور «کامل مرجوع شده» می‌شود و امکان مرجوعی بیشتر روی آن وجود ندارد. {online ? "نتیجه نهایی با سرور همگام‌سازی می‌شود." : "اتصال اینترنت برقرار نیست؛ سند در صف همگام‌سازی ذخیره می‌شود."}</span></div>
          </div> : null}
          <dl className="invoice-return-confirm-meta">
            <div><dt>دلیل</dt><dd>{trimmedReason}</dd></div>
            {note.trim() ? <div><dt>یادداشت</dt><dd>{note.trim()}</dd></div> : null}
          </dl>
        </> : null}

        {step === "result" && result ? (() => {
          const document = (liveInvoice ? invoiceReturns(liveInvoice) : []).find((item) => item.operation_id === result.returnDocument.operation_id) ?? result.returnDocument;
          const currentEffect = liveInvoice ? invoiceInventoryEffect(liveInvoice) : effect;
          return <>
            <div className="invoice-return-result" data-status={document.status}>
              <span className="invoice-return-result-icon" aria-hidden="true">{document.status === "pending" ? <Clock3 /> : <Check />}</span>
              <div>
                <strong>{document.kind === "void" ? "فاکتور به‌صورت محلی لغو شد" : document.status === "pending" ? "سند ثبت شد و در صف همگام‌سازی است" : "سند مرجوعی با موفقیت ثبت شد"}</strong>
                <span>شماره سند: <b dir="ltr">{toPersianDigits(document.document_code)}</b></span>
                <span>نوع: {KIND_LABEL[document.kind] ?? document.kind} · وضعیت: {STATUS_LABEL[document.status] ?? document.status}</span>
              </div>
            </div>
            <dl className="invoice-return-summary-meta">
              <div><dt>اقلام برگشتی</dt><dd>{document.lines.length ? returnQuantitySummary(document) : "—"}</dd></div>
              <div><dt>اثر جدید موجودی فاکتور</dt><dd>{inventoryEffectLabel(currentEffect)}</dd></div>
              <div><dt>روش ثبت</dt><dd>{document.kind === "void" ? "لغو محلی بدون اثر موجودی" : document.status === "pending" ? "ذخیره محلی و ارسال خودکار پس از اتصال" : "ثبت نهایی روی سرور"}</dd></div>
              <div><dt>دلیل</dt><dd>{document.reason}</dd></div>
            </dl>
            {document.status === "pending" ? <div className="invoice-return-alert invoice-return-alert-info" role="status">
              <Info aria-hidden="true" />
              <div><strong>سند در انتظار همگام‌سازی است</strong><span>{online ? "سند به‌زودی با سرور همگام‌سازی می‌شود؛ در صورت رد شدن، اثر موجودی به‌صورت خودکار بازگردانده می‌شود." : "اتصال اینترنت برقرار نیست؛ سند در صف همگام‌سازی این دستگاه ذخیره شد و پس از اتصال به‌صورت خودکار ارسال می‌شود."}</span></div>
            </div> : null}
            {mode === "correction" ? <div className="invoice-return-alert invoice-return-alert-info" role="note">
              <Info aria-hidden="true" />
              <div><strong>مرحله بعد: ساخت فاکتور اصلاحی</strong><span>فاکتور اصلی بدون تغییر باقی می‌ماند. با دکمه زیر فرم فاکتور جدیدی از روی این فاکتور پر می‌شود تا نسخه اصلاح‌شده را ثبت کنید.</span></div>
            </div> : null}
          </>;
        })() : null}
      </div>

      <footer className="invoice-return-footer">{footer}</footer>
    </Dialog.Content>
  </Dialog.Root>;
}
