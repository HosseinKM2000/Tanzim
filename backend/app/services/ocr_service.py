"""
Tanzim Smart Invoice OCR Service
Extracts structured Persian invoice line items, supplier/buyer details, totals, and
automatically maps items to the store's product inventory.
"""
from __future__ import annotations

import base64
import io
import json
import logging
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

from PIL import Image, ImageEnhance, ImageOps

from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from ..config import settings
from ..models import Category, Industry, InventoryItem, Store

logger = logging.getLogger(__name__)

FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹"
AR_DIGITS = "٠١٢٣٤٥٦٧٨٩"
PERSIAN_TO_LATIN = str.maketrans(
    "۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩",
    "01234567890123456789"
)

PERSIAN_CHARS_MAP = str.maketrans({
    "ي": "ی",
    "ك": "ک",
    "ة": "ه",
    "ؤ": "و",
    "إ": "ا",
    "أ": "ا",
    "ء": "",
    "‌": " ",  # zero-width non-joiner to space
})

STOP_WORDS = {
    "تا", "عدد", "دانه", "دونه", "بسته", "کارتن", "جعبه", "دست", "دستگاه",
    "از", "با", "برای", "در", "به", "و", "یک", "دو", "سه", "چهار", "پنج",
    "اصلی", "اورجینال", "شرکتی", "طرح", "مدل", "سایز", "شماره"
}

COLUMN_PATTERNS = {
    "name": re.compile(r"^(?!.*(کد|ردیف|شماره|\bcode\b|\brow\b|\bno\.?\b))(?=.*(شرح|نام|کالا|محصول|جنس|قطعه|اقلام|خدمات|نوع|مدل|عنوان|توضیح|description|item|product))", re.IGNORECASE),
    "qty": re.compile(r"(تعداد|مقدار|وزن|متراژ|تعداد\s*کارتن|تعداد\s*جزء|تعداد\s*کل|مجموع\s*تعداد|\bqty\b|\bquantity\b)", re.IGNORECASE),
    "unit": re.compile(r"^\s*(واحد(\s*(اندازه|سنجش)\S*)?|unit)\s*$", re.IGNORECASE),
    "price": re.compile(r"^(?!.*تخفیف)(?!.*مالیات)(?!.*discount)(?!.*tax).*((^|[\s(/])فی($|[\s()/])|قیمت\s*واحد|بهای\s*واحد|مبلغ\s*واحد|نرخ|فی\s*واحد|unit\s*price)", re.IGNORECASE),
    "total": re.compile(
        r"^(?!.*تخفیف)(?!.*مالیات)(?!.*ناخالص)(?!.*discount)(?!.*tax)(?!.*gross).*(مبلغ\s*خالص|مبلغ(?!\s*واحد)|جمع(?!\s*کل)|قیمت\s*(کل|کالا|نهایی)|بهای\s*(کل|کالا)|"
        r"ارزش(?:\s*(کل|کالا))?|مبلغ\s*(کل|کالا|نهایی)|بهای\s*خالص|net\s*total|line\s*total|\bamount\b|^کل(?:\s|$|\()|^مبلغ(?:\s|$|\()|^قیمت(?:\s|$|\())",
        re.IGNORECASE,
    ),
    "barcode": re.compile(r"(بارکد|باركد|کد\s*کالا|کدکالا|شناسه\s*کالا|کد\s*محصول|\bbarcode\b|\bcode\b)", re.IGNORECASE),
}

OCR_MAX_IMAGE_BYTES = 12 * 1024 * 1024
OCR_MAX_PAGES = 5
OCR_SERVER_MAX_EDGE = 2048
OCR_DEADLINE_SECONDS = 80
OCR_CHUNK_CHARS = 6000

UNIT_LABELS = {
    "unit": "عدد",
    "pack": "بسته",
    "box": "جعبه",
    "carton": "کارتن",
    "set": "دست",
    "device": "دستگاه",
    "meter": "متر",
    "kg": "کیلوگرم",
}

SUPPLIER_PATTERNS = [
    re.compile(r"(?:فروشنده|پخش|شرکت|فروشگاه|تأمین‌کننده|تهیه‌کننده|بازرگانی)\s*[:؛-]?\s*([^\n\r|،,]{3,40})"),
    re.compile(r"(?:توسط|فروشگاه)\s*[:؛-]?\s*([^\n\r|،,]{3,40})"),
]

BUYER_PATTERNS = [
    re.compile(r"(?:خریدار|مشتری|به\s*نام|نام\s*خریدار|صورتحساب\s*آقای|صورتحساب\s*خانم|آقای|خانم)\s*[:؛-]?\s*([^\n\r|،,]{2,40})"),
]

PERSIAN_INVOICE_FEW_SHOT_PROMPT = (
    "You are an expert Iranian (Persian) accounting and store invoice OCR specialist trained on "
    "real Iranian printed, thermal, wholesale distribution, and handwritten purchase & sale invoices "
    "(spare parts, hardware, electrical, apparel/boutique/mezon/shoes, home/kitchenware, cosmetics, jewelry/accessories, grocery/FMCG, wholesale, retail).\n"
    "First check if the image is actually an invoice, receipt, proforma, or itemized product/price list. "
    "If the image is NOT an invoice or itemized list (for example: a selfie, clothing/product photo, person, or scenery), "
    "output ONLY one line: NOT_AN_INVOICE: <brief Persian reason> and nothing else.\n"
    "Otherwise, extract EVERY item row accurately into a strict Markdown table:\n"
    "| ردیف | شرح کالا | تعداد | واحد | فی | مبلغ کل |\n"
    "| --- | --- | --- | --- | --- | --- |\n"
    "Strict Rules:\n"
    "1. Preserve exact Persian product names, brands, part numbers, sizes (S/M/L/XL/36-46/فری سایز), colors, and pack counts (e.g. 'مانتو کتان کرم سایز ۳۸' or 'لنت جلو پراید گلد').\n"
    "2. Convert shorthand Iranian prices accurately: '-/85' or '85/-' -> 85000; '40/000' -> 40000; '۱٬۲۵۰٬۰۰۰' -> 1250000.\n"
    "3. Keep digits clean (never drop trailing zeros). Always cross-check arithmetic: تعداد × فی ≈ مبلغ کل.\n"
    "4. If the invoice has both 'تعداد کارتن' and 'تعداد کل / تعداد جزء', use the billable quantity that satisfies تعداد × فی = مبلغ کل.\n"
    "5. If there are discount (تخفیف) or VAT (ارزش افزوده / مالیات) columns, put the net unit price in فی and net line total in مبلغ کل — NEVER put the discount or tax amount as فی.\n"
    "6. Detect unit accurately (عدد، بسته، کارتن، جعبه، دست، جین، سری، جفت، قواره، متر، کیلوگرم). Default to عدد if unspecified.\n"
    "7. Detect currency carefully: look for 'ریال' or 'تومان' in header, column titles, or near 'جمع کل / قابل پرداخت'.\n"
    "8. Include header lines above the table whenever visible:\n"
    "   فروشنده: ...\n"
    "   خریدار: ...\n"
    "   شماره فاکتور: ...\n"
    "   تاریخ: ...\n"
    "   واحد پول: ریال یا تومان\n"
    "   جمع کل: ...\n"
    "9. Never invent items. Skip empty rows, stamps, signatures, bank card numbers, and phone numbers (09..., 021-...) from the table.\n"
    "10. If a barcode or product code is visible, put the digits in a بارکد column or at the start of the product name as [6260000000000].\n\n"
    "Example 1 (Printed Spare Parts / Hardware Invoice in Toman):\n"
    "فروشنده: پخش قطعات یدکی پیشرو\n"
    "خریدار: فروشگاه کمری\n"
    "شماره فاکتور: 1405-882\n"
    "تاریخ: 1405/09/16\n"
    "واحد پول: تومان\n"
    "| ردیف | شرح کالا | تعداد | واحد | فی | مبلغ کل |\n"
    "| --- | --- | --- | --- | --- | --- |\n"
    "| 1 | لنت ترمز جلو پراید گلد | 4 | دست | 420000 | 1680000 |\n"
    "| 2 | شمع موتور بوش پایه کوتاه | 8 | عدد | 95000 | 760000 |\n"
    "جمع کل: 2440000\n\n"
    "Example 2 (Wholesale Distribution Invoice in Rial with VAT/Discount):\n"
    "فروشنده: شرکت پخش سراسری بهار\n"
    "خریدار: سوپرمارکت پرویزی\n"
    "شماره فاکتور: 22114\n"
    "تاریخ: 1405/09/18\n"
    "واحد پول: ریال\n"
    "| ردیف | شرح کالا | تعداد | واحد | فی | مبلغ کل |\n"
    "| --- | --- | --- | --- | --- | --- |\n"
    "| 1 | قوری پیرکس ایواکی سایز متوسط | 6 | عدد | 2850000 | 17100000 |\n"
    "| 2 | فلاسک گلتیسا یک لیتری | 4 | عدد | 4200000 | 16800000 |\n"
    "جمع کل: 33900000\n\n"
    "Example 3 (Handwritten Market Invoice with Shorthand Prices):\n"
    "فروشنده: پخش ابزار بازار\n"
    "شماره فاکتور: 412\n"
    "واحد پول: تومان\n"
    "| ردیف | شرح کالا | تعداد | واحد | فی | مبلغ کل |\n"
    "| --- | --- | --- | --- | --- | --- |\n"
    "| 1 | چسب برق واندر مشکی | 10 | عدد | 45000 | 450000 |\n"
    "| 2 | کلید مینیاتوری ۱۶ آمپر پارس | 5 | عدد | 185000 | 925000 |\n"
    "جمع کل: 1375000"
)

INVOICE_NO_PATTERNS = [
    re.compile(r"(?:شماره\s*فاکتور|شماره\s*صورتحساب|شماره\s*سفارش|فاکتور\s*شماره|ش\s*فاکتور)\s*[:؛-]?\s*([A-Za-z0-9۰-۹٠-٩_-]+)"),
    re.compile(r"(?:شماره|شماره‌)\s*[:؛-]?\s*([0-9۰-۹٠-٩]{3,15})"),
]

DATE_PATTERNS = [
    re.compile(r"(?:تاریخ|مورخ)\s*[:؛-]?\s*([1-9][0-9۰-۹٠-٩]{3}[/-][0-9۰-۹٠-٩]{1,2}[/-][0-9۰-۹٠-٩]{1,2})"),
    re.compile(r"([1-9][0-9۰-۹٠-٩]{3}[/-][0-9۰-۹٠-٩]{1,2}[/-][0-9۰-۹٠-٩]{1,2})"),
]

TOTAL_PATTERNS = [
    re.compile(r"(?:جمع\s*کل\s*فاکتور|مبلغ\s*نهایی\s*فاکتور|جمع\s*کل(?!\s*تعداد)|مبلغ\s*قابل\s*پرداخت|مبلغ\s*کل(?!\s*به\s*(?:ریال|تومان))|مجموع\s*کل|قابل\s*پرداخت|جمع\s*فاکتور)\s*[:؛-]?\s*([0-9۰-۹٠-٩,،/.-]+)"),
]

PREPAYMENT_PATTERN = re.compile(r"(?:پیش\s*پرداخت|بیعانه|واریز\s*اولیه)\s*[:؛-]?\s*([0-9۰-۹٠-٩,،/.-]+)")
BALANCE_PATTERN = re.compile(r"(?:مانده\s*فاکتور|مانده\s*حساب|باقیمانده|مبلغ\s*مانده)\s*[:؛-]?\s*([0-9۰-۹٠-٩,،/.-]+)")

# Non-item descriptive/note rows commonly written inside handwritten Persian invoice tables
# (e.g. wood/fabric color specs, warranty notes, payment terms). Skipped ONLY when price is empty.
NON_ITEM_NOTE_PATTERN = re.compile(
    r"^(?:رنگ\s*(?:چوب|پارچه|بدنه|کوسن|روکش)|کد\s*(?:پارچه|رنگ|چوب)|"
    r".{0,18}سال\s*گارانتی|گارانتی\b|ضمانت\b|توضیح(?:ات)?\b|شرایط\s*فروش|"
    r"پیش\s*پرداخت|بیعانه|تسویه|امضا|مهر\s*و\s*امضا|تاریخ\s*تحویل)",
    re.IGNORECASE,
)


def latin_digits(text: str) -> str:
    """Converts Persian and Arabic digits to Latin digits."""
    return text.translate(PERSIAN_TO_LATIN)


def normalize_persian_text(text: str) -> str:
    """Standardizes Persian typography, removing Arabic glyph variants and noisy symbols."""
    text = text.translate(PERSIAN_CHARS_MAP)
    text = re.sub(r"[\u200c\u200b\u00a0]+", " ", text)
    # Only normalize horizontal whitespace, preserving newlines
    text = re.sub(r"[^\S\r\n]+", " ", text)
    return text.strip()


def parse_persian_number(token: str) -> float | None:
    """
    Parses accounting numbers in Persian documents:
    - Shorthand thousands notation: '-/85' or '85/-' -> 85000 (three zeroes shorthand)
    - Slash thousand separators: '40/000' -> 40000, '230/000' -> 230000
    - Persian commas/separators: '۱,۵۰۰,۰۰۰' -> 1500000
    """
    if not token or not isinstance(token, str):
        return None
    token = token.strip()
    if not token:
        return None

    # Expand shorthand notation (-/85 -> 85000 or 85/- -> 85000)
    token = re.sub(r"(^|[^\d٠-٩۰-۹])[-—_]\s*[/٫/]\s*([\d٠-٩۰-۹]+)(?=$|[^\d٠-٩۰-۹])", r"\g<1>\g<2>000", token)
    token = re.sub(r"([\d٠-٩۰-۹]+)\s*[/٫/]\s*[-—_](?=$|[^\d٠-٩۰-۹])", r"\g<1>000", token)
    # Slash as thousand separator e.g. 40/000
    token = re.sub(r"([\d٠-٩۰-۹]+)\s*[/⁄]\s*([\d٠-٩۰-۹]{3})(?=$|[\s|])", r"\g<1>\g<2>", token)

    latin = latin_digits(token)
    # Strip non-numeric edges
    latin = re.sub(r"^[^\d.]+|[^\d.]+$", "", latin)
    # Clean commas, slashes, spaces
    clean = re.sub(r"[,٬،'’`\s/]", "", latin).replace("٫", ".")
    # Dots as thousands separators
    if re.match(r"^\d{1,3}(\.\d{3})+$", clean):
        clean = clean.replace(".", "")

    try:
        val = float(clean)
        return val
    except ValueError:
        return None


def _token_similarity(q_tokens: list[str], target_tokens: list[str]) -> float:
    """Computes symmetric token-based similarity between an OCR phrase and catalog title."""
    if not q_tokens or not target_tokens:
        return 0.0
    matches = 0
    for q in q_tokens:
        best = 0.0
        for t in target_tokens:
            if q == t:
                best = 1.0
                break
            if len(q) >= 3 and len(t) >= 3:
                if q in t or t in q:
                    best = max(best, 0.8)
                elif q.startswith(t[:3]) or t.startswith(q[:3]):
                    best = max(best, 0.6)
        matches += best
    return matches / max(len(q_tokens), 1)


def _preprocess_invoice_image(image_bytes: bytes) -> bytes:
    """Orient, enhance once, and shrink only when the longest edge exceeds the server ceiling."""
    if not image_bytes:
        return image_bytes
    try:
        with Image.open(io.BytesIO(image_bytes)) as raw:
            img = ImageOps.exif_transpose(raw).convert("RGB")
            img = ImageOps.autocontrast(img, cutoff=0.5)
            img = ImageEnhance.Contrast(img).enhance(1.12)
            img = ImageEnhance.Sharpness(img).enhance(1.6)
            if max(img.width, img.height) > OCR_SERVER_MAX_EDGE:
                img.thumbnail((OCR_SERVER_MAX_EDGE, OCR_SERVER_MAX_EDGE), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            img.save(out, format="JPEG", quality=90, optimize=True)
            return out.getvalue()
    except Exception:
        return image_bytes


def _ratios_close(left: float, right: float, tolerance: float = 0.04) -> bool:
    if left <= 0 or right <= 0:
        return False
    return abs((left / right) - 1) <= tolerance


def _line_barcode(cells: list[str], col_map: dict[str, int], name_raw: str) -> str | None:
    if "barcode" in col_map and col_map["barcode"] < len(cells):
        digits = re.sub(r"\D", "", latin_digits(cells[col_map["barcode"]]))
        if len(digits) >= 4:
            return digits
    bracket = re.search(r"\[(\d{4,})\]", name_raw)
    if bracket:
        return bracket.group(1)
    inline = re.search(r"\b(\d{8,14})\b", name_raw)
    return inline.group(1) if inline else None


def arithmetic_score(parsed: dict[str, Any]) -> float:
    lines = parsed.get("lines") or []
    if not lines:
        return 0.0
    verified = sum(1 for line in lines if line.get("verified") and (line.get("unit_price") or 0) > 0)
    score = verified / len(lines)
    printed = parsed.get("printed_total") or 0
    calculated = parsed.get("calculated_total") or 0
    if printed and calculated and _ratios_close(float(printed), float(calculated), 0.02):
        score += 1
    elif printed and calculated:
        score -= 0.5
    return score


NOT_INVOICE_RE = re.compile(r"^\s*NOT_AN_INVOICE\s*[:؛-]?\s*(.*)$", re.IGNORECASE | re.MULTILINE)


def _extract_not_invoice_reason(raw_text: str | None) -> str | None:
    if not raw_text:
        return None
    m = NOT_INVOICE_RE.search(raw_text.strip())
    if not m:
        return None
    reason = normalize_persian_text(m.group(1) or "")
    return reason or "تصویر ارسالی فاکتور یا لیست کالا نیست"


def _refresh_quality(parsed: dict[str, Any]) -> dict[str, Any]:
    lines = parsed.get("lines") or []
    valid = [line for line in lines if line.get("name_raw") and (line.get("unit_price") or 0) > 0]
    existing_quality = parsed.get("quality") or {}
    warnings = list(existing_quality.get("warnings") or [])
    if not lines and "not_an_invoice" in warnings:
        parsed["quality"] = {
            "ok": False,
            "warnings": list(dict.fromkeys(warnings)),
            "message": existing_quality.get("message")
            or "این تصویر فاکتور یا لیست کالا نیست. برای ثبت عکس کالا از بخش «افزودن محصول» استفاده کنید و برای اسکن فاکتور، عکس واضح از برگه فاکتور ارسال کنید.",
        }
        return parsed
    printed = parsed.get("printed_total") or 0
    calculated = parsed.get("calculated_total") or 0
    if printed and calculated and not _ratios_close(float(printed), float(calculated), 0.02):
        warnings.append("جمع ردیف‌ها با جمع کل فاکتور هم‌خوان نیست")
    if any(line.get("needs_review") for line in lines):
        warnings.append("برخی ردیف‌ها نیاز به بررسی دارند")
    parsed["quality"] = {
        "ok": len(valid) >= 1,
        "warnings": list(dict.fromkeys(warnings)),
        "message": "فاکتور با موفقیت خوانده شد" if valid else "جدول اقلام فاکتور یافت نشد. لطفاً عکس واضح‌تری از برگه فاکتور ارسال کنید.",
    }
    return parsed


def fix_price_scale(parsed: dict[str, Any]) -> dict[str, Any]:
    """Align line prices with the printed invoice total when the scale is off by 10 or 1000."""
    lines = [line for line in (parsed.get("lines") or []) if (line.get("line_total") or 0) > 0]
    calculated = sum(line.get("line_total") or 0 for line in lines)
    printed = parsed.get("printed_total")
    reasons = list(parsed.get("review_reasons") or [])
    if printed and calculated:
        factor = None
        direction = None
        for candidate in (10, 1000):
            if _ratios_close(float(calculated), float(printed) * candidate):
                factor, direction = candidate, "divide"
                break
            if _ratios_close(float(calculated) * candidate, float(printed)):
                factor, direction = candidate, "multiply"
                break
        if factor and direction:
            for line in lines:
                if direction == "divide":
                    if line.get("unit_price"):
                        line["unit_price"] = int(round(line["unit_price"] / factor))
                    line["line_total"] = int(round((line.get("line_total") or 0) / factor))
                else:
                    if line.get("unit_price"):
                        line["unit_price"] = int(round(line["unit_price"] * factor))
                    line["line_total"] = int(round((line.get("line_total") or 0) * factor))
                line_reasons = list(line.get("review_reasons") or [])
                line_reasons.append("مقیاس قیمت با جمع فاکتور اصلاح شد")
                line["review_reasons"] = line_reasons
                line["needs_review"] = True
            reasons.append("اختلاف ۱۰ برابری ریال و تومان اصلاح شد" if factor == 10 else "قیمت‌های کوتاه‌نویسی‌شده (هزارگان) اصلاح شد")
            parsed["calculated_total"] = sum((line.get("line_total") or 0) for line in (parsed.get("lines") or []))
            parsed["price_scale_factor"] = factor if direction == "multiply" else round(1 / factor, 4)
    parsed["review_reasons"] = reasons
    for line in parsed.get("lines") or []:
        uncertain = not line.get("verified") or (line.get("confidence") or 0) < 0.85 or bool(line.get("review_reasons"))
        line["needs_review"] = bool(line.get("needs_review") or uncertain)
        line.setdefault("review_reasons", [])
        line.setdefault("barcode", line.get("barcode"))
    return _refresh_quality(parsed)


def _text_chunks(text: str, size: int = OCR_CHUNK_CHARS) -> list[str]:
    if len(text) <= size:
        return [text]
    chunks: list[str] = []
    start = 0
    while start < len(text):
        end = min(len(text), start + size)
        if end < len(text):
            break_at = text.rfind("\n", start, end)
            if break_at > start + size // 2:
                end = break_at
        chunks.append(text[start:end])
        start = max(end, start + 1)
    return chunks


def _past_deadline(started: float | None) -> bool:
    return started is not None and time.perf_counter() - started > OCR_DEADLINE_SECONDS


def decode_invoice_image(payload: str) -> bytes:
    encoded = payload.split(",", 1)[-1].strip()
    try:
        image_bytes = base64.b64decode(encoded, validate=True)
    except Exception as exc:
        raise ValueError("INVALID_BASE64_IMAGE") from exc
    if len(image_bytes) > OCR_MAX_IMAGE_BYTES:
        raise ValueError("OCR_IMAGE_TOO_LARGE")
    if not (
        image_bytes.startswith(b"\xff\xd8\xff")
        or image_bytes.startswith(b"\x89PNG\r\n\x1a\n")
        or (image_bytes.startswith(b"RIFF") and image_bytes[8:12] == b"WEBP")
    ):
        raise ValueError("OCR_IMAGE_FORMAT_UNSUPPORTED")
    return image_bytes


def _html_tables_to_markdown(text: str) -> str:
    """Converts simple HTML <table> blocks returned by OCR engines into Markdown pipe tables."""
    if "<table" not in text.lower() or "<tr" not in text.lower():
        return text

    def _convert_table(match: re.Match[str]) -> str:
        table_html = match.group(0)
        rows = re.findall(r"<tr[^>]*>(.*?)</tr>", table_html, flags=re.IGNORECASE | re.DOTALL)
        md_rows: list[str] = []
        for idx, row in enumerate(rows):
            cells = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row, flags=re.IGNORECASE | re.DOTALL)
            cleaned = [re.sub(r"<[^>]+>", " ", c).replace("|", " ").strip() for c in cells]
            if not any(cleaned):
                continue
            md_rows.append("| " + " | ".join(cleaned) + " |")
            if idx == 0:
                md_rows.append("| " + " | ".join(["---"] * len(cleaned)) + " |")
        return "\n" + "\n".join(md_rows) + "\n"

    return re.sub(r"<table[^>]*>.*?</table>", _convert_table, text, flags=re.IGNORECASE | re.DOTALL)


def parse_ocr_text(raw_text: str, currency_preference: str = "auto", invoice_type: str = "purchase") -> dict[str, Any]:
    """
    Parses OCR raw text / markdown into structured invoice lines and metadata.
    Handles markdown tables, HTML tables, tab-delimited text, or free-form invoice rows.
    """
    not_invoice_reason = _extract_not_invoice_reason(raw_text)
    if not_invoice_reason is not None:
        return {
            "supplier_name": None,
            "buyer_name": None,
            "invoice_no": None,
            "invoice_date": None,
            "currency": "toman",
            "printed_total": None,
            "calculated_total": 0,
            "lines": [],
            "review_reasons": [],
            "quality": {
                "ok": False,
                "warnings": ["not_an_invoice"],
                "message": (
                    f"این تصویر فاکتور یا لیست کالا نیست ({not_invoice_reason}). "
                    "اگر قصد ثبت عکس کالا را دارید از بخش «افزودن محصول» استفاده کنید؛ "
                    "برای اسکن فاکتور، عکس واضح از برگه فاکتور ارسال کنید."
                ),
            },
        }

    raw_text = _html_tables_to_markdown(raw_text)
    cleaned_text = normalize_persian_text(raw_text)
    plain_text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", cleaned_text)
    plain_text = re.sub(r"[*_~`]", "", plain_text)

    # 1. Detect Metadata: Supplier, Invoice No, Date, Currency
    supplier_name: str | None = None
    for pattern in SUPPLIER_PATTERNS:
        match = pattern.search(plain_text)
        if match:
            candidate = match.group(1).strip()
            if candidate and not re.match(r"^(کالا|فاکتور|ردیف|شماره)", candidate):
                supplier_name = candidate
                break

    invoice_no: str | None = None
    for pattern in INVOICE_NO_PATTERNS:
        match = pattern.search(plain_text)
        if match:
            invoice_no = latin_digits(match.group(1).strip())
            break

    invoice_date: str | None = None
    for pattern in DATE_PATTERNS:
        match = pattern.search(plain_text)
        if match:
            invoice_date = latin_digits(match.group(1).strip())
            break

    buyer_name: str | None = None
    if invoice_type == "sale":
        for pattern in BUYER_PATTERNS:
            match = pattern.search(plain_text)
            if match:
                candidate = match.group(1).strip()
                if candidate:
                    buyer_name = candidate
                    break

    # Determine currency
    has_rial = "ریال" in plain_text or "ريال" in plain_text
    has_toman = "تومان" in plain_text or "تومن" in plain_text
    currency = "toman"
    currency_warnings: list[str] = []
    if currency_preference in ("rial", "toman"):
        currency = currency_preference
    elif has_rial:
        currency = "rial"
        if has_toman:
            currency_warnings.append(
                "در برگه فاکتور هم «ریال» و هم «تومان» دیده شده است؛ واحد مبالغ را قبل از ثبت تأیید کنید."
            )

    # 2. Extract printed total (+ prepayment/balance sanity check for handwritten order forms)
    printed_total: int | None = None
    for pattern in TOTAL_PATTERNS:
        match = pattern.search(plain_text)
        if match:
            val = parse_persian_number(match.group(1))
            if val is not None and val > 0:
                printed_total = int(round(val))
                break

    prepayment_raw = PREPAYMENT_PATTERN.search(plain_text)
    balance_raw = BALANCE_PATTERN.search(plain_text)
    prepayment_val = parse_persian_number(prepayment_raw.group(1)) if prepayment_raw else None
    balance_val = parse_persian_number(balance_raw.group(1)) if balance_raw else None
    if printed_total and prepayment_val and balance_val:
        expected_from_payment = int(round(prepayment_val + balance_val))
        if expected_from_payment > 0 and not _ratios_close(float(printed_total), float(expected_from_payment), 0.03):
            currency_warnings.append(
                "جمع کل خوانده‌شده با مجموع پیش‌پرداخت و مانده فاکتور هم‌خوان نیست؛ احتمال اشتباه در خوانش جمع کل یا مانده وجود دارد."
            )

    # 3. Parse Table Rows
    lines: list[dict[str, Any]] = []
    raw_lines = [line.strip() for line in plain_text.splitlines() if line.strip()]

    # Filter table lines (markdown pipe separated)
    table_lines = [l for l in raw_lines if l.count("|") >= 3 and not re.match(r"^[\s|:-]+$", l)]

    col_map: dict[str, int] = {}
    is_table_mode = False

    for line in table_lines:
        cells = [c.strip() for c in line.strip("|").split("|")]
        if not cells:
            continue

        # Check if header line
        is_header = any(COLUMN_PATTERNS["name"].search(c) for c in cells) and (
            any(COLUMN_PATTERNS["qty"].search(c) for c in cells)
            or any(COLUMN_PATTERNS["price"].search(c) for c in cells)
            or any(COLUMN_PATTERNS["total"].search(c) for c in cells)
        )

        if is_header:
            is_table_mode = True
            col_map = {}
            for idx, c in enumerate(cells):
                is_persian = bool(re.search(r"[\u0600-\u06FF]", c))
                for col_name, pattern in COLUMN_PATTERNS.items():
                    if pattern.search(c):
                        # Prefer Persian canonical column headers over duplicate English aliases
                        if col_name not in col_map or (is_persian and not re.search(r"[\u0600-\u06FF]", cells[col_map[col_name]])):
                            col_map[col_name] = idx
            continue

        if is_table_mode and "name" in col_map:
            name_idx = col_map["name"]
            # Skip 2-column summary blocks inside pipe tables (e.g. | جمع کل | 245,000,000 |)
            if name_idx >= len(cells):
                continue
            name_raw = cells[name_idx].strip()
            # Drop line numbers or summary lines
            name_raw = re.sub(r"^[\d۰-۹٠-٩]{1,4}[-.)]\s*", "", name_raw).strip()
            if is_table_mode and len(cells) < 3:
                continue
            if not name_raw or len(name_raw) < 2:
                continue
            if not re.search(r"[A-Za-z\u0600-\u06FF]", name_raw):
                continue
            if re.search(r"^(جمع|مجموع|تخفیف|قابل\s*پرداخت|مالیات|مانده|پیش\s*پرداخت)", name_raw):
                continue
            barcode = _line_barcode(cells, col_map, name_raw)

            # Quantity
            qty = 1.0
            if "qty" in col_map and col_map["qty"] < len(cells):
                parsed_qty = parse_persian_number(cells[col_map["qty"]])
                if parsed_qty is not None and parsed_qty > 0:
                    qty = parsed_qty

            # Unit
            unit_str = "عدد"
            if "unit" in col_map and col_map["unit"] < len(cells):
                u_cand = cells[col_map["unit"]].strip()
                if u_cand:
                    unit_str = u_cand

            # Price
            unit_price: float | None = None
            if "price" in col_map and col_map["price"] < len(cells):
                unit_price = parse_persian_number(cells[col_map["price"]])

            # Total
            line_total: float | None = None
            if "total" in col_map and col_map["total"] < len(cells):
                line_total = parse_persian_number(cells[col_map["total"]])

            # Reconcile price and total (treat zero unit_price as missing when line_total > 0)
            if (unit_price is None or unit_price <= 0) and line_total is not None and line_total > 0 and qty > 0:
                unit_price = line_total / qty
            elif (line_total is None or line_total <= 0) and unit_price is not None and unit_price > 0 and qty > 0:
                line_total = unit_price * qty

            if unit_price is None:
                # Skip descriptive specification / warranty / payment-note rows with no price
                # (common in handwritten furniture/custom-order invoices), while keeping real
                # priced items like "رنگ اکریلیک" untouched.
                if (line_total is None or line_total <= 0) and NON_ITEM_NOTE_PATTERN.search(name_raw):
                    continue
                lines.append({"name_raw": name_raw, "quantity": qty, "unit": "pack" if "بسته" in unit_str else "unit",
                              "unit_label": unit_str, "unit_price": None, "line_total": None, "verified": False,
                              "confidence": 0.5, "barcode": barcode, "review_reasons": ["قیمت ردیف خوانده نشد"], "needs_review": True})
                continue

            # Currency conversion: if rial, convert to toman (divide by 10)
            if currency == "rial":
                unit_price = unit_price / 10.0
                if line_total is not None:
                    line_total = line_total / 10.0

            u_price_int = int(round(unit_price))
            l_total_int = int(round(line_total)) if line_total is not None else int(round(qty * u_price_int))

            # Arithmetic verification
            verified = abs(qty * u_price_int - l_total_int) <= max(5.0, l_total_int * 0.02)
            confidence = 0.96 if verified else 0.75

            # Unit classification
            is_pack = any(k in unit_str for k in ("بسته", "کارتن", "جعبه", "شل", "پک"))
            unit_key = "pack" if is_pack else "unit"

            lines.append({
                "name_raw": name_raw,
                "quantity": int(qty) if qty.is_integer() else round(qty, 2),
                "unit": unit_key,
                "unit_label": unit_str,
                "pack_size": 1,
                "unit_price": u_price_int,
                "line_total": l_total_int,
                "verified": verified,
                "confidence": confidence,
                "barcode": barcode,
                "review_reasons": [] if verified else ["جمع ردیف با تعداد ضربدر فی هم‌خوان نیست"],
                "needs_review": not verified or confidence < 0.85,
            })

    # If table mode didn't find lines, attempt line-by-line fallback parsing
    if not lines:
        lines = _fallback_line_parser(raw_lines, currency)

    # Reconcile printed total with calculated sum and detect ~10x zero-hallucination mismatches
    calculated_total = sum(item["line_total"] or 0 for item in lines)
    if printed_total is not None and currency == "rial":
        printed_total = int(round(printed_total / 10.0))

    initial_warnings: list[str] = list(currency_warnings)
    if printed_total and calculated_total > 0:
        ratio = printed_total / calculated_total
        if 8.5 <= ratio <= 11.5 or 0.085 <= ratio <= 0.115:
            initial_warnings.append(
                "اختلاف حدود ۱۰ برابری بین جمع کل چاپ‌شده و جمع اقلام تشخیص داده شد؛ احتمال اضافه یا حذف یک صفر یا اختلاف واحد ریال/تومان."
            )
        elif abs(printed_total - calculated_total) > max(1000, int(calculated_total * 0.08)):
            initial_warnings.append(
                "جمع کل چاپ‌شده با مجموع اقلام استخراج‌شده هم‌خوانی ندارد؛ لطفاً ردیف‌ها و جمع نهایی را بازبینی کنید."
            )

    return fix_price_scale({
        "supplier_name": supplier_name,
        "buyer_name": buyer_name,
        "invoice_no": invoice_no,
        "invoice_date": invoice_date,
        "currency": "toman",
        "printed_total": printed_total,
        "calculated_total": calculated_total,
        "lines": lines,
        "review_reasons": [],
        "quality": {"ok": False, "warnings": initial_warnings, "message": ""},
    })


def _fallback_line_parser(raw_lines: list[str], currency: str) -> list[dict[str, Any]]:
    """Heuristic line parser when markdown pipes are absent."""
    items: list[dict[str, Any]] = []
    for line in raw_lines:
        line_clean = normalize_persian_text(line)
        if re.search(r"^(جمع|شماره|تاریخ|تلفن|آدرس|فروشنده|خریدار|صورتحساب)", line_clean):
            continue
        # Check for numbers in line
        numbers = [
            parse_persian_number(m.group(0))
            for m in re.finditer(r"[\d۰-۹٠-٩,،/.-]+", line_clean)
        ]
        valid_nums = [n for n in numbers if n is not None and n > 0]
        if len(valid_nums) >= 2:
            # First non-number portion as product name
            name_part = re.sub(r"[\d۰-۹٠-٩,،/.-]+", "", line_clean).strip(" -:\t|")
            if len(name_part) >= 2:
                qty = valid_nums[0] if valid_nums[0] <= 1000 else 1.0
                price = valid_nums[1] if qty == valid_nums[0] and len(valid_nums) > 1 else valid_nums[0]
                if currency == "rial":
                    price /= 10.0
                u_price = int(round(price))
                total = int(round(qty * u_price))
                items.append({
                    "name_raw": name_part,
                    "quantity": int(qty) if qty.is_integer() else round(qty, 2),
                    "unit": "unit",
                    "unit_label": "عدد",
                    "pack_size": 1,
                    "unit_price": u_price,
                    "line_total": total,
                    "verified": True,
                    "confidence": 0.8,
                    "barcode": None,
                    "review_reasons": [],
                    "needs_review": True,
                })
    return items


def match_products_to_inventory(
    db: Session,
    store_id: int,
    extracted_items: list[dict[str, Any]],
    invoice_type: str = "purchase"
) -> list[dict[str, Any]]:
    """
    Intelligently maps extracted OCR rows to the store's inventory items using:
    - Custom label exact/token matching
    - Catalog product name & part number matching
    - SKU & Barcode matching
    """
    store_products = db.scalars(
        select(InventoryItem)
        .options(
            joinedload(InventoryItem.catalog_product),
            joinedload(InventoryItem.labels),
            joinedload(InventoryItem.barcodes),
        )
        .where(
            InventoryItem.store_id == store_id,
            InventoryItem.deleted_at.is_(None),
            InventoryItem.is_hidden.is_(False),
        )
    ).unique().all()

    store = db.get(Store, store_id)
    industry = db.get(Industry, store.industry_id) if store and store.industry_id else None
    approved = db.scalars(select(Category).where(
        Category.store_id == store_id, Category.is_active.is_(True), Category.origin == "system",
        Category.approval_status == "approved", Category.sector_code == industry.sector_code,
    )).all() if industry and industry.sector_code else []
    category_words = {c.id: set(normalize_persian_text(c.name).split()) - STOP_WORDS for c in approved}

    enriched_items: list[dict[str, Any]] = []

    for item in extracted_items:
        raw_name = item.get("name_raw", "").strip()
        cleaned_raw = normalize_persian_text(raw_name)
        raw_tokens = [
            t for t in re.split(r"[\s،,-]+", cleaned_raw)
            if t and t not in STOP_WORDS and len(t) >= 2
        ]

        best_product: InventoryItem | None = None
        best_score = 0.0
        raw_barcode = re.sub(r"\D", "", str(item.get("barcode") or ""))
        if raw_barcode:
            for prod in store_products:
                for code in prod.barcodes or []:
                    if code.is_active and re.sub(r"\D", "", code.value or "") == raw_barcode:
                        best_product = prod
                        best_score = 1.0
                        break
                if best_score == 1.0:
                    break

        if best_product is None:
            for prod in store_products:
                prod_name = prod.custom_label or (prod.catalog_product.name if prod.catalog_product else "") or ""
                prod_part = getattr(prod.catalog_product, "part_number", None) or getattr(prod.catalog_product, "brand", None) or ""
                prod_sku = getattr(prod, "sku", None) or ""
                prod_note = getattr(prod, "note", None) or ""

                if prod_part and prod_part.lower() in cleaned_raw.lower():
                    best_score = 0.98
                    best_product = prod
                    break
                if prod_sku and prod_sku.lower() in cleaned_raw.lower():
                    best_score = 0.98
                    best_product = prod
                    break

                target_str = normalize_persian_text(f"{prod_name} {prod_part} {prod_note}")
                target_tokens = [
                    t for t in re.split(r"[\s،,-]+", target_str)
                    if t and t not in STOP_WORDS and len(t) >= 2
                ]

                score = _token_similarity(raw_tokens, target_tokens)
                glued_raw = re.sub(r"\s+", "", cleaned_raw)
                glued_target = re.sub(r"\s+", "", target_str)
                if len(glued_target) >= 4 and (glued_target in glued_raw or glued_raw in glued_target):
                    score = max(score, 0.92)

                if score > best_score:
                    best_score = score
                    best_product = prod

        # Enrich line item with matched product metadata
        item_copy = dict(item)
        if best_product is not None and best_score >= 0.55:
            item_copy["matched_product_id"] = best_product.id
            item_copy["matched_product_name"] = best_product.custom_label or (
                best_product.catalog_product.name if best_product.catalog_product else f"محصول {best_product.id}"
            )
            item_copy["current_stock"] = best_product.quantity
            item_copy["suggested_price"] = (
                best_product.purchase_price if invoice_type == "purchase" else best_product.sale_price
            ) or best_product.sale_price or 0
            item_copy["match_score"] = round(best_score, 2)
        else:
            item_copy["matched_product_id"] = None
            item_copy["matched_product_name"] = None
            item_copy["current_stock"] = 0
            item_copy["suggested_price"] = item_copy.get("unit_price", 0)
            item_copy["match_score"] = 0.0

        candidates = [(len(set(raw_tokens) & terms), category_id) for category_id, terms in category_words.items()]
        candidates.sort(reverse=True)
        if candidates and candidates[0][0] and (len(candidates) == 1 or candidates[0][0] > candidates[1][0]):
            item_copy["suggested_category_id"] = candidates[0][1]

        enriched_items.append(item_copy)

    if category_words:
        suggest_categories(enriched_items, approved)
    return enriched_items


def suggest_categories(lines, approved):
    """Only accept a proposed choice from the current store's approved sector list."""
    candidates = [line for line in lines if not line.get("matched_product_id") and not line.get("suggested_category_id")][:100]
    if not candidates or not approved or not settings.DONGI_CHAT_URL:
        return
    choices = {str(i): category for i, category in enumerate(approved, 1)}
    prompt = {
        "categories": {key: value.name for key, value in choices.items()},
        "products": [str(line["name_raw"])[:200] for line in candidates],
    }
    body = {"model": settings.AI_VISION_MODEL, "temperature": 0, "max_tokens": 600,
            "messages": [{"role": "system", "content": "Classify the Persian product names using only the supplied category keys. Return a JSON array of keys in input order. Use null when uncertain."},
                         {"role": "user", "content": json.dumps(prompt, ensure_ascii=False)}]}
    try:
        request = urllib.request.Request(settings.DONGI_CHAT_URL, data=json.dumps(body).encode(), headers={
            "Authorization": f"Bearer {settings.DONGI_OCR_TOKEN}", "Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=6) as response:
            data = json.load(response)
        reply = str(data.get("reply") or data.get("content") or (data.get("message") or {}).get("content") or "").strip()
        selected = json.loads(reply.removeprefix("```json").removeprefix("```").removesuffix("```").strip())
        if isinstance(selected, list) and len(selected) == len(candidates):
            for line, key in zip(candidates, selected):
                category = choices.get(str(key))
                if category:
                    line["suggested_category_id"] = category.id
    except (OSError, ValueError, AttributeError):
        logger.info("Receipt category suggestions unavailable")


def _call_dongi_chat(messages: list[dict[str, Any]], *, max_tokens: int = 1800, timeout: int = 45) -> str:
    """Calls DongiGPT /api/v1/public/chat (local loopback first, public fallback)."""
    token = settings.DONGI_OCR_TOKEN
    if not token:
        raise RuntimeError("DONGI_OCR_NOT_CONFIGURED")
    urls = [settings.DONGI_CHAT_URL, settings.DONGI_CHAT_PUBLIC_URL]
    payload = json.dumps({
        "model": settings.AI_VISION_MODEL,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0,
    }).encode("utf-8")
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    for url in urls:
        if not url:
            continue
        try:
            req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                reply = (
                    data.get("reply")
                    or data.get("content")
                    or (data.get("message") or {}).get("content")
                    or (((data.get("choices") or [{}])[0].get("message") or {}).get("content"))
                    or ""
                )
                if reply:
                    return str(reply)
        except Exception as exc:
            logger.warning("DongiGPT chat call to %s failed: %s", url, exc)
    raise RuntimeError("DongiGPT chat unavailable")


def refine_ocr_with_dongi_llm(raw_text: str, invoice_type: str = "purchase", started: float | None = None) -> str:
    """Refines messy/handwritten raw OCR text into a strict Persian invoice Markdown table."""
    kind_fa = "فاکتور فروش (مشتری/خریدار)" if invoice_type == "sale" else "فاکتور خرید (فروشنده/پخش)"
    pieces: list[str] = []
    for chunk in _text_chunks(raw_text):
        if _past_deadline(started):
            raise TimeoutError("OCR_DEADLINE")
        pieces.append(_call_dongi_chat(
            [
                {"role": "system", "content": PERSIAN_INVOICE_FEW_SHOT_PROMPT},
                {
                    "role": "user",
                    "content": (
                        f"این متن خام استخراج‌شده از عکس یک {kind_fa} است. "
                        "آن را تمیز کن و دقیقاً به جدول Markdown استاندارد با ستون‌های "
                        "| ردیف | شرح کالا | بارکد | تعداد | واحد | فی | مبلغ کل | تبدیل کن:\n\n"
                        f"{chunk}"
                    ),
                },
            ],
            max_tokens=1800,
            timeout=30,
        ))
    return "\n".join(pieces)


def _ocr_is_weak(parsed: dict[str, Any]) -> bool:
    lines = parsed.get("lines") or []
    if not lines:
        return True
    missing = sum(1 for line in lines if not line.get("verified") or not line.get("unit_price") or line.get("unit_price", 0) <= 0)
    if missing / len(lines) > 0.35:
        return True
    printed = parsed.get("printed_total") or 0
    calculated = parsed.get("calculated_total") or 0
    return bool(printed and calculated and not _ratios_close(float(printed), float(calculated), 0.08))


def _prefer_consistent_text(primary: str, alternate: str | None, invoice_type: str) -> str:
    if not alternate:
        return primary
    primary_score = arithmetic_score(parse_ocr_text(primary, invoice_type=invoice_type))
    alternate_score = arithmetic_score(parse_ocr_text(alternate, invoice_type=invoice_type))
    return alternate if alternate_score > primary_score else primary


def request_dongi_ocr(image_bytes: bytes, filename: str = "invoice.jpg", invoice_type: str = "purchase", started: float | None = None) -> str:
    """Calls DongiGPT OCR API (local first, public fallback) with LLM refinement and vision fallback."""
    if _past_deadline(started):
        raise TimeoutError("OCR_DEADLINE")
    token = settings.DONGI_OCR_TOKEN
    if not token:
        raise RuntimeError("DONGI_OCR_NOT_CONFIGURED")

    processed_bytes = _preprocess_invoice_image(image_bytes)
    urls = [settings.DONGI_OCR_URL, settings.DONGI_OCR_PUBLIC_URL]

    boundary = "----TanzimOcrFormBoundary" + base64.b64encode(b"tanzim").decode()
    body_parts: list[bytes] = []
    # format=markdown
    body_parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"format\"\r\n\r\nmarkdown\r\n".encode())
    # preprocess=auto
    body_parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"preprocess\"\r\n\r\nauto\r\n".encode())
    # file
    body_parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n"
        f"Content-Type: image/jpeg\r\n\r\n".encode() + processed_bytes + b"\r\n"
    )
    body_parts.append(f"--{boundary}--\r\n".encode())
    multipart_body = b"".join(body_parts)

    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": f"multipart/form-data; boundary={boundary}",
    }

    last_error: Exception | None = None
    ocr_text: str | None = None
    for url in urls:
        if not url:
            continue
        try:
            req = urllib.request.Request(url, data=multipart_body, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=45) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                result = data.get("markdown") or data.get("text") or data.get("result")
                if isinstance(result, dict):
                    result = result.get("markdown") or result.get("text")
                if result:
                    ocr_text = str(result)
                    break
        except Exception as exc:
            logger.warning("OCR call to %s failed: %s", url, exc)
            last_error = exc

    if ocr_text:
        if _extract_not_invoice_reason(ocr_text) is not None:
            return ocr_text
        parsed_preview = parse_ocr_text(ocr_text, invoice_type=invoice_type)
        preview_lines = parsed_preview.get("lines") or []
        zero_or_missing_price = sum(1 for ln in preview_lines if not ln.get("unit_price") or ln.get("unit_price", 0) <= 0)
        needs_refinement = (
            "|" not in ocr_text
            or len(preview_lines) == 0
            or (len(preview_lines) >= 2 and zero_or_missing_price / len(preview_lines) > 0.35)
        )
        chosen = ocr_text
        if needs_refinement:
            try:
                refined = refine_ocr_with_dongi_llm(ocr_text, invoice_type=invoice_type, started=started)
                if refined:
                    refined_lines = parse_ocr_text(refined, invoice_type=invoice_type).get("lines", [])
                    refined_missing = sum(1 for ln in refined_lines if not ln.get("unit_price") or ln.get("unit_price", 0) <= 0)
                    if refined_lines and (len(preview_lines) == 0 or refined_missing < zero_or_missing_price):
                        chosen = refined
            except TimeoutError:
                raise
            except Exception as refine_err:
                logger.warning("DongiGPT OCR LLM refinement skipped: %s", refine_err)
        if _ocr_is_weak(parse_ocr_text(chosen, invoice_type=invoice_type)):
            try:
                if _past_deadline(started):
                    raise TimeoutError("OCR_DEADLINE")
                vision = request_gemini_vision_invoice(processed_bytes, invoice_type=invoice_type)
                chosen = _prefer_consistent_text(chosen, vision, invoice_type)
            except TimeoutError:
                raise
            except Exception as vision_err:
                logger.warning("Vision fallback skipped: %s", vision_err)
        return chosen

    try:
        if _past_deadline(started):
            raise TimeoutError("OCR_DEADLINE")
        return request_gemini_vision_invoice(processed_bytes, invoice_type=invoice_type)
    except TimeoutError:
        raise
    except Exception as gemini_err:
        logger.error("Multimodal vision fallback failed: %s", gemini_err)

    if last_error:
        raise RuntimeError(f"OCR processing failed: {last_error}")
    raise RuntimeError("OCR service did not return text")


def request_gemini_vision_invoice(image_bytes: bytes, invoice_type: str = "purchase") -> str:
    """Uses DongiGPT multimodal vision model with few-shot Persian invoice training prompt."""
    b64_img = base64.b64encode(image_bytes).decode("utf-8")
    data_url = f"data:image/jpeg;base64,{b64_img}"
    kind_fa = "فاکتور فروش (نام مشتری/خریدار مهم است)" if invoice_type == "sale" else "فاکتور خرید (نام فروشنده/شرکت پخش مهم است)"

    return _call_dongi_chat(
        [
            {"role": "system", "content": PERSIAN_INVOICE_FEW_SHOT_PROMPT},
            {
                "role": "user",
                "content": [
                    {
                        "type": "text",
                        "text": f"لطفاً این {kind_fa} را با دقت بخوان و جدول اقلام و مشخصات فاکتور را مطابق الگوی استاندارد استخراج کن.",
                    },
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            },
        ],
        max_tokens=1800,
        timeout=45,
    )


def merge_ocr_pages(pages: list[dict[str, Any]], failures: list[str] | None = None) -> dict[str, Any]:
    warnings = list(failures or [])
    usable = [page for page in pages if page]
    if not usable:
        return _refresh_quality({
            "supplier_name": None, "buyer_name": None, "invoice_no": None, "invoice_date": None,
            "currency": "toman", "printed_total": None, "calculated_total": 0, "lines": [],
            "review_reasons": [], "quality": {"warnings": warnings or ["هیچ صفحه‌ای خوانده نشد"]},
        })
    lines: list[dict[str, Any]] = []
    for page in usable:
        for line in page.get("lines") or []:
            copied = dict(line)
            copied["page"] = page.get("page")
            lines.append(copied)
        warnings.extend(page.get("quality", {}).get("warnings") or [])
    return _refresh_quality({
        "supplier_name": next((page.get("supplier_name") for page in usable if page.get("supplier_name")), None),
        "buyer_name": next((page.get("buyer_name") for page in usable if page.get("buyer_name")), None),
        "invoice_no": next((page.get("invoice_no") for page in usable if page.get("invoice_no")), None),
        "invoice_date": next((page.get("invoice_date") for page in usable if page.get("invoice_date")), None),
        "currency": "toman",
        "printed_total": next((page.get("printed_total") for page in reversed(usable) if page.get("printed_total")), None),
        "calculated_total": sum(line.get("line_total") or 0 for line in lines),
        "lines": lines,
        "review_reasons": [reason for page in usable for reason in (page.get("review_reasons") or [])],
        "quality": {"warnings": warnings},
    })


def read_invoice_images(images: list[bytes], invoice_type: str = "purchase", currency_preference: str = "auto") -> dict[str, Any]:
    started = time.perf_counter()
    selected = images[:OCR_MAX_PAGES]
    if not selected:
        raise RuntimeError("OCR service did not return text")

    def read_page(index: int, image: bytes) -> dict[str, Any]:
        if _past_deadline(started):
            raise TimeoutError("OCR_DEADLINE")
        text = request_dongi_ocr(image, invoice_type=invoice_type, started=started)
        parsed = parse_ocr_text(text, currency_preference=currency_preference, invoice_type=invoice_type)
        parsed["page"] = index + 1
        return parsed

    if len(selected) == 1:
        return read_page(0, selected[0])

    pages: list[dict[str, Any]] = []
    failures: list[str] = []
    with ThreadPoolExecutor(max_workers=len(selected)) as pool:
        futures = {pool.submit(read_page, index, image): index for index, image in enumerate(selected)}
        try:
            for future in as_completed(futures, timeout=max(1, OCR_DEADLINE_SECONDS - (time.perf_counter() - started))):
                try:
                    pages.append(future.result())
                except TimeoutError:
                    raise
                except Exception as exc:
                    failures.append(f"صفحه {futures[future] + 1} خوانده نشد")
                    logger.warning("OCR page failed: %s", exc)
        except TimeoutError:
            if not pages:
                raise
            failures.append("مهلت خواندن برخی صفحه‌ها تمام شد")
    pages.sort(key=lambda page: page.get("page") or 0)
    return merge_ocr_pages(pages, failures)


def get_sample_invoice_result(db: Session, store_id: int) -> dict[str, Any]:
    """Generates a demo realistic invoice from the store's own catalog for instant testing."""
    products = db.scalars(
        select(InventoryItem)
        .options(joinedload(InventoryItem.catalog_product))
        .where(
            InventoryItem.store_id == store_id,
            InventoryItem.deleted_at.is_(None),
            InventoryItem.is_hidden.is_(False),
        )
        .limit(5)
    ).unique().all()

    sample_lines = []
    if products:
        for p in products:
            name = p.custom_label or (p.catalog_product.name if p.catalog_product else f"کالای {p.id}")
            price = p.purchase_price or p.sale_price or 150000
            qty = 2
            total = qty * price
            sample_lines.append({
                "name_raw": name,
                "quantity": qty,
                "unit": "unit",
                "unit_label": "عدد",
                "pack_size": 1,
                "unit_price": price,
                "line_total": total,
                "verified": True,
                "confidence": 0.98,
                "matched_product_id": p.id,
                "matched_product_name": name,
                "current_stock": p.quantity,
                "suggested_price": price,
                "match_score": 1.0,
            })
    else:
        sample_lines = [
            {
                "name_raw": "لنت ترمز جلو پراید گلد کره",
                "quantity": 4,
                "unit": "unit",
                "unit_label": "دست",
                "pack_size": 1,
                "unit_price": 420000,
                "line_total": 1680000,
                "verified": True,
                "confidence": 0.97,
                "matched_product_id": None,
                "matched_product_name": None,
                "current_stock": 0,
                "suggested_price": 420000,
                "match_score": 0.0,
            },
            {
                "name_raw": "شمع موتور بوش پایه کوتاه",
                "quantity": 8,
                "unit": "unit",
                "unit_label": "عدد",
                "pack_size": 1,
                "unit_price": 95000,
                "line_total": 760000,
                "verified": True,
                "confidence": 0.98,
                "matched_product_id": None,
                "matched_product_name": None,
                "current_stock": 0,
                "suggested_price": 95000,
                "match_score": 0.0,
            },
            {
                "name_raw": "روغن موتور بهران پیشتاز ۲۰W-50",
                "quantity": 3,
                "unit": "unit",
                "unit_label": "عدد",
                "pack_size": 1,
                "unit_price": 385000,
                "line_total": 1155000,
                "verified": True,
                "confidence": 0.99,
                "matched_product_id": None,
                "matched_product_name": None,
                "current_stock": 0,
                "suggested_price": 385000,
                "match_score": 0.0,
            },
        ]

    calc_total = sum(l["line_total"] for l in sample_lines)
    return {
        "supplier_name": "پخش تخصصی قطعات یدکی پیشرو",
        "invoice_no": "10482",
        "invoice_date": "1405/09/03",
        "currency": "toman",
        "printed_total": calc_total,
        "calculated_total": calc_total,
        "lines": sample_lines,
        "quality": {"ok": True, "message": "فاکتور نمونه با موفقیت ایجاد شد"},
        "sample": True,
    }
