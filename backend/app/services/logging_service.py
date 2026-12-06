from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
import urllib.request
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from ..config import settings
from ..models import AppLog, Store
from .central_logger_service import (
    OPERATION_COOLDOWN_SECONDS,
    SERVER_ERROR_COOLDOWN_SECONDS,
    detect_device,
    format_activity_message,
    format_fa_number,
    format_tehran_time,
    resolve_ip_location,
    to_fa_digits,
)

logger = logging.getLogger("tanzim.app")

_DEDUPE_LOCK = threading.Lock()
_RECENT_ALERTS: dict[str, tuple[float, int]] = {}

_FIELD_EMOJI_MAP: dict[str, str] = {
    "شماره": "📞",
    "شماره موبایل": "📞",
    "موبایل": "📞",
    "تلفن": "📞",
    "فروشگاه": "🏪",
    "نام فروشگاه": "🏪",
    "مدیر": "👤",
    "نام مدیر": "👤",
    "کاربر": "👤",
    "مشتری": "👤",
    "نقش": "🏷️",
    "نقش ثبت‌شده": "🏷️",
    "کانال": "📡",
    "کانال ارسال": "📡",
    "وضعیت": "👤",
    "مبلغ": "💰",
    "مبلغ کل": "💰",
    "مبلغ خالص پرداختی": "💵",
    "تعداد اقلام": "📦",
    "اقلام خرید": "📦",
    "نحوه پرداخت": "💳",
    "شرکت پخش": "🏢",
    "شماره فاکتور": "📋",
    "شماره سفارش": "📋",
    "پلن": "💎",
    "پیگیری": "🔎",
    "تأییدکننده": "👤",
    "مسیر": "⚠️",
    "صفحه": "🌐",
    "آدرس/صفحه": "📍",
    "پیام خطا": "❌",
    "علت خطا": "⚠️",
    "دستگاه": "📱",
    "موقعیت": "📍",
    "آی‌پی": "🌐",
    "کد معرف": "🎁",
    "زمان پردازش": "⏱️",
    "نسخه اپلیکیشن": "📦",
    "تریس": "🔍",
    "استک": "🥞",
    "ارجاع‌دهنده": "🔗",
    "منبع کمپین": "🎯",
}


def _should_send_alert(dedupe_key: str, cooldown_seconds: float = SERVER_ERROR_COOLDOWN_SECONDS) -> bool:
    now = time.monotonic()
    with _DEDUPE_LOCK:
        expired = [k for k, (ts, _) in _RECENT_ALERTS.items() if now - ts > max(cooldown_seconds * 4, 300.0)]
        for k in expired:
            _RECENT_ALERTS.pop(k, None)
        entry = _RECENT_ALERTS.get(dedupe_key)
        if entry is not None and now - entry[0] < cooldown_seconds:
            _RECENT_ALERTS[dedupe_key] = (entry[0], entry[1] + 1)
            return False
        _RECENT_ALERTS[dedupe_key] = (now, 1)
        return True


def _post_telewhat_sync(text: str, target: str | None = None, relay_url: str | None = None) -> None:
    if settings.ENVIRONMENT == "test" or not settings.TELEWHAT_ENABLED:
        return
    url = relay_url or getattr(settings, "TELEWHAT_RELAY_URL", "http://127.0.0.1:8100/api/send")
    tg_target = target or getattr(settings, "TELEWHAT_TG_TARGET", "-1004353847525")
    if not url or not tg_target:
        return

    payload = json.dumps({
        "to": tg_target,
        "platform": "tg",
        "direct": True,
        "text": text[:3500],
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            resp.read()
    except Exception as exc:
        logger.warning("telewhat relay delivery failed: %s", exc)


def _format_field_line(label: str, val: Any) -> str | None:
    if val is None:
        return None
    raw = str(val).strip()
    if not raw:
        return None
    clean_label = label.strip()
    # If caller already prefixed label with an emoji, keep it; otherwise pick matching emoji
    first_cp = ord(clean_label[0]) if clean_label else 0
    if first_cp > 0x2000:
        return f"{clean_label}: {raw}"
    emoji = _FIELD_EMOJI_MAP.get(clean_label, "📌")
    if isinstance(val, (int, float)) and not isinstance(val, bool) and clean_label in {"مبلغ", "مبلغ کل", "تعداد اقلام"}:
        raw = format_fa_number(val)
    return f"{emoji} {clean_label}: {raw}"


def send_telewhat_alert(
    *,
    level: str,
    source: str,
    event: str,
    message: str,
    user_id: int | None = None,
    store_id: int | None = None,
    request_id: str | None = None,
    path: str | None = None,
    status_code: int | None = None,
    details: dict[str, Any] | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
    dedupe: bool = True,
    target: str | None = None,
    relay_url: str | None = None,
) -> None:
    """Deliver a standardized Persian Activity Logger alert to Telegram via telewhat asynchronously."""
    if settings.ENVIRONMENT == "test":
        return

    is_server_error = level.lower() in {"error", "critical"} or (status_code is not None and status_code >= 500)
    cooldown = SERVER_ERROR_COOLDOWN_SECONDS if is_server_error else OPERATION_COOLDOWN_SECONDS

    if dedupe:
        key_raw = f"{level}:{source}:{event}:{path or ''}:{status_code or ''}:{message[:120]}"
        key = hashlib.sha256(key_raw.encode("utf-8")).hexdigest()[:24]
        if not _should_send_alert(key, cooldown_seconds=cooldown):
            return

    meta: dict[str, Any] = dict(details) if isinstance(details, dict) else {}
    if status_code is not None and "status_code" not in meta:
        meta["status_code"] = status_code
    if request_id and "request_id" not in meta:
        meta["request_id"] = request_id

    category = "server_error" if is_server_error and source != "frontend" else (
        "frontend" if source == "frontend" else "general"
    )
    action = "http_500" if is_server_error and source != "frontend" else event
    now_utc = datetime.now(timezone.utc)

    def _run() -> None:
        loc = resolve_ip_location(ip_address) if ip_address else None
        body = format_activity_message(
            category=category,
            action=action,
            title=message if not is_server_error else "خطای سرور (HTTP 500)",
            message=message,
            level=level,
            store_id=store_id,
            phone=meta.get("phone"),
            ip=ip_address,
            location=loc,
            device=user_agent,
            path=path,
            metadata=meta,
            created_at=now_utc,
        )
        _post_telewhat_sync(body, target, relay_url)

    threading.Thread(target=_run, daemon=True).start()


def send_shagerd_telegram_alert(
    *,
    event_type: str,  # "signup", "login", "otp", "sale", "purchase", "ocr", "payment", "admin", "inventory", "error", "test"
    title: str,
    fields: dict[str, Any],
    level: str = "info",
    dedupe: bool = False,
    target: str | None = None,
    relay_url: str | None = None,
    db: Session | None = None,
    user_id: int | None = None,
    store_id: int | None = None,
    path: str | None = None,
    status_code: int | None = None,
    request_id: str | None = None,
    source: str | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> None:
    """Send standardized Persian emoji-formatted Telegram activity alerts and persist an AppLog row."""
    resolved_source = (source or ("telegram" if event_type == "test" else "backend")).strip()
    store_name: str | None = None
    if db is not None:
        if store_id:
            st = db.get(Store, store_id)
            if st:
                store_name = st.name
        summary_parts = [f"{k}: {v}" for k, v in fields.items() if v is not None and str(v).strip()]
        record_app_log(
            db,
            level=level,
            source=resolved_source,
            event=event_type,
            message=f"{title} — {' | '.join(summary_parts[:4])}"[:4000],
            user_id=user_id,
            store_id=store_id,
            request_id=request_id,
            path=path,
            status_code=status_code,
            details=fields,
            ip_address=ip_address,
            user_agent=user_agent,
            notify_telegram=False,
        )

    if settings.ENVIRONMENT == "test":
        return

    if db is not None:
        try:
            from .platform_config_service import get_platform_config
            cfg = get_platform_config(db)
            if event_type != "test" and not cfg.get("telewhat_alerts_enabled", True):
                return
            if not target and cfg.get("telewhat_target"):
                target = str(cfg["telewhat_target"])
            if not relay_url and cfg.get("telewhat_relay_url"):
                relay_url = str(cfg["telewhat_relay_url"])
        except Exception:
            pass

    is_err = event_type.lower() == "error" or level.lower() in {"error", "critical"}
    if dedupe:
        key_raw = f"shagerd:{event_type}:{title}:{path or ''}:{status_code or ''}"
        key = hashlib.sha256(key_raw.encode("utf-8")).hexdigest()[:24]
        cooldown = SERVER_ERROR_COOLDOWN_SECONDS if is_err else OPERATION_COOLDOWN_SECONDS
        if not _should_send_alert(key, cooldown_seconds=cooldown):
            return

    icons = {
        "signup": "🎉",
        "register": "🎉",
        "login": "🔑",
        "otp": "📲",
        "sale": "🛒",
        "purchase": "📥",
        "ocr": "📷",
        "ai_chat": "🤖",
        "admin": "🛡️",
        "inventory": "📦",
        "error": "🚨",
        "client_error": "⚠️",
        "test": "🔔",
        "payment": "💳",
    }
    icon = icons.get(event_type.lower(), "📢")
    now_utc = datetime.now(timezone.utc)
    clean_title = title.strip()
    header = clean_title if (clean_title and ord(clean_title[0]) > 0x2000) else f"{icon} {clean_title}"

    ip_val = ip_address or fields.get("آی‌پی") or fields.get("ip")
    ua_val = user_agent or fields.get("دستگاه") or fields.get("ua")

    def _run() -> None:
        lines = [header]
        if store_name and "فروشگاه" not in fields and "نام فروشگاه" not in fields:
            lines.append(f"🏪 فروشگاه: {store_name}")
        for label, val in fields.items():
            if label in {"سورس", "ip", "ua"}:
                continue
            formatted = _format_field_line(label, val)
            if formatted:
                lines.append(formatted)
        if ua_val and "دستگاه" not in fields:
            dev = detect_device(str(ua_val))
            if dev:
                lines.append(f"📱 دستگاه: {dev}")
        if ip_val and "موقعیت" not in fields:
            loc = resolve_ip_location(str(ip_val))
            if loc:
                lines.append(f"📍 موقعیت: {loc}")
        if ip_val and "آی‌پی" not in fields:
            lines.append(f"🌐 آی‌پی: {ip_val}")
        lines.append(f"⏰ ساعت: {format_tehran_time(now_utc)}")
        _post_telewhat_sync("\n".join(lines), target, relay_url)

    threading.Thread(target=_run, daemon=True).start()


def record_app_log(
    db: Session | None,
    *,
    level: str,
    source: str,
    event: str,
    message: str,
    user_id: int | None = None,
    store_id: int | None = None,
    request_id: str | None = None,
    path: str | None = None,
    status_code: int | None = None,
    details: dict[str, Any] | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
    notify_telegram: bool = False,
    dedupe_telegram: bool = True,
) -> AppLog | None:
    """Persist an application log record and optionally forward it to Telegram via telewhat."""
    clean_level = (level or "info").strip().lower()[:20]
    clean_source = (source or "backend").strip().lower()[:32]
    clean_event = (event or "event").strip()[:80]
    clean_message = (message or "").strip()[:4000] or clean_event

    log_fn = logger.error if clean_level in {"error", "critical"} else logger.warning if clean_level in {"warn", "warning"} else logger.info
    log_fn(
        "[%s/%s] %s | user=%s store=%s path=%s status=%s req=%s",
        clean_source,
        clean_event,
        clean_message,
        user_id,
        store_id,
        path,
        status_code,
        request_id,
    )

    row: AppLog | None = None
    if db is not None:
        try:
            row = AppLog(
                created_at=datetime.now(timezone.utc),
                level=clean_level,
                source=clean_source,
                event=clean_event,
                user_id=user_id,
                store_id=store_id,
                request_id=request_id[:64] if request_id else None,
                path=path[:255] if path else None,
                status_code=status_code,
                message=clean_message,
                details_json=json.dumps(details, ensure_ascii=False) if details else None,
                ip_address=ip_address[:64] if ip_address else None,
                user_agent=user_agent[:512] if user_agent else None,
            )
            db.add(row)
            db.commit()
        except Exception as exc:
            logger.debug("Failed to persist AppLog row: %s", exc)
            try:
                db.rollback()
            except Exception:
                pass
            row = None

    if notify_telegram:
        send_telewhat_alert(
            level=clean_level,
            source=clean_source,
            event=clean_event,
            message=clean_message,
            user_id=user_id,
            store_id=store_id,
            request_id=request_id,
            path=path,
            status_code=status_code,
            details=details,
            ip_address=ip_address,
            user_agent=user_agent,
            dedupe=dedupe_telegram,
        )
    return row
