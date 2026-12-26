import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
import urllib.request

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, or_, select, update

from ..deps import CurrentAdmin, CurrentPlanManager, CurrentUserManager, DbSession
from ..config import settings
from ..models import (
    AdminAuditLog,
    AppLog,
    CatalogProduct,
    Industry,
    InventoryItem,
    Store,
    StoreMembership,
    StorePlanGrant,
    SubscriptionPlan,
    SyncChange,
    SyncOperation,
    User,
)
from ..schemas import (
    AdminSubscriptionUpdate,
    AdminUserOut,
    AdminUserRoleUpdate,
    AdminUserStateUpdate,
    AdminDevicePolicyUpdate,
    AdminStatsOut,
    AdminStoreOut,
    AdminLogsResponse,
    AdminLogItem,
    AdminAiUsageOut,
    AiUsageModelBreakdown,
    AiUsageStoreBreakdown,
    PlatformConfigOut,
    PlatformConfigUpdate,
    PlanCreate,
    PlanDefinitionOut,
    PlanPatch,
    StorePlanGrantCreate,
    StorePlanGrantOut,
    StorePlanGrantRevoke,
)
from ..services.platform_config_service import get_platform_config, update_platform_config
from ..services.logging_service import send_shagerd_telegram_alert
from ..services.audit_service import record_admin_action
from ..plans import PLAN_CATALOG, subscription_expired
from ..entitlements import registry_payload, validate_policy
from ..services.authorization_service import RoleId, set_role
from ..services.subscription_service import (
    assign_subscription,
    entitlement_for_user,
    list_plans,
    plan_payload,
)
from ..services.plan_policy import effective_device_policy
from ..services.plan_pricing import price_minor_from_toman, validate_invoice_allocation, validate_offer_configuration
from ..services.entitlement_grant_service import create_store_grant, grant_payload, revoke_store_grant

router = APIRouter(prefix="/admin", tags=["administration"])


def _validate_duration(duration: int | None, unit: str | None) -> None:
    if (duration is None) != (unit is None):
        raise HTTPException(status_code=422, detail="PLAN_DURATION_INVALID")


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _user_or_404(db: DbSession, user_id: int) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="USER_NOT_FOUND")
    return user


def _admin_user_payload(db: DbSession, user: User) -> dict:
    try:
        subscription_status = entitlement_for_user(db, user)["status"]
    except HTTPException as error:
        if error.status_code != 409 or error.detail != "STORE_CONTEXT_AMBIGUOUS":
            raise
        # A platform directory row can show the account subscription without
        # selecting a store or changing the user's operational permissions.
        subscription_status = "expired" if subscription_expired(user.plan, user.subscription_expires_at) else "active"
    last_activity = max(
        (timestamp for session in user.sessions if (timestamp := _as_utc(session.last_seen)) is not None),
        default=None,
    )
    remaining_days = None
    device_policy = effective_device_policy(db, user)
    owner_store_id = db.scalar(select(Store.id).where(Store.owner_user_id == user.id))
    if user.subscription_expires_at is not None:
        expiration = user.subscription_expires_at
        if expiration.tzinfo is None:
            expiration = expiration.replace(tzinfo=timezone.utc)
        remaining_days = max(0, (expiration - datetime.now(timezone.utc)).days)
    return {
        **AdminUserOut.model_validate(
            {
                **user.__dict__,
                "subscription_status": subscription_status,
                "last_activity_at": last_activity,
                "remaining_days": remaining_days,
                "device_limit_mode": user.device_limit_mode,
                "device_limit_override": user.device_limit_override,
                "effective_device_limit": device_policy["limit"],
                "device_limit_source": device_policy["source"],
                "active_session_count": sum(1 for session in user.sessions if session.is_active),
                "store_id": owner_store_id,
            }
        ).model_dump(),
    }


@router.patch("/users/{user_id}/device-policy", response_model=AdminUserOut)
def update_user_device_policy(
    user_id: int,
    payload: AdminDevicePolicyUpdate,
    admin: CurrentUserManager,
    db: DbSession,
):
    if payload.mode == "limited":
        raise HTTPException(status_code=409, detail="DEVICE_RESTRICTION_NOT_AVAILABLE_V1")
    user = _user_or_404(db, user_id)
    user.device_limit_mode = payload.mode
    user.device_limit_override = payload.limit if payload.mode == "limited" else None
    record_admin_action(db, admin, "device_policy.updated", user, {
        "mode": payload.mode, "limit": payload.limit,
    })
    db.commit()
    db.refresh(user)
    return _admin_user_payload(db, user)


@router.get("/users", response_model=list[AdminUserOut])
def list_users(_: CurrentAdmin, db: DbSession):
    users = list(
        db.scalars(select(User).order_by(User.created_at.desc(), User.id.desc()))
    )
    return [_admin_user_payload(db, user) for user in users]


@router.patch("/users/{user_id}/state", response_model=AdminUserOut)
def update_user_state(
    user_id: int,
    payload: AdminUserStateUpdate,
    admin: CurrentUserManager,
    db: DbSession,
):
    user = _user_or_404(db, user_id)
    if user.is_system_admin and not payload.is_active:
        raise HTTPException(status_code=409, detail="SYSTEM_ADMIN_IMMUTABLE")
    if user.id == admin.id and not payload.is_active:
        raise HTTPException(status_code=400, detail="CANNOT_DISABLE_SELF")

    user.is_active = payload.is_active
    if not user.is_active:
        for session in user.sessions:
            session.is_active = False
    record_admin_action(
        db,
        admin,
        "account.enabled" if payload.is_active else "account.disabled",
        user,
    )
    db.commit()
    db.refresh(user)
    return _admin_user_payload(db, user)


@router.patch("/users/{user_id}/role", response_model=AdminUserOut)
def update_user_role(
    user_id: int,
    payload: AdminUserRoleUpdate,
    admin: CurrentUserManager,
    db: DbSession,
):
    user = _user_or_404(db, user_id)
    role = RoleId(payload.role)
    if user.id == admin.id and not user.is_system_admin and role is not RoleId.ADMIN:
        raise HTTPException(status_code=400, detail="CANNOT_DEMOTE_SELF")
    set_role(user, role)
    record_admin_action(
        db,
        admin,
        "role.admin_granted" if role is RoleId.ADMIN else "role.admin_revoked",
        user,
    )
    db.commit()
    db.refresh(user)
    return _admin_user_payload(db, user)


@router.patch("/users/{user_id}/subscription", response_model=AdminUserOut)
def update_user_subscription(
    user_id: int,
    payload: AdminSubscriptionUpdate,
    admin: CurrentUserManager,
    db: DbSession,
):
    user = _user_or_404(db, user_id)
    previous = {
        "plan": user.plan,
        "started_at": (
            user.subscription_started_at.isoformat()
            if user.subscription_started_at
            else None
        ),
        "expires_at": (
            user.subscription_expires_at.isoformat()
            if user.subscription_expires_at
            else None
        ),
    }
    assign_subscription(
        db,
        user,
        payload.plan,
        payload.subscription_started_at,
        payload.subscription_expires_at,
    )
    record_admin_action(
        db,
        admin,
        "subscription.changed",
        user,
        {
            "previous_plan": previous["plan"],
            "plan": user.plan,
            "previous": previous,
            "current": {
                "plan": user.plan,
                "started_at": (
                    user.subscription_started_at.isoformat()
                    if user.subscription_started_at
                    else None
                ),
                "expires_at": (
                    user.subscription_expires_at.isoformat()
                    if user.subscription_expires_at
                    else None
                ),
            },
        },
    )
    db.commit()
    db.refresh(user)
    return _admin_user_payload(db, user)


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_user(user_id: int, admin: CurrentUserManager, db: DbSession) -> None:
    user = _user_or_404(db, user_id)
    if user.is_system_admin:
        raise HTTPException(status_code=409, detail="SYSTEM_ADMIN_IMMUTABLE")
    if user.id == admin.id:
        raise HTTPException(status_code=400, detail="CANNOT_DELETE_SELF")
    if db.scalar(select(Store.id).where(Store.owner_user_id == user.id)) is not None or db.scalar(
        select(StoreMembership.id).where(StoreMembership.user_id == user.id)
    ) is not None:
        raise HTTPException(status_code=409, detail="STORE_IDENTITY_DELETE_FORBIDDEN")
    if db.scalar(select(SyncOperation.id).where(SyncOperation.actor_user_id == user.id)) is not None or db.scalar(
        select(SyncChange.id).where(SyncChange.actor_user_id == user.id)
    ) is not None:
        raise HTTPException(status_code=409, detail="ACTOR_HISTORY_DELETE_FORBIDDEN")
    inventory_items = list(user.inventory_items)
    private_catalogs = {
        item.catalog_product
        for item in inventory_items
        if not item.catalog_product.is_shared
    }
    uploaded_images = {
        path
        for path in [
            *(item.image_url for item in inventory_items),
            *(catalog.image_url for catalog in private_catalogs),
        ]
        if path and path.startswith("/uploads/")
    }

    try:
        # Audit history survives, but a deleted actor can no longer remain an FK.
        db.execute(
            update(AdminAuditLog)
            .where(AdminAuditLog.actor_user_id == user.id)
            .values(actor_user_id=None)
        )
        record_admin_action(db, admin, "user.deleted", user, {"username": user.username})
        db.flush()
        db.delete(user)
        db.flush()
        for catalog in private_catalogs:
            db.delete(catalog)
        db.commit()
    except Exception:
        db.rollback()
        raise

    for image_url in uploaded_images:
        try:
            (settings.UPLOAD_DIR / Path(image_url).name).unlink(missing_ok=True)
        except OSError:
            pass


@router.get("/plans", response_model=list[PlanDefinitionOut])
def admin_list_plans(_: CurrentPlanManager, db: DbSession):
    return [plan_payload(plan) for plan in list_plans(db)]


@router.get("/entitlements/registry")
def entitlement_registry(_: CurrentPlanManager):
    return registry_payload()


@router.get("/plans/{plan_id}/subscribers", response_model=list[AdminUserOut])
def plan_subscribers(plan_id: str, _: CurrentPlanManager, db: DbSession):
    if db.get(SubscriptionPlan, plan_id) is None:
        raise HTTPException(status_code=404, detail="PLAN_NOT_FOUND")
    users = list(
        db.scalars(
            select(User)
            .where(User.plan == plan_id)
            .order_by(User.created_at.desc(), User.id.desc())
        )
    )
    return [_admin_user_payload(db, user) for user in users]


@router.post("/plans", response_model=PlanDefinitionOut, status_code=201)
def create_plan(payload: PlanCreate, admin: CurrentPlanManager, db: DbSession):
    if db.get(SubscriptionPlan, payload.id) is not None:
        raise HTTPException(status_code=409, detail="PLAN_EXISTS")
    price_minor = price_minor_from_toman(payload.price_toman)
    validate_offer_configuration(
        plan_id=payload.id, price_minor=price_minor, duration=payload.duration,
        duration_unit=payload.duration_unit, is_offer_available=payload.is_offer_available,
    )
    validate_policy(payload.features, payload.limits)
    validate_invoice_allocation(payload.id, payload.features)
    plan = SubscriptionPlan(
        id=payload.id,
        name=payload.name,
        description=payload.description,
        price_minor=price_minor,
        currency="IRR",
        duration=payload.duration,
        duration_unit=payload.duration_unit,
        is_offer_available=payload.is_offer_available,
        is_active=payload.is_active,
        features_json=json.dumps(payload.features),
        limits_json=json.dumps(payload.limits),
    )
    db.add(plan)
    record_admin_action(db, admin, "plan.created", metadata={"plan": plan.id, "reason": payload.reason})
    db.commit()
    db.refresh(plan)
    return plan_payload(plan)


@router.patch("/plans/{plan_id}", response_model=PlanDefinitionOut)
def update_plan(
    plan_id: str,
    payload: PlanPatch,
    admin: CurrentPlanManager,
    db: DbSession,
):
    plan = db.scalar(
        select(SubscriptionPlan)
        .where(SubscriptionPlan.id == plan_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if plan is None:
        raise HTTPException(status_code=404, detail="PLAN_NOT_FOUND")
    values = payload.model_dump(exclude_unset=True)
    expected_revision = values.pop("expected_revision")
    reason = values.pop("reason")
    if plan.policy_revision != expected_revision:
        raise HTTPException(status_code=409, detail="PLAN_REVISION_CONFLICT")
    if "price_toman" in values:
        values["price_minor"] = price_minor_from_toman(values.pop("price_toman"))
    resulting_duration = values.get("duration", plan.duration)
    resulting_unit = values.get("duration_unit", plan.duration_unit)
    resulting_price = values.get("price_minor", plan.price_minor)
    resulting_offer_available = values.get("is_offer_available", plan.is_offer_available)
    validate_offer_configuration(
        plan_id=plan.id, price_minor=resulting_price, duration=resulting_duration,
        duration_unit=resulting_unit, is_offer_available=resulting_offer_available,
    )
    resulting_features = values.get("features", json.loads(plan.features_json or "{}"))
    resulting_limits = values.get("limits", json.loads(plan.limits_json or "{}"))
    validate_policy(resulting_features, resulting_limits)
    validate_invoice_allocation(plan.id, resulting_features)
    before = {
        "name": plan.name, "description": plan.description, "price_minor": plan.price_minor,
        "currency": plan.currency, "duration": plan.duration, "duration_unit": plan.duration_unit,
        "is_offer_available": plan.is_offer_available, "is_active": plan.is_active,
        "features": json.loads(plan.features_json or "{}"),
        "limits": json.loads(plan.limits_json or "{}"),
    }
    if "features" in values:
        plan.features_json = json.dumps(values.pop("features"))
    if "limits" in values:
        plan.limits_json = json.dumps(values.pop("limits"))
    for field, value in values.items():
        setattr(plan, field, value)
    plan.policy_revision += 1
    record_admin_action(db, admin, "plan.changed", metadata={
        "plan": plan.id, "reason": reason, "previous_revision": expected_revision,
        "revision": plan.policy_revision, "previous": before,
        "current": {
            "price_minor": plan.price_minor, "currency": plan.currency,
            "duration": plan.duration, "duration_unit": plan.duration_unit,
            "is_offer_available": plan.is_offer_available,
        },
        "warning": "Affects existing subscriptions immediately",
    })
    db.commit()
    db.refresh(plan)
    return plan_payload(plan)


@router.get("/grants", response_model=list[StorePlanGrantOut])
def list_grants(_: CurrentPlanManager, db: DbSession, store_id: int | None = None):
    statement = select(StorePlanGrant).order_by(StorePlanGrant.created_at.desc(), StorePlanGrant.id.desc())
    if store_id is not None:
        statement = statement.where(StorePlanGrant.store_id == store_id)
    return [grant_payload(item) for item in db.scalars(statement)]


@router.post("/grants", response_model=StorePlanGrantOut, status_code=201)
def create_grant(payload: StorePlanGrantCreate, admin: CurrentPlanManager, db: DbSession):
    grant = create_store_grant(db, admin, **payload.model_dump())
    db.commit()
    db.refresh(grant)
    return grant_payload(grant)


@router.post("/grants/{grant_id}/revoke", response_model=StorePlanGrantOut)
def revoke_grant(grant_id: int, payload: StorePlanGrantRevoke, admin: CurrentPlanManager, db: DbSession):
    grant = revoke_store_grant(db, admin, grant_id, payload.reason)
    db.commit()
    db.refresh(grant)
    return grant_payload(grant)


@router.delete("/plans/{plan_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_plan(plan_id: str, admin: CurrentPlanManager, db: DbSession) -> None:
    plan = db.get(SubscriptionPlan, plan_id)
    if plan is None:
        raise HTTPException(status_code=404, detail="PLAN_NOT_FOUND")
    if plan_id in PLAN_CATALOG:
        raise HTTPException(status_code=409, detail="PLAN_BUILT_IN")
    if db.scalar(select(User.id).where(User.plan == plan_id).limit(1)) is not None:
        raise HTTPException(status_code=409, detail="PLAN_HAS_SUBSCRIBERS")
    record_admin_action(db, admin, "plan.deleted", metadata={"plan": plan.id})
    db.flush()
    db.delete(plan)
    db.commit()


@router.get("/audit")
def audit_log(_: CurrentAdmin, db: DbSession, limit: int = 100):
    records = list(
        db.scalars(
            select(AdminAuditLog)
            .order_by(AdminAuditLog.created_at.desc(), AdminAuditLog.id.desc())
            .limit(min(max(limit, 1), 500))
        )
    )
    return [
        {
            "id": item.id,
            "actor_user_id": item.actor_user_id,
            "target_user_id": item.target_user_id,
            "action": item.action,
            "metadata": json.loads(item.metadata_json) if item.metadata_json else None,
            "created_at": item.created_at,
        }
        for item in records
    ]


# =========================================================
# PLATFORM SETTINGS & CONFIG
# =========================================================

@router.get("/config", response_model=PlatformConfigOut)
def get_config(_: CurrentAdmin, db: DbSession):
    cfg = get_platform_config(db)
    return PlatformConfigOut(**cfg)


@router.patch("/config", response_model=PlatformConfigOut)
def patch_config(
    payload: PlatformConfigUpdate,
    admin: CurrentAdmin,
    db: DbSession,
):
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        return PlatformConfigOut(**get_platform_config(db))

    new_cfg = update_platform_config(db, updates)
    record_admin_action(
        db,
        admin,
        "platform_config.updated",
        metadata=updates,
    )
    db.commit()

    try:
        send_shagerd_telegram_alert(
            event_type="admin",
            title="تغییر تنظیمات کلی سامانه",
            fields={
                "مدیر اقدام‌کننده": admin.username,
                "تغییرات": ", ".join(f"{k}: {v}" for k, v in updates.items()),
                "وضعیت OTP": "فعال" if new_cfg.get("otp_enabled") else "غیرفعال",
                "ثبت‌نام عمومی": "فعال" if new_cfg.get("registration_enabled") else "غیرفعال",
            },
            db=db,
            user_id=admin.id,
            path="/api/admin/config",
            status_code=200,
        )
    except Exception:
        pass

    return PlatformConfigOut(**new_cfg)


# =========================================================
# PLATFORM STATS & METRICS
# =========================================================

@router.get("/stats", response_model=AdminStatsOut)
def get_stats(_: CurrentAdmin, db: DbSession):
    total_users = db.scalar(select(func.count(User.id))) or 0
    active_users = db.scalar(select(func.count(User.id)).where(User.is_active.is_(True))) or 0

    plan_rows = db.execute(
        select(User.plan, func.count(User.id)).group_by(User.plan)
    ).all()
    users_by_plan = {row[0] or "free": row[1] for row in plan_rows}

    total_stores = db.scalar(select(func.count(Store.id))) or 0

    inv_stats = db.execute(
        select(
            func.count(InventoryItem.id),
            func.coalesce(func.sum(InventoryItem.quantity), 0.0),
            func.coalesce(
                func.sum(
                    InventoryItem.quantity * func.coalesce(InventoryItem.price, InventoryItem.sale_price, 0.0)
                ),
                0.0,
            ),
        ).where(InventoryItem.deleted_at.is_(None))
    ).first()

    total_items = inv_stats[0] if inv_stats else 0
    total_quantity = float(inv_stats[1]) if inv_stats else 0.0
    total_inventory_value = float(inv_stats[2]) if inv_stats else 0.0

    today_utc = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    try:
        total_logs_today = db.scalar(
            select(func.count(AppLog.id)).where(AppLog.created_at >= today_utc)
        ) or 0
        error_logs_today = db.scalar(
            select(func.count(AppLog.id)).where(
                AppLog.created_at >= today_utc,
                AppLog.level.in_(["error", "critical"]),
            )
        ) or 0
    except Exception:
        total_logs_today = 0
        error_logs_today = 0

    config = get_platform_config(db)

    return AdminStatsOut(
        total_users=total_users,
        active_users=active_users,
        users_by_plan=users_by_plan,
        total_stores=total_stores,
        total_items=total_items,
        total_quantity=total_quantity,
        total_inventory_value=total_inventory_value,
        total_logs_today=total_logs_today,
        error_logs_today=error_logs_today,
        config=config,
    )


# =========================================================
# STORES DIRECTORY
# =========================================================

@router.get("/stores", response_model=list[AdminStoreOut])
def list_stores(_: CurrentAdmin, db: DbSession):
    stores = list(db.scalars(select(Store).order_by(Store.created_at.desc(), Store.id.desc())))
    result: list[AdminStoreOut] = []

    for store in stores:
        owner = db.get(User, store.owner_user_id) if store.owner_user_id else None
        industry = db.get(Industry, store.industry_id) if store.industry_id else None

        stats = db.execute(
            select(
                func.count(InventoryItem.id),
                func.coalesce(func.sum(InventoryItem.quantity), 0.0),
                func.coalesce(
                    func.sum(
                        InventoryItem.quantity * func.coalesce(InventoryItem.price, InventoryItem.sale_price, 0.0)
                    ),
                    0.0,
                ),
            ).where(
                InventoryItem.store_id == store.id,
                InventoryItem.deleted_at.is_(None),
            )
        ).first()

        item_count = stats[0] if stats else 0
        total_units = float(stats[1]) if stats else 0.0
        total_inventory_value = float(stats[2]) if stats else 0.0

        owner_name = None
        if owner:
            owner_name = f"{owner.first_name or ''} {owner.last_name or ''}".strip() or owner.username

        result.append(
            AdminStoreOut(
                id=store.id,
                name=store.name,
                owner_user_id=store.owner_user_id or 0,
                owner_username=owner.username if owner else None,
                owner_name=owner_name,
                owner_phone=owner.phone if owner else None,
                plan=store.plan,
                industry_id=store.industry_id,
                industry_name=industry.name if industry else None,
                operating_mode=store.operating_mode or "standard",
                item_count=item_count,
                total_units=total_units,
                total_inventory_value=total_inventory_value,
                created_at=store.created_at,
            )
        )

    return result


# =========================================================
# SYSTEM LOGS & TELEGRAM RELAY
# =========================================================

@router.get("/logs", response_model=AdminLogsResponse)
def list_logs(
    _: CurrentAdmin,
    db: DbSession,
    level: str | None = None,
    source: str | None = None,
    query: str | None = None,
    limit: int = 50,
    offset: int = 0,
):
    try:
        stmt = select(AppLog)
        count_stmt = select(func.count(AppLog.id))

        if level:
            stmt = stmt.where(AppLog.level == level.lower())
            count_stmt = count_stmt.where(AppLog.level == level.lower())
        if source:
            stmt = stmt.where(AppLog.source == source.lower())
            count_stmt = count_stmt.where(AppLog.source == source.lower())
        if query:
            pattern = f"%{query}%"
            filter_clause = or_(
                AppLog.message.ilike(pattern),
                AppLog.event.ilike(pattern),
                AppLog.path.ilike(pattern),
            )
            stmt = stmt.where(filter_clause)
            count_stmt = count_stmt.where(filter_clause)

        total = db.scalar(count_stmt) or 0
        rows = list(
            db.scalars(
                stmt.order_by(AppLog.created_at.desc(), AppLog.id.desc())
                .offset(max(offset, 0))
                .limit(min(max(limit, 1), 200))
            )
        )

        items = [
            AdminLogItem(
                id=r.id,
                created_at=r.created_at,
                level=r.level,
                source=r.source,
                event=r.event,
                user_id=r.user_id,
                store_id=r.store_id,
                request_id=r.request_id,
                path=r.path,
                status_code=r.status_code,
                message=r.message,
                details=json.loads(r.details_json) if r.details_json else None,
                ip_address=r.ip_address,
            )
            for r in rows
        ]
        return AdminLogsResponse(total=total, items=items)
    except Exception as exc:
        return AdminLogsResponse(total=0, items=[])


@router.post("/logs/test-telegram")
def test_telegram_alert(admin: CurrentAdmin, db: DbSession):
    try:
        send_shagerd_telegram_alert(
            event_type="test",
            title="تست ارسال اعلان تلگرام",
            fields={
                "ارسال‌کننده": admin.username,
                "پیام": "این یک پیام آزمایشی برای بررسی اتصال سیستم اعلان‌های لحظه‌ای تلگرام است.",
                "وضعیت سرویس": "عالی و آماده به‌کار",
            },
            db=db,
            user_id=admin.id,
            path="/api/admin/logs/test-telegram",
            status_code=200,
        )
        return {"ok": True, "message": "پیام تستی با موفقیت به تلگرام ارسال گردید."}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"خطا در ارسال به تلگرام: {exc}")


# =========================================================
# AI / OCR USAGE & COST REPORT
# =========================================================

def _fetch_dongigpt_json(url: str) -> dict | None:
    if settings.ENVIRONMENT == "test" or not settings.DONGI_OCR_TOKEN:
        return None
    try:
        req = urllib.request.Request(
            url,
            headers={"Authorization": f"Bearer {settings.DONGI_OCR_TOKEN}"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None


@router.get("/ai-usage", response_model=AdminAiUsageOut)
def get_ai_usage_report(_: CurrentAdmin, db: DbSession):
    base_url = settings.DONGI_CHAT_URL.split("/api/v1/")[0] if "/api/v1/" in settings.DONGI_CHAT_URL else "http://127.0.0.1:8031"
    dongigpt_live = _fetch_dongigpt_json(f"{base_url}/api/v1/public/me")
    models_resp = _fetch_dongigpt_json(f"{base_url}/api/v1/public/models") or {}
    available_vision_models = [
        m for m in models_resp.get("models", [])
        if m.get("vision") or "free" in str(m.get("id", "")).lower()
    ][:20]

    now = datetime.now(timezone.utc)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    week_start = today_start - timedelta(days=7)
    month_start = today_start - timedelta(days=30)

    try:
        rows = list(
            db.scalars(
                select(AppLog)
                .where(AppLog.source == "dongigpt")
                .order_by(AppLog.created_at.desc(), AppLog.id.desc())
                .limit(500)
            )
        )
    except Exception:
        rows = []

    today_requests = 0
    week_requests = 0
    month_requests = 0
    success_count = 0
    failed_count = 0
    total_cost_usd = 0.0
    total_cost_toman = 0

    model_map: dict[str, dict] = {}
    store_map: dict[int | None, dict] = {}
    store_names = {
        s.id: s.name
        for s in db.scalars(select(Store))
    }

    for r in rows:
        created = r.created_at if r.created_at.tzinfo else r.created_at.replace(tzinfo=timezone.utc)
        if created >= today_start:
            today_requests += 1
        if created >= week_start:
            week_requests += 1
        if created >= month_start:
            month_requests += 1

        is_fail = r.level in {"warn", "warning", "error", "critical"} or (r.status_code is not None and r.status_code >= 400)
        if is_fail:
            failed_count += 1
        else:
            success_count += 1

        details = {}
        if r.details_json:
            try:
                details = json.loads(r.details_json)
            except Exception:
                details = {}

        model_name = str(details.get("model") or settings.AI_VISION_MODEL)
        cost_usd = float(details.get("estimated_cost_usd") or 0.0)
        cost_toman = int(details.get("estimated_cost_toman") or 0)
        total_cost_usd += cost_usd
        total_cost_toman += cost_toman

        m_entry = model_map.setdefault(model_name, {
            "model": model_name,
            "count": 0,
            "success_count": 0,
            "failed_count": 0,
            "estimated_cost_usd": 0.0,
            "estimated_cost_toman": 0,
        })
        m_entry["count"] += 1
        if is_fail:
            m_entry["failed_count"] += 1
        else:
            m_entry["success_count"] += 1
        m_entry["estimated_cost_usd"] += cost_usd
        m_entry["estimated_cost_toman"] += cost_toman

        s_entry = store_map.setdefault(r.store_id, {
            "store_id": r.store_id,
            "store_name": store_names.get(r.store_id, f"فروشگاه #{r.store_id}") if r.store_id else "سیستمی",
            "count": 0,
            "success_count": 0,
            "failed_count": 0,
            "last_used_at": created,
        })
        s_entry["count"] += 1
        if is_fail:
            s_entry["failed_count"] += 1
        else:
            s_entry["success_count"] += 1

    recent_logs = [
        AdminLogItem(
            id=r.id,
            created_at=r.created_at,
            level=r.level,
            source=r.source,
            event=r.event,
            user_id=r.user_id,
            store_id=r.store_id,
            request_id=r.request_id,
            path=r.path,
            status_code=r.status_code,
            message=r.message,
            details=json.loads(r.details_json) if r.details_json else None,
            ip_address=r.ip_address,
        )
        for r in rows[:50]
    ]

    return AdminAiUsageOut(
        active_ocr_url=settings.DONGI_OCR_URL,
        active_chat_url=settings.DONGI_CHAT_URL,
        active_vision_model=settings.AI_VISION_MODEL,
        dongigpt_live=dongigpt_live,
        available_vision_models=available_vision_models,
        today_requests=today_requests,
        week_requests=week_requests,
        month_requests=month_requests,
        total_requests=len(rows),
        success_count=success_count,
        failed_count=failed_count,
        total_estimated_cost_usd=round(total_cost_usd, 4),
        total_estimated_cost_toman=total_cost_toman,
        by_model=[AiUsageModelBreakdown(**v) for v in model_map.values()],
        by_store=[AiUsageStoreBreakdown(**v) for v in store_map.values()],
        recent_logs=recent_logs,
    )

