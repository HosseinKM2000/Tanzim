import { MAX_PRODUCT_QUANTITY } from "@/features/app/inventory/domain/inventory-quantity";
import { packagingOf } from "@/features/app/inventory/domain/packaging";
import { productPriceMarginWarning } from "@/features/app/inventory/domain/product-validation";
import type { Product } from "@/features/app/inventory/types";
import { parseJalaliDate } from "@/shared/lib/date/jalali";
import { displayToCanonical, priceDisplayUnit, type PriceDisplayUnit } from "@/shared/lib/money/money";

export const MAX_INVOICE_TITLE_LENGTH = 200;
export const MAX_INVOICE_LINES = 100;
export const MAX_INVOICE_LINE_DESCRIPTION_LENGTH = 200;

/** Draft/archive documents can be text-only; posting also needs stock-backed rows. */
export type InvoiceValidationMode = "draft" | "archive" | "post";
export type InvoiceLineField = "product" | "quantity" | "unit" | "price" | "description";
export type InvoiceIssueKey =
  | "title"
  | "date"
  | "lines-empty"
  | "lines-limit"
  | `line-${number}-${InvoiceLineField}`;

export type InvoiceLineDraft = {
  productId: string;
  quantity: string;
  price: string;
  unit: "unit" | "pack";
  scannedName?: string;
  priceSuggested?: boolean;
};

export type InvoiceDraft = {
  title: string;
  invoiceDate: string;
  lines: readonly InvoiceLineDraft[];
};

export type InvoiceIssue = { key: InvoiceIssueKey; message: string };
export type InvoiceLineErrors = Partial<Record<InvoiceLineField, string>>;
export type InvoiceLineWarnings = Partial<Record<InvoiceLineField, string>>;

export type InvoiceDraftValidation = {
  errors: {
    title?: string;
    date?: string;
    linesEmpty?: string;
    linesLimit?: string;
    byLine: InvoiceLineErrors[];
  };
  warnings: {
    byLine: InvoiceLineWarnings[];
  };
  issues: InvoiceIssue[];
  valid: boolean;
};

export type InvoiceLineContext = {
  products: readonly Product[];
  type: "sale" | "purchase";
  mode: InvoiceValidationMode;
};

const LINE_FIELD_ORDER: readonly InvoiceLineField[] = ["product", "quantity", "unit", "price", "description"];
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

function latinDigits(value: string) {
  return value
    .replace(/[۰-۹]/g, (digit) => String(PERSIAN_DIGITS.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)));
}

export function invoiceTitleError(title: string): string | null {
  const trimmed = title.trim();
  if (!trimmed) return "عنوان فاکتور را وارد کنید.";
  if (trimmed.length > MAX_INVOICE_TITLE_LENGTH) {
    return `عنوان فاکتور نباید بیشتر از ${MAX_INVOICE_TITLE_LENGTH.toLocaleString("fa-IR")} کاراکتر باشد.`;
  }
  return null;
}

export function invoiceDateError(value: string): string | null {
  if (!value.trim()) return "تاریخ فاکتور را وارد کنید.";
  if (parseJalaliDate(value) == null) return "تاریخ را به شکل ۱۴۰۳/۱۲/۰۱ وارد کنید.";
  return null;
}

/** Returns null for empty input, `NaN` for invalid input, or the canonical price. */
export function parseInvoicePrice(value: string, unit: PriceDisplayUnit = priceDisplayUnit()): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const digits = latinDigits(trimmed).replace(/[,٬\s]/g, "");
  if (!/^\d+$/.test(digits)) return Number.NaN;
  try {
    return displayToCanonical(Number(digits), unit);
  } catch {
    return Number.NaN;
  }
}

/** Returns null for empty input, `NaN` for invalid input, or the parsed quantity. */
export function parseInvoiceQuantity(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const quantity = Number(latinDigits(trimmed));
  return Number.isFinite(quantity) ? quantity : Number.NaN;
}

export function validateInvoiceLine(
  line: InvoiceLineDraft,
  context: InvoiceLineContext,
): { errors: InvoiceLineErrors; warnings: InvoiceLineWarnings } {
  const { products, type, mode } = context;
  const errors: InvoiceLineErrors = {};
  const warnings: InvoiceLineWarnings = {};
  const product = products.find((item) => String(item.id) === line.productId.trim());
  const description = (line.scannedName ?? "").trim();

  if (!product) {
    if (line.productId.trim()) {
      if (mode === "post" || !description) errors.product = "کالای انتخاب‌شده در فهرست کالاها پیدا نشد.";
    } else if (!description) {
      errors.product = "کالا یا شرح کالا را مشخص کنید.";
    } else if (mode === "post") {
      errors.product = "برای اعمال موجودی، کالای انبار را انتخاب کنید.";
    }
  } else if (!description && !product.custom_label?.trim() && !product.catalog_product?.name?.trim()) {
    errors.product = "نام کالا مشخص نیست.";
  }

  if (description.length > MAX_INVOICE_LINE_DESCRIPTION_LENGTH) {
    errors.description = `شرح کالا نباید بیشتر از ${MAX_INVOICE_LINE_DESCRIPTION_LENGTH.toLocaleString("fa-IR")} کاراکتر باشد.`;
  }

  let quantity: number | null = null;
  const rawQuantity = line.quantity.trim();
  if (!rawQuantity) {
    errors.quantity = "تعداد را وارد کنید.";
  } else {
    const parsed = parseInvoiceQuantity(rawQuantity);
    if (parsed == null) errors.quantity = "تعداد را وارد کنید.";
    else if (!Number.isSafeInteger(parsed) || parsed <= 0) errors.quantity = "تعداد باید عدد صحیح مثبت باشد.";
    else if (parsed > MAX_PRODUCT_QUANTITY) {
      errors.quantity = `تعداد ردیف نمی‌تواند بیشتر از ${MAX_PRODUCT_QUANTITY.toLocaleString("fa-IR")} باشد.`;
    } else quantity = parsed;
  }

  const packaging = product ? packagingOf(product.catalog_product) : null;
  if (line.unit === "pack" && mode === "post" && product && !packaging?.isPackaged) {
    errors.unit = "برای این کالا بسته‌بندی معتبر تعریف نشده است.";
  }
  const packSize = line.unit === "pack" ? (packaging?.isPackaged ? packaging.packSize : null) : 1;

  let price: number | null = null;
  const rawPrice = line.price.trim();
  const displayUnit = priceDisplayUnit();
  if (!rawPrice) {
    errors.price = "قیمت هر واحد را وارد کنید.";
  } else {
    const parsed = parseInvoicePrice(rawPrice, displayUnit);
    if (parsed == null) errors.price = "قیمت هر واحد را وارد کنید.";
    else if (Number.isNaN(parsed) || !Number.isSafeInteger(parsed) || parsed < 0) {
      errors.price = displayUnit === "RIAL"
        ? "قیمت به ریال باید عدد صحیح، نامنفی و مضربی از ۱۰ باشد."
        : "قیمت باید عدد صحیح و نامنفی باشد.";
    } else price = parsed;
  }

  if (price != null && quantity != null && !Number.isSafeInteger(quantity * price)) {
    errors.price = "جمع این ردیف خارج از محدودهٔ مجاز است.";
  } else if (price != null && price === 0) {
    warnings.price = "قیمت این ردیف صفر است.";
  } else if (price != null && type === "sale" && product && line.unit === "unit") {
    const marginWarning = productPriceMarginWarning(price, product.purchase_price ?? null);
    if (marginWarning) warnings.price = marginWarning;
  }

  if (type === "sale" && product && quantity != null && packSize != null) {
    const baseQuantity = quantity * packSize;
    if (Number.isSafeInteger(baseQuantity) && baseQuantity > product.quantity) {
      warnings.quantity = `موجودی کالا کافی نیست (موجودی فعلی: ${product.quantity.toLocaleString("fa-IR")} عدد).`;
    }
  }

  return { errors, warnings };
}

export function validateInvoiceDraft(draft: InvoiceDraft, context: InvoiceLineContext): InvoiceDraftValidation {
  const errors: InvoiceDraftValidation["errors"] = { byLine: [] };
  const warnings: InvoiceDraftValidation["warnings"] = { byLine: [] };
  const issues: InvoiceIssue[] = [];

  const titleError = invoiceTitleError(draft.title);
  if (titleError) {
    errors.title = titleError;
    issues.push({ key: "title", message: titleError });
  }

  const dateError = invoiceDateError(draft.invoiceDate);
  if (dateError) {
    errors.date = dateError;
    issues.push({ key: "date", message: dateError });
  }

  if (draft.lines.length === 0) {
    const message = "حداقل یک ردیف کالا به فاکتور اضافه کنید.";
    errors.linesEmpty = message;
    issues.push({ key: "lines-empty", message });
  } else if (draft.lines.length > MAX_INVOICE_LINES) {
    const message = `تعداد ردیف‌های فاکتور نمی‌تواند بیشتر از ${MAX_INVOICE_LINES.toLocaleString("fa-IR")} باشد.`;
    errors.linesLimit = message;
    issues.push({ key: "lines-limit", message });
  }

  draft.lines.forEach((line, index) => {
    const result = validateInvoiceLine(line, context);
    errors.byLine.push(result.errors);
    warnings.byLine.push(result.warnings);
    for (const field of LINE_FIELD_ORDER) {
      const message = result.errors[field];
      if (message) issues.push({ key: `line-${index}-${field}`, message });
    }
  });

  return { errors, warnings, issues, valid: issues.length === 0 };
}
