"""Persian Voice Assistant service powered by DongiGPT STT & Chat APIs.

Design principles (aligned with ShagerdApp voice UX & Tanzim invariants):
1. All queries and mutations are strictly scoped to the authenticated active store.
2. Mutating commands (`stock_in`, `stock_out`, `update_price`) NEVER auto-execute:
   they return an explicit preview requiring user confirmation via `/voice/execute`.
3. Works seamlessly with DongiGPT `/api/v1/public/transcribe` + `/api/v1/public/chat`,
   with a fast deterministic Persian fallback parser when DongiGPT is unreachable.
"""
from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from ..config import settings
from ..models import InventoryItem, InventoryMovement, StoreMembership, SyncChange, User
from .catalog_product_service import inventory_record
from .ocr_service import latin_digits, normalize_persian_text
from .store_service import StoreContext

logger = logging.getLogger("tanzim.voice")

_WORD_NUMBERS: dict[str, int] = {
    "یک": 1, "یه": 1, "دو": 2, "سه": 3, "چهار": 4, "پنج": 5,
    "شش": 6, "شیش": 6, "هفت": 7, "هشت": 8, "نه": 9, "ده": 10,
    "یازده": 11, "دوازده": 12, "پانزده": 15, "بیست": 20, "سی": 30,
    "چهل": 40, "پنجاه": 50, "صد": 100,
}

_SYSTEM_PROMPT = """شما دستیار صوتی فارسی سامانه انبارداری «تنظیم» هستید.
وظیفه شما تبدیل جمله صوتی کاربر به یک JSON معتبر با ساختار زیر است (فقط JSON خالص، بدون markdown):
{
  "intent": "search_product" | "check_stock" | "low_stock_report" | "stock_in" | "stock_out" | "update_price" | "branches_summary" | "help",
  "product_query": "نام کالا در صورت وجود یا null",
  "quantity": عدد صحیح مثبت در صورت وجود یا null,
  "sale_price": قیمت فروش به تومان (عدد صحیح) در صورت وجود یا null,
  "purchase_price": قیمت خرید به تومان (عدد صحیح) در صورت وجود یا null,
  "reply": "پاسخ کوتاه، صمیمی و دقیق فارسی"
}
قوانین:
- برای جملاتی مثل «۵ تا به لنت اضافه کن» یا «ورود ۱۰ عدد شمع» intent = stock_in است.
- برای «۳ تا فروختم» یا «خروج ۲ تا روغن» یا «کم کن» intent = stock_out است.
- برای «قیمت X را بکن 250 هزار تومان» intent = update_price است (هزار=×1000، میلیون=×1000000).
- برای «موجودی X چقدره» intent = check_stock است.
- برای «کالاهای کم‌موجود یا ناموجود» intent = low_stock_report است.
- برای «وضعیت شعبه‌ها» یا «گزارش شعب» intent = branches_summary است.
- فقط JSON معتبر برگردانید."""


def _dongi_headers(extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {"Accept": "application/json"}
    if settings.DONGI_OCR_TOKEN:
        headers["Authorization"] = f"Bearer {settings.DONGI_OCR_TOKEN}"
    if extra:
        headers.update(extra)
    return headers


def transcribe_audio_via_dongigpt(
    audio_bytes: bytes,
    filename: str = "voice.webm",
    mime: str = "audio/webm",
    language: str = "fa",
) -> dict[str, Any]:
    if not audio_bytes or len(audio_bytes) < 200:
        return {"ok": True, "text": "", "ms": 0, "provider": "empty"}
    if not settings.DONGI_OCR_TOKEN or not settings.DONGI_STT_URL:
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

    req = urllib.request.Request(
        settings.DONGI_STT_URL,
        data=bytes(body),
        headers=_dongi_headers({"Content-Type": f"multipart/form-data; boundary={boundary}"}),
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return {
                "ok": True,
                "text": str(data.get("text") or "").strip(),
                "ms": int(data.get("ms") or 0),
                "provider": "dongigpt",
            }
    except urllib.error.HTTPError as exc:
        logger.warning("DongiGPT STT HTTP error %s", exc.code)
        raise HTTPException(status_code=502, detail="VOICE_STT_FAILED") from exc
    except Exception as exc:
        logger.warning("DongiGPT STT failed: %s", exc)
        raise HTTPException(status_code=502, detail="VOICE_STT_UNAVAILABLE") from exc


def synthesize_speech_via_dongigpt(text: str, voice: str = "alloy") -> bytes:
    if not settings.DONGI_OCR_TOKEN or not settings.DONGI_TTS_URL:
        raise HTTPException(status_code=503, detail="VOICE_TTS_NOT_CONFIGURED")
    payload = json.dumps({"text": text[:1000], "voice": voice}).encode("utf-8")
    req = urllib.request.Request(
        settings.DONGI_TTS_URL,
        data=payload,
        headers=_dongi_headers({"Content-Type": "application/json"}),
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.read()
    except Exception as exc:
        logger.warning("DongiGPT TTS failed: %s", exc)
        raise HTTPException(status_code=502, detail="VOICE_TTS_FAILED") from exc


def _extract_number(text: str) -> int | None:
    norm = latin_digits(text).replace(",", "").replace("،", "")
    m = re.search(r"(\d+)\s*(هزار|میلیون|تومان|ریال)?", norm)
    if m:
        val = int(m.group(1))
        unit = m.group(2) or ""
        if "میلیون" in unit:
            val *= 1_000_000
        elif "هزار" in unit:
            val *= 1_000
        return val
    for word, val in _WORD_NUMBERS.items():
        if re.search(rf"(?:^|\s){word}(?:\s|$)", norm):
            return val
    return None


def _extract_price(text: str) -> int | None:
    norm = latin_digits(text).replace(",", "").replace("،", "")
    m = re.search(r"(\d+(?:\.\d+)?)\s*(میلیون|هزار)\s*(?:تومان|تومن)?", norm)
    if m:
        mult = 1_000_000 if m.group(2) == "میلیون" else 1_000
        return int(float(m.group(1)) * mult)
    m2 = re.search(r"(\d{4,})\s*(?:تومان|تومن|ریال)?", norm)
    if m2:
        return int(m2.group(1))
    return None


def _fallback_parse_intent(text: str) -> dict[str, Any]:
    norm = normalize_persian_text(latin_digits(text))
    low = norm.lower()

    if any(k in low for k in ("کم موجود", "ناموجود", "رو به اتمام", "سفارش", "نیازمند خرید")):
        return {
            "intent": "low_stock_report",
            "product_query": None,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": "گزارش کالاهای کم‌موجود و ناموجود شعبه فعال آماده شد.",
        }

    if any(k in low for k in ("شعبه", "شعب", "چند شعبه")):
        return {
            "intent": "branches_summary",
            "product_query": None,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": "خلاصه وضعیت شعبه‌های شما دریافت شد.",
        }

    if any(k in low for k in ("قیمت", "نرخ")):
        price = _extract_price(norm)
        cleaned = re.sub(r"(قیمت|نرخ|فروش|خرید|را|رو|بکن|کن|تغییر بده|تومان|تومن|ریال|هزار|میلیون|به|\d[\d.,]*)", " ", norm)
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
        cleaned = re.sub(r"(اضافه کن|اضافه|ورود|شارژ|وارد کن|وارد|خریدم|به انبار|به موجودی|موجودی|عدد|تا|دانه|دونه|بسته|کارتن|را|رو|\d+)", " ", norm)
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

    if any(k in low for k in ("کم کن", "خروج", "فروختم", "کسر", "برداشت", "فروش")):
        qty = _extract_number(norm) or 1
        cleaned = re.sub(r"(کم کن|خروج|فروختم|کسر کن|کسر|برداشت|فروش|از انبار|از موجودی|موجودی|عدد|تا|دانه|دونه|بسته|کارتن|را|رو|\d+)", " ", norm)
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
        cleaned = re.sub(r"(موجودی|چند تا|چقدر|داریم|جستجو|پیدا کن|پیدا|کالا|محصول|رو|را|است|هست|؟|\?)", " ", norm)
        query = re.sub(r"\s+", " ", cleaned).strip() or None
        return {
            "intent": "check_stock" if query else "search_product",
            "product_query": query,
            "quantity": None,
            "sale_price": None,
            "purchase_price": None,
            "reply": f"نتیجه بررسی موجودی برای «{query or 'همه کالاها'}»",
        }

    return {
        "intent": "help",
        "product_query": norm if len(norm) >= 2 else None,
        "quantity": None,
        "sale_price": None,
        "purchase_price": None,
        "reply": "می‌توانید بگویید: «موجودی کالای نمونه ۱ چقدره؟»، «۵ تا به کالای نمونه ۱ اضافه کن»، «کالاهای کم‌موجود» یا «وضعیت شعبه‌ها».",
    }


def _call_dongigpt_intent(text: str, store_name: str, sample_names: list[str]) -> dict[str, Any] | None:
    if not settings.DONGI_OCR_TOKEN or not settings.DONGI_CHAT_URL:
        return None
    context_line = f"شعبه فعال: {store_name}\nنمونه کالاهای موجود: {', '.join(sample_names[:20])}"
    payload = json.dumps({
        "messages": [
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user", "content": f"{context_line}\n\nجمله کاربر: {text}"},
        ],
        "temperature": 0.1,
        "max_tokens": 350,
    }).encode("utf-8")
    req = urllib.request.Request(
        settings.DONGI_CHAT_URL,
        data=payload,
        headers=_dongi_headers({"Content-Type": "application/json"}),
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=18) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            raw = (
                data.get("text")
                or data.get("content")
                or (data.get("choices") or [{}])[0].get("message", {}).get("content")
                or ""
            )
            if not raw:
                return None
            # Strip markdown code fences if present
            raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", str(raw).strip())
            m = re.search(r"\{[\s\S]*\}", raw)
            if not m:
                return None
            parsed = json.loads(m.group(0))
            if not isinstance(parsed, dict) or not parsed.get("intent"):
                return None
            return parsed
    except Exception as exc:
        logger.info("DongiGPT voice intent fallback triggered: %s", exc)
        return None


def _match_store_items(db: Session, store_id: int, query: str | None) -> list[dict[str, Any]]:
    stmt = (
        select(InventoryItem)
        .options(joinedload(InventoryItem.catalog_product))
        .where(
            InventoryItem.store_id == store_id,
            InventoryItem.deleted_at.is_(None),
        )
        .order_by(InventoryItem.id.desc())
        .limit(200)
    )
    items = list(db.scalars(stmt))
    norm_q = normalize_persian_text(latin_digits(query or "")).lower()

    results: list[tuple[int, InventoryItem]] = []
    for item in items:
        name = item.catalog_product.name if item.catalog_product else ""
        norm_name = normalize_persian_text(latin_digits(name)).lower()
        if not norm_q:
            results.append((1, item))
            continue
        if norm_q == norm_name:
            results.append((100, item))
        elif norm_q in norm_name:
            results.append((80, item))
        else:
            q_tokens = [t for t in norm_q.split() if len(t) >= 2]
            if q_tokens:
                hits = sum(1 for t in q_tokens if t in norm_name)
                if hits:
                    results.append((hits * 20, item))

    results.sort(key=lambda pair: (-pair[0], -pair[1].id))
    return [
        {
            "item_id": it.id,
            "name": it.catalog_product.name if it.catalog_product else f"کالا #{it.id}",
            "quantity": int(it.quantity),
            "sale_price": int(it.sale_price if it.sale_price is not None else it.price or 0),
            "purchase_price": int(it.purchase_price or 0),
            "low_stock_threshold": int(it.low_stock_threshold or 0),
        }
        for _, it in results[:8]
    ]


def analyze_voice_command(
    db: Session,
    context: StoreContext,
    current_user: User,
    text: str,
) -> dict[str, Any]:
    clean_text = text.strip()
    if not clean_text:
        raise HTTPException(status_code=422, detail="VOICE_TEXT_EMPTY")

    store_items = _match_store_items(db, context.store.id, None)
    sample_names = [it["name"] for it in store_items[:20]]

    parsed = _call_dongigpt_intent(clean_text, context.store.name, sample_names)
    source = "dongigpt" if parsed else "fallback"
    if not parsed:
        parsed = _fallback_parse_intent(clean_text)

    intent = str(parsed.get("intent") or "help")
    product_query = parsed.get("product_query")
    qty = parsed.get("quantity")
    sale_price = parsed.get("sale_price")
    purchase_price = parsed.get("purchase_price")
    reply = str(parsed.get("reply") or "").strip()

    matched = _match_store_items(db, context.store.id, product_query) if product_query else []
    requires_confirmation = False
    preview: dict[str, Any] | None = None
    data: dict[str, Any] = {}

    if intent == "low_stock_report":
        all_items = list(
            db.scalars(
                select(InventoryItem)
                .options(joinedload(InventoryItem.catalog_product))
                .where(
                    InventoryItem.store_id == context.store.id,
                    InventoryItem.deleted_at.is_(None),
                    InventoryItem.quantity <= InventoryItem.low_stock_threshold,
                )
                .order_by(InventoryItem.quantity.asc())
                .limit(20)
            )
        )
        low_list = [
            {
                "item_id": it.id,
                "name": it.catalog_product.name if it.catalog_product else f"کالا #{it.id}",
                "quantity": int(it.quantity),
                "low_stock_threshold": int(it.low_stock_threshold or 0),
            }
            for it in all_items
        ]
        data["low_stock_items"] = low_list
        if low_list:
            reply = f"{len(low_list)} کالا در شعبه «{context.store.name}» کم‌موجود یا ناموجود است."
        else:
            reply = f"در شعبه «{context.store.name}» هیچ کالای کم‌موجودی وجود ندارد."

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
        reply = f"شما هم‌اکنون به {len(memberships)} شعبه فعال دسترسی دارید. شعبه جاری: «{context.store.name}»."

    elif intent in {"check_stock", "search_product"}:
        matched = _match_store_items(db, context.store.id, product_query)
        if matched:
            first = matched[0]
            reply = f"موجودی «{first['name']}» در {context.store.name}: {first['quantity']} عدد."
        else:
            reply = f"کالایی مطابق «{product_query or clean_text}» در این شعبه پیدا نشد."

    elif intent in {"stock_in", "stock_out", "update_price"}:
        if not matched:
            reply = f"برای اجرای دستور، کالای «{product_query or ''}» در شعبه فعال پیدا نشد."
        else:
            target = matched[0]
            requires_confirmation = True
            preview = {
                "action": intent,
                "item_id": target["item_id"],
                "product_name": target["name"],
                "current_quantity": target["quantity"],
                "quantity": int(qty) if qty and int(qty) > 0 else (1 if intent in {"stock_in", "stock_out"} else None),
                "current_sale_price": target["sale_price"],
                "sale_price": int(sale_price) if sale_price and int(sale_price) > 0 else None,
                "current_purchase_price": target["purchase_price"],
                "purchase_price": int(purchase_price) if purchase_price and int(purchase_price) > 0 else None,
            }
            if intent == "stock_in":
                reply = f"آیا تأیید می‌کنید {preview['quantity']} عدد به موجودی «{target['name']}» اضافه شود؟ (موجودی فعلی: {target['quantity']})"
            elif intent == "stock_out":
                reply = f"آیا تأیید می‌کنید {preview['quantity']} عدد از موجودی «{target['name']}» کسر شود؟ (موجودی فعلی: {target['quantity']})"
            else:
                price_txt = (
                    f"فروش {preview['sale_price']:,} تومان"
                    if preview["sale_price"]
                    else f"خرید {preview['purchase_price']:,} تومان"
                )
                reply = f"آیا تأیید می‌کنید قیمت «{target['name']}» به {price_txt} تغییر کند؟"

    return {
        "transcript": clean_text,
        "intent": intent,
        "source": source,
        "reply": reply,
        "store_id": context.store.id,
        "store_name": context.store.name,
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
    item_id: int,
    quantity: int | None = None,
    sale_price: int | None = None,
    purchase_price: int | None = None,
) -> dict[str, Any]:
    if action not in {"stock_in", "stock_out", "update_price"}:
        raise HTTPException(status_code=422, detail="VOICE_ACTION_INVALID")

    if not context.is_owner:
        needed = "products.price.change" if action == "update_price" else "products.quantity.change"
        if needed not in context.permissions:
            raise HTTPException(status_code=403, detail="VOICE_ACTION_FORBIDDEN")

    item = db.scalar(
        select(InventoryItem)
        .options(joinedload(InventoryItem.catalog_product))
        .where(
            InventoryItem.id == item_id,
            InventoryItem.store_id == context.store.id,
            InventoryItem.deleted_at.is_(None),
        )
        .with_for_update()
    )
    if item is None:
        raise HTTPException(status_code=404, detail="PRODUCT_NOT_FOUND")

    now = datetime.now(timezone.utc)
    product_name = item.catalog_product.name if item.catalog_product else f"کالا #{item.id}"

    if action in {"stock_in", "stock_out"}:
        if quantity is None or quantity <= 0:
            raise HTTPException(status_code=422, detail="QUANTITY_INVALID")
        before = int(item.quantity)
        delta = int(quantity) if action == "stock_in" else -int(quantity)
        after = before + delta
        if after < 0:
            raise HTTPException(status_code=409, detail="INSUFFICIENT_STOCK")
        item.quantity = after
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
        reply = (
            f"انجام شد: {abs(delta)} عدد به «{product_name}» اضافه شد. موجودی جدید: {after}"
            if delta > 0
            else f"انجام شد: {abs(delta)} عدد از «{product_name}» کسر شد. موجودی جدید: {after}"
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
        item.updated_at = now
        reply = f"قیمت «{product_name}» با موفقیت به‌روزرسانی شد."

    db.add(
        SyncChange(
            store_id=context.store.id,
            actor_user_id=current_user.id,
            user_id=context.store.owner_user_id,
            entity="product",
            entity_id=item.id,
            operation="UPSERT",
            payload=json.dumps(inventory_record(item), ensure_ascii=False, default=str),
        )
    )
    db.commit()
    db.refresh(item)
    return {
        "ok": True,
        "reply": reply,
        "item_id": item.id,
        "product_name": product_name,
        "quantity": int(item.quantity),
        "sale_price": int(item.sale_price if item.sale_price is not None else item.price or 0),
        "purchase_price": int(item.purchase_price or 0),
    }
