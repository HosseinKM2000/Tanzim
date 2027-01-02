import logging
from fastapi import APIRouter, HTTPException, Request, status

logger = logging.getLogger("tanzim.auth")
from sqlalchemy import select
from fastapi import Header

from ..deps import CurrentUser, DbSession, DeviceFingerprint
from ..models import User
from ..schemas import (
    IndustrySelect,
    LoginRequest,
    MessageResponse,
    PasswordUpdate,
    PasswordRecoveryRequest,
    PasswordRecoveryResponse,
    OtpRequest,
    OtpRequestResponse,
    OtpVerifyRequest,
    PhoneChangeConfirmIn,
    PhoneChangeRequestIn,
    SignupRequest,
    TokenResponse,
    UserOut,
    UserUpdate,
)

from ..services.auth_service import (
    signup as signup_service,
    login as login_service,
    logout,
    update_user,
    update_password as update_password_service,
)
from ..services.catalog_provisioning_service import provision_industry_inventory
from ..services.password_recovery_service import request_recovery
from ..services.otp_service import (
    confirm_phone_change_otp,
    request_otp,
    request_phone_change_otp,
    verify_otp_and_login,
)

router = APIRouter(
    prefix="/auth",
    tags=["auth"],
)


# =========================================================
# CHECK USERNAME
# =========================================================

def _username_taken(
    db: DbSession,
    username: str,
    exclude_id: int | None = None,
) -> bool:

    stmt = select(User).where(User.username == username)

    if exclude_id:
        stmt = stmt.where(User.id != exclude_id)

    return db.scalar(stmt) is not None


# =========================================================
# SIGNUP
# =========================================================

@router.post(
    "/signup",
    response_model=TokenResponse,
    status_code=status.HTTP_201_CREATED,
)
def signup(
    payload: SignupRequest,
    request: Request,
    db: DbSession,
):

    if _username_taken(db, payload.username):
        raise HTTPException(
            status_code=409,
            detail="Username already exists",
        )

    res = signup_service(
        db=db,
        payload=payload,
    )
    try:
        from ..services.logging_service import send_shagerd_telegram_alert
        full_name = " ".join(p for p in (payload.first_name, payload.last_name) if p).strip() or payload.username
        send_shagerd_telegram_alert(
            event_type="signup",
            title="🎉 ثبت‌نام کاربر جدید در تنظیم!",
            fields={
                "نام فروشگاه": res.user.store_name or full_name,
                "نام مدیر": full_name,
                "شماره موبایل": res.user.phone or payload.phone,
            },
            db=db,
            user_id=res.user.id,
            store_id=res.user.store_id,
            path="/api/auth/signup",
            status_code=201,
            ip_address=request.client.host if request.client else None,
            user_agent=request.headers.get("user-agent"),
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to emit signup alert for user_id=%s", res.user.id)
    return res


# =========================================================
# AUTH CONFIG (PUBLIC)
# =========================================================

@router.get("/config")
def auth_config(db: DbSession):
    from ..services.platform_config_service import get_platform_setting
    from ..config import settings
    return {
        "bale_enabled": bool((settings.POLMSG_BASE_URL and settings.POLMSG_SECRET) or settings.BALE_BOT_TOKEN),
        "otp_enabled": bool(get_platform_setting(db, "otp_enabled", False)),
        "registration_enabled": bool(get_platform_setting(db, "registration_enabled", True)),
    }


# =========================================================
# OTP LOGIN & REGISTRATION
# =========================================================

@router.post(
    "/otp/request",
    response_model=OtpRequestResponse,
)
def otp_request_endpoint(
    payload: OtpRequest,
    request: Request,
    db: DbSession,
):
    from ..services.platform_config_service import get_platform_setting
    from ..config import settings
    otp_active = True if settings.ENVIRONMENT == "test" else bool(get_platform_setting(db, "otp_enabled", False))
    if not otp_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="ورود و ثبت‌نام با پیامک موقتاً غیرفعال است. لطفاً با نام کاربری و رمز عبور وارد شوید.",
        )
    client_ip = request.client.host if request.client else "unknown"
    res = request_otp(
        db=db,
        phone_raw=payload.phone,
        source_ip=client_ip,
        channel=payload.channel,
    )
    try:
        from ..services.logging_service import send_shagerd_telegram_alert
        is_new_otp = bool(res.get("is_new_user", False)) if isinstance(res, dict) else bool(getattr(res, "is_new_user", False))
        status_label = "🆕 کاربر جدید" if is_new_otp else "👤 کاربر ثبت‌شده"
        send_shagerd_telegram_alert(
            event_type="otp",
            title="📲 درخواست کد تأیید ورود (OTP)",
            fields={
                "شماره": payload.phone,
                "کانال ارسال": payload.channel or "sms",
                "وضعیت": status_label,
            },
            db=db,
            path="/api/auth/otp/request",
            status_code=200,
            ip_address=client_ip if client_ip != "unknown" else None,
            user_agent=request.headers.get("user-agent"),
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to emit OTP request alert for phone=%s", payload.phone)
    return res


@router.post(
    "/otp/verify",
    response_model=TokenResponse,
)
def otp_verify_endpoint(
    payload: OtpVerifyRequest,
    request: Request,
    db: DbSession,
):
    res = verify_otp_and_login(
        db=db,
        phone_raw=payload.phone,
        code_raw=payload.code,
        consent_version=payload.consent_version,
        device_fingerprint=payload.device_fingerprint,
        full_name=payload.full_name,
        store_name=payload.store_name,
        emit_alert=False,
    )
    try:
        from ..services.logging_service import send_shagerd_telegram_alert
        full_name = " ".join(p for p in (res.user.first_name, res.user.last_name) if p).strip() or res.user.username
        is_new = bool(getattr(res, "_is_new_user", False))
        send_shagerd_telegram_alert(
            event_type="signup" if is_new else "login",
            title="🎉 ثبت‌نام کاربر جدید در تنظیم (OTP)!" if is_new else "🔑 ورود کاربر به تنظیم (OTP)",
            fields={
                "نام فروشگاه": res.user.store_name or "-",
                "نام مدیر": full_name,
                "نام کاربری": res.user.username,
                "شماره موبایل": res.user.phone or payload.phone,
                "نوع عملیات": "ساخت حساب و فروشگاه جدید" if is_new else "ورود به حساب موجود",
            },
            db=db,
            user_id=res.user.id,
            store_id=res.user.store_id,
            path="/api/auth/otp/verify",
            status_code=200,
            ip_address=request.client.host if request.client else None,
            user_agent=request.headers.get("user-agent"),
            dedupe=False,
        )
    except Exception:
        logger.exception("Failed to emit OTP verify alert for user_id=%s", res.user.id)
    return res


# =========================================================
# LOGIN
# =========================================================

@router.post(
    "/login",
    response_model=TokenResponse,
)
def login(
    payload: LoginRequest,
    request: Request,
    db: DbSession,
):
    res = login_service(
        db=db,
        payload=payload,
    )
    try:
        from ..services.logging_service import send_shagerd_telegram_alert
        full_name = " ".join(p for p in (res.user.first_name, res.user.last_name) if p).strip() or res.user.username
        send_shagerd_telegram_alert(
            event_type="login",
            title="🔑 ورود کاربر به تنظیم",
            fields={
                "نام فروشگاه": res.user.store_name or "-",
                "نام مدیر": full_name,
                "شماره موبایل": res.user.phone or res.user.username,
            },
            db=db,
            user_id=res.user.id,
            store_id=res.user.store_id,
            ip_address=request.client.host if request.client else None,
            user_agent=request.headers.get("user-agent"),
            dedupe=False,
        )
    except Exception:
        pass
    return res


@router.post(
    "/recovery/request",
    response_model=PasswordRecoveryResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
def password_recovery_request(
    payload: PasswordRecoveryRequest,
    request: Request,
    db: DbSession,
):
    retry_after = request_recovery(
        db,
        identifier=payload.identifier,
        source=request.client.host if request.client else "unknown",
    )
    if retry_after is not None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="PASSWORD_RECOVERY_RATE_LIMITED",
            headers={"Retry-After": str(retry_after)},
        )
    return PasswordRecoveryResponse()


# =========================================================
# CURRENT USER
# =========================================================

@router.get(
    "/me",
    response_model=UserOut,
)
def me(
    current_user: CurrentUser,
):
    return current_user


# =========================================================
# UPDATE PROFILE
# =========================================================

@router.patch(
    "/me",
    response_model=UserOut,
)
def update_me(
    payload: UserUpdate,
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    if (
        payload.username
        and _username_taken(
            db,
            payload.username,
            current_user.id,
        )
    ):
        raise HTTPException(
            status_code=409,
            detail="Username already exists",
        )

    before_fields = {
        "first_name": current_user.first_name,
        "last_name": current_user.last_name,
        "username": current_user.username,
        "store_name": getattr(current_user, "store_name", None),
        "price_display_unit": getattr(current_user, "price_display_unit", None),
    }
    updated = update_user(
        db=db,
        user=current_user,
        payload=payload,
    )
    response_out = UserOut.model_validate(updated)
    try:
        from ..services.activity_log_formatter import log_operational_event
        changes: list[str] = []
        if payload.first_name is not None and payload.first_name != before_fields["first_name"]:
            changes.append(f"نام: «{before_fields['first_name'] or '-'}» ← «{response_out.first_name or '-'}»")
        if payload.last_name is not None and payload.last_name != before_fields["last_name"]:
            changes.append(f"نام خانوادگی: «{before_fields['last_name'] or '-'}» ← «{response_out.last_name or '-'}»")
        if payload.username is not None and payload.username != before_fields["username"]:
            changes.append(f"نام کاربری: «{before_fields['username']}» ← «{response_out.username}»")
        new_store_name = response_out.store_name
        if new_store_name and new_store_name != before_fields["store_name"]:
            changes.append(f"نام فروشگاه: «{before_fields['store_name'] or '-'}» ← «{new_store_name}»")
        new_unit = response_out.price_display_unit
        if new_unit and new_unit != before_fields["price_display_unit"]:
            unit_fa = {"TOMAN": "تومان", "RIAL": "ریال"}
            changes.append(f"واحد قیمت: {unit_fa.get(str(before_fields['price_display_unit']), '-')} ← {unit_fa.get(str(new_unit), str(new_unit))}")
        if changes:
            log_operational_event(
                db, updated, event_type="admin", title="✏️ ویرایش مشخصات پروفایل و فروشگاه",
                extra_fields={"📝 تغییرات": "\n" + "\n".join(f"• {c}" for c in changes)},
                path="/api/auth/me", request=request,
            )
    except Exception:
        logger.exception("Failed to log profile update")
    return response_out

# =========================================================
# CHANGE PASSWORD
# =========================================================

@router.patch(
    "/me/password",
    response_model=MessageResponse,
)
def update_password(
    payload: PasswordUpdate,
    current_user: CurrentUser,
    db: DbSession,
    device_fingerprint: DeviceFingerprint,
):

    update_password_service(
        db=db,
        user=current_user,
        current_password=payload.current_password,
        new_password=payload.new_password,
        current_fingerprint=device_fingerprint,
    )

    return MessageResponse(
        message="Password updated successfully.",
    )


# =========================================================
# SET INDUSTRY
# =========================================================

@router.patch(
    "/industry",
    response_model=UserOut,
)
def set_industry(
    payload: IndustrySelect,
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    res = provision_industry_inventory(
        db=db,
        user=current_user,
        industry_id=payload.industry_id,
    )
    response_out = UserOut.model_validate(res)
    try:
        from ..models import Industry
        from ..services.activity_log_formatter import log_operational_event
        ind = db.get(Industry, payload.industry_id)
        log_operational_event(
            db, res, event_type="admin", title="🏭 انتخاب حوزه کاری فروشگاه",
            extra_fields={"حوزه کاری": ind.name if ind else f"#{payload.industry_id}"},
            path="/api/auth/industry", request=request,
        )
    except Exception:
        logger.exception("Failed to log industry selection")
    return response_out

@router.post("/logout")
def logout_endpoint(
    current_user: CurrentUser,
    db: DbSession,
    device_fingerprint: str = Header(
        alias="X-Device-Fingerprint"
    ),
):
    logout(
        db=db,
        current_user=current_user,
        fingerprint=device_fingerprint,
    )

    return {
        "message": "Logged out successfully"
    }


@router.post("/me/phone/request")
def request_phone_change(
    payload: PhoneChangeRequestIn,
    request: Request,
    current_user: CurrentUser,
    db: DbSession,
):
    source_ip = request.client.host if request.client else None
    return request_phone_change_otp(
        db=db,
        user=current_user,
        new_phone_raw=payload.new_phone,
        source_ip=source_ip,
        channel=payload.channel,
    )


@router.post("/me/phone/confirm", response_model=UserOut)
def confirm_phone_change(
    payload: PhoneChangeConfirmIn,
    current_user: CurrentUser,
    db: DbSession,
):
    return confirm_phone_change_otp(
        db=db,
        user=current_user,
        new_phone_raw=payload.new_phone,
        code_raw=payload.code,
    )
