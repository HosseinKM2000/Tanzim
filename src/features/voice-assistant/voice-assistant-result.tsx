import {useEffect,useState} from "react";
import {
  ArrowLeft,
  AudioLines,
  BadgeCheck,
  Boxes,
  Check,
  History,
  LoaderCircle,
  Minus,
  Package,
  PackagePlus,
  PencilLine,
  Plus,
  ReceiptText,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Square,
  Store,
  TrendingUp,
  TriangleAlert,
  Volume2,
  Wallet,
  Warehouse,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type {
  VoiceActionType,
  VoiceCommandResponse,
  VoiceMatchedProduct,
  VoicePreviewAction,
} from "./voice.api";

export type PriceUnit = "TOMAN" | "RIAL";

type Tone = "violet" | "amber" | "green" | "blue" | "red" | "gray";

type IntentMeta = {
  label: string;
  icon: LucideIcon;
  tone: Tone;
};

const INTENT_META: Record<string, IntentMeta> = {
  inventory_summary: { label: "گزارش انبار", icon: Warehouse, tone: "violet" },
  low_stock_report: { label: "کالاهای نیازمند تأمین", icon: TriangleAlert, tone: "amber" },
  sales_summary: { label: "گزارش فروش امروز", icon: ReceiptText, tone: "green" },
  check_stock: { label: "استعلام موجودی", icon: Package, tone: "violet" },
  search_product: { label: "جست‌وجوی کالا", icon: Package, tone: "violet" },
  stock_in: { label: "افزایش موجودی", icon: Plus, tone: "green" },
  stock_out: { label: "کاهش موجودی", icon: Minus, tone: "amber" },
  update_price: { label: "ویرایش قیمت", icon: PencilLine, tone: "violet" },
  create_product: { label: "ثبت کالای جدید", icon: PackagePlus, tone: "violet" },
  branches_summary: { label: "فروشگاه‌های فعال", icon: Store, tone: "violet" },
  help: { label: "راهنمای دستیار", icon: Sparkles, tone: "violet" },
};

type ActionMeta = {
  title: string;
  confirmLabel: string;
  icon: LucideIcon;
  tone: Tone;
};

const ACTION_META: Record<VoiceActionType, ActionMeta> = {
  stock_in: { title: "افزایش موجودی", confirmLabel: "تأیید و افزایش موجودی", icon: Plus, tone: "green" },
  stock_out: { title: "کاهش موجودی", confirmLabel: "تأیید و کاهش موجودی", icon: Minus, tone: "amber" },
  update_price: { title: "ویرایش قیمت", confirmLabel: "تأیید و ثبت قیمت", icon: PencilLine, tone: "violet" },
  create_product: { title: "ثبت کالای جدید", confirmLabel: "تأیید و ثبت کالا", icon: PackagePlus, tone: "violet" },
};

export function formatVoiceAmount(value: number | null | undefined, unit: PriceUnit = "TOMAN"): string {
  if (value == null) return "—";
  const multiplier = unit === "RIAL" ? 10 : 1;
  const label = unit === "RIAL" ? "ریال" : "تومان";
  return `${(value * multiplier).toLocaleString("fa-IR")} ${label}`;
}

function formatNumber(value: number): string {
  return value.toLocaleString("fa-IR");
}

function quantityAfterPreview(preview: VoicePreviewAction): number | null {
  if (preview.action !== "stock_in" && preview.action !== "stock_out") return null;
  if (preview.quantity == null || preview.quantity <= 0) return null;
  return preview.action === "stock_in"
    ? preview.current_quantity + preview.quantity
    : preview.current_quantity - preview.quantity;
}

export function previewValidationError(preview: VoicePreviewAction): string | null {
  if ([preview.sale_price, preview.purchase_price].some(price => price != null && !Number.isSafeInteger(price))) {
    return "قیمت باید معادل یک عدد صحیح به تومان باشد.";
  }
  if (preview.action === "create_product") {
    if (!preview.product_name.trim()) return "نام کالای جدید را وارد کنید.";
    if (preview.quantity != null && preview.quantity < 0) return "موجودی اولیه نمی‌تواند منفی باشد.";
    if (preview.sale_price != null && preview.sale_price < 0) return "قیمت فروش نمی‌تواند منفی باشد.";
    if (preview.purchase_price != null && preview.purchase_price < 0) return "قیمت خرید نمی‌تواند منفی باشد.";
    return null;
  }

  if (preview.action === "stock_in" || preview.action === "stock_out") {
    if (preview.quantity == null || preview.quantity <= 0) return "تعداد باید حداقل ۱ عدد باشد.";
    const after = quantityAfterPreview(preview);
    if (preview.action === "stock_out" && after != null && after < 0) {
      return `موجودی فعلی ${formatNumber(preview.current_quantity)} عدد است؛ تعداد کاهش را کمتر وارد کنید.`;
    }
    return null;
  }

  if (preview.sale_price == null && preview.purchase_price == null) {
    return "حداقل یکی از قیمت‌های فروش یا خرید را وارد کنید.";
  }
  if (preview.sale_price != null && preview.sale_price < 0) return "قیمت فروش نمی‌تواند منفی باشد.";
  if (preview.purchase_price != null && preview.purchase_price < 0) return "قیمت خرید نمی‌تواند منفی باشد.";
  return null;
}

type VoiceResultCardProps = {
  result: VoiceCommandResponse;
  activePreview: VoicePreviewAction | null;
  priceUnit: PriceUnit;
  speaking: boolean;
  confirming: boolean;
  executeError: string | null;
  onSpeak: () => void;
  onSelectAlternative: (product: VoiceMatchedProduct) => void;
  onPreviewChange: (updater: (previous: VoicePreviewAction) => VoicePreviewAction) => void;
  onCancelPreview: () => void;
  onConfirm: () => void;
};

export function VoiceResultCard({
  result,
  activePreview,
  priceUnit,
  speaking,
  confirming,
  executeError,
  onSpeak,
  onSelectAlternative,
  onPreviewChange,
  onCancelPreview,
  onConfirm,
}: VoiceResultCardProps) {
  const intent = INTENT_META[result.intent] ?? { label: "پاسخ دستیار", icon: AudioLines, tone: "violet" as const };
  const IntentIcon = intent.icon;
  const summary = result.data?.summary;
  const sales = result.data?.sales_summary;
  const lowStockItems = result.data?.low_stock_items ?? [];
  const lowStockTotal = result.data?.low_stock_total ?? lowStockItems.length;
  const showMatchedProducts =
    result.matched_products.length > 0 &&
    !activePreview &&
    (result.intent === "check_stock" || result.intent === "search_product");

  return (
    <article className="voice-result" data-intent={result.intent} data-confirmation={Boolean(activePreview)}>
      <header className="voice-result__header">
        <div className="voice-result__author">
          <span className="voice-result__avatar" aria-hidden="true">
            <AudioLines />
          </span>
          <div className="voice-result__author-copy">
            <div className="voice-result__author-line">
              <strong>دستیار تنظیم</strong>
              <span className="voice-source-pill" data-source={result.source}>
                {result.source === "dongigpt" ? <Sparkles aria-hidden="true" /> : <Zap aria-hidden="true" />}
                {result.source === "dongigpt" ? "پاسخ دستیار" : "پردازش سریع"}
              </span>
            </div>
            <span className="voice-result__store">
              <Store aria-hidden="true" />
              <span>{result.store_name}</span>
            </span>
          </div>
        </div>

        <button
          type="button"
          className="voice-speak-button"
          data-speaking={speaking}
          aria-label={speaking ? "توقف پخش پاسخ صوتی" : "پخش پاسخ صوتی"}
          title={speaking ? "توقف پخش پاسخ" : "شنیدن پاسخ"}
          onClick={onSpeak}
        >
          {speaking ? <Square aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
          <span>{speaking ? "توقف پخش" : "شنیدن پاسخ"}</span>
        </button>
      </header>

      <div className="voice-user-message">
        <span className="voice-user-message__label">شما گفتید</span>
        <p>{result.transcript}</p>
      </div>

      <div className="voice-answer" data-tone={intent.tone}>
        <span className="voice-answer__icon" aria-hidden="true">
          <IntentIcon />
        </span>
        <div className="voice-answer__body">
          <span className="voice-answer__intent">{intent.label}</span>
          <p className="voice-answer__text">{result.reply}</p>
        </div>
      </div>

      {summary && (
        <div className="voice-metrics" aria-label="خلاصه گزارش انبار">
          <MetricCard icon={Package} label="تعداد کالاها" value={`${formatNumber(summary.total_items)} قلم`} tone="violet" />
          <MetricCard icon={Boxes} label="مجموع موجودی" value={`${formatNumber(summary.total_units)} عدد`} tone="violet" />
          <MetricCard
            icon={TriangleAlert}
            label="کم‌موجود / ناموجود"
            value={`${formatNumber(summary.low_stock_count)} / ${formatNumber(summary.out_of_stock_count)}`}
            tone={summary.out_of_stock_count > 0 ? "red" : summary.low_stock_count > 0 ? "amber" : "green"}
          />
          <MetricCard
            icon={Wallet}
            label="ارزش فروش کل انبار"
            value={formatVoiceAmount(summary.total_sale_value_toman, priceUnit)}
            tone="green"
          />
        </div>
      )}

      {sales && (
        <div className="voice-metrics" aria-label="خلاصه فروش امروز">
          <MetricCard
            icon={TrendingUp}
            label={`فروش امروز (${formatNumber(sales.sale_count)} فاکتور)`}
            value={formatVoiceAmount(sales.sale_total_toman, priceUnit)}
            tone="green"
          />
          <MetricCard
            icon={ShoppingCart}
            label={`خرید امروز (${formatNumber(sales.purchase_count)} فاکتور)`}
            value={
              sales.purchase_total_toman != null
                ? formatVoiceAmount(sales.purchase_total_toman, priceUnit)
                : "—"
            }
            tone="blue"
          />
        </div>
      )}

      {showMatchedProducts && (
        <section className="voice-list" aria-label="کالاهای پیدا‌شده">
          <div className="voice-list__header">
            <h4>کالاهای پیدا‌شده</h4>
            <span>{formatNumber(result.matched_products.length)} مورد</span>
          </div>
          {result.matched_products.slice(0, 5).map((product) => {
            const isOut = product.quantity === 0;
            const isLow = !isOut && product.low_stock_threshold > 0 && product.quantity <= product.low_stock_threshold;
            return (
              <div className="voice-list__row" key={product.item_id}>
                <span className="voice-list__icon" data-tone={isOut ? "red" : isLow ? "amber" : "violet"} aria-hidden="true">
                  <Package />
                </span>
                <div className="voice-list__copy">
                  <strong>{product.name}</strong>
                  <span>
                    {product.sku ? `کد: ${product.sku}` : "کالای انبار"}
                    {product.sale_price > 0 ? ` • ${formatVoiceAmount(product.sale_price, priceUnit)}` : ""}
                  </span>
                </div>
                <span className="voice-pill" data-tone={isOut ? "red" : isLow ? "amber" : "violet"}>
                  {isOut
                    ? "ناموجود"
                    : isLow
                      ? `کم‌موجود · ${formatNumber(product.quantity)} عدد`
                      : `${formatNumber(product.quantity)} عدد`}
                </span>
              </div>
            );
          })}
        </section>
      )}

      {lowStockItems.length > 0 && (
        <section className="voice-list" aria-label="کالاهای نیازمند تأمین">
          <div className="voice-list__header">
            <h4>کالاهای نیازمند تأمین</h4>
            <span>{formatNumber(lowStockTotal)} مورد</span>
          </div>
          {lowStockItems.slice(0, 8).map((item) => {
            const isOut = item.quantity === 0;
            return (
              <div className="voice-list__row" data-alert="true" key={item.item_id}>
                <span className="voice-list__icon" data-tone={isOut ? "red" : "amber"} aria-hidden="true">
                  <TriangleAlert />
                </span>
                <div className="voice-list__copy">
                  <strong>{item.name}</strong>
                  <span>{isOut ? "موجودی تمام شده است" : "به حد هشدار موجودی رسیده است"}</span>
                </div>
                <span className="voice-pill" data-tone={isOut ? "red" : "amber"}>
                  {isOut ? "ناموجود" : `${formatNumber(item.quantity)} عدد`}
                </span>
              </div>
            );
          })}
          {lowStockTotal > 8 && (
            <p className="voice-list__more">و {formatNumber(lowStockTotal - 8)} کالای دیگر نیازمند تأمین است.</p>
          )}
        </section>
      )}

      {activePreview && (
        <VoicePreviewPanel
          preview={activePreview}
          original={result.preview ?? activePreview}
          alternatives={result.matched_products}
          priceUnit={priceUnit}
          confirming={confirming}
          executeError={executeError}
          onSelectAlternative={onSelectAlternative}
          onPreviewChange={onPreviewChange}
          onCancel={onCancelPreview}
          onConfirm={onConfirm}
        />
      )}
    </article>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  tone: Tone;
}) {
  return (
    <div className="voice-metric" data-tone={tone}>
      <span className="voice-metric__label">
        <Icon aria-hidden="true" />
        {label}
      </span>
      <strong className="voice-metric__value">{value}</strong>
    </div>
  );
}

type VoicePreviewPanelProps = {
  original: VoicePreviewAction;
  preview: VoicePreviewAction;
  alternatives: VoiceMatchedProduct[];
  priceUnit: PriceUnit;
  confirming: boolean;
  executeError: string | null;
  onSelectAlternative: (product: VoiceMatchedProduct) => void;
  onPreviewChange: (updater: (previous: VoicePreviewAction) => VoicePreviewAction) => void;
  onCancel: () => void;
  onConfirm: () => void;
};

function VoicePreviewPanel({
  original,
  preview,
  alternatives,
  priceUnit,
  confirming,
  executeError,
  onSelectAlternative,
  onPreviewChange,
  onCancel,
  onConfirm,
}: VoicePreviewPanelProps) {
  const meta = ACTION_META[preview.action];
  const ActionIcon = meta.icon;
  const validationError = previewValidationError(preview);
  const shownError = validationError ?? executeError;
  const quantityAfter = quantityAfterPreview(preview);
  const priceUnitLabel = priceUnit === "RIAL" ? "ریال" : "تومان";
  const priceScale = priceUnit === "RIAL" ? 10 : 1;
  const editPrices = preview.action === "create_product" || preview.action === "update_price";
  const showQuantityField =
    preview.action === "stock_in" || preview.action === "stock_out" || preview.action === "create_product";
  const showAlternatives = preview.action !== "create_product" && alternatives.length > 1;

  const setNumberField = (field: "quantity" | "sale_price" | "purchase_price", raw: string) => {
    const value = raw.trim() === "" ? null : Number(raw) / (field === "quantity" ? 1 : priceScale);
    onPreviewChange((previous) => ({
      ...previous,
      [field]: value != null && Number.isFinite(value) ? value : null,
    }));
  };

  return (
    <section className="voice-preview" data-action={preview.action} aria-label="پیش‌نمایش تغییر نیازمند تأیید">
      <header className="voice-preview__header">
        <span className="voice-preview__icon" data-tone={meta.tone} aria-hidden="true">
          <ActionIcon />
        </span>
        <div className="voice-preview__heading">
          <span className="voice-preview__eyebrow">
            <ShieldCheck aria-hidden="true" />
            نیازمند تأیید شما
          </span>
          <h3>{meta.title}</h3>
        </div>
      </header>

      {showAlternatives && (
        <div className="voice-preview__block">
          <span className="voice-field__label">کالای دقیق را انتخاب کنید</span>
          <div className="voice-alternatives" role="radiogroup" aria-label="انتخاب کالای دقیق">
            {alternatives.slice(0, 4).map((product) => {
              const selected = preview.item_id === product.item_id;
              return (
                <button
                  key={product.item_id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="voice-alternative"
                  data-selected={selected}
                  onClick={() => onSelectAlternative(product)}
                >
                  <span className="voice-alternative__radio" aria-hidden="true">
                    {selected && <Check />}
                  </span>
                  <span className="voice-alternative__copy">
                    <strong>{product.name}</strong>
                    <small>موجودی فعلی: {formatNumber(product.quantity)} عدد</small>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {preview.action !== "create_product" && (
        <div className="voice-preview__product">
          <span className="voice-preview__product-icon" aria-hidden="true">
            <Package />
          </span>
          <div className="voice-preview__product-copy">
            <strong>{preview.product_name}</strong>
            <span>
              موجودی فعلی: {formatNumber(preview.current_quantity)} عدد
              {preview.current_sale_price > 0 ? ` • قیمت فروش: ${formatVoiceAmount(preview.current_sale_price, priceUnit)}` : ""}
            </span>
          </div>
        </div>
      )}

      {quantityAfter != null && (
        <div className="voice-preview__flow" aria-label="پیش‌نمایش موجودی">
          <div className="voice-flow-card">
            <span>موجودی فعلی</span>
            <strong>
              {formatNumber(preview.current_quantity)} <small>عدد</small>
            </strong>
          </div>
          <ArrowLeft className="voice-flow-arrow" aria-hidden="true" />
          <div className="voice-flow-card" data-tone={quantityAfter < 0 ? "red" : "accent"}>
            <span>موجودی پس از تأیید</span>
            <strong>
              {formatNumber(quantityAfter)} <small>عدد</small>
            </strong>
          </div>
        </div>
      )}

      <div className="voice-preview__fields">
        {preview.action === "create_product" && (
          <label className="voice-field">
            <span className="voice-field__label">نام کالای جدید</span>
            <span className="voice-input">
              <input
                type="text"
                dir="auto"
                value={preview.product_name}
                aria-invalid={!preview.product_name.trim()}
                onChange={(event) =>
                  onPreviewChange((previous) => ({ ...previous, product_name: event.target.value }))
                }
              />
            </span>
          </label>
        )}

        {showQuantityField && (
          <div className="voice-preview__fields-grid">
            <label className="voice-field">
              <span className="voice-field__label">
                {preview.action === "create_product"
                  ? "موجودی اولیه"
                  : preview.action === "stock_in"
                    ? "تعداد افزایش"
                    : "تعداد کاهش"}
              </span>
              <span className="voice-input">
                <input
                  type="number"
                  inputMode="numeric"
                  min={preview.action === "create_product" ? 0 : 1}
                  dir="ltr"
                  value={preview.quantity ?? ""}
                  aria-invalid={preview.quantity == null || preview.quantity < (preview.action === "create_product" ? 0 : 1) || (preview.action === "stock_out" && (quantityAfter ?? 0) < 0)}
                  onChange={(event) => setNumberField("quantity", event.target.value)}
                />
                <span className="voice-input__unit">عدد</span>
              </span>
            </label>
          </div>
        )}

        {editPrices && (
          <div className="voice-preview__fields-grid">
            {(original.action === "create_product" || original.sale_price != null) && (
              <label className="voice-field">
                <span className="voice-field__label">
                  قیمت فروش{preview.action === "create_product" ? " (اختیاری)" : ""}
                </span>
                <span className="voice-input">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    dir="ltr"
                    value={preview.sale_price == null ? "" : preview.sale_price * priceScale}
                    aria-invalid={preview.sale_price != null && preview.sale_price < 0}
                    onChange={(event) => setNumberField("sale_price", event.target.value)}
                  />
                  <span className="voice-input__unit">{priceUnitLabel}</span>
                </span>
              </label>
            )}
            {(original.action === "create_product" || original.purchase_price != null) && (
              <label className="voice-field">
                <span className="voice-field__label">
                  قیمت خرید{preview.action === "create_product" ? " (اختیاری)" : ""}
                </span>
                <span className="voice-input">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    dir="ltr"
                    value={preview.purchase_price == null ? "" : preview.purchase_price * priceScale}
                    aria-invalid={preview.purchase_price != null && preview.purchase_price < 0}
                    onChange={(event) => setNumberField("purchase_price", event.target.value)}
                  />
                  <span className="voice-input__unit">{priceUnitLabel}</span>
                </span>
              </label>
            )}
          </div>
        )}
      </div>

      {shownError && (
        <p className="voice-preview__error" role="alert">
          <TriangleAlert aria-hidden="true" />
          <span>{shownError}</span>
        </p>
      )}

      <footer className="voice-preview__footer">
        <p className="voice-preview__note">
          <ShieldCheck aria-hidden="true" />
          تا زمانی که تأیید نکنید، چیزی ثبت نمی‌شود.
        </p>
        <div className="voice-preview__actions">
          <button type="button" className="voice-btn voice-btn--ghost" disabled={confirming} onClick={onCancel}>
            انصراف
          </button>
          <button
            type="button"
            className="voice-btn voice-btn--confirm"
            disabled={confirming || Boolean(validationError)}
            onClick={onConfirm}
          >
            {confirming ? <LoaderCircle className="voice-spin" aria-hidden="true" /> : <BadgeCheck aria-hidden="true" />}
            {confirming ? "در حال ثبت…" : meta.confirmLabel}
          </button>
        </div>
      </footer>
    </section>
  );
}

export function VoiceThinkingCard({stage="بررسی دستور"}:{stage?:string}) {
  const [elapsed,tick]=useState(0);
  useEffect(()=>{const timer=setInterval(()=>tick(n=>n+1),1000);return ()=>clearInterval(timer)},[]);
  return (
    <article className="voice-result voice-result--thinking" role="status" aria-live="polite">
      <span className="voice-thinking__avatar" aria-hidden="true">
        <AudioLines />
      </span>
      <div className="voice-thinking__copy">
        <strong>{stage}…</strong>
        <span>{elapsed>=12?"این مرحله بیشتر از معمول طول کشیده است. ":""}<bdi aria-hidden="true">{elapsed.toLocaleString("fa-IR")} ثانیه</bdi><progress aria-label={stage}/></span>
      </div>
      <span className="voice-thinking__dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    </article>
  );
}

export function VoiceErrorCard({
  message,
  retryLabel = "تلاش دوباره",
  canRetry,
  onRetry,
}: {
  message: string;
  retryLabel?: string;
  canRetry: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="voice-error-card" role="alert">
      <span className="voice-error-card__icon" aria-hidden="true">
        <TriangleAlert />
      </span>
      <div className="voice-error-card__copy">
        <strong>دستور انجام نشد</strong>
        <span>{message}</span>
      </div>
      {canRetry && (
        <button type="button" className="voice-error-card__retry" onClick={onRetry}>
          <History aria-hidden="true" />
          {retryLabel}
        </button>
      )}
    </div>
  );
}

export function VoiceHistoryList({ items }: { items: VoiceCommandResponse[] }) {
  if (items.length === 0) return null;

  return (
    <section className="voice-history" aria-label="فرمان‌های قبلی این نشست">
      <h3>
        <History aria-hidden="true" />
        گفتگوهای قبلی
      </h3>
      <ol>
        {items.map((item, index) => {
          const meta = INTENT_META[item.intent] ?? { icon: AudioLines, tone: "violet" as const };
          const ItemIcon = meta.icon;
          return (
            <li key={`${item.transcript}-${index}`}>
              <span className="voice-history__icon" data-tone={meta.tone} aria-hidden="true">
                <ItemIcon />
              </span>
              <div className="voice-history__copy">
                <p>«{item.transcript}»</p>
                <span>{item.reply.split("\n")[0]}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
