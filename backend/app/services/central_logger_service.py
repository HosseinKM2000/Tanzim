from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import settings
from ..models import CentralLog, LogApp, LogRule, Store

logger = logging.getLogger("tanzim.central_logger")

TEHRAN_TZ = ZoneInfo("Asia/Tehran")
FA_DIGITS = str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹")

LEVEL_ORDER = {
    "debug": 0,
    "info": 1,
    "warn": 2,
    "error": 3,
    "critical": 4,
    "audit": 5,
}

# Anti-flood windows (per spec)
VISIT_COOLDOWN_SECONDS = 3.0
SERVER_ERROR_COOLDOWN_SECONDS = 180.0
OPERATION_COOLDOWN_SECONDS = 3.0

_DEDUPE_LOCK = threading.Lock()
_RECENT_ALERTS: dict[str, tuple[float, int]] = {}

_GEO_LOCK = threading.Lock()
_GEO_CACHE: dict[str, tuple[float, str | None]] = {}
_GEO_TTL_SECONDS = 86400.0
_GEO_MAX_ENTRIES = 2000

DEFAULT_BOT_TOKEN = "9110747025:AAEIAxnCKolCfFosAGsLkoCAMWgGC026SdQ"

_PRIVATE_IP_RE = re.compile(
    r"^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|localhost$)",
    re.IGNORECASE,
)


def to_fa_digits(value: Any) -> str:
    return str(value).translate(FA_DIGITS)


def format_fa_number(value: Any) -> str:
    if value is None or value == "":
        return ""
    try:
        num = float(value)
        if num.is_integer():
            formatted = f"{int(num):,}".replace(",", "٬")
        else:
            formatted = f"{num:,.2f}".rstrip("0").rstrip(".").replace(",", "٬")
        return to_fa_digits(formatted)
    except (TypeError, ValueError):
        return to_fa_digits(value)


def format_tehran_time(dt: datetime | None = None) -> str:
    base = dt or datetime.now(timezone.utc)
    if base.tzinfo is None:
        base = base.replace(tzinfo=timezone.utc)
    tehran = base.astimezone(TEHRAN_TZ)
    return to_fa_digits(tehran.strftime("%H:%M:%S"))


def detect_device(ua: str | None, app_version: str | None = None) -> str | None:
    if not ua and not app_version:
        return None
    raw = (ua or "").strip()
    lower = raw.lower()

    if "android" in lower:
        is_webview = "; wv)" in lower or "tanzim" in lower or bool(app_version)
        if is_webview:
            ver = f" (نسخه {to_fa_digits(app_version)})" if app_version else ""
            return f"اپلیکیشن اندروید{ver}"
        return "مرورگر اندروید"
    if "iphone" in lower or "ipad" in lower or "ipod" in lower or "ios" in lower:
        ver = f" (نسخه {to_fa_digits(app_version)})" if app_version else ""
        return f"آیفون / iOS{ver}"
    if "windows" in lower:
        return "ویندوز"
    if "macintosh" in lower or "mac os x" in lower:
        return "مک (macOS)"
    if "linux" in lower:
        return "لینوکس"
    if app_version:
        return f"اپلیکیشن (نسخه {to_fa_digits(app_version)})"
    return raw[:60] if raw else None


_COUNTRY_FA = {
    "Iran": "ایران",
    "Germany": "آلمان",
    "Netherlands": "هلند",
    "United States": "آمریکا",
    "United Kingdom": "انگلیس",
    "Turkey": "ترکیه",
    "United Arab Emirates": "امارات",
    "France": "فرانسه",
    "Finland": "فنلاند",
    "Singapore": "سنگاپور",
}

_CITY_FA = {
    "Tehran": "تهران",
    "Mashhad": "مشهد",
    "Isfahan": "اصفهان",
    "Tabriz": "تبریز",
    "Shiraz": "شیراز",
    "Karaj": "کرج",
    "Qom": "قم",
    "Ahvaz": "اهواز",
    "Kermanshah": "کرمانشاه",
    "Rasht": "رشت",
    "Urmia": "ارومیه",
    "Kerman": "کرمان",
    "Yazd": "یزد",
}


def _normalize_isp_fa(isp: str | None) -> str | None:
    if not isp:
        return None
    low = isp.lower()
    if "irancell" in low or "mtn" in low:
        return "ایرانسل"
    if "mobile communication company of iran" in low or "mci" in low or "hamrah" in low:
        return "همراه اول"
    if "rightel" in low:
        return "رایتل"
    if "shatel" in low:
        return "شاتل"
    if "pars online" in low or "parsonline" in low:
        return "پارس آنلاین"
    if "telecommunication company of iran" in low or "tci" in low or "mokhaberat" in low:
        return "مخابرات"
    if "asiatech" in low:
        return "آسیاتک"
    if "mobinnet" in low:
        return "مبین‌نت"
    if "zi-tel" in low or "zitel" in low:
        return "زیتل"
    if "hiweb" in low:
        return "های‌وب"
    return isp.strip()[:36]


def resolve_ip_location(ip: str | None) -> str | None:
    if not ip:
        return None
    clean_ip = ip.split(",")[0].strip()
    if not clean_ip or _PRIVATE_IP_RE.match(clean_ip):
        return None
    if settings.ENVIRONMENT == "test":
        return None

    now = time.monotonic()
    with _GEO_LOCK:
        cached = _GEO_CACHE.get(clean_ip)
        if cached and now - cached[0] < _GEO_TTL_SECONDS:
            return cached[1]

    location: str | None = None
    try:
        req = urllib.request.Request(
            f"http://ip-api.com/json/{clean_ip}?fields=status,country,city,isp",
            headers={"User-Agent": "tanzim-activity-logger/1.0"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="ignore"))
            if data.get("status") == "success":
                country_raw = (data.get("country") or "").strip()
                city_raw = (data.get("city") or "").strip()
                isp_fa = _normalize_isp_fa(data.get("isp"))
                if country_raw == "Iran":
                    base = _CITY_FA.get(city_raw, city_raw) or "ایران"
                else:
                    c_fa = _COUNTRY_FA.get(country_raw, country_raw)
                    parts = [p for p in (c_fa, city_raw) if p]
                    base = "، ".join(parts)
                if base:
                    location = f"{base} ({isp_fa})" if isp_fa else base
    except Exception:
        location = None

    with _GEO_LOCK:
        if len(_GEO_CACHE) >= _GEO_MAX_ENTRIES:
            _GEO_CACHE.clear()
        _GEO_CACHE[clean_ip] = (now, location)
    return location


def _should_send_alert(dedupe_key: str, cooldown_seconds: float) -> bool:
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


def _add_line(lines: list[str], prefix: str, value: Any) -> None:
    if value is None:
        return
    text = str(value).strip()
    if not text:
        return
    lines.append(f"{prefix}: {text}")


def _clean_trace(trace: str | None, max_lines: int = 4) -> str | None:
    if not trace:
        return None
    parts = [ln.strip() for ln in str(trace).splitlines() if ln.strip()]
    if not parts:
        return None
    return "\n".join(parts[:max_lines])


def _format_store_label(store_name: str | None, store_id: int | None, phone: str | None = None) -> str | None:
    name = (store_name or "").strip()
    if not name and store_id is not None:
        name = f"فروشگاه #{to_fa_digits(store_id)}"
    if not name:
        return None
    if phone:
        return f"{name} ({phone})"
    return name


def format_activity_message(
    *,
    category: str,
    action: str,
    title: str,
    message: str | None = None,
    level: str = "info",
    store_id: int | None = None,
    store_name: str | None = None,
    phone: str | None = None,
    ip: str | None = None,
    location: str | None = None,
    device: str | None = None,
    path: str | None = None,
    metadata: dict[str, Any] | None = None,
    context: dict[str, Any] | None = None,
    created_at: datetime | None = None,
) -> str:
    """Format a Persian emoji-structured Telegram message matching the 12 activity categories."""
    meta = metadata if isinstance(metadata, dict) else {}
    ctx = context if isinstance(context, dict) else {}
    lines: list[str] = []

    resolved_path = path or ctx.get("path") or meta.get("path")
    resolved_device = detect_device(
        device or ctx.get("device") or ctx.get("ua"),
        app_version=meta.get("app_version") or ctx.get("app_version"),
    )
    resolved_location = location or ctx.get("location") or meta.get("location")
    resolved_store = _format_store_label(
        store_name or meta.get("store_name") or ctx.get("store_name"),
        store_id,
    )
    referrer = ctx.get("referrer") or meta.get("referrer")
    utm = ctx.get("utm") or meta.get("utm") or meta.get("utm_source")

    cat = (category or "").lower()
    act = (action or "").lower()

    # 1) Site visit / scroll / click
    if cat in {"visit", "blog", "site"} or act in {"page_view", "view_article", "view_page", "site_visit", "scroll", "click"}:
        if act == "scroll":
            pct = meta.get("percent") or meta.get("scroll_percent")
            pct_txt = f" ({to_fa_digits(pct)}٪)" if pct is not None else ""
            lines.append(f"📜 اسکرول کاربر{pct_txt}")
        elif act == "click":
            btn = meta.get("label") or meta.get("button") or title
            lines.append(f"🖱️ کلیک کاربر: {btn}")
        else:
            lines.append("👀 ورود / بازدید جدید کاربر")
        _add_line(lines, "🌐 صفحه", resolved_path or "/")
        _add_line(lines, "📍 موقعیت", resolved_location)
        _add_line(lines, "📱 دستگاه", resolved_device)
        _add_line(lines, "🔗 ارجاع‌دهنده", referrer)
        _add_line(lines, "🎯 منبع کمپین", utm)
        _add_line(lines, "🌍 آی‌پی", ip)

    # 3) OTP request
    elif act in {"otp_request", "request_otp"}:
        lines.append("📲 درخواست کد تأیید ورود (OTP)")
        _add_line(lines, "📞 شماره", phone or meta.get("phone"))
        _add_line(lines, "📡 کانال ارسال", meta.get("channel") or "sms")
        is_new = meta.get("is_new_user")
        if is_new is not None:
            _add_line(lines, "👤 وضعیت", "🆕 کاربر جدید" if is_new else "کاربر قبلی")
        _add_line(lines, "📍 موقعیت", resolved_location)
        _add_line(lines, "🌐 آی‌پی", ip)

    # 4) Successful login
    elif act in {"login", "login_success", "otp_login"}:
        lines.append("🔑 ورود موفق کاربر به سیستم")
        _add_line(lines, "📞 شماره موبایل", phone or meta.get("phone"))
        _add_line(lines, "🏪 فروشگاه", resolved_store)
        _add_line(lines, "🏷️ نقش", meta.get("role_label") or meta.get("role"))
        _add_line(lines, "📱 دستگاه", resolved_device)
        _add_line(lines, "📍 موقعیت", resolved_location)
        _add_line(lines, "🌐 آی‌پی", ip)

    # 5) New registration
    elif act in {"register", "signup", "user_register"}:
        lines.append("🎉 ثبت‌نام کاربر جدید!")
        _add_line(lines, "🏪 نام فروشگاه", resolved_store)
        _add_line(lines, "👤 نام مدیر", meta.get("manager_name") or meta.get("full_name"))
        _add_line(lines, "📞 شماره موبایل", phone or meta.get("phone"))
        _add_line(lines, "🏷️ نقش ثبت‌شده", meta.get("role_label") or meta.get("role"))
        _add_line(lines, "📍 موقعیت", resolved_location)
        ref_code = meta.get("referral_code")
        if ref_code:
            inviter = meta.get("invited_by")
            ref_txt = f"{ref_code} (دعوت‌شده توسط: {inviter})" if inviter else str(ref_code)
            _add_line(lines, "🎁 کد معرف", ref_txt)
        _add_line(lines, "🌐 آی‌پی", ip)

    # 6) New sale
    elif act in {"sale", "sale_create", "invoice_sale"} or (cat == "invoice" and meta.get("invoice_type") == "sale"):
        lines.append("🛒 فروش جدید ثبت شد")
        _add_line(lines, "🏪 فروشگاه", resolved_store)
        if meta.get("total_amount") is not None:
            _add_line(lines, "💰 مبلغ کل", f"{format_fa_number(meta.get('total_amount'))} تومان")
        if meta.get("items_count") is not None:
            _add_line(lines, "📦 تعداد اقلام", f"{format_fa_number(meta.get('items_count'))} قلم")
        _add_line(lines, "💳 نحوه پرداخت", meta.get("payment_method"))
        _add_line(lines, "👤 مشتری", meta.get("customer_name") or meta.get("counterparty"))

    # 7) Purchase invoice in inventory
    elif act in {"purchase", "invoice_purchase", "purchase_create"} or (
        cat == "invoice" and meta.get("invoice_type") == "purchase"
    ):
        lines.append("📥 فاکتور خرید جدید در انبار ثبت شد")
        _add_line(lines, "🏪 فروشگاه", resolved_store)
        _add_line(lines, "🏢 شرکت پخش", meta.get("supplier_name") or meta.get("counterparty"))
        _add_line(lines, "📋 شماره فاکتور", to_fa_digits(meta["invoice_number"]) if meta.get("invoice_number") else None)
        if meta.get("items_count") is not None:
            amt = meta.get("gross_amount") or meta.get("total_amount")
            amt_part = f" ({format_fa_number(amt)} تومان)" if amt is not None else ""
            _add_line(lines, "📦 اقلام خرید", f"{format_fa_number(meta.get('items_count'))} قلم{amt_part}")
        _add_line(lines, "↩️ اقلام مرجوعی به پخش", meta.get("returned_summary"))
        net_amount = meta.get("net_amount") if meta.get("net_amount") is not None else meta.get("total_amount")
        if net_amount is not None:
            _add_line(lines, "💵 مبلغ خالص پرداختی", f"{format_fa_number(net_amount)} تومان")

    # 8) AI / OCR processing (start, success, error)
    elif cat == "ocr" or act.startswith("ocr_"):
        if act in {"ocr_start", "ocr_started"}:
            lines.append("📷 شروع پردازش هوشمند فاکتور (OCR)")
            _add_line(lines, "🏪 فروشگاه", resolved_store)
            if meta.get("pages") is not None:
                _add_line(lines, "📄 تعداد صفحات", format_fa_number(meta.get("pages")))
            _add_line(lines, "💱 واحد", meta.get("currency_unit"))
        elif act in {"ocr_error", "ocr_failed"} or level in {"error", "critical"}:
            lines.append("❌ خطای تشخیص هوشمند فاکتور (OCR)!")
            _add_line(lines, "🏪 فروشگاه", resolved_store)
            if meta.get("pages") is not None:
                _add_line(lines, "📄 تعداد صفحات", format_fa_number(meta.get("pages")))
            _add_line(lines, "⚠️ علت خطا", message or meta.get("error"))
            if meta.get("duration_seconds") is not None:
                _add_line(lines, "⏱️ زمان پردازش", f"{format_fa_number(meta.get('duration_seconds'))} ثانیه")
        else:
            lines.append("📋 پیش‌نویس فاکتور آمادهٔ بازبینی است")
            _add_line(lines, "🏪 فروشگاه", resolved_store)
            _add_line(lines, "🏢 شرکت پخش", meta.get("supplier_name"))
            if meta.get("items_count") is not None:
                _add_line(lines, "📦 تعداد اقلام", f"{format_fa_number(meta.get('items_count'))} قلم")
            if meta.get("review_count") is not None:
                _add_line(lines, "🧐 نیازمند بررسی", f"{format_fa_number(meta.get('review_count'))} قلم")
            if meta.get("returned_count"):
                _add_line(lines, "↩️ مرجوعی", f"{format_fa_number(meta.get('returned_count'))} قلم")
            if meta.get("total_amount") is not None:
                _add_line(lines, "💰 جمع مبلغ", f"{format_fa_number(meta.get('total_amount'))} تومان")
            if meta.get("duration_seconds") is not None:
                _add_line(lines, "⏱️ زمان پردازش", f"{format_fa_number(meta.get('duration_seconds'))} ثانیه")

    # 9) AI Assistant chat
    elif cat in {"ai_chat", "assistant"} or act in {"ai_chat", "assistant_reply"}:
        lines.append("🤖 گفت‌وگو با دستیار هوش مصنوعی")
        _add_line(lines, "🏪 فروشگاه", resolved_store)
        question = meta.get("question")
        if question:
            _add_line(lines, "❓ پرسش کاربر", f"«{str(question).strip()}»")
        answer = meta.get("answer") or message
        if answer:
            ans_txt = str(answer).strip()
            if len(ans_txt) > 200:
                ans_txt = ans_txt[:197] + "..."
            _add_line(lines, "💡 خلاصه پاسخ", ans_txt)
        _add_line(lines, "⚡ عملیات", meta.get("action_type") or meta.get("actionType"))

    # 10) Server error (HTTP 500 / Exception)
    elif cat == "server_error" or act in {"http_500", "unhandled_exception"}:
        lines.append("🚨 خطای سرور (HTTP 500)")
        method = meta.get("method")
        route_txt = f"{method} {resolved_path}" if method and resolved_path else resolved_path
        _add_line(lines, "⚠️ مسیر", route_txt)
        _add_line(lines, "❌ پیام خطا", message or title)
        _add_line(lines, "🏪 فروشگاه", _format_store_label(store_name or meta.get("store_name"), store_id, phone))
        _add_line(lines, "🌐 آی‌پی", ip)
        _add_line(lines, "🔍 تریس", _clean_trace(meta.get("traceback") or meta.get("stack"), max_lines=4))

    # 11) Client error (Web / Mobile)
    elif cat in {"frontend", "client_error"} and (level in {"error", "critical"} or act in {"window.error", "window.unhandledrejection", "client_error"}):
        lines.append("⚠️ خطای برنامه سمت کاربر (کلاینت)")
        _add_line(lines, "❌ پیام خطا", message or title)
        app_ver = meta.get("app_version") or ctx.get("app_version")
        app_code = meta.get("version_code") or ctx.get("version_code")
        if app_ver:
            ver_txt = f"نسخهٔ {to_fa_digits(app_ver)}" + (f" (کد {to_fa_digits(app_code)})" if app_code else "")
            _add_line(lines, "📦 نسخه اپلیکیشن", ver_txt)
        _add_line(lines, "📍 آدرس/صفحه", resolved_path)
        _add_line(lines, "📱 دستگاه", resolved_device)
        _add_line(lines, "🏪 فروشگاه", resolved_store)
        _add_line(lines, "🌐 آی‌پی", ip)
        stack = meta.get("stack")
        if stack:
            _add_line(lines, "🥞 استک", str(stack).strip()[:300])

    # Sync / outbox diagnostics from client or server batch summaries
    elif cat == "sync" or act in {"sync_completed", "sync_outbox_remaining", "sync_batch_summary"}:
        pending_left = meta.get("pending")
        has_pending = isinstance(pending_left, (int, float)) and pending_left > 0
        has_rejects = (meta.get("rejected") or 0) > 0 or (meta.get("conflicts") or 0) > 0
        if act == "sync_outbox_remaining" or has_pending:
            lines.append("⚠️ همگام‌سازی با صف باقی‌مانده")
        elif act == "sync_batch_summary" and has_rejects:
            lines.append("⚠️ خلاصه بچ همگام‌سازی با رد/تعارض")
        else:
            lines.append("✅ همگام‌سازی با سرور")
        _add_line(lines, "🏪 فروشگاه", _format_store_label(store_name or meta.get("store_name"), store_id, phone))
        if meta.get("pending") is not None:
            _add_line(lines, "📬 باقی صف", format_fa_number(meta.get("pending")))
        if meta.get("pendingAtStart") is not None:
            _add_line(lines, "📥 صف شروع", format_fa_number(meta.get("pendingAtStart")))
        if meta.get("drained") is not None:
            _add_line(lines, "✅ تخلیه شده", format_fa_number(meta.get("drained")))
        if meta.get("dueNow") is not None:
            _add_line(lines, "⏳ آماده ارسال", format_fa_number(meta.get("dueNow")))
        if meta.get("dueSendable") is not None:
            _add_line(lines, "🚀 قابل ارسال", format_fa_number(meta.get("dueSendable")))
        if meta.get("waitingBackoff") is not None:
            _add_line(lines, "🕒 در انتظار تلاش دوباره", format_fa_number(meta.get("waitingBackoff")))
        if meta.get("mediaBlocked") is not None:
            _add_line(lines, "🖼️ مسدود مدیا", format_fa_number(meta.get("mediaBlocked")))
        if meta.get("claimedThisRun") is not None:
            _add_line(lines, "📤 ارسال این نوبت", format_fa_number(meta.get("claimedThisRun")))
        if meta.get("applied") is not None:
            _add_line(lines, "✅ اعمال سرور", format_fa_number(meta.get("applied")))
        if meta.get("rejected") is not None:
            _add_line(lines, "🚫 رد شده", format_fa_number(meta.get("rejected")))
        if meta.get("conflicts") is not None:
            _add_line(lines, "⚔️ تعارض", format_fa_number(meta.get("conflicts")))
        _add_line(lines, "📊 وضعیت‌ها", meta.get("byStatusSummary") or meta.get("statusSummary"))
        _add_line(lines, "📦 موجودیت‌ها", meta.get("byEntitySummary") or meta.get("entitySummary"))
        _add_line(lines, "❌ خطای غالب", meta.get("topError") or meta.get("lastError") or message)
        _add_line(lines, "📱 دستگاه", resolved_device)
        _add_line(lines, "📍 موقعیت", resolved_location)
        _add_line(lines, "🌍 آی‌پی", ip)

    # 12) Payment & subscription
    elif cat in {"payment", "subscription"} or act in {"card_to_card_pending", "plan_purchased", "subscription_activated"}:
        if act in {"card_to_card_pending", "payment_pending"}:
            lines.append("💳 پرداخت کارت‌به‌کارت برای تأیید")
        else:
            lines.append("✅ خرید پلن")
        _add_line(lines, "📋 شماره سفارش", to_fa_digits(meta["order_ref"]) if meta.get("order_ref") else None)
        _add_line(lines, "🏪 فروشگاه", resolved_store)
        _add_line(lines, "💎 پلن", meta.get("plan_name") or meta.get("plan_id"))
        if meta.get("amount") is not None:
            _add_line(lines, "💰 مبلغ", f"{format_fa_number(meta.get('amount'))} تومان")
        _add_line(lines, "🔎 پیگیری", to_fa_digits(meta["tracking_code"]) if meta.get("tracking_code") else None)
        _add_line(lines, "👤 تأییدکننده", meta.get("approved_by"))

    # Generic fallback adhering to all general formatting rules
    else:
        icon = "🚨" if level in {"error", "critical"} else "⚠️" if level == "warn" else "⚡"
        lines.append(f"{icon} {title}")
        _add_line(lines, "🏪 فروشگاه", _format_store_label(store_name or meta.get("store_name"), store_id, phone))
        _add_line(lines, "📝 جزئیات", message[:400] if message else None)
        _add_line(lines, "🌐 صفحه", resolved_path)
        _add_line(lines, "📱 دستگاه", resolved_device)
        _add_line(lines, "📍 موقعیت", resolved_location)
        _add_line(lines, "🌍 آی‌پی", ip)

    lines.append(f"⏰ ساعت: {format_tehran_time(created_at)}")
    return "\n".join(lines)


def format_app_events_batch(
    events: list[dict[str, Any]],
    *,
    store_name: str | None = None,
    store_id: int | None = None,
    phone: str | None = None,
    device: str | None = None,
    app_version: str | None = None,
    location: str | None = None,
    ip: str | None = None,
    created_at: datetime | None = None,
) -> str:
    """Format category 2: batched in-app events (up to 20 events)."""
    batch = events[:20]
    lines = [f"📲 رویداد داخل اپلیکیشن ({to_fa_digits(len(batch))})"]
    store_label = _format_store_label(store_name, store_id, phone)
    lines.append(f"🏪 فروشگاه: {store_label or '-'}")

    for ev in batch:
        ev_label = (ev.get("title") or ev.get("label") or ev.get("action") or "رویداد").strip()
        ev_name = (ev.get("action") or ev.get("event_name") or "").strip()
        meta = ev.get("metadata") if isinstance(ev.get("metadata"), dict) else {}
        summary_pairs: list[str] = []
        preferred_keys = (
            "pending",
            "pendingAtStart",
            "drained",
            "dueNow",
            "dueSendable",
            "waitingBackoff",
            "mediaBlocked",
            "claimedThisRun",
            "byStatusSummary",
            "topError",
            "applied",
            "rejected",
            "conflicts",
        )
        ordered_items: list[tuple[str, Any]] = []
        seen: set[str] = set()
        for key in preferred_keys:
            if key in meta:
                ordered_items.append((key, meta[key]))
                seen.add(key)
        for key, value in meta.items():
            if key in seen:
                continue
            if isinstance(value, (dict, list)):
                continue
            ordered_items.append((key, value))
        for k, v in ordered_items[:8]:
            if v is not None and str(v).strip() != "":
                val_str = str(v).strip()[:45]
                summary_pairs.append(f"{k}={val_str}")
        tag = f" [{ev_name}]" if ev_name else ""
        details = f" ({'، '.join(summary_pairs)})" if summary_pairs else ""
        lines.append(f"• {ev_label}{tag}{details}")

    resolved_device = detect_device(device, app_version=app_version)
    lines.append(f"📱 دستگاه: {resolved_device or '-'}")
    _add_line(lines, "📍 موقعیت", location)
    _add_line(lines, "🌍 آی‌پی", ip)
    lines.append(f"⏰ ساعت: {format_tehran_time(created_at)}")
    return "\n".join(lines)


def verify_app_credentials(db: Session, app_id: str, api_key: str) -> LogApp | None:
    """Validate app_id and api_key against registered log_apps."""
    app = db.scalar(select(LogApp).where(LogApp.id == app_id, LogApp.is_active.is_(True)))
    if not app or app.api_key != api_key:
        return None
    return app


def get_rule_for_event(db: Session, app_id: str, category: str) -> LogRule | None:
    """Find specific category rule or fallback to wildcard rule for the app."""
    rule = db.scalar(
        select(LogRule).where(
            LogRule.app_id == app_id,
            LogRule.category == category,
        )
    )
    if not rule:
        rule = db.scalar(
            select(LogRule).where(
                LogRule.app_id == app_id,
                LogRule.category.is_(None),
            )
        )
    return rule


def _load_notify_hub_token() -> str:
    tok = os.getenv("NOTIFY_HUB_TOKEN", "").strip()
    if tok:
        return tok
    env_path = "/etc/parsin-notify-hub.env"
    if os.path.exists(env_path):
        try:
            with open(env_path, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if line.startswith("NOTIFY_HUB_TOKEN="):
                        return line.split("=", 1)[1].strip().strip('"').strip("'")
        except Exception:
            pass
    return ""


def _send_telegram_text(body_text: str, thread_id: int | None = None, *, priority: int = 3) -> None:
    """Queue notification through parsin-notify-hub into the Tanzim topic, with guarded direct fallback."""
    if settings.ENVIRONMENT == "test":
        return

    chat_id = (
        os.getenv("TELEGRAM_ADMIN_CHAT_ID")
        or getattr(settings, "TELEGRAM_ADMIN_CHAT_ID", "")
        or settings.TELEWHAT_TG_TARGET
        or "-1004353847525"
    )
    hub_url = os.getenv("NOTIFY_HUB_URL", "http://127.0.0.1:8110/v1/send").strip()
    hub_token = _load_notify_hub_token()

    if hub_url and hub_token:
        try:
            hub_payload: dict[str, Any] = {
                "app": "tanzim",
                "chat_id": str(chat_id),
                "text": body_text,
                "priority": priority,
            }
            if thread_id:
                hub_payload["thread_id"] = thread_id
            hub_req = urllib.request.Request(
                hub_url,
                data=json.dumps(hub_payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "X-Notify-Token": hub_token,
                },
                method="POST",
            )
            with urllib.request.urlopen(hub_req, timeout=4) as resp:
                resp.read()
            return
        except Exception as exc:
            logger.debug("Notify hub enqueue failed: %s; falling back", exc)

    effective_thread = thread_id
    if not effective_thread and str(chat_id) == "-1004353847525":
        effective_thread = int(os.getenv("TANZIM_LOG_THREAD_ID", "4622"))

    bot_token = os.getenv("TELEGRAM_BOT_TOKEN") or getattr(settings, "TELEGRAM_BOT_TOKEN", "") or DEFAULT_BOT_TOKEN
    if bot_token and chat_id:
        try:
            tg_payload: dict[str, Any] = {
                "chat_id": chat_id,
                "text": body_text,
            }
            if effective_thread:
                tg_payload["message_thread_id"] = effective_thread
            tg_req = urllib.request.Request(
                f"https://api.telegram.org/bot{bot_token}/sendMessage",
                data=json.dumps(tg_payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(tg_req, timeout=5) as resp:
                resp.read()
            return
        except Exception as exc:
            logger.warning("Direct telegram alert failed: %s", exc)

    if settings.TELEWHAT_ENABLED and settings.TELEWHAT_RELAY_URL:
        try:
            payload = json.dumps({
                "to": str(chat_id),
                "platform": "tg",
                "direct": True,
                "text": body_text,
                "message_thread_id": effective_thread,
            }).encode("utf-8")
            req = urllib.request.Request(
                settings.TELEWHAT_RELAY_URL,
                data=payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                resp.read()
        except Exception as exc:
            logger.debug("Telewhat relay fallback failed: %s", exc)


def _dispatch_formatted_alert(
    *,
    formatter_kwargs: dict[str, Any],
    ip: str | None,
    thread_id: int | None = None,
) -> None:
    if not formatter_kwargs.get("location") and ip:
        formatter_kwargs["location"] = resolve_ip_location(ip)
    body_text = format_activity_message(**formatter_kwargs)
    _send_telegram_text(body_text, thread_id=thread_id)


def _dispatch_batch_alert(
    *,
    events: list[dict[str, Any]],
    store_name: str | None,
    store_id: int | None,
    phone: str | None,
    device: str | None,
    app_version: str | None,
    location: str | None,
    ip: str | None,
    created_at: datetime,
    thread_id: int | None = None,
) -> None:
    resolved_loc = location or resolve_ip_location(ip)
    body_text = format_app_events_batch(
        events,
        store_name=store_name,
        store_id=store_id,
        phone=phone,
        device=device,
        app_version=app_version,
        location=resolved_loc,
        ip=ip,
        created_at=created_at,
    )
    _send_telegram_text(body_text, thread_id=thread_id)


def log_activity(
    db: Session,
    *,
    category: str,
    action: str,
    title: str,
    message: str | None = None,
    level: str = "info",
    app_id: str = "tanzim-backend",
    store_id: int | None = None,
    store_name: str | None = None,
    user_id: int | None = None,
    phone: str | None = None,
    ip: str | None = None,
    ua: str | None = None,
    path: str | None = None,
    metadata: dict[str, Any] | None = None,
    send_telegram: bool = True,
) -> CentralLog:
    """Save an activity log to DB and dispatch a non-blocking Persian Telegram notification."""
    now_utc = datetime.now(timezone.utc)
    if store_id and not store_name:
        st = db.get(Store, store_id)
        if st:
            store_name = st.name

    ctx: dict[str, Any] = {}
    if ip:
        ctx["ip"] = ip
    if ua:
        ctx["ua"] = ua
    if path:
        ctx["path"] = path
    if store_name:
        ctx["store_name"] = store_name

    log_row = CentralLog(
        app_id=app_id,
        level=level if level in LEVEL_ORDER else "info",
        category=category[:64],
        action=action[:64],
        title=title[:255],
        message=message,
        store_id=store_id,
        user_id=user_id,
        phone=str(phone)[:32] if phone else None,
        metadata_json=json.dumps(metadata, ensure_ascii=False) if metadata else None,
        context_json=json.dumps(ctx, ensure_ascii=False) if ctx else None,
        ip=str(ip)[:64] if ip else None,
        device=(detect_device(ua) or "")[:128] or None,
        created_at=now_utc,
    )
    db.add(log_row)
    db.flush()

    if send_telegram and settings.ENVIRONMENT != "test":
        is_server_err = category == "server_error" or level in {"error", "critical"}
        cooldown = SERVER_ERROR_COOLDOWN_SECONDS if is_server_err else OPERATION_COOLDOWN_SECONDS
        dedupe_raw = f"{category}:{action}:{path or ''}:{(message or title)[:80]}"
        dedupe_key = hashlib.sha256(dedupe_raw.encode("utf-8")).hexdigest()[:24]
        if _should_send_alert(dedupe_key, cooldown_seconds=cooldown):
            threading.Thread(
                target=_dispatch_formatted_alert,
                kwargs={
                    "formatter_kwargs": {
                        "category": category,
                        "action": action,
                        "title": title,
                        "message": message,
                        "level": level,
                        "store_id": store_id,
                        "store_name": store_name,
                        "phone": phone,
                        "ip": ip,
                        "device": ua,
                        "path": path,
                        "metadata": metadata,
                        "context": ctx,
                        "created_at": now_utc,
                    },
                    "ip": ip,
                },
                daemon=True,
            ).start()

    return log_row


def ingest_log_events(
    db: Session,
    *,
    app_id: str,
    events: list[dict[str, Any]],
    client_ip: str | None = None,
    client_ua: str | None = None,
) -> int:
    """Ingest a batch of standardized log events, persist to DB, and notify Telegram with anti-flood."""
    accepted_count = 0
    now_utc = datetime.now(timezone.utc)
    in_app_batch: list[dict[str, Any]] = []
    batch_meta: dict[str, Any] = {}

    for item in events[:50]:
        level = (item.get("level") or "info").lower().strip()
        if level not in LEVEL_ORDER:
            level = "info"

        category = (item.get("category") or "general").strip()[:64]
        action = (item.get("action") or "event").strip()[:64]
        title = (item.get("title") or action).strip()
        message = item.get("message")
        if message:
            message = str(message).strip()

        rule = get_rule_for_event(db, app_id, category)
        is_muted = bool(rule and rule.mute_until and rule.mute_until > now_utc)
        min_lvl = (rule.min_level if rule else "info").lower()
        if LEVEL_ORDER.get(level, 0) < LEVEL_ORDER.get(min_lvl, 0):
            continue

        metadata = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        context = dict(item.get("context") or {}) if isinstance(item.get("context"), dict) else {}
        if client_ip and "ip" not in context:
            context["ip"] = client_ip
        if client_ua and "ua" not in context:
            context["ua"] = client_ua

        store_id = item.get("storeId") or item.get("store_id")
        user_id = item.get("userId") or item.get("user_id")
        phone = item.get("phone")
        ip = context.get("ip") or client_ip
        raw_device = context.get("device") or context.get("ua") or client_ua
        location = context.get("location")
        path = context.get("path")
        store_name = context.get("store_name") or metadata.get("store_name")
        if store_id and not store_name:
            st = db.get(Store, int(store_id))
            if st:
                store_name = st.name

        save_to_db = rule.save_to_db if rule else True
        if save_to_db:
            log_row = CentralLog(
                app_id=app_id,
                level=level,
                category=category,
                action=action,
                title=title[:255],
                message=message,
                store_id=int(store_id) if store_id is not None else None,
                user_id=int(user_id) if user_id is not None else None,
                phone=str(phone)[:32] if phone else None,
                metadata_json=json.dumps(metadata, ensure_ascii=False) if metadata else None,
                context_json=json.dumps(context, ensure_ascii=False) if context else None,
                ip=str(ip)[:64] if ip else None,
                device=(detect_device(raw_device) or str(raw_device or ""))[:128] or None,
                location=str(location)[:128] if location else None,
                created_at=now_utc,
            )
            db.add(log_row)
            db.flush()

        accepted_count += 1

        send_telegram = (rule.send_telegram if rule else True) and not is_muted
        if not send_telegram:
            continue

        is_visit = category in {"visit", "blog", "site"} or action in {
            "page_view", "view_article", "view_page", "site_visit", "scroll", "click"
        }
        is_dedicated = (
            is_visit
            or level in {"error", "critical", "audit"}
            or category in {"ocr", "ai_chat", "assistant", "payment", "subscription", "server_error"}
            or action in {
                "otp_request", "request_otp", "login", "login_success", "register", "signup",
                "sale", "sale_create", "purchase", "purchase_create", "invoice_sale", "invoice_purchase",
            }
        )

        # Category 2: Batch general in-app events (up to 20) into one concise Telegram message
        if not is_dedicated and app_id != "tanzim-landing":
            if len(in_app_batch) < 20:
                in_app_batch.append({
                    "title": title,
                    "action": action,
                    "metadata": metadata,
                })
                batch_meta = {
                    "store_name": store_name,
                    "store_id": int(store_id) if store_id else None,
                    "phone": str(phone) if phone else None,
                    "device": raw_device,
                    "app_version": metadata.get("app_version") or context.get("app_version"),
                    "location": location,
                    "ip": str(ip) if ip else None,
                    "thread_id": rule.telegram_thread_id if rule else None,
                }
            continue

        if is_visit:
            dedupe_raw = f"visit:{ip or ''}:{path or ''}:{action}"
            cooldown = VISIT_COOLDOWN_SECONDS
        elif level in {"error", "critical"}:
            dedupe_raw = f"err:{app_id}:{category}:{action}:{path or ''}:{(message or title)[:80]}"
            cooldown = SERVER_ERROR_COOLDOWN_SECONDS
        else:
            dedupe_raw = f"op:{store_id or phone or ip or ''}:{category}:{action}:{path or ''}"
            cooldown = OPERATION_COOLDOWN_SECONDS

        dedupe_key = hashlib.sha256(dedupe_raw.encode("utf-8")).hexdigest()[:24]
        if _should_send_alert(dedupe_key, cooldown_seconds=cooldown):
            threading.Thread(
                target=_dispatch_formatted_alert,
                kwargs={
                    "formatter_kwargs": {
                        "category": category,
                        "action": action,
                        "title": title,
                        "message": message,
                        "level": level,
                        "store_id": int(store_id) if store_id else None,
                        "store_name": store_name,
                        "phone": str(phone) if phone else None,
                        "ip": str(ip) if ip else None,
                        "location": str(location) if location else None,
                        "device": raw_device,
                        "path": str(path) if path else None,
                        "metadata": metadata,
                        "context": context,
                        "created_at": now_utc,
                    },
                    "ip": str(ip) if ip else None,
                    "thread_id": rule.telegram_thread_id if rule else None,
                },
                daemon=True,
            ).start()

    if in_app_batch:
        dedupe_raw = f"batch:{batch_meta.get('store_id') or batch_meta.get('ip')}:{len(in_app_batch)}:{in_app_batch[0].get('action')}"
        dedupe_key = hashlib.sha256(dedupe_raw.encode("utf-8")).hexdigest()[:24]
        if _should_send_alert(dedupe_key, cooldown_seconds=OPERATION_COOLDOWN_SECONDS):
            threading.Thread(
                target=_dispatch_batch_alert,
                kwargs={
                    "events": in_app_batch,
                    "store_name": batch_meta.get("store_name"),
                    "store_id": batch_meta.get("store_id"),
                    "phone": batch_meta.get("phone"),
                    "device": batch_meta.get("device"),
                    "app_version": batch_meta.get("app_version"),
                    "location": batch_meta.get("location"),
                    "ip": batch_meta.get("ip"),
                    "created_at": now_utc,
                    "thread_id": batch_meta.get("thread_id"),
                },
                daemon=True,
            ).start()

    db.commit()
    return accepted_count


def ack_log_record(db: Session, log_id: int, ack_by: str = "Admin") -> bool:
    """Acknowledge a log record from Telegram or Admin UI."""
    log = db.get(CentralLog, log_id)
    if not log:
        return False
    ctx = json.loads(log.context_json) if log.context_json else {}
    ctx["acknowledged"] = True
    ctx["acknowledged_by"] = ack_by
    ctx["acknowledged_at"] = datetime.now(timezone.utc).isoformat()
    log.context_json = json.dumps(ctx, ensure_ascii=False)
    db.commit()
    return True


def mute_app_category(db: Session, app_id: str, category: str, hours: int = 1) -> bool:
    """Mute alerts for a given app and category for N hours."""
    rule = db.scalar(select(LogRule).where(LogRule.app_id == app_id, LogRule.category == category))
    until = datetime.now(timezone.utc) + timedelta(hours=hours)
    if rule:
        rule.mute_until = until
        rule.updated_at = datetime.now(timezone.utc)
    else:
        rule = LogRule(
            app_id=app_id,
            category=category,
            mute_until=until,
            min_level="info",
            save_to_db=True,
            send_telegram=True,
        )
        db.add(rule)
    db.commit()
    return True
