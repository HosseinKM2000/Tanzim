from __future__ import annotations

import hmac
import os
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from sqlalchemy import func, or_, select

from ..deps import DbSession
from ..models import (
    AppNotification,
    Store,
    StorePlanGrant,
    SubscriptionPayment,
    User,
)
from ..schemas import (
    AdminSubscriptionUpdate,
    AdminUserOut,
    AdminUserStateUpdate,
    PlanDefinitionOut,
    StorePlanGrantCreate,
    StorePlanGrantOut,
    StorePlanGrantRevoke,
)
from ..services.audit_service import record_admin_action
from ..services.entitlement_grant_service import (
    create_store_grant,
    grant_payload,
    revoke_store_grant,
)
from ..services.subscription_service import (
    assign_subscription,
    list_plans,
    plan_payload,
)
from .admin import _admin_user_payload, _user_or_404, get_stats, list_stores
from .notifications import SendNotificationRequest


def _expected_integration_token() -> str:
    return os.getenv("SHAGERD_INTEGRATION_TOKEN", "").strip()


def require_shagerd_integration(
    x_integration_token: Annotated[str | None, Header(alias="X-Integration-Token")] = None,
) -> None:
    expected = _expected_integration_token()
    if not expected:
        raise HTTPException(status_code=503, detail="SHAGERD_INTEGRATION_NOT_CONFIGURED")
    got = (x_integration_token or "").strip()
    if not got or not hmac.compare_digest(got, expected):
        raise HTTPException(status_code=401, detail="INVALID_INTEGRATION_TOKEN")


def _integration_admin(db: DbSession) -> User:
    admin = db.scalar(
        select(User)
        .where(func.upper(User.role) == "ADMIN", User.is_active.is_(True))
        .order_by(User.id.asc())
    )
    if admin is None:
        raise HTTPException(status_code=503, detail="PLATFORM_ADMIN_NOT_FOUND")
    return admin


router = APIRouter(
    prefix="/integration/shagerd",
    tags=["shagerd-integration"],
    dependencies=[Depends(require_shagerd_integration)],
)


@router.get("/overview")
def integration_overview(db: DbSession) -> dict:
    admin = _integration_admin(db)
    stats = get_stats(admin, db)
    total_payments = db.scalar(select(func.count(SubscriptionPayment.id))) or 0
    verified_payments = db.scalar(
        select(func.count(SubscriptionPayment.id)).where(SubscriptionPayment.status == "verified")
    ) or 0
    total_revenue_toman = db.scalar(
        select(func.coalesce(func.sum(SubscriptionPayment.amount_toman), 0)).where(
            SubscriptionPayment.status == "verified"
        )
    ) or 0
    return {
        "stats": stats,
        "payments": {
            "total": int(total_payments),
            "verified": int(verified_payments),
            "revenue_toman": int(total_revenue_toman),
        },
    }


@router.get("/plans", response_model=list[PlanDefinitionOut])
def integration_list_plans(db: DbSession):
    return [plan_payload(plan) for plan in list_plans(db, active_only=False)]


@router.get("/stores")
def integration_list_stores(
    db: DbSession,
    q: str | None = Query(default=None, max_length=100),
):
    admin = _integration_admin(db)
    stores = list_stores(admin, db)
    if q and q.strip():
        needle = q.strip().lower()
        stores = [
            s
            for s in stores
            if needle in (s.name or "").lower()
            or needle in (s.owner_phone or "").lower()
            or needle in (s.owner_name or "").lower()
        ]
    return stores


@router.get("/users", response_model=list[AdminUserOut])
def integration_list_users(
    db: DbSession,
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=100, ge=1, le=500),
):
    stmt = select(User).order_by(User.id.desc())
    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                User.phone.ilike(like),
                User.username.ilike(like),
                User.first_name.ilike(like),
                User.last_name.ilike(like),
            )
        )
    users = db.scalars(stmt.limit(limit)).all()
    return [_admin_user_payload(db, u) for u in users]


@router.patch("/users/{user_id}/subscription", response_model=AdminUserOut)
def integration_update_subscription(
    user_id: int,
    payload: AdminSubscriptionUpdate,
    db: DbSession,
):
    admin = _integration_admin(db)
    user = _user_or_404(db, user_id)
    previous_plan = user.plan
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
            "source": "shagerd-admin-integration",
            "previous_plan": previous_plan,
            "plan": user.plan,
        },
    )
    db.commit()
    db.refresh(user)
    return _admin_user_payload(db, user)


@router.patch("/users/{user_id}/state", response_model=AdminUserOut)
def integration_update_user_state(
    user_id: int,
    payload: AdminUserStateUpdate,
    db: DbSession,
):
    admin = _integration_admin(db)
    user = _user_or_404(db, user_id)
    if user.id == admin.id and not payload.is_active:
        raise HTTPException(status_code=400, detail="CANNOT_DISABLE_PLATFORM_ADMIN")
    user.is_active = payload.is_active
    record_admin_action(
        db,
        admin,
        "user.state_changed",
        user,
        {"source": "shagerd-admin-integration", "is_active": user.is_active},
    )
    db.commit()
    db.refresh(user)
    return _admin_user_payload(db, user)


@router.get("/grants", response_model=list[StorePlanGrantOut])
def integration_list_grants(
    db: DbSession,
    store_id: int | None = None,
):
    stmt = select(StorePlanGrant).order_by(StorePlanGrant.created_at.desc(), StorePlanGrant.id.desc())
    if store_id is not None:
        stmt = stmt.where(StorePlanGrant.store_id == store_id)
    return [grant_payload(item) for item in db.scalars(stmt)]


@router.post("/grants", response_model=StorePlanGrantOut, status_code=201)
def integration_create_grant(payload: StorePlanGrantCreate, db: DbSession):
    admin = _integration_admin(db)
    grant = create_store_grant(db, admin, **payload.model_dump())
    db.commit()
    db.refresh(grant)
    return grant_payload(grant)


@router.post("/grants/{grant_id}/revoke", response_model=StorePlanGrantOut)
def integration_revoke_grant(grant_id: int, payload: StorePlanGrantRevoke, db: DbSession):
    admin = _integration_admin(db)
    grant = revoke_store_grant(db, admin, grant_id, payload.reason)
    db.commit()
    db.refresh(grant)
    return grant_payload(grant)


@router.get("/payments")
def integration_list_payments(
    db: DbSession,
    status: str | None = None,
    store_id: int | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict]:
    stmt = (
        select(SubscriptionPayment, User.phone, Store.name)
        .outerjoin(User, User.id == SubscriptionPayment.user_id)
        .outerjoin(Store, Store.id == SubscriptionPayment.store_id)
        .order_by(SubscriptionPayment.id.desc())
        .limit(limit)
    )
    if status:
        stmt = stmt.where(SubscriptionPayment.status == status)
    if store_id is not None:
        stmt = stmt.where(SubscriptionPayment.store_id == store_id)
    rows = db.execute(stmt).all()
    return [
        {
            "id": p.id,
            "order_ref": p.order_ref,
            "dp_id": p.dp_id,
            "user_id": p.user_id,
            "store_id": p.store_id,
            "phone": phone,
            "store_name": store_name,
            "plan_id": p.plan_id,
            "amount_toman": p.amount_toman,
            "is_first_month_discount": p.is_first_month_discount,
            "gateway": p.gateway,
            "status": p.status,
            "pay_url": p.pay_url,
            "ref_code": p.ref_code,
            "error_message": p.error_message,
            "created_at": p.created_at.isoformat() if p.created_at else None,
            "verified_at": p.verified_at.isoformat() if p.verified_at else None,
            "term_days": p.term_days,
        }
        for p, phone, store_name in rows
    ]


@router.post("/notifications")
def integration_send_notification(payload: SendNotificationRequest, db: DbSession) -> dict:
    admin = _integration_admin(db)
    expires_at = (
        datetime.now(timezone.utc) + timedelta(days=payload.expires_in_days)
        if payload.expires_in_days
        else None
    )
    created_ids: list[int] = []
    missing_user_ids: list[int] = []
    if payload.broadcast:
        row = AppNotification(
            user_id=None,
            title=payload.title.strip(),
            body=payload.body.strip(),
            kind=payload.kind,
            action_url=payload.action_url,
            action_label=payload.action_label,
            created_by_admin_id=admin.id,
            expires_at=expires_at,
        )
        db.add(row)
        db.flush()
        created_ids.append(row.id)
    else:
        target_ids = list(dict.fromkeys(payload.user_ids))
        if not target_ids:
            raise HTTPException(status_code=422, detail="TARGET_USERS_REQUIRED")
        # Reject unknown user ids before insert so Postgres FK never becomes a 500.
        existing_ids = set(
            db.scalars(select(User.id).where(User.id.in_(target_ids))).all()
        )
        missing_user_ids = [uid for uid in target_ids if uid not in existing_ids]
        if not existing_ids:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "TARGET_USERS_NOT_FOUND",
                    "missing_user_ids": missing_user_ids,
                },
            )
        for uid in target_ids:
            if uid not in existing_ids:
                continue
            row = AppNotification(
                user_id=uid,
                title=payload.title.strip(),
                body=payload.body.strip(),
                kind=payload.kind,
                action_url=payload.action_url,
                action_label=payload.action_label,
                created_by_admin_id=admin.id,
                expires_at=expires_at,
            )
            db.add(row)
            db.flush()
            created_ids.append(row.id)
    db.commit()
    return {
        "ok": True,
        "created_count": len(created_ids),
        "notification_ids": created_ids,
        "missing_user_ids": missing_user_ids,
    }
