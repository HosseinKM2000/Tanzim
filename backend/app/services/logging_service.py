from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
import urllib.request
from datetime import datetime, timezone, timedelta
from typing import Any

from sqlalchemy.orm import Session

from ..config import settings
from ..models import AppLog

logger = logging.getLogger("tanzim.app")

_DEDUPE_LOCK = threading.Lock()
_RECENT_ALERTS: dict[str, float] = {}
_DEDUPE_WINDOW_SECONDS = 60.0

_LEVEL_EMOJI = {
    "critical": "🔴 بحرانی (CRITICAL)",
    "error": "🚨 خطای سرور (ERROR)",
    "warn": "⚠️ هشدار (WARNING)",
    "warning": "⚠️ هشدار (WARNING)",
    "info": "ℹ️ اطلاع (INFO)",
}

TEHRAN_TZ = timezone(timedelta(hours=3, minutes=30))


def _now_tehran_str() -> str:
    now_tehran = datetime.now(TEHRAN_TZ)
    return now_tehran.strftime("%Y-%m-%d %H:%M:%S (ایران)")


def _should_send_alert(dedupe_key: str, cooldown_seconds: float = _DEDUPE_WINDOW_SECONDS) -> bool:
    now = time.monotonic()
    with _DEDUPE_LOCK:
        expired = [key for key, ts in _RECENT_ALERTS.items() if now - ts > cooldown_seconds * 4]
        for key in expired:
            _RECENT_ALERTS.pop(key, None)
        last = _RECENT_ALERTS.get(dedupe_key)
        if last is not None and now - last < cooldown_seconds:
            return False
        _RECENT_ALERTS[dedupe_key] = now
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
    dedupe: bool = True,
    target: str | None = None,
    relay_url: str | None = None,
) -> None:
    """Deliver a structured Tanzim log alert to Telegram via telewhat asynchronously."""
    if settings.ENVIRONMENT == "test":
        return
    if dedupe:
        key_raw = f"{level}:{source}:{event}:{path or ''}:{status_code or ''}:{message[:120]}"
        key = hashlib.sha256(key_raw.encode("utf-8")).hexdigest()[:24]
        if not _should_send_alert(key):
            return

    badge = _LEVEL_EMOJI.get(level.lower(), "🔵 اطلاع")
    lines = [
        f"{badge} | سامانه تنظیم ({source})",
        "━━━━━━━━━━━━━━━━━━━━━",
        f"📌 رویداد: {event}",
        f"💬 پیام: {message}",
    ]
    meta_parts: list[str] = []
    if path:
        meta_parts.append(f"مسیر: {path}")
    if status_code is not None:
        meta_parts.append(f"کد وضعیت: {status_code}")
    if user_id is not None:
        meta_parts.append(f"شناسه کاربر: {user_id}")
    if store_id is not None:
        meta_parts.append(f"فروشگاه: {store_id}")
    if meta_parts:
        lines.append(" | ".join(meta_parts))
    if request_id:
        lines.append(f"شناسه درخواست: {request_id}")
    if details:
        try:
            compact = json.dumps(details, ensure_ascii=False)
            if len(compact) > 500:
                compact = compact[:500] + "..."
            lines.append(f"جزئیات: {compact}")
        except Exception:
            pass
    lines.append(f"🕒 زمان: {_now_tehran_str()}")
    body = "\n".join(lines)

    thread = threading.Thread(target=_post_telewhat_sync, args=(body, target, relay_url), daemon=True)
    thread.start()


def send_shagerd_telegram_alert(
    *,
    event_type: str,  # "signup", "login", "admin", "inventory", "error", "test"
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
) -> None:
    """Send beautiful Shagerd-style formatted Telegram cards and persist an AppLog row."""
    resolved_source = (source or ("telegram" if event_type == "test" else "backend")).strip()
    if db is not None:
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

    if dedupe:
        key_raw = f"shagerd:{event_type}:{title}:{path or ''}:{status_code or ''}"
        key = hashlib.sha256(key_raw.encode("utf-8")).hexdigest()[:24]
        if not _should_send_alert(key):
            return

    icons = {
        "signup": "🎉",
        "login": "🔑",
        "otp": "📲",
        "admin": "🛡",
        "inventory": "📦",
        "error": "🚨",
        "test": "🔔",
        "payment": "💳",
    }
    icon = icons.get(event_type.lower(), "📢")

    lines = [
        f"{icon} {title} | سامانه تنظیم",
        "━━━━━━━━━━━━━━━━━━━━━",
    ]
    if "سورس" not in fields:
        lines.append(f"▫️ سورس: {resolved_source}")
    for label, val in fields.items():
        if val is not None and str(val).strip():
            lines.append(f"▫️ {label}: {val}")

    lines.append(f"🕒 زمان: {_now_tehran_str()}")
    body = "\n".join(lines)

    thread = threading.Thread(target=_post_telewhat_sync, args=(body, target, relay_url), daemon=True)
    thread.start()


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
            dedupe=dedupe_telegram,
        )
    return row
