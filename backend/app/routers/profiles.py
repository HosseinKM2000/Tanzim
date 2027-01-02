from __future__ import annotations

import json
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..deps import CurrentUser, DbSession
from ..models import Industry, InventoryItem, Store, StoreMembership, StoreRole, User
from ..schemas import UserOut
from ..services.activity_log_formatter import log_operational_event
from ..services.authorization_service import is_admin
from ..services.catalog_provisioning_service import provision_industry_inventory
from ..services.store_service import StoreContext, attach_store_context, owner_store_context
from ..services.subscription_service import entitlement_for_user

router = APIRouter(prefix="/profiles", tags=["profiles"])

MAX_PROFILES_PER_USER = 3


class ProfileCreateIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    industry_id: int | None = None


class ProfileOut(BaseModel):
    store_id: int
    name: str
    industry_id: int | None = None
    industry_name: str | None = None
    plan: str
    is_owner: bool
    is_active: bool
    item_count: int = 0
    created_at: datetime


class ProfilesListOut(BaseModel):
    max_profiles: int = MAX_PROFILES_PER_USER
    owned_count: int
    extra_profiles_unlocked: int
    can_create_more: bool
    requires_subscription: bool
    active_store_id: int | None = None
    profiles: list[ProfileOut]


class ProfileMutationOut(BaseModel):
    profile: ProfileOut
    user: UserOut


class PriceDisplayUnitIn(BaseModel):
    price_display_unit: str


@router.patch("/active/price-display-unit", response_model=UserOut)
def update_price_display_unit(payload: PriceDisplayUnitIn, request: Request, current_user: CurrentUser, db: DbSession):
    """Change presentation only; stored operational amounts are never rewritten."""
    if payload.price_display_unit not in {"TOMAN", "RIAL"}:
        raise HTTPException(status_code=422, detail="PRICE_DISPLAY_UNIT_INVALID")
    context = owner_store_context(db, current_user)
    previous_unit = context.store.price_display_unit or "TOMAN"
    context.store.price_display_unit = payload.price_display_unit
    context.store.currency_unit = payload.price_display_unit.lower()
    context.store.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(current_user)
    attach_store_context(db, current_user)
    response_out = UserOut.model_validate(current_user)
    if previous_unit != payload.price_display_unit:
        unit_fa = {"TOMAN": "تومان", "RIAL": "ریال"}
        log_operational_event(
            db, current_user, event_type="admin", title="💱 تغییر واحد نمایش قیمت",
            extra_fields={"واحد قیمت": f"{unit_fa.get(previous_unit, previous_unit)} ← {unit_fa.get(payload.price_display_unit, payload.price_display_unit)}"},
            path="/api/profiles/active/price-display-unit", request=request,
        )
    return response_out


def _owned_active_count(db: DbSession, user_id: int) -> int:
    return int(
        db.scalar(
            select(func.count(StoreMembership.id)).where(
                StoreMembership.user_id == user_id,
                StoreMembership.is_owner.is_(True),
                StoreMembership.status == "active",
            )
        )
        or 0
    )


def _can_create_profile(db: DbSession, user: User, owned_count: int) -> tuple[bool, bool]:
    """Returns (can_create_more, requires_subscription)."""
    if owned_count >= MAX_PROFILES_PER_USER:
        return False, False
    if owned_count == 0 or is_admin(user):
        return True, False
    unlocked = int(getattr(user, "extra_profiles_unlocked", 0) or 0)
    if owned_count < 1 + unlocked:
        return True, False
    if (user.plan or "free") == "free":
        return False, True
    try:
        ent = entitlement_for_user(db, user)
        has_paid_active = ent.get("status") == "active" and (user.plan or "free") != "free"
    except HTTPException as exc:
        if exc.detail != "PLAN_CONFIGURATION_MISSING":
            raise
        expires = getattr(user, "subscription_expires_at", None)
        if expires is not None and expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        has_paid_active = expires is None or expires > datetime.now(timezone.utc)
    if has_paid_active:
        return True, False
    return False, True


def _serialize_profile(db: DbSession, membership: StoreMembership, active_store_id: int | None) -> ProfileOut:
    store = db.get(Store, membership.store_id)
    assert store is not None
    industry = db.get(Industry, store.industry_id) if store.industry_id else None
    item_count = int(
        db.scalar(
            select(func.count(InventoryItem.id)).where(
                InventoryItem.store_id == store.id,
                InventoryItem.deleted_at.is_(None),
            )
        )
        or 0
    )
    return ProfileOut(
        store_id=store.id,
        name=store.name,
        industry_id=store.industry_id,
        industry_name=industry.name if industry else None,
        plan=store.plan or "free",
        is_owner=membership.is_owner,
        is_active=(store.id == active_store_id),
        item_count=item_count,
        created_at=store.created_at,
    )


@router.get("", response_model=ProfilesListOut)
def list_profiles(current_user: CurrentUser, db: DbSession):
    memberships = list(
        db.scalars(
            select(StoreMembership)
            .where(
                StoreMembership.user_id == current_user.id,
                StoreMembership.status == "active",
            )
            .order_by(StoreMembership.is_owner.desc(), StoreMembership.id.asc())
        )
    )
    active_store_id = getattr(current_user, "store_id", None) or current_user.active_store_id
    owned_count = sum(1 for m in memberships if m.is_owner)
    can_create, requires_sub = _can_create_profile(db, current_user, owned_count)
    return ProfilesListOut(
        max_profiles=MAX_PROFILES_PER_USER,
        owned_count=owned_count,
        extra_profiles_unlocked=int(getattr(current_user, "extra_profiles_unlocked", 0) or 0),
        can_create_more=can_create,
        requires_subscription=requires_sub,
        active_store_id=active_store_id,
        profiles=[_serialize_profile(db, m, active_store_id) for m in memberships],
    )


@router.post("", response_model=ProfileMutationOut, status_code=status.HTTP_201_CREATED)
def create_profile(payload: ProfileCreateIn, current_user: CurrentUser, db: DbSession):
    owned_count = _owned_active_count(db, current_user.id)
    if owned_count >= MAX_PROFILES_PER_USER:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="حداکثر تعداد پروفایل قابل ایجاد (۳ پروفایل) تکمیل شده است.",
        )

    can_create, requires_sub = _can_create_profile(db, current_user, owned_count)
    if not can_create or requires_sub:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="PROFILE_SUBSCRIPTION_REQUIRED",
        )

    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(status_code=422, detail="نام پروفایل الزامی است.")

    if payload.industry_id is not None:
        ind = db.get(Industry, payload.industry_id)
        if ind is None or not ind.is_active:
            raise HTTPException(status_code=404, detail="INDUSTRY_NOT_FOUND")

    store = Store(
        name=clean_name,
        owner_user_id=current_user.id,
        plan=current_user.plan if (current_user.plan or "free") != "free" else "free",
        subscription_started_at=current_user.subscription_started_at,
        subscription_expires_at=current_user.subscription_expires_at,
        industry_id=payload.industry_id,
    )
    db.add(store)
    db.flush()

    templates = {
        "سرپرست": ["products.view", "products.create", "products.edit", "products.quantity.change", "products.price.change", "categories.manage", "labels.manage", "products.bulk", "barcodes.lookup", "barcodes.manage", "labels.print", "dashboard.view", "tools.import", "tools.export", "tools.catalog", "invoices.view", "invoices.post", "invoices.cancel", "invoices.return", "counterparties.view", "counterparties.manage"],
        "اپراتور موجودی": ["products.view", "products.create", "products.edit", "products.quantity.change", "categories.manage", "labels.manage", "barcodes.lookup", "dashboard.view"],
        "ویرایشگر قیمت": ["products.view", "products.price.change", "products.sale_price.view", "products.sale_price.change", "dashboard.view"],
        "مشاهده‌گر": ["products.view", "dashboard.view"],
    }
    for role_name, permissions in templates.items():
        db.add(StoreRole(store_id=store.id, name=role_name, permissions_json=json.dumps(permissions)))

    membership = StoreMembership(
        store_id=store.id,
        user_id=current_user.id,
        is_owner=True,
        status="active",
        role_id=None,
        authorization_checked_at=datetime.now(timezone.utc),
    )
    db.add(membership)
    current_user.active_store_id = store.id
    db.flush()

    if payload.industry_id is not None:
        try:
            provision_industry_inventory(db, current_user, payload.industry_id)
        except Exception:
            import logging
            logging.getLogger(__name__).exception(
                "Failed to provision industry %s for new store %s",
                payload.industry_id,
                store.id,
            )

    db.commit()
    db.refresh(current_user)
    attach_store_context(db, current_user)

    try:
        from ..services.logging_service import send_shagerd_telegram_alert
        send_shagerd_telegram_alert(
            event_type="admin",
            title="ایجاد پروفایل جدید کسب‌وکار",
            fields={
                "کاربر": current_user.username,
                "نام پروفایل": store.name,
                "شناسه پروفایل": f"#{store.id}",
                "تعداد کل پروفایل": f"{owned_count + 1} از {MAX_PROFILES_PER_USER}",
            },
            db=db,
            user_id=current_user.id,
            store_id=store.id,
            path="/api/profiles",
            status_code=201,
        )
    except Exception:
        pass

    return ProfileMutationOut(
        profile=_serialize_profile(db, membership, store.id),
        user=UserOut.model_validate(current_user),
    )


@router.post("/{store_id}/switch", response_model=ProfileMutationOut)
def switch_profile(store_id: int, request: Request, current_user: CurrentUser, db: DbSession):
    membership = db.scalar(
        select(StoreMembership).where(
            StoreMembership.user_id == current_user.id,
            StoreMembership.store_id == store_id,
            StoreMembership.status == "active",
        )
    )
    if membership is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="PROFILE_NOT_FOUND_OR_UNAUTHORIZED",
        )

    store = db.get(Store, store_id)
    if store is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="STORE_NOT_FOUND")

    current_user.active_store_id = store.id
    db.commit()
    db.refresh(current_user)
    attach_store_context(db, current_user)
    result_out = ProfileMutationOut(
        profile=_serialize_profile(db, membership, store.id),
        user=UserOut.model_validate(current_user),
    )
    log_operational_event(
        db, current_user, event_type="admin", title="🔀 جابه‌جایی پروفایل فعال",
        extra_fields={"نام پروفایل": store.name},
        path=f"/api/profiles/{store_id}/switch", request=request,
    )

    return result_out
