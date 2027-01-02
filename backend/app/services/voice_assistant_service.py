"""Persian Voice Assistant v2 powered by DongiGPT STT, Chat & TTS APIs.

Design principles (aligned with Tanzim invariants):
1. All queries and mutations are strictly scoped to the authenticated active store.
2. Mutating commands (`stock_in`, `stock_out`, `update_price`, `create_product`) NEVER
   auto-execute: they return an explicit editable preview requiring user confirmation
   via `/api/voice/execute`.
3. Enforces subscription entitlements (`inventory.write`, capacity limit) and granular
   store permissions (`PRODUCTS_CREATE`, `QUANTITY_CHANGE`, `SALE_PRICE_CHANGE`,
   `PURCHASE_PRICE_CHANGE`, `PURCHASE_PRICE_VIEW`, `INVOICES_VIEW`).
4. Writes full offline-sync-compatible `SyncChange`, `InventoryTransaction`,
   `InventoryMovement`, `StoreActivity`, and rich Persian operational logs.
"""
from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone
from difflib import SequenceMatcher
from typing import Any
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload, selectinload

from ..config import settings
from ..inventory_policy import MAX_PRODUCT_QUANTITY, PRODUCT_QUANTITY_LIMIT_ERROR
from ..models import (
    CatalogProduct,
    InventoryItem,
    InventoryMovement,
    InventoryTransaction,
    Invoice,
    Store,
    StoreMembership,
    SyncChange,
    User,
)
from .activity_log_formatter import (
    format_money,
    log_operational_event,
    log_product_created,
    log_product_updated,
    snapshot_product,
)
from .activity_service import record_store_activity
from .authorization_service import is_admin
from .central_logger_service import format_fa_number
from .inventory_projection import inventory_record
from .logging_service import record_app_log
from .ocr_service import latin_digits, normalize_persian_text
from .store_authorization import StorePermission, effective_permissions
from .store_service import StoreContext
from .subscription_service import entitlement_for_user, locked_inventory_capacity
from .taxonomy_service import active_taxonomy_version, ensure_system_default_category, issue_internal_barcode

logger = logging.getLogger("tanzim.voice")

TEHRAN_TZ = ZoneInfo("Asia/Tehran")

_WORD_NUMBERS: dict[str, int] = {
    "یک": 1, "یه": 1, "دو": 2, "سه": 3, "چهار": 4, "پنج": 5,
    "شش": 6, "شیش": 6, "هفت": 7, "هشت": 8, "نه": 9, "ده": 10,
    "یازده": 11, "دوازده": 12, "سیزده": 13, "چهارده": 14, "پانزده": 15,
    "شانزده": 16, "هفده": 17, "هجده": 18, "نوزده": 19,
    "بیست": 20, "سی": 30, "چهل": 40, "پنجاه": 50, "شصت": 60,
    "هفتاد": 70, "هشتاد": 80, "نود": 90,
    "صد": 100, "دویست": 200, "سیصد": 300, "چهارصد": 400, "پانصد": 500,
    "پونصد": 500, "ششصد": 600, "هفتصد": 700, "هشتصد": 800, "نهصد": 900,
}

_SYSTEM_PROMPT = """شما دستیار صوتی هوشمند فارسی سامانه انبارداری «تنظیم» هستید.
وظیفه شما تبدیل جمله صوتی یا متنی کاربر به یک JSON معتبر با ساختار دقیق زیر است (فقط JSON خالص، بدون markdown):
{
  "intent": "search_product" | "check_stock" | "low_stock_report" | "inventory_summary" | "sales_summary" | "stock_in" | "stock_out" | "update_price" | "create_product" | "help",
  "product_query": "نام یا کد کالای موردنظر یا null",
  "quantity": عدد صحیح مثبت در صورت وجود یا null,
  "sale_price": قیمت فروش به تومان (عدد صحیح، در صورت گفتن ریال تقسیم بر ۱۰ شود) یا null,
  "purchase_price": قیمت خرید به تومان (عدد صحیح) یا null,
  "reply": "پاسخ کوتاه، دقیق و محترمانه فارسی"
}
قوانین مهم:
- «۵ تا به لنت اضافه کن» یا «ورود ۱۰ عدد شمع» => stock_in
- «۳ تا فروختم» یا «خروج ۲ تا روغن» یا «کم کن» => stock_out
- «قیمت X را بکن ۲۵۰ هزار تومان» یا «قیمت خرید X شد ۲۰۰ تومن» => update_price (هزار=×1000، میلیون=×1000000، «یک و نیم میلیون»=1500000)
- «کالای جدید اضافه کن فیلتر روغن پراید ۱۰ عدد قیمت فروش ۱۵۰ هزار تومان» => create_product
- «موجودی X چقدره؟» یا «قیمت X چنده؟» => check_stock
- «کالاهای کم‌موجود یا ناموجود» => low_stock_report
- «گزارش کلی انبار»، «چند تا کالا داریم»، «ارزش کل انبار» => inventory_summary
- «فروش امروز چقدر بوده»، «آمار فاکتورهای امروز» => sales_summary
- اگر کاربر نام دقیق یک کالا از فهرست نمونه کالاهای فروشگاه را کمی اشتباه تلفظ کرد، نزدیک‌ترین نام واقعی از فهرست را در product_query بنویسید.
- فقط JSON معتبر برگردانید."""


def _dongi_headers(extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {"Accept": "application/json"}
    if settings.DONGI_OCR_TOKEN:
        headers["Authorization"] = f"Bearer {settings.DONGI_OCR_TOKEN}"
    if extra:
        headers.update(extra)
    return headers


def _candidate_urls(*urls: str) -> list[str]:
    out: list[str] = []
    for u in urls:
        clean = (u or "").strip()
        if clean and clean not in out:
            out.append(clean)
    return out


def _display_name(item: InventoryItem) -> str:
    if item.custom_label and item.custom_label.strip():
        return item.custom_label.strip()
    if item.catalog_product and item.catalog_product.name and item.catalog_product.name.strip():
        return item.catalog_product.name.strip()
    return f"کالا #{item.id}"


def _serialize_sync_product(item: InventoryItem) -> dict[str, Any]:
    """Serialize InventoryItem with complete price/media fields required by /api/sync/changes."""
    record = inventory_record(item)
    asset = getattr(item, "media_asset", None)
    if asset is not None:
        record.update({
            "media_version": asset.version,
            "media_content_sha256": asset.content_sha256,
            "media_byte_size": asset.byte_size,
            "media_preview_url": f"/api/media/{asset.id}/preview",
            "media_detail_url": f"/api/media/{asset.id}/detail",
        })
    sale_price = item.sale_price
    record.update({
        "sale_price": sale_price,
        "purchase_price": item.purchase_price,
        "price": sale_price or 0,
        "price_missing": sale_price is None,
    })
    return record


def transcribe_audio_via_dongigpt(
    audio_bytes: bytes,
    filename: str = "voice.webm",
    mime: str = "audio/webm",
    language: str = "fa",
) -> dict[str, Any]:
    if not audio_bytes or len(audio_bytes) < 200:
        return {"ok": True, "text": "", "ms": 0, "provider": "empty"}
    urls = _candidate_urls(settings.DONGI_STT_URL, settings.DONGI_STT_PUBLIC_URL)
    if not settings.DONGI_OCR_TOKEN or not urls:
        raise HTTPException(status_code=503, detail="VOICE_STT_NOT_CONFIGURED")

    boundary = f"----TanzimVoice{uuid4().hex}"
    crlf = b"\r\n"
    body = bytearray()
    body.extend(f"--{boundary}".encode("ascii") + crlf)
    body.extend(b'Content-Disposition: form-data; name="language"' + crlf + crlf)
    body.extend(language.encode("utf-8") + crlf)
    body.extend(f"--{boundary}".encode("ascii") + crlf)
    body.extend(f'Content-Disposition: form-data; name="file"; filename="{filename}"'.encode("utf-8") + crlf)
    body.extend(f"Content-Type: {mime}".encode("ascii") + crlf + crlf)
    body.extend(audio_bytes + crlf)
    body.extend(f"--{boundary}--".encode("ascii") + crlf)
    raw_body = bytes(body)

    last_exc: Exception | None = None
    for url in urls:
        req = urllib.request.Request(
            url,
            data=raw_body,
            headers=_dongi_headers({"Content-Type": f"multipart/form-data; boundary={boundary}"}),
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                text = normalize_persian_text(
                    str(data.get("text") or data.get("transcript") or data.get("result") or "").strip()
                )
                return {
                    "ok": True,
                    "text": text,
                    "ms": int(data.get("ms") or 0),
                    "provider": "dongigpt",
                }
        except urllib.error.HTTPError as exc:
            logger.warning("DongiGPT STT HTTP error %s on %s", exc.code, url)
            last_exc = exc
        except Exception as exc:
            logger.warning("DongiGPT STT failed on %s: %s", url, exc)
            last_exc = exc

    raise HTTPException(status_code=502, detail="VOICE_STT_UNAVAILABLE") from last_exc


def synthesize_speech_via_dongigpt(text: str, voice: str = "alloy") -> bytes:
    urls = _candidate_urls(settings.DONGI_TTS_URL, settings.DONGI_TTS_PUBLIC_URL)
    if not settings.DONGI_OCR_TOKEN or not urls:
        raise HTTPException(status_code=503, detail="VOICE_TTS_NOT_CONFIGURED")
    payload = json.dumps({"text": text[:1000], "voice": voice}).encode("utf-8")
    last_exc: Exception | None = None
    for url in urls:
        req = urllib.request.Request(
            url,
            data=payload,
            headers=_dongi_headers({"Content-Type": "application/json"}),
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.read()
        except Exception as exc:
            logger.warning("DongiGPT TTS failed on %s: %s", url, exc)
            last_exc = exc
    raise HTTPException(status_code=502, detail="VOICE_TTS_FAILED") from last_exc


def _extract_number(text: str) -> int | None:
    norm = normalize_persian_text(latin_digits(text)).replace(",", "").replace("،", "")
    # Match plain integer not directly attached to میلیون/هزار/تومان
    for m in re.finditer(r"(\d+)\s*(عدد|تا|دانه|دونه|بسته|کارتن|جعبه|جفت|دست|متر|کیلو)?", norm):
        after = norm[m.end(): m.end() + 14]
        if re.match(r"\s*(میلیون|هزار|تومان|تومن|ریال)", after):
            continue
        return int(m.group(1))
    m_any = re.search(r"(\d+)", norm)
    if m_any:
        return int(m_any.group(1))
    for word, val in sorted(_WORD_NUMBERS.items(), key=lambda kv: -len(kv[0])):
        if re.search(rf"(?:^|\s){word}(?:\s|$)", norm):
            return val
    return None


def _extract_price_toman(text: str, *, store_price_unit: str = "TOMAN") -> int | None:
    norm = normalize_persian_text(latin_digits(text)).replace(",", "").replace("،", "")
    is_rial_explicit = "ریال" in norm and "تومان" not in norm and "تومن" not in norm

    # Handle "یک و نیم میلیون" / "دو و نیم میلیون"
    m_half = re.search(r"(یک|یه|دو|سه|چهار|پنج|\d+)\s*و\s*نیم\s*(میلیون|هزار)", norm)
    if m_half:
        base_raw = m_half.group(1)
        base = int(base_raw) if base_raw.isdigit() else _WORD_NUMBERS.get(base_raw, 1)
        mult = 1_000_000 if m_half.group(2) == "میلیون" else 1_000
        val = int((base + 0.5) * mult)
        return val // 10 if is_rial_explicit else val

    # Handle "۲ میلیون و ۵۰۰ هزار"
    m_comp = re.search(r"(\d+)\s*میلیون\s*و\s*(\d+)\s*هزار", norm)
    if m_comp:
        val = int(m_comp.group(1)) * 1_000_000 + int(m_comp.group(2)) * 1_000
        return val // 10 if is_rial_explicit else val

    m = re.search(r"(\d+(?:\.\d+)?)\s*(میلیون|هزار)\s*(?:تومان|تومن|ریال)?", norm)
    if m:
        mult = 1_000_000 if m.group(2) == "میلیون" else 1_000
        val = int(round(float(m.group(1)) * mult))
        return val // 10 if is_rial_explicit else val

    # Handle word + هزار/میلیون e.g. "پانصد هزار تومان"
    for word, wval in sorted(_WORD_NUMBERS.items(), key=lambda kv: -len(kv[0])):
        mw = re.search(rf"(?:^|\s){word}\s*(میلیون|هزار)\s*(?:تومان|تومن|ریال)?", norm)
        if mw:
            mult = 1_000_000 if mw.group(1) == "میلیون" else 1_000
            val = wval * mult
            return val // 10 if is_rial_explicit else val

    m2 = re.search(r"(\d{4,})\s*(?:تومان|تومن|ریال)?", norm)
    if m2:
        val = int(m2.group(1))
        if is_rial_explicit or (store_price_unit == "RIAL" and "تومان" not in norm and "تومن" not in norm):
            return val // 10
        return val
    return None


def _fallback_parse_intent(text: str, *, store_price_unit: str = "TOMAN") -> dict[str, Any]:
    norm = normalize_persian_text(latin_digits(text))
    low = norm.lower()

    if any(k in low for k in ("گزارش کلی", "خلاصه انبار", "ارزش کل", "ارزش انبار", "چند تا کالا داریم", "تعداد کل کالا", "وضعیت انبار")):
        return {
            "intent": "inventory_summary",
            "product_query": None,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": "خلاصه وضعیت و ارزش کل انبار آماده شد.",
        }

    if any(k in low for k in ("فروش امروز", "آمار فروش", "فاکتورهای امروز", "فاکتور امروز", "خرید امروز", "دخل امروز")):
        return {
            "intent": "sales_summary",
            "product_query": None,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": "آمار فروش و فاکتورهای امروز آماده شد.",
        }

    if any(k in low for k in ("کم موجود", "کم‌موجود", "ناموجود", "رو به اتمام", "سفارش", "نیازمند خرید")):
        return {
            "intent": "low_stock_report",
            "product_query": None,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": "گزارش کالاهای کم‌موجود و ناموجود آماده شد.",
        }

    if any(k in low for k in ("کالای جدید", "محصول جدید", "ثبت کالا", "افزودن کالا", "ایجاد کالا")):
        qty = _extract_number(norm)
        sale_price = None
        purchase_price = None
        if "خرید" in low:
            m_buy = re.search(r"خرید[^،,]*?(\d+(?:\.\d+)?\s*(?:میلیون|هزار)?|\d{4,})", norm)
            if m_buy:
                purchase_price = _extract_price_toman(m_buy.group(0), store_price_unit=store_price_unit)
        if "فروش" in low:
            m_sell = re.search(r"فروش[^،,]*?(\d+(?:\.\d+)?\s*(?:میلیون|هزار)?|\d{4,})", norm)
            if m_sell:
                sale_price = _extract_price_toman(m_sell.group(0), store_price_unit=store_price_unit)
        if sale_price is None and purchase_price is None:
            sale_price = _extract_price_toman(norm, store_price_unit=store_price_unit)
        cleaned = re.sub(
            r"(کالای جدید|محصول جدید|ثبت کالا|افزودن کالا|ایجاد کالا|اضافه کن|ثبت کن|با نام|به نام|قیمت فروش|قیمت خرید|قیمت|موجودی|تعداد|عدد|تا|بسته|تومان|تومن|ریال|هزار|میلیون|:|،|,|\d[\d.,]*)",
            " ",
            norm,
        )
        query = re.sub(r"\s+", " ", cleaned).strip() or None
        return {
            "intent": "create_product",
            "product_query": query,
            "quantity": qty if qty is not None else 0,
            "sale_price": sale_price,
            "purchase_price": purchase_price,
            "reply": f"پیش‌نویس ثبت کالای جدید «{query or 'کالا'}» آماده تأیید شماست.",
        }

    if any(k in low for k in ("قیمت", "نرخ")):
        price = _extract_price_toman(norm, store_price_unit=store_price_unit)
        if price is None and any(k in low for k in ("چند", "چقدر", "است", "هست", "؟", "?")):
            cleaned = re.sub(r"(قیمت|نرخ|فروش|خرید|را|رو|چند|چنده|چقدر|چقدره|است|هست|کالا|محصول|؟|\?)", " ", norm)
            query = re.sub(r"\s+", " ", cleaned).strip() or None
            return {
                "intent": "check_stock",
                "product_query": query,
                "quantity": None,
                "sale_price": None,
                "purchase_price": None,
                "reply": f"نتیجه استعلام قیمت و موجودی برای «{query or 'کالا'}»",
            }
        cleaned = re.sub(
            r"(قیمت|نرخ|فروش|خرید|را|رو|بکن|کن|بزار|بذار|تغییر بده|تغییر|آپدیت|به روز|به‌روز|تومان|تومن|ریال|هزار|میلیون|و نیم|به|\d[\d.,]*)",
            " ",
            norm,
        )
        for w in _WORD_NUMBERS:
            cleaned = re.sub(rf"(?:^|\s){w}(?:\s|$)", " ", cleaned)
        query = re.sub(r"\s+", " ", cleaned).strip() or None
        is_purchase = "خرید" in low and "فروش" not in low
        return {
            "intent": "update_price",
            "product_query": query,
            "quantity": None,
            "sale_price": None if is_purchase else price,
            "purchase_price": price if is_purchase else None,
            "reply": f"درخواست تغییر قیمت برای «{query or 'کالا'}» آماده تأیید است.",
        }

    if any(k in low for k in ("اضافه", "ورود", "شارژ", "وارد", "خریدم")):
        qty = _extract_number(norm) or 1
        cleaned = re.sub(
            r"(اضافه کن|اضافه|ورود|شارژ کن|شارژ|وارد کن|وارد|خریدم|به انبار|به موجودی|موجودی|عدد|تا|دانه|دونه|بسته|کارتن|را|رو|به|\d+)",
            " ",
            norm,
        )
        for w in _WORD_NUMBERS:
            cleaned = re.sub(rf"(?:^|\s){w}(?:\s|$)", " ", cleaned)
        query = re.sub(r"\s+", " ", cleaned).strip() or None
        return {
            "intent": "stock_in",
            "product_query": query,
            "quantity": qty,
            "sale_price": None,
            "purchase_price": None,
            "reply": f"افزایش {qty} عدد برای «{query or 'کالا'}» آماده تأیید است.",
        }

    if any(k in low for k in ("کم کن", "خروج", "فروختم", "کسر", "برداشت")):
        qty = _extract_number(norm) or 1
        cleaned = re.sub(
            r"(کم کن|خروج|فروختم|کسر کن|کسر|برداشت|از انبار|از موجودی|موجودی|عدد|تا|دانه|دونه|بسته|کارتن|را|رو|از|\d+)",
            " ",
            norm,
        )
        for w in _WORD_NUMBERS:
            cleaned = re.sub(rf"(?:^|\s){w}(?:\s|$)", " ", cleaned)
        query = re.sub(r"\s+", " ", cleaned).strip() or None
        return {
            "intent": "stock_out",
            "product_query": query,
            "quantity": qty,
            "sale_price": None,
            "purchase_price": None,
            "reply": f"کاهش {qty} عدد از «{query or 'کالا'}» آماده تأیید است.",
        }

    if any(k in low for k in ("موجودی", "چند تا", "چقدر", "داریم", "جستجو", "پیدا")):
        cleaned = re.sub(r"(موجودی|چند تا|چقدر|چقدره|داریم|جستجو|پیدا کن|پیدا|کالا|محصول|رو|را|است|هست|؟|\?)", " ", norm)
        query = re.sub(r"\s+", " ", cleaned).strip() or None
        return {
            "intent": "check_stock" if query else "search_product",
            "product_query": query,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": f"نتیجه بررسی موجودی برای «{query or 'همه کالاها'}»",
        }

    if any(k in low for k in ("راهنما", "کمک", "چی میتونی", "چیکار میتونی", "سلام", "help")):
        return {
            "intent": "help",
            "product_query": None,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": (
                "سلام! من دستیار صوتی تنظیم هستم. می‌توانید با صدا یا متن بگویید:\n"
                "• «گزارش کلی انبار» یا «آمار فروش امروز»\n"
                "• «کالاهای کم‌موجود رو بگو»\n"
                "• «موجودی [نام کالا] چقدره؟»\n"
                "• «۵ تا به [نام کالا] اضافه کن» یا «۲ تا از [نام کالا] کم کن»\n"
                "• «قیمت فروش [نام کالا] رو بکن ۴۵۰ هزار تومان»\n"
                "• «کالای جدید اضافه کن [نام] ۱۰ عدد قیمت فروش ۱۵۰ هزار تومان»"
            ),
        }

    # If user just spoke a product name/SKU directly, search for it!
    if len(norm) >= 2:
        return {
            "intent": "search_product",
            "product_query": norm,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": f"نتیجه جست‌وجوی «{norm}» در انبار:",
        }

    return {
        "intent": "help",
        "product_query": None,
        "quantity": None,
        "sale_price": None,
        "purchase_price": None,
        "reply": "لطفاً فرمان خود را واضح‌تر بگویید یا از دکمه‌های پیشنهادی استفاده کنید.",
    }


def _call_dongigpt_intent(text: str, store_name: str, sample_names: list[str]) -> dict[str, Any] | None:
    urls = _candidate_urls(settings.DONGI_CHAT_URL, settings.DONGI_CHAT_PUBLIC_URL)
    if not settings.DONGI_OCR_TOKEN or not urls:
        return None
    context_line = f"فروشگاه فعال: {store_name}\nنمونه کالاهای موجود: {', '.join(sample_names[:30])}"
    payload = json.dumps({
        "model": settings.AI_VISION_MODEL,
        "messages": [
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user", "content": f"{context_line}\n\nجمله کاربر: {text}"},
        ],
        "temperature": 0.1,
        "max_tokens": 400,
    }).encode("utf-8")

    for url in urls:
        req = urllib.request.Request(
            url,
            data=payload,
            headers=_dongi_headers({"Content-Type": "application/json"}),
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=18) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                raw = (
                    data.get("reply")
                    or data.get("text")
                    or data.get("content")
                    or (data.get("choices") or [{}])[0].get("message", {}).get("content")
                    or ""
                )
                if not raw:
                    continue
                raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", str(raw).strip())
                m = re.search(r"\{[\s\S]*\}", raw)
                if not m:
                    continue
                parsed = json.loads(m.group(0))
                if isinstance(parsed, dict) and parsed.get("intent"):
                    return parsed
        except Exception as exc:
            logger.info("DongiGPT voice intent failed on %s: %s", url, exc)
    return None


def _match_store_items(
    db: Session,
    store_id: int,
    query: str | None,
    *,
    include_purchase_price: bool = True,
) -> list[dict[str, Any]]:
    """Search ALL active products in the store across custom_label, catalog name, note, and SKUs."""
    stmt = (
        select(InventoryItem)
        .options(
            joinedload(InventoryItem.catalog_product),
            selectinload(InventoryItem.skus),
        )
        .where(
            InventoryItem.store_id == store_id,
            InventoryItem.deleted_at.is_(None),
            InventoryItem.is_hidden.is_(False),
        )
        .order_by(InventoryItem.id.desc())
    )
    items = list(db.scalars(stmt).unique())
    norm_q = normalize_persian_text(latin_digits(query or "")).lower().strip()
    q_tokens = [t for t in norm_q.split() if len(t) >= 2]

    results: list[tuple[float, InventoryItem]] = []
    for item in items:
        disp_name = _display_name(item)
        cat_name = item.catalog_product.name if item.catalog_product else ""
        sku_vals = [
            normalize_persian_text(latin_digits(s.raw_value)).lower()
            for s in (item.skus or [])
            if getattr(s, "status", "active") == "active" and getattr(s, "raw_value", None)
        ]

        if not norm_q:
            results.append((1.0, item))
            continue

        norm_disp = normalize_persian_text(latin_digits(disp_name)).lower()
        norm_cat = normalize_persian_text(latin_digits(cat_name)).lower()
        combined = f"{norm_disp} {norm_cat}".strip()

        score = 0.0
        if norm_q == norm_disp or (norm_cat and norm_q == norm_cat):
            score = 130.0
        elif any(norm_q == sv for sv in sku_vals):
            score = 125.0
        elif norm_disp.startswith(norm_q) or (norm_cat and norm_cat.startswith(norm_q)):
            score = 105.0
        elif norm_q in norm_disp or (norm_cat and norm_q in norm_cat):
            score = 90.0
        elif any(norm_q in sv for sv in sku_vals):
            score = 85.0
        else:
            if q_tokens:
                exact_token_hits = sum(1 for t in q_tokens if t in combined)
                if exact_token_hits > 0:
                    coverage = exact_token_hits / len(q_tokens)
                    score = exact_token_hits * 22.0 + coverage * 25.0
            if score == 0.0 and len(norm_q) >= 3:
                ratio = SequenceMatcher(None, norm_q, norm_disp).ratio()
                if ratio >= 0.62:
                    score = ratio * 65.0

        if score > 0:
            results.append((score, item))

    results.sort(key=lambda pair: (-pair[0], -pair[1].id))
    return [
        {
            "item_id": it.id,
            "name": _display_name(it),
            "quantity": int(it.quantity),
            "sale_price": int(it.sale_price if it.sale_price is not None else it.price or 0),
            "purchase_price": int(it.purchase_price) if (include_purchase_price and it.purchase_price is not None) else None,
            "low_stock_threshold": int(it.low_stock_threshold or 0),
            "sku": next((s.raw_value for s in (it.skus or []) if s.status == "active" and s.is_primary), None),
        }
        for _, it in results[:8]
    ]


def analyze_voice_command(
    db: Session,
    context: StoreContext,
    current_user: User,
    text: str,
    *,
    request: Request | None = None,
) -> dict[str, Any]:
    clean_text = normalize_persian_text(text).strip()
    if not clean_text:
        raise HTTPException(status_code=422, detail="VOICE_TEXT_EMPTY")

    permissions = effective_permissions(context)
    can_view_purchase = StorePermission.PURCHASE_PRICE_VIEW.value in permissions
    price_unit = getattr(context.store, "price_display_unit", "TOMAN") or "TOMAN"

    # Fast sample names for DongiGPT context (newest 30 items, lightweight query)
    sample_items = list(
        db.scalars(
            select(InventoryItem)
            .options(joinedload(InventoryItem.catalog_product))
            .where(
                InventoryItem.store_id == context.store.id,
                InventoryItem.deleted_at.is_(None),
                InventoryItem.is_hidden.is_(False),
            )
            .order_by(InventoryItem.updated_at.desc(), InventoryItem.id.desc())
            .limit(30)
        )
    )
    sample_names = [_display_name(it) for it in sample_items]

    parsed = _call_dongigpt_intent(clean_text, context.store.name, sample_names)
    source = "dongigpt" if parsed else "fallback"
    if not parsed:
        parsed = _fallback_parse_intent(clean_text, store_price_unit=price_unit)

    intent = str(parsed.get("intent") or "help")
    product_query = parsed.get("product_query")
    qty = parsed.get("quantity")
    sale_price = parsed.get("sale_price")
    purchase_price = parsed.get("purchase_price")
    reply = str(parsed.get("reply") or "").strip()

    matched = (
        _match_store_items(db, context.store.id, str(product_query), include_purchase_price=can_view_purchase)
        if product_query
        else []
    )
    requires_confirmation = False
    preview: dict[str, Any] | None = None
    data: dict[str, Any] = {"price_display_unit": price_unit}

    if intent == "low_stock_report":
        all_items = list(
            db.scalars(
                select(InventoryItem)
                .options(joinedload(InventoryItem.catalog_product))
                .where(
                    InventoryItem.store_id == context.store.id,
                    InventoryItem.deleted_at.is_(None),
                    InventoryItem.is_hidden.is_(False),
                    (
                        (InventoryItem.quantity == 0)
                        | (
                            (InventoryItem.low_stock_threshold > 0)
                            & (InventoryItem.quantity <= InventoryItem.low_stock_threshold)
                        )
                    ),
                )
                .order_by(InventoryItem.quantity.asc(), InventoryItem.id.desc())
            )
        )
        out_count = sum(1 for it in all_items if int(it.quantity) == 0)
        low_count = len(all_items) - out_count
        low_list = [
            {
                "item_id": it.id,
                "name": _display_name(it),
                "quantity": int(it.quantity),
                "low_stock_threshold": int(it.low_stock_threshold or 0),
                "status": "out_of_stock" if int(it.quantity) == 0 else "low_stock",
            }
            for it in all_items[:20]
        ]
        data["low_stock_items"] = low_list
        data["low_stock_total"] = len(all_items)
        data["out_of_stock_total"] = out_count
        if all_items:
            reply = (
                f"در «{context.store.name}» مجموعاً {format_fa_number(len(all_items))} کالا نیازمند تأمین است "
                f"({format_fa_number(out_count)} ناموجود و {format_fa_number(low_count)} کم‌موجود)."
            )
        else:
            reply = f"عالی! در «{context.store.name}» هیچ کالای کم‌موجود یا ناموجودی وجود ندارد."

    elif intent == "inventory_summary":
        all_active = list(
            db.scalars(
                select(InventoryItem).where(
                    InventoryItem.store_id == context.store.id,
                    InventoryItem.deleted_at.is_(None),
                    InventoryItem.is_hidden.is_(False),
                )
            )
        )
        total_items = len(all_active)
        total_units = sum(int(it.quantity or 0) for it in all_active)
        out_count = sum(1 for it in all_active if int(it.quantity or 0) == 0)
        low_count = sum(
            1 for it in all_active
            if int(it.quantity or 0) > 0 and int(it.low_stock_threshold or 0) > 0 and int(it.quantity) <= int(it.low_stock_threshold)
        )
        total_sale_val = sum(
            int(it.quantity or 0) * int(it.sale_price if it.sale_price is not None else (it.price or 0))
            for it in all_active
        )
        total_purchase_val = (
            sum(int(it.quantity or 0) * int(it.purchase_price or 0) for it in all_active)
            if can_view_purchase
            else None
        )
        data["summary"] = {
            "total_items": total_items,
            "total_units": total_units,
            "out_of_stock_count": out_count,
            "low_stock_count": low_count,
            "total_sale_value_toman": total_sale_val,
            "total_purchase_value_toman": total_purchase_val,
        }
        reply = (
            f"گزارش کلی «{context.store.name}»: {format_fa_number(total_items)} قلم کالا "
            f"با مجموع {format_fa_number(total_units)} عدد موجودی "
            f"(ارزش فروش کل: {format_money(total_sale_val, price_unit)}؛ "
            f"{format_fa_number(out_count)} ناموجود و {format_fa_number(low_count)} کم‌موجود)."
        )

    elif intent == "sales_summary":
        if StorePermission.INVOICES_VIEW.value not in permissions:
            reply = "دسترسی مشاهده فاکتورها برای حساب شما فعال نیست."
        else:
            now_tehran = datetime.now(TEHRAN_TZ)
            day_start_utc = now_tehran.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
            today_invoices = list(
                db.scalars(
                    select(Invoice).where(
                        Invoice.store_id == context.store.id,
                        Invoice.status == "posted",
                        Invoice.posted_at >= day_start_utc,
                    )
                )
            )
            sales = [inv for inv in today_invoices if inv.invoice_type == "sale"]
            purchases = [inv for inv in today_invoices if inv.invoice_type == "purchase"]
            sale_total = sum(int(inv.total_amount or 0) for inv in sales)
            purchase_total = sum(int(inv.total_amount or 0) for inv in purchases) if can_view_purchase else None
            data["sales_summary"] = {
                "sale_count": len(sales),
                "sale_total_toman": sale_total,
                "purchase_count": len(purchases),
                "purchase_total_toman": purchase_total,
            }
            if sales or purchases:
                parts = [
                    f"امروز در «{context.store.name}» {format_fa_number(len(sales))} فاکتور فروش "
                    f"به مبلغ {format_money(sale_total, price_unit)}"
                ]
                if purchases:
                    buy_part = (
                        f" و {format_fa_number(len(purchases))} فاکتور خرید به مبلغ {format_money(purchase_total, price_unit)}"
                        if purchase_total is not None
                        else f" و {format_fa_number(len(purchases))} فاکتور خرید"
                    )
                    parts.append(buy_part)
                reply = "".join(parts) + " ثبت شده است."
            else:
                reply = f"امروز هنوز هیچ فاکتور خرید یا فروشی در «{context.store.name}» ثبت نشده است."

    elif intent == "branches_summary":
        memberships = list(
            db.scalars(
                select(StoreMembership).where(
                    StoreMembership.user_id == current_user.id,
                    StoreMembership.status == "active",
                )
            )
        )
        data["branch_count"] = len(memberships)
        reply = f"شما به {format_fa_number(len(memberships))} فروشگاه/پروفایل فعال دسترسی دارید. فروشگاه جاری: «{context.store.name}»."

    elif intent in {"check_stock", "search_product"}:
        matched = _match_store_items(db, context.store.id, product_query, include_purchase_price=can_view_purchase)
        if matched:
            first = matched[0]
            price_str = f" • قیمت فروش: {format_money(first['sale_price'], price_unit)}" if first["sale_price"] else ""
            reply = f"موجودی «{first['name']}»: {format_fa_number(first['quantity'])} عدد{price_str}."
            if len(matched) > 1:
                reply += f" ({format_fa_number(len(matched) - 1)} کالای مشابه دیگر نیز پیدا شد.)"
        else:
            reply = f"کالایی مطابق «{product_query or clean_text}» در «{context.store.name}» پیدا نشد."

    elif intent == "create_product":
        clean_name = str(product_query or "").strip()
        if not clean_name:
            reply = "لطفاً نام کالای جدید را هم بگویید؛ مثلاً: «کالای جدید فیلتر روغن پراید ۱۰ عدد قیمت فروش ۱۵۰ هزار تومان»."
        else:
            requires_confirmation = True
            safe_qty = max(0, int(qty)) if qty is not None else 0
            safe_sale = int(sale_price) if sale_price is not None and int(sale_price) >= 0 else None
            safe_buy = int(purchase_price) if (purchase_price is not None and int(purchase_price) >= 0 and can_view_purchase) else None
            preview = {
                "action": "create_product",
                "item_id": None,
                "product_name": clean_name[:120],
                "current_quantity": 0,
                "quantity": safe_qty,
                "current_sale_price": 0,
                "sale_price": safe_sale,
                "current_purchase_price": None,
                "purchase_price": safe_buy,
            }
            price_txt = f" با قیمت فروش {format_money(safe_sale, price_unit)}" if safe_sale is not None else ""
            reply = f"آیا تأیید می‌کنید کالای جدید «{clean_name}» با موجودی {format_fa_number(safe_qty)} عدد{price_txt} در انبار ثبت شود؟"

    elif intent in {"stock_in", "stock_out", "update_price"}:
        if not matched:
            reply = f"برای اجرای دستور، کالای «{product_query or ''}» در انبار «{context.store.name}» پیدا نشد."
        else:
            target = matched[0]
            if intent == "update_price" and sale_price is None and purchase_price is None:
                reply = f"لطفاً مبلغ جدید را برای «{target['name']}» مشخص کنید (مثلاً ۲۵۰ هزار تومان)."
            else:
                requires_confirmation = True
                req_qty = int(qty) if qty and int(qty) > 0 else (1 if intent in {"stock_in", "stock_out"} else None)
                preview = {
                    "action": intent,
                    "item_id": target["item_id"],
                    "product_name": target["name"],
                    "current_quantity": target["quantity"],
                    "quantity": req_qty,
                    "current_sale_price": target["sale_price"],
                    "sale_price": int(sale_price) if sale_price is not None and int(sale_price) >= 0 else None,
                    "current_purchase_price": target["purchase_price"],
                    "purchase_price": int(purchase_price) if (purchase_price is not None and int(purchase_price) >= 0) else None,
                }
                if intent == "stock_in":
                    after_q = target["quantity"] + (req_qty or 0)
                    reply = (
                        f"آیا تأیید می‌کنید {format_fa_number(req_qty)} عدد به «{target['name']}» اضافه شود؟ "
                        f"(موجودی: {format_fa_number(target['quantity'])} ← {format_fa_number(after_q)})"
                    )
                elif intent == "stock_out":
                    after_q = target["quantity"] - (req_qty or 0)
                    if after_q < 0:
                        reply = (
                            f"هشدار: موجودی فعلی «{target['name']}» فقط {format_fa_number(target['quantity'])} عدد است "
                            f"و امکان کسر {format_fa_number(req_qty)} عدد وجود ندارد. می‌توانید تعداد را در کادر زیر اصلاح کنید."
                        )
                    else:
                        reply = (
                            f"آیا تأیید می‌کنید {format_fa_number(req_qty)} عدد از «{target['name']}» کسر شود؟ "
                            f"(موجودی: {format_fa_number(target['quantity'])} ← {format_fa_number(after_q)})"
                        )
                else:
                    price_parts = []
                    if preview["sale_price"] is not None:
                        price_parts.append(f"فروش {format_money(preview['sale_price'], price_unit)}")
                    if preview["purchase_price"] is not None:
                        price_parts.append(f"خرید {format_money(preview['purchase_price'], price_unit)}")
                    reply = f"آیا تأیید می‌کنید قیمت «{target['name']}» به {' و '.join(price_parts)} تغییر کند؟"

    try:
        record_app_log(
            db,
            level="info",
            source="voice",
            event="voice.command",
            message=f"🎙️ دستیار صوتی [{intent}/{source}]: {clean_text[:200]}",
            user_id=current_user.id,
            store_id=context.store.id,
            path="/api/voice/command",
            status_code=200,
            details={"intent": intent, "source": source, "requires_confirmation": requires_confirmation},
            ip_address=request.client.host if request and request.client else None,
            user_agent=request.headers.get("user-agent") if request else None,
            notify_telegram=False,
        )
    except Exception:
        pass

    return {
        "transcript": clean_text,
        "intent": intent,
        "source": source,
        "reply": reply,
        "store_id": context.store.id,
        "store_name": context.store.name,
        "price_display_unit": price_unit,
        "requires_confirmation": requires_confirmation,
        "preview": preview,
        "matched_products": matched,
        "data": data,
    }


def execute_voice_action(
    db: Session,
    context: StoreContext,
    current_user: User,
    *,
    action: str,
    item_id: int | None = None,
    product_name: str | None = None,
    quantity: int | None = None,
    sale_price: int | None = None,
    purchase_price: int | None = None,
    request: Request | None = None,
) -> dict[str, Any]:
    if action not in {"stock_in", "stock_out", "update_price", "create_product"}:
        raise HTTPException(status_code=422, detail="VOICE_ACTION_INVALID")

    # 1) Subscription entitlement check
    if not is_admin(current_user):
        entitlement = entitlement_for_user(db, current_user)
        if not entitlement["capabilities"].get("inventory.write", False):
            detail = "ENTITLEMENT_EXPIRED" if entitlement["status"] == "expired" else "CAPABILITY_REQUIRED:inventory.write"
            raise HTTPException(status_code=403, detail=detail)

    # 2) Granular store RBAC check
    permissions = effective_permissions(context)
    if action == "create_product":
        if StorePermission.PRODUCTS_CREATE.value not in permissions:
            raise HTTPException(status_code=403, detail="VOICE_ACTION_FORBIDDEN")
        if purchase_price is not None and StorePermission.PURCHASE_PRICE_CHANGE.value not in permissions:
            raise HTTPException(status_code=403, detail="VOICE_ACTION_FORBIDDEN")
    elif action in {"stock_in", "stock_out"}:
        if StorePermission.QUANTITY_CHANGE.value not in permissions:
            raise HTTPException(status_code=403, detail="VOICE_ACTION_FORBIDDEN")
    elif action == "update_price":
        if sale_price is not None and StorePermission.SALE_PRICE_CHANGE.value not in permissions:
            raise HTTPException(status_code=403, detail="VOICE_ACTION_FORBIDDEN")
        if purchase_price is not None and StorePermission.PURCHASE_PRICE_CHANGE.value not in permissions:
            raise HTTPException(status_code=403, detail="VOICE_ACTION_FORBIDDEN")

    now = datetime.now(timezone.utc)
    price_unit = getattr(context.store, "price_display_unit", "TOMAN") or "TOMAN"

    # 3) Create new product via voice
    if action == "create_product":
        clean_name = normalize_persian_text(product_name or "").strip()[:120]
        if not clean_name:
            raise HTTPException(status_code=422, detail="PRODUCT_NAME_REQUIRED")
        init_qty = int(quantity or 0)
        if init_qty < 0 or init_qty > MAX_PRODUCT_QUANTITY:
            raise HTTPException(status_code=422, detail=PRODUCT_QUANTITY_LIMIT_ERROR if init_qty > MAX_PRODUCT_QUANTITY else "QUANTITY_INVALID")
        if sale_price is not None and sale_price < 0:
            raise HTTPException(status_code=422, detail="PRICE_INVALID")
        if purchase_price is not None and purchase_price < 0:
            raise HTTPException(status_code=422, detail="PRICE_INVALID")

        store = db.scalar(select(Store).where(Store.id == context.store.id).with_for_update())
        if store is None:
            raise HTTPException(status_code=404, detail="STORE_NOT_FOUND")
        if not is_admin(current_user):
            limit = locked_inventory_capacity(db, current_user)
            count = db.scalar(
                select(func.count(InventoryItem.id)).where(
                    InventoryItem.store_id == store.id,
                    InventoryItem.deleted_at.is_(None),
                )
            ) or 0
            if limit is not None and count >= limit:
                raise HTTPException(status_code=403, detail="INVENTORY_LIMIT_REACHED")

        industry_id = store.industry_id or current_user.industry_id
        if industry_id is None:
            raise HTTPException(status_code=400, detail="INDUSTRY_REQUIRED")
        category = ensure_system_default_category(db, store)
        catalog = CatalogProduct(
            industry_id=industry_id,
            name=clean_name,
            is_shared=False,
        )
        db.add(catalog)
        db.flush()
        effective_sale = int(sale_price) if sale_price is not None else None
        item = InventoryItem(
            store_id=store.id,
            catalog_product_id=catalog.id,
            custom_label=clean_name,
            quantity=init_qty,
            price=effective_sale or 0,
            sale_price=effective_sale,
            purchase_price=int(purchase_price) if purchase_price is not None else None,
            category_id=category.id if category else None,
            user_id=store.owner_user_id,
            is_catalog_backed=False,
            version=1,
        )
        db.add(item)
        db.flush()
        if store.taxonomy_version == active_taxonomy_version() and category and category.code and category.sector_code:
            issue_internal_barcode(db, store, item, category)
        if init_qty > 0:
            db.add(
                InventoryTransaction(
                    store_id=store.id,
                    actor_user_id=current_user.id,
                    user_id=store.owner_user_id,
                    inventory_item_id=item.id,
                    type="stock_in",
                    quantity=init_qty,
                    before_quantity=0,
                    after_quantity=init_qty,
                    note="ثبت اولیه از طریق دستیار صوتی",
                )
            )
        store.has_historical_inventory_usage = True
        db.refresh(item)
        sync_payload = _serialize_sync_product(item)
        db.add(
            SyncChange(
                store_id=store.id,
                actor_user_id=current_user.id,
                user_id=store.owner_user_id,
                entity="product",
                entity_id=item.id,
                operation="UPSERT",
                payload=json.dumps(sync_payload, ensure_ascii=False, default=str),
            )
        )
        record_store_activity(
            db,
            current_user,
            action="voice.product.created",
            target_entity="product",
            target_id=item.id,
            after={"name": clean_name, "quantity": init_qty, "sale_price": effective_sale, "purchase_price": item.purchase_price},
        )
        db.commit()
        db.refresh(item)
        log_product_created(db, current_user, item, path="/api/voice/execute", request=request)
        reply = f"انجام شد: کالای جدید «{clean_name}» با موجودی {format_fa_number(init_qty)} عدد ثبت شد."
        return {
            "ok": True,
            "reply": reply,
            "item_id": item.id,
            "product_name": clean_name,
            "quantity": int(item.quantity),
            "sale_price": int(item.sale_price or 0),
            "purchase_price": int(item.purchase_price or 0) if StorePermission.PURCHASE_PRICE_VIEW.value in permissions else None,
        }

    # 4) Existing item mutation (stock_in / stock_out / update_price)
    if not item_id or item_id <= 0:
        raise HTTPException(status_code=422, detail="ITEM_ID_REQUIRED")

    item = db.scalar(
        select(InventoryItem)
        .options(
            joinedload(InventoryItem.catalog_product),
            joinedload(InventoryItem.media_asset),
            selectinload(InventoryItem.labels),
        )
        .where(
            InventoryItem.id == item_id,
            InventoryItem.store_id == context.store.id,
            InventoryItem.deleted_at.is_(None),
        )
        .with_for_update(of=InventoryItem)
    )
    if item is None:
        raise HTTPException(status_code=404, detail="PRODUCT_NOT_FOUND")

    before_snap = snapshot_product(db, item)
    resolved_name = _display_name(item)

    if action in {"stock_in", "stock_out"}:
        if quantity is None or quantity <= 0:
            raise HTTPException(status_code=422, detail="QUANTITY_INVALID")
        before = int(item.quantity)
        delta = int(quantity) if action == "stock_in" else -int(quantity)
        after = before + delta
        if after < 0:
            raise HTTPException(status_code=409, detail="INSUFFICIENT_STOCK")
        if after > MAX_PRODUCT_QUANTITY:
            raise HTTPException(status_code=422, detail=PRODUCT_QUANTITY_LIMIT_ERROR)
        item.quantity = after
        item.version = (item.version or 1) + 1
        item.updated_at = now
        db.add(
            InventoryMovement(
                store_id=context.store.id,
                product_id=item.id,
                actor_user_id=current_user.id,
                actor_membership_id=context.membership.id,
                operation_id=f"voice-{uuid4().hex}",
                kind="receive" if delta > 0 else "issue",
                delta=delta,
                scan_source="voice",
                scan_quantity=abs(delta),
                before_quantity=before,
                after_quantity=after,
            )
        )
        db.add(
            InventoryTransaction(
                store_id=context.store.id,
                actor_user_id=current_user.id,
                user_id=context.store.owner_user_id,
                inventory_item_id=item.id,
                type="stock_in" if delta > 0 else "stock_out",
                quantity=abs(delta),
                before_quantity=before,
                after_quantity=after,
                note="ثبت‌شده از طریق دستیار صوتی",
            )
        )
        reply = (
            f"انجام شد: {format_fa_number(abs(delta))} عدد به «{resolved_name}» اضافه شد. موجودی جدید: {format_fa_number(after)} عدد."
            if delta > 0
            else f"انجام شد: {format_fa_number(abs(delta))} عدد از «{resolved_name}» کسر شد. موجودی جدید: {format_fa_number(after)} عدد."
        )
    else:
        if sale_price is None and purchase_price is None:
            raise HTTPException(status_code=422, detail="PRICE_REQUIRED")
        if sale_price is not None:
            if sale_price < 0:
                raise HTTPException(status_code=422, detail="PRICE_INVALID")
            item.sale_price = int(sale_price)
            item.price = int(sale_price)
        if purchase_price is not None:
            if purchase_price < 0:
                raise HTTPException(status_code=422, detail="PRICE_INVALID")
            item.purchase_price = int(purchase_price)
        item.version = (item.version or 1) + 1
        item.updated_at = now
        parts = []
        if sale_price is not None:
            parts.append(f"فروش {format_money(int(sale_price), price_unit)}")
        if purchase_price is not None:
            parts.append(f"خرید {format_money(int(purchase_price), price_unit)}")
        reply = f"قیمت «{resolved_name}» به {' و '.join(parts)} به‌روزرسانی شد."

    db.flush()
    after_snap = snapshot_product(db, item)
    sync_payload = _serialize_sync_product(item)
    db.add(
        SyncChange(
            store_id=context.store.id,
            actor_user_id=current_user.id,
            user_id=context.store.owner_user_id,
            entity="product",
            entity_id=item.id,
            operation="UPSERT",
            payload=json.dumps(sync_payload, ensure_ascii=False, default=str),
        )
    )
    record_store_activity(
        db,
        current_user,
        action=f"voice.{action}",
        target_entity="product",
        target_id=item.id,
        before=before_snap,
        after=after_snap,
    )
    db.commit()
    db.refresh(item)
    log_product_updated(
        db,
        current_user,
        before_snap,
        item,
        path="/api/voice/execute",
        request=request,
        title="🎙️ ویرایش کالا با دستیار صوتی",
    )
    return {
        "ok": True,
        "reply": reply,
        "item_id": item.id,
        "product_name": resolved_name,
        "quantity": int(item.quantity),
        "sale_price": int(item.sale_price if item.sale_price is not None else item.price or 0),
        "purchase_price": int(item.purchase_price or 0) if StorePermission.PURCHASE_PRICE_VIEW.value in permissions else None,
    }
