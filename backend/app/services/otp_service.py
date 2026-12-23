"""
One-Time Password (OTP) Authentication Service
Manages rate limiting, secure code hashing, single-use expiration,
and seamless user onboarding for phone-based logins.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import secrets
from typing import Any
import urllib.request
from uuid import uuid4

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import settings
from ..mobile import normalize_iranian_mobile
from ..models import LoginOtpCode, User
from ..schemas import TokenResponse, UserOut
from ..security import create_access_token, hash_password
from .plan_policy import can_add_device
from .session_service import (
    create_session,
    get_active_sessions,
    get_session_by_fingerprint,
    update_last_seen,
)
from .sms_service import get_sms_provider
from .store_service import attach_store_context, create_owner_store

logger = logging.getLogger("tanzim.otp")

DEMO_PHONES = {
    "09120000000",
    "09121111111",
    "09130000000",
    "09130000001",
    "09130000002",
}

OTP_COOLDOWN_SECONDS = 60
OTP_EXPIRY_SECONDS = 180
OTP_HOURLY_LIMIT = 5
OTP_IP_10MIN_LIMIT = 10
OTP_MAX_ATTEMPTS = 5


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def hash_otp_code(phone: str, code: str) -> str:
    salt = settings.SECRET_KEY
    payload = f"{salt}:{phone}:{code}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _send_bale_via_polmsg(phone: str, code: str) -> bool:
    """Send Bale OTP directly from the configured PolMsg Bale account."""
    if not (settings.POLMSG_BASE_URL and settings.POLMSG_SECRET):
        return False
    e164 = "+98" + phone[1:] if phone.startswith("09") else phone
    url = f"{settings.POLMSG_BASE_URL}{settings.POLMSG_SEND_PATH}"
    body = json.dumps(
        {
            "platform": "bale",
            "phone": e164,
            "text": f"کد تایید ورود به تنظیم: {code}\nاین کد تا ۳ دقیقه معتبر است.",
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Authorization": f"Bearer {settings.POLMSG_SECRET}",
            "Content-Type": "application/json",
            "Idempotency-Key": f"tz-bale-{phone}-{uuid4().hex[:12]}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8") or "{}")
        res_bale = (data.get("results") or {}).get("bale")
        if isinstance(res_bale, dict) and res_bale.get("ok") is True:
            return True
        if data.get("ok") is True and "bale" in (data.get("delivered") or []):
            return True
        logger.warning("PolMsg Bale OTP non-delivered response: %s", data)
        return False
    except Exception as exc:
        logger.warning("PolMsg Bale OTP failed: %s", exc)
        return False


def request_otp(
    db: Session,
    phone_raw: str,
    source_ip: str | None = None,
    channel: str = "sms",
) -> dict[str, Any]:
    try:
        phone = normalize_iranian_mobile(phone_raw)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(err),
        ) from err

    has_polmsg = bool(settings.POLMSG_BASE_URL and settings.POLMSG_SECRET)
    if channel == "bale" and not has_polmsg and not settings.BALE_BOT_TOKEN:
        raise HTTPException(503, detail="درگاه بله هنوز فعال نشده است.")
    now = _now()

    # 1. Check Cooldown (at least 60 seconds between requests for same phone)
    latest_code = db.scalar(
        select(LoginOtpCode)
        .where(
            LoginOtpCode.phone == phone,
            LoginOtpCode.created_at >= now - timedelta(seconds=OTP_COOLDOWN_SECONDS),
        )
        .order_by(LoginOtpCode.created_at.desc())
        .limit(1)
    )
    if latest_code:
        elapsed = (now - _to_utc(latest_code.created_at)).total_seconds()
        remaining = max(1, int(OTP_COOLDOWN_SECONDS - elapsed))
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="OTP_COOLDOWN_ACTIVE",
            headers={"Retry-After": str(remaining)},
        )

    # 2. Check Hourly Limit (maximum 5 requests per hour for same phone)
    hourly_count = db.scalar(
        select(func.count(LoginOtpCode.id)).where(
            LoginOtpCode.phone == phone,
            LoginOtpCode.created_at >= now - timedelta(hours=1),
        )
    ) or 0
    if hourly_count >= OTP_HOURLY_LIMIT:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="OTP_HOURLY_LIMIT_EXCEEDED",
            headers={"Retry-After": "3600"},
        )

    # 3. Check IP Rate Limit (maximum 10 requests per 10 minutes from same IP)
    if source_ip and source_ip != "unknown":
        ip_count = db.scalar(
            select(func.count(LoginOtpCode.id)).where(
                LoginOtpCode.source_ip == source_ip,
                LoginOtpCode.created_at >= now - timedelta(minutes=10),
            )
        ) or 0
        if ip_count >= OTP_IP_10MIN_LIMIT:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="OTP_IP_RATE_LIMITED",
                headers={"Retry-After": "600"},
            )

    # 4. Generate Code
    is_demo_number = phone in DEMO_PHONES and settings.ENVIRONMENT in {"test", "development", "dev"}
    if is_demo_number:
        code = settings.OTP_DEMO_CODE
    else:
        # Cryptographically secure 5-digit code (10000 - 99999)
        code = str(secrets.randbelow(90000) + 10000)

    code_hash = hash_otp_code(phone, code)
    expires_at = now + timedelta(seconds=OTP_EXPIRY_SECONDS)

    use_bale_bot_fallback = channel == "bale" and not has_polmsg
    challenge = secrets.token_urlsafe(24) if use_bale_bot_fallback else None
    record = LoginOtpCode(
        bale_challenge_hash=hashlib.sha256(challenge.encode()).hexdigest() if challenge else None,
        phone=phone,
        code_hash=code_hash,
        attempts=0,
        max_attempts=OTP_MAX_ATTEMPTS,
        source_ip=source_ip,
        created_at=now,
        expires_at=expires_at,
        consumed_at=None,
    )
    db.add(record)
    db.commit()

    if channel == "bale" and has_polmsg:
        is_new_user = db.scalar(select(User.id).where(User.phone == phone)) is None
        if _send_bale_via_polmsg(phone, code):
            return {
                "success": True,
                "cooldown": OTP_COOLDOWN_SECONDS,
                "expires_in": OTP_EXPIRY_SECONDS,
                "is_new_user": is_new_user,
                "channel": "bale",
                "message": "کد تایید به حساب بله شما ارسال شد.",
            }
        if settings.BALE_BOT_TOKEN:
            fallback_challenge = secrets.token_urlsafe(24)
            record.bale_challenge_hash = hashlib.sha256(fallback_challenge.encode()).hexdigest()
            db.commit()
            return {
                "success": True,
                "cooldown": OTP_COOLDOWN_SECONDS,
                "expires_in": OTP_EXPIRY_SECONDS,
                "is_new_user": is_new_user,
                "bot_url": f"https://ble.ir/{settings.BALE_BOT_USERNAME}?start={fallback_challenge}",
                "message": "در گفت‌وگوی خصوصی بازو، شماره خود را تأیید کنید.",
            }
        record.consumed_at = _now()
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ارسال کد از طریق بله ناموفق بود. لطفاً گزینه پیامک را امتحان کنید.",
        )

    is_new_user = db.scalar(select(User.id).where(User.phone == phone)) is None

    if challenge:
        return {"success": True, "cooldown": OTP_COOLDOWN_SECONDS, "expires_in": OTP_EXPIRY_SECONDS,
                "is_new_user": is_new_user,
                "bot_url": f"https://ble.ir/{settings.BALE_BOT_USERNAME}?start={challenge}",
                "message": "در گفت‌وگوی خصوصی بازو، شماره خود را تأیید کنید."}
    provider = get_sms_provider()
    if not provider.send_otp(to=phone, code=code):
        record.consumed_at = _now()
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ارسال کد با خطا مواجه شد. لطفاً لحظاتی بعد دوباره تلاش کنید یا با رمز عبور وارد شوید.",
        )

    return {
        "success": True,
        "cooldown": OTP_COOLDOWN_SECONDS,
        "expires_in": OTP_EXPIRY_SECONDS,
        "is_new_user": is_new_user,
        "message": "کد ورود یکبار مصرف ارسال شد",
    }


def verify_otp_and_login(
    db: Session,
    phone_raw: str,
    code_raw: str,
    device_fingerprint: str,
    consent_version: str | None = None,
    full_name: str | None = None,
    store_name: str | None = None,
    *,
    emit_alert: bool = True,
) -> TokenResponse:
    try:
        phone = normalize_iranian_mobile(phone_raw)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(err),
        ) from err

    code = code_raw.strip().translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789"))
    now = _now()

    # Find the latest unconsumed OTP record for this phone
    record = db.scalar(
        select(LoginOtpCode)
        .where(
            LoginOtpCode.phone == phone,

        )
        .order_by(LoginOtpCode.created_at.desc())
        .limit(1).with_for_update()
    )

    if record is None or record.consumed_at is not None or record.bale_challenge_hash is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="OTP_NOT_FOUND_OR_EXPIRED",
        )

    if _to_utc(record.expires_at) < now:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="OTP_EXPIRED",
        )

    if record.attempts >= record.max_attempts:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="OTP_MAX_ATTEMPTS_EXCEEDED",
        )

    expected_hash = hash_otp_code(phone, code)
    if not secrets.compare_digest(record.code_hash, expected_hash):
        record.attempts += 1
        db.commit()
        remaining_attempts = max(0, record.max_attempts - record.attempts)
        try:
            from .logging_service import record_app_log
            record_app_log(
                db,
                level="warn",
                source="backend",
                event="otp_invalid",
                message=f"کد تایید OTP نادرست برای {phone} (تلاش‌های باقی‌مانده: {remaining_attempts})",
                path="/api/auth/otp/verify",
                status_code=400,
                details={"phone": phone, "remaining_attempts": remaining_attempts},
                notify_telegram=False,
            )
        except Exception:
            pass
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"OTP_INVALID_CODE:{remaining_attempts}",
        )

    # Invalidate the OTP code immediately upon successful match
    record.consumed_at = now

    # ----------------------------------------------------
    # User Lookup or Auto-Onboarding
    # ----------------------------------------------------
    user = db.scalar(select(User).where(User.phone == phone))
    is_new_user = user is None

    if user is None:
        if consent_version != "2026-11-29":
            raise HTTPException(422, detail="برای ساخت حساب، قوانین و حریم خصوصی را بپذیرید.")
        # First-time visitor logging in via OTP -> auto-create user & store
        generated_username = phone
        existing_username = db.scalar(select(User.id).where(User.username == generated_username))
        if existing_username:
            generated_username = f"{phone}_{uuid4().hex[:4]}"

        cleaned_full = (full_name or "").strip()
        if cleaned_full:
            parts = cleaned_full.split(None, 1)
            first_name = parts[0][:60]
            last_name = (parts[1] if len(parts) > 1 else "")[:60]
        else:
            first_name = "کاربر"
            last_name = "تنظیم"

        user = User(
            consent_version=consent_version,
            consent_accepted_at=now,
            first_name=first_name,
            last_name=last_name,
            username=generated_username,
            email=None,
            phone=phone,
            hashed_password=hash_password(secrets.token_urlsafe(32)),
            plan="free",
            is_active=True,
            is_admin=False,
            role="USER",
        )
        db.add(user)
        db.flush()
        create_owner_store(db, user, store_name=store_name)

    if not user.is_active:
        raise HTTPException(status_code=423, detail="ACCOUNT_DISABLED")

    # ----------------------------------------------------
    # Device Session & JWT Token Creation
    # ----------------------------------------------------
    session = get_session_by_fingerprint(
        db=db,
        user_id=user.id,
        fingerprint=device_fingerprint,
    )
    token = create_access_token(user.id)

    if session:
        update_last_seen(session)
        session.access_token = token
    else:
        db.execute(select(User).where(User.id == user.id).with_for_update())
        active_sessions = get_active_sessions(db, user.id)
        if not can_add_device(db, user, len(active_sessions)):
            raise HTTPException(
                status_code=403,
                detail="Device limit reached for your plan.",
            )
        create_session(
            db=db,
            user=user,
            fingerprint=device_fingerprint,
            token=token,
        )

    db.commit()
    db.refresh(user)
    attach_store_context(db, user)

    if emit_alert:
        try:
            from .logging_service import send_shagerd_telegram_alert
            send_shagerd_telegram_alert(
                event_type="signup" if is_new_user else "login",
                title="🎉 ثبت‌نام کاربر جدید در تنظیم (OTP)!" if is_new_user else "🔑 ورود سریع با پیامک (OTP)",
                fields={
                    "نام فروشگاه": getattr(user, "store_name", None) or "-",
                    "نام مدیر": f"{user.first_name or ''} {user.last_name or ''}".strip() or user.username,
                    "نام کاربری": user.username,
                    "شماره موبایل": user.phone or phone,
                    "نوع عملیات": "ساخت حساب و فروشگاه جدید" if is_new_user else "ورود به حساب موجود",
                    "طرح": user.plan,
                    "دستگاه": device_fingerprint[:24] if device_fingerprint else "-",
                },
                db=db,
                user_id=user.id,
                store_id=getattr(user, "store_id", None),
                path="/api/auth/otp/verify",
                status_code=200,
                dedupe=False,
            )
        except Exception:
            logger.exception("Failed to emit OTP %s alert for user_id=%s", "signup" if is_new_user else "login", user.id)

    token_resp = TokenResponse(
        access_token=token,
        token_type="bearer",
        user=UserOut.model_validate(user),
    )
    object.__setattr__(token_resp, "_is_new_user", is_new_user) if hasattr(token_resp, "__dict__") else None
    return token_resp


def _phone_change_hash_key(user_id: int, phone: str) -> str:
    return f"phone_change:{user_id}:{phone}"


def request_phone_change_otp(
    db: Session,
    user: User,
    new_phone_raw: str,
    source_ip: str | None = None,
    channel: str = "sms",
) -> dict[str, Any]:
    try:
        new_phone = normalize_iranian_mobile(new_phone_raw)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(err),
        ) from err

    if new_phone == user.phone:
        raise HTTPException(status_code=400, detail="شماره جدید نباید با شماره فعلی یکسان باشد")

    taken = db.scalar(select(User.id).where(User.phone == new_phone, User.id != user.id))
    if taken is not None:
        raise HTTPException(status_code=409, detail="امکان ثبت این شماره تلفن وجود ندارد")

    has_polmsg = bool(settings.POLMSG_BASE_URL and settings.POLMSG_SECRET)
    if channel == "bale" and not has_polmsg and not settings.BALE_BOT_TOKEN:
        raise HTTPException(503, detail="درگاه بله هنوز فعال نشده است.")

    now = _now()
    latest_code = db.scalar(
        select(LoginOtpCode)
        .where(LoginOtpCode.phone == new_phone, LoginOtpCode.used_at.is_(None))
        .order_by(LoginOtpCode.created_at.desc())
    )
    if latest_code is not None:
        elapsed = (now - _to_utc(latest_code.created_at)).total_seconds()
        if elapsed < OTP_COOLDOWN_SECONDS:
            wait = int(OTP_COOLDOWN_SECONDS - elapsed)
            raise HTTPException(status_code=429, detail=f"لطفاً {wait} ثانیه صبر کنید.")

    one_hour_ago = now - timedelta(hours=1)
    hourly_count = db.scalar(
        select(func.count(LoginOtpCode.id)).where(
            LoginOtpCode.phone == new_phone,
            LoginOtpCode.created_at >= one_hour_ago,
        )
    ) or 0
    if hourly_count >= OTP_HOURLY_LIMIT:
        raise HTTPException(status_code=429, detail="تعداد درخواست کد بیش از حد مجاز است.")

    code = f"{secrets.randbelow(90000) + 10000}"
    record = LoginOtpCode(
        phone=new_phone,
        code_hash=hash_otp_code(_phone_change_hash_key(user.id, new_phone), code),
        expires_at=now + timedelta(seconds=OTP_EXPIRY_SECONDS),
        source_ip=source_ip,
    )
    db.add(record)
    db.commit()

    if channel == "bale" and has_polmsg:
        _send_bale_via_polmsg(new_phone, code)
    elif channel != "bale":
        get_sms_provider().send_otp(new_phone, code)

    return {"cooldown": OTP_COOLDOWN_SECONDS, "expires_in": OTP_EXPIRY_SECONDS}


def confirm_phone_change_otp(
    db: Session,
    user: User,
    new_phone_raw: str,
    code_raw: str,
) -> User:
    try:
        new_phone = normalize_iranian_mobile(new_phone_raw)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(err),
        ) from err

    now = _now()
    latest = db.scalar(
        select(LoginOtpCode)
        .where(LoginOtpCode.phone == new_phone, LoginOtpCode.used_at.is_(None))
        .order_by(LoginOtpCode.created_at.desc())
    )
    if latest is None or _to_utc(latest.expires_at) < now:
        raise HTTPException(status_code=400, detail="کد تایید منقضی شده یا نامعتبر است")
    if (latest.attempts or 0) >= OTP_MAX_ATTEMPTS:
        raise HTTPException(status_code=429, detail="تعداد تلاش‌های ناموفق بیش از حد مجاز است")

    expected_hash = hash_otp_code(_phone_change_hash_key(user.id, new_phone), code_raw.strip())
    if not secrets.compare_digest(latest.code_hash, expected_hash):
        latest.attempts = (latest.attempts or 0) + 1
        db.commit()
        raise HTTPException(status_code=400, detail="کد تایید صحیح نیست")

    taken = db.scalar(select(User.id).where(User.phone == new_phone, User.id != user.id))
    if taken is not None:
        raise HTTPException(status_code=409, detail="امکان ثبت این شماره تلفن وجود ندارد")

    latest.used_at = now
    user.phone = new_phone
    db.commit()
    db.refresh(user)
    attach_store_context(db, user)
    return user
