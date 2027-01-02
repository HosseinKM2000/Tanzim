// Deterministic Persian warehouse normalization, merging & Tanzim Excel validation
// Kept aligned with src/features/app/inventory/services/excel-import.service.ts

export const IMPORT_HEADERS = [
  "نام محصول",
  "SKU",
  "تعداد",
  "قیمت فروش",
  "قیمت خرید",
  "توضیحات",
  "یادداشت",
  "بارکد اصلی",
];

export const MAX_PRODUCT_NAME_LENGTH = 200;
export const MAX_PRODUCT_NOTE_LENGTH = 5000;
export const MAX_PRODUCT_QUANTITY = 999_999_999;
export const MAX_PRODUCT_PRICE = 999_999_999_999;

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function normalizeDigits(value) {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)));
}

export function normalizePersianText(value) {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();
}

export function importNameKey(value) {
  return normalizePersianText(value).toLocaleLowerCase("fa");
}

export function parseNonNegativeInt(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value))) return null;
    return Math.round(value);
  }
  const cleaned = normalizeDigits(String(value)).replace(/[,٬،\s]/g, "");
  if (!cleaned || !/^\d+$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isSafeInteger(num) ? num : null;
}

export function normalizeUnit(rawUnit) {
  const u = normalizePersianText(rawUnit || "");
  if (!u) return "عدد";
  if (/(بسته|پک|پکیج)/i.test(u)) return "بسته";
  if (/کارتن/i.test(u)) return "کارتن";
  if (/جعبه/i.test(u)) return "جعبه";
  if (/دست(?!گاه)/i.test(u)) return "دست";
  if (/جفت/i.test(u)) return "جفت";
  if (/جین/i.test(u)) return "جین";
  if (/متر/i.test(u)) return "متر";
  if (/کیلو/i.test(u)) return "کیلوگرم";
  if (/(عدد|تا|دونه|دانه)/i.test(u)) return "عدد";
  return u;
}

export function validateInventoryRow(row) {
  const errors = [];
  const name = normalizePersianText(row.name);
  if (!name) errors.push("نام محصول الزامی است");
  if (name.length > MAX_PRODUCT_NAME_LENGTH) errors.push("نام محصول بیش از ۲۰۰ کاراکتر است");

  const qty = parseNonNegativeInt(row.quantity);
  if (qty === null) errors.push("تعداد باید عدد صحیح نامنفی باشد");
  else if (qty > MAX_PRODUCT_QUANTITY) errors.push("تعداد از سقف مجاز بیشتر است");

  for (const [field, label] of [
    ["salePrice", "قیمت فروش"],
    ["purchasePrice", "قیمت خرید"],
  ]) {
    if (row[field] !== null && row[field] !== undefined && row[field] !== "") {
      const parsed = parseNonNegativeInt(row[field]);
      if (parsed === null) errors.push(`${label} باید عدد صحیح نامنفی باشد`);
      else if (parsed > MAX_PRODUCT_PRICE) errors.push(`${label} بیش از سقف مجاز است`);
    }
  }

  const desc = normalizePersianText(row.description);
  const note = normalizePersianText(row.note);
  if (desc.length > MAX_PRODUCT_NOTE_LENGTH) errors.push("توضیحات بیش از ۵۰۰۰ کاراکتر است");
  if (note.length > MAX_PRODUCT_NOTE_LENGTH) errors.push("یادداشت بیش از ۵۰۰۰ کاراکتر است");

  return errors;
}

/**
 * Normalizes LLM-extracted rows, merges duplicate normalized product names so Tanzim's
 * Excel importer never silently skips them, and attaches validation + review flags.
 */
export function normalizeAndMergeItems(rawItems, { unitPlacement = "description" } = {}) {
  const byKey = new Map();
  const ordered = [];

  for (const raw of rawItems || []) {
    const baseName = normalizePersianText(raw.name || raw.product_name || "");
    if (!baseName) continue;
    const unit = normalizeUnit(raw.unit || "عدد");
    const finalName =
      unitPlacement === "name_suffix" && !baseName.includes(unit)
        ? `${baseName} (${unit})`
        : baseName;

    const key = importNameKey(finalName);
    const qty = parseNonNegativeInt(raw.quantity) ?? 0;
    const salePrice = parseNonNegativeInt(raw.salePrice ?? raw.sale_price);
    const purchasePrice = parseNonNegativeInt(raw.purchasePrice ?? raw.purchase_price);
    const sources = Array.isArray(raw.sources)
      ? raw.sources.map(String)
      : raw.source
        ? [String(raw.source)]
        : [];
    const transcripts = Array.isArray(raw.transcripts)
      ? raw.transcripts.map(String)
      : raw.transcript
        ? [String(raw.transcript)]
        : [];
    const reviewReasons = Array.isArray(raw.reviewReasons || raw.review_reasons)
      ? (raw.reviewReasons || raw.review_reasons).map((r) => normalizePersianText(r)).filter(Boolean)
      : [];

    const existing = byKey.get(key);
    if (existing) {
      const prevQty = existing.quantity;
      // Avoid double-counting if the LLM already returned the merged total with overlapping sources
      const newSources = sources.filter((s) => !existing.sources.includes(s));
      if (newSources.length > 0 || sources.length === 0) {
        existing.quantity += qty;
        existing.sources.push(...newSources);
        existing.transcripts.push(...transcripts.filter((t) => !existing.transcripts.includes(t)));
        existing.reviewReasons = Array.from(
          new Set([
            ...existing.reviewReasons,
            ...reviewReasons,
            `تجمیع خودکار ردیف هم‌نام (${prevQty} + ${qty} = ${existing.quantity})`,
          ]),
        );
        existing.needsReview = true;
      }
      if (existing.salePrice == null && salePrice != null) existing.salePrice = salePrice;
      if (existing.purchasePrice == null && purchasePrice != null) existing.purchasePrice = purchasePrice;
      continue;
    }

    const description =
      normalizePersianText(raw.description) ||
      (unitPlacement === "description" ? `واحد: ${unit}` : "");

    const entry = {
      id: `row_${ordered.length + 1}_${Math.random().toString(36).slice(2, 7)}`,
      name: finalName,
      sku: normalizePersianText(raw.sku || ""),
      quantity: qty,
      unit,
      salePrice,
      purchasePrice,
      description,
      note: normalizePersianText(raw.note || ""),
      barcode: normalizeDigits(normalizePersianText(raw.barcode || "")),
      sources,
      transcripts,
      needsReview: Boolean(raw.needsReview ?? raw.needs_review ?? reviewReasons.length > 0),
      reviewReasons,
      errors: [],
    };
    entry.errors = validateInventoryRow(entry);
    byKey.set(key, entry);
    ordered.push(entry);
  }

  return ordered;
}

export function buildMarkdownAuditReport(items, voices = []) {
  const lines = [
    "# گزارش آماده‌سازی وویس‌ها برای ورود به انبار تنظیم",
    "",
    `- **تعداد فایل‌های صوتی:** ${voices.length}`,
    `- **تعداد ردیف‌های نهایی کالا:** ${items.length}`,
    `- **تاریخ تولید:** ${new Date().toISOString()}`,
    "",
    "| ردیف | نام محصول | تعداد | واحد | توضیحات | منابع صوتی | نکات بررسی |",
    "|---:|---|---:|---|---|---|---|",
  ];
  items.forEach((item, idx) => {
    const srcs = (item.sources || []).join(" + ") || "—";
    const notes = (item.reviewReasons || []).join("؛ ") || "—";
    const esc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    lines.push(
      `| ${idx + 1} | ${esc(item.name)} | ${item.quantity} | ${esc(item.unit || "")} | ${esc(item.description)} | ${esc(srcs)} | ${esc(notes)} |`,
    );
  });
  const failedVoices = (voices || []).filter((v) => v && v.error);
  if (failedVoices.length) {
    lines.push("", "## وویس‌های ناموفق (نیازمند بررسی دستی)", "");
    for (const fv of failedVoices) {
      lines.push(`- \`${fv.name}\`: ${fv.error}`);
    }
  }
  return lines.join("\n") + "\n";
}
