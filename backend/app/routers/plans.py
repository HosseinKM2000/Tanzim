from __future__ import annotations

from datetime import datetime, timedelta, timezone
import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from ..config import settings
from ..deps import CurrentUser, DbSession
from ..models import AppNotification, Store, StoreMembership, StorePlanGrant, SubscriptionPayment, SubscriptionPlan
from ..plans import PLAN_CATALOG, active_campaign, campaign_offer_for_plan
from ..schemas import EntitlementOut, PlanDefinitionOut, PlanOfferOut
from ..services.dongipay_service import (
    create_dongipay_payment,
    gateway_ready,
    is_first_month_eligible,
    verify_dongipay_payment,
)
from ..services.logging_service import record_app_log
from ..services.plan_pricing import capture_plan_offer, plan_term_days, price_toman_from_minor
from ..services.subscription_service import entitlement_for_store, entitlement_for_user, list_plans, plan_payload
from ..services.store_service import owner_store_context
from ..services.subscription_usage_service import SubscriptionUsage, subscription_usage

router = APIRouter(prefix="/plans", tags=["plans"])


class PlanCheckoutOut(BaseModel):
    payment_id: int
    order_ref: str
    dp_id: str
    pay_url: str
    plan_id: str
    amount_toman: int
    is_first_month_discount: bool


class PaymentVerifyIn(BaseModel):
    dp_id: str = Field(min_length=3, max_length=64)


@router.get("", response_model=list[PlanDefinitionOut])
def available_plans(_: CurrentUser, db: DbSession):
    # Starter remains readable for historical subscribers but is not an
    # approved V1 offering presented for new selection.
    return [plan_payload(plan) for plan in list_plans(db, active_only=True) if plan.id in {"free", "personal", "pro", "vip"}]


@router.get("/current", response_model=EntitlementOut)
def current_plan(current_user: CurrentUser, db: DbSession):
    return entitlement_for_user(db, current_user)


@router.get("/usage", response_model=SubscriptionUsage)
def current_usage(current_user: CurrentUser, db: DbSession):
    return subscription_usage(db, current_user)


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _queued_grants_for_store(db: DbSession, store_id: int, now: datetime) -> list[StorePlanGrant]:
    return list(
        db.scalars(
            select(StorePlanGrant)
            .where(
                StorePlanGrant.store_id == store_id,
                StorePlanGrant.revoked_at.is_(None),
                StorePlanGrant.plan_id != "free",
                StorePlanGrant.starts_at > now,
            )
            .order_by(StorePlanGrant.starts_at.asc(), StorePlanGrant.id.asc())
        )
    )


def _latest_active_or_reserved_expiry(db: DbSession, store: Store, now: datetime) -> datetime | None:
    """Return the latest end timestamp among active paid base subscription and non-revoked grants."""
    candidates: list[datetime] = []
    if store.plan != "free":
        base_expiry = _utc(store.subscription_expires_at)
        if base_expiry is not None and base_expiry > now:
            candidates.append(base_expiry)
    for grant in db.scalars(
        select(StorePlanGrant).where(
            StorePlanGrant.store_id == store.id,
            StorePlanGrant.revoked_at.is_(None),
            StorePlanGrant.plan_id != "free",
            StorePlanGrant.ends_at > now,
        )
    ):
        end_at = _utc(grant.ends_at)
        if end_at is not None and end_at > now:
            candidates.append(end_at)
    return max(candidates) if candidates else None


@router.get("/checkout-status")
def checkout_status(current_user: CurrentUser, db: DbSession):
    now = datetime.now(timezone.utc)
    store_id = getattr(current_user, "store_id", None)
    campaign = active_campaign(as_of=now)
    reserved_grants: list[dict] = []
    active_paid_until: datetime | None = None
    reserved_until: datetime | None = None
    if store_id is not None:
        store = db.get(Store, store_id)
        if store is not None:
            effective = entitlement_for_store(db, store, as_of=now)
            if effective["plan"] != "free" and effective["status"] == "active":
                active_paid_until = _utc(effective["expires_at"])
            reserved_until = _latest_active_or_reserved_expiry(db, store, now)
            plan_names = {p.id: p.name for p in db.scalars(select(SubscriptionPlan))}
            for g in _queued_grants_for_store(db, store_id, now):
                reserved_grants.append(
                    {
                        "id": g.id,
                        "plan_id": g.plan_id,
                        "plan_name": plan_names.get(g.plan_id, g.plan_id),
                        "starts_at": _utc(g.starts_at).isoformat(),
                        "ends_at": _utc(g.ends_at).isoformat(),
                    }
                )
    return {
        "gateway_ready": gateway_ready(),
        "first_month_eligible": is_first_month_eligible(
            db, store_id=store_id, user_id=current_user.id
        ),
        "campaign": (
            {
                "active": True,
                "id": campaign["id"],
                "title": campaign["title"],
                "ends_at": campaign["ends_at"].isoformat(),
                "discounts": campaign["discount_percent_by_plan"],
            }
            if campaign
            else None
        ),
        "active_paid_until": active_paid_until.isoformat() if active_paid_until else None,
        "reserved_until": reserved_until.isoformat() if reserved_until else None,
        "reserved_grants": reserved_grants,
    }


@router.get("/{plan_id}/offer", response_model=PlanOfferOut)
def plan_offer(plan_id: str, _: CurrentUser, db: DbSession):
    snapshot = capture_plan_offer(db, plan_id)
    return {**snapshot.__dict__, "checkout_available": False,
            "checkout_status": "PAYMENT_PROVIDER_NOT_CONFIGURED"}


@router.post("/{plan_id}/checkout", response_model=PlanCheckoutOut)
def start_plan_checkout(plan_id: str, current_user: CurrentUser, db: DbSession):
    context = owner_store_context(db, current_user)
    if context.membership.temporary_password_required:
        raise HTTPException(428, detail="TEMPORARY_PASSWORD_CHANGE_REQUIRED")
    if plan_id not in {"personal", "pro", "vip"}:
        raise HTTPException(422, detail="این طرح قابل خرید آنلاین نیست.")
    offer = capture_plan_offer(db, plan_id)
    plan = db.get(SubscriptionPlan, plan_id)
    term_days = plan_term_days(offer.term_count, offer.term_unit)
    if term_days is None:
        raise HTTPException(409, detail="PLAN_DURATION_INVALID")

    store_id = context.store.id
    if store_id is None:
        raise HTTPException(403, detail="مالکیت فروشگاه برای خرید اشتراک لازم است.")

    regular_toman = offer.amount_toman
    campaign = campaign_offer_for_plan(plan_id, regular_toman)
    first_month_minor = PLAN_CATALOG.get(plan_id, {}).get("first_month_price_minor")
    first_month_toman = price_toman_from_minor(first_month_minor) if first_month_minor is not None else None
    eligible = is_first_month_eligible(db, store_id=store_id, user_id=current_user.id)

    best_price = regular_toman
    discount_label = "ماهانه"
    use_discount = False
    if eligible and first_month_toman and first_month_toman < best_price:
        best_price = int(first_month_toman)
        discount_label = "تخفیف ماه اول"
        use_discount = True
    if campaign and campaign["discounted_toman"] < best_price:
        best_price = int(campaign["discounted_toman"])
        discount_label = f"{campaign['campaign_title']} ({campaign['discount_percent']}٪ تخفیف)"
        use_discount = True

    amount_toman = int(best_price)
    if amount_toman <= 0:
        raise HTTPException(422, detail="مبلغ طرح معتبر نیست.")

    order_ref = f"tz_{store_id}_{plan_id}_{uuid.uuid4().hex[:12]}"
    payment = SubscriptionPayment(
        order_ref=order_ref,
        user_id=current_user.id,
        store_id=store_id,
        plan_id=plan_id,
        amount_toman=amount_toman,
        term_days=term_days,
        is_first_month_discount=use_discount,
        gateway="dongipay",
        status="created",
    )
    db.add(payment)
    db.commit()
    db.refresh(payment)

    callback_url = f"{settings.APP_ORIGIN}/setting/subscription"
    description = f"اشتراک {plan.name} تنظیم ({discount_label})"
    try:
        gw = create_dongipay_payment(
            amount_toman=amount_toman,
            description=description,
            callback_url=callback_url,
            order_ref=order_ref,
        )
    except HTTPException as exc:
        payment.status = "failed"
        payment.error_message = str(exc.detail)
        db.commit()
        record_app_log(
            db,
            level="error",
            source="payment",
            event="dongipay.checkout_failed",
            message=str(exc.detail),
            user_id=current_user.id,
            store_id=store_id,
            details={"plan_id": plan_id, "order_ref": order_ref, "amount_toman": amount_toman},
            notify_telegram=True,
        )
        raise

    payment.dp_id = str(gw["id"])
    payment.pay_url = str(gw["pay_url"])
    db.commit()
    record_app_log(
        db,
        level="info",
        source="payment",
        event="dongipay.checkout_created",
        message=f"درخواست پرداخت {plan.name} به مبلغ {amount_toman:,} تومان ایجاد شد.",
        user_id=current_user.id,
        store_id=store_id,
        details={"plan_id": plan_id, "dp_id": payment.dp_id, "order_ref": order_ref, "discount": use_discount},
        notify_telegram=True,
    )
    return {
        "payment_id": payment.id,
        "order_ref": payment.order_ref,
        "dp_id": payment.dp_id,
        "pay_url": payment.pay_url,
        "plan_id": payment.plan_id,
        "amount_toman": payment.amount_toman,
        "is_first_month_discount": payment.is_first_month_discount,
    }


@router.post("/payments/verify")
def verify_plan_payment(payload: PaymentVerifyIn, current_user: CurrentUser, db: DbSession):
    payment = db.scalar(
        select(SubscriptionPayment).where(
            SubscriptionPayment.dp_id == payload.dp_id,
            SubscriptionPayment.user_id == current_user.id,
        ).with_for_update()
    )
    if payment is None:
        raise HTTPException(404, detail="تراکنش پرداخت یافت نشد.")

    membership = db.scalar(select(StoreMembership).where(
        StoreMembership.store_id == payment.store_id,
        StoreMembership.user_id == current_user.id,
        StoreMembership.is_owner.is_(True),
        StoreMembership.status == "active",
    ))
    if membership is None or membership.temporary_password_required:
        raise HTTPException(403, detail="STORE_OWNER_REQUIRED")

    if payment.status == "verified":
        existing_grant = db.scalar(
            select(StorePlanGrant).where(StorePlanGrant.request_id == f"dp_{payment.dp_id}")
        )
        now_check = datetime.now(timezone.utc)
        was_reserved = bool(existing_grant and _utc(existing_grant.starts_at) and _utc(existing_grant.starts_at) > now_check)
        return {
            "verified": True,
            "plan_id": payment.plan_id,
            "amount_toman": payment.amount_toman,
            "ref_code": payment.ref_code,
            "reserved": was_reserved,
            "starts_at": _utc(existing_grant.starts_at).isoformat() if existing_grant else None,
            "ends_at": _utc(existing_grant.ends_at).isoformat() if existing_grant else None,
            "entitlement": entitlement_for_user(db, current_user),
        }

    gw = verify_dongipay_payment(payload.dp_id)
    gw_status = str(gw.get("status") or "").lower()
    if gw_status != "verified":
        payment.status = "cancelled" if gw_status == "cancelled" else "failed"
        payment.error_message = f"gateway_status:{gw_status}"
        db.commit()
        record_app_log(
            db,
            level="warn",
            source="payment",
            event="dongipay.verify_not_paid",
            message=f"پرداخت تأیید نشد (وضعیت درگاه: {gw_status})",
            user_id=current_user.id,
            store_id=payment.store_id,
            details={"dp_id": payload.dp_id, "plan_id": payment.plan_id, "gw_status": gw_status},
            notify_telegram=True,
        )
        return {
            "verified": False,
            "status": gw_status,
            "plan_id": payment.plan_id,
            "amount_toman": payment.amount_toman,
        }

    now = datetime.now(timezone.utc)
    payment.status = "verified"
    payment.ref_code = str(gw.get("ref_code") or "") or None
    payment.verified_at = now

    reserved = False
    grant_starts_at = now
    grant_ends_at = now + timedelta(days=payment.term_days or 30)
    if payment.store_id is not None:
        store = db.scalar(select(Store).where(Store.id == payment.store_id).with_for_update())
        if store is None:
            raise HTTPException(404, detail="STORE_NOT_FOUND")
        grant_req_id = f"dp_{payment.dp_id}"
        existing_grant = db.scalar(
            select(StorePlanGrant).where(StorePlanGrant.request_id == grant_req_id)
        )
        if existing_grant is None:
            reserve_after = _latest_active_or_reserved_expiry(db, store, now)
            if reserve_after is not None and reserve_after > now:
                reserved = True
                grant_starts_at = reserve_after
                grant_ends_at = reserve_after + timedelta(days=payment.term_days or 30)
            plan_row = db.get(SubscriptionPlan, payment.plan_id)
            plan_title = plan_row.name if plan_row else payment.plan_id
            grant_reason = (
                f"رزرو اشتراک {plan_title} از طریق دُنگی‌پی (کد پیگیری: {payment.ref_code or payment.dp_id}) — فعال‌سازی پس از پایان اشتراک فعلی"
                if reserved
                else f"خرید اشتراک از طریق دُنگی‌پی (کد پیگیری: {payment.ref_code or payment.dp_id})"
            )
            db.add(
                StorePlanGrant(
                    request_id=grant_req_id,
                    store_id=payment.store_id,
                    plan_id=payment.plan_id,
                    source="dongipay",
                    reason=grant_reason,
                    starts_at=grant_starts_at,
                    ends_at=grant_ends_at,
                    granted_by_user_id=current_user.id,
                )
            )
            db.add(
                AppNotification(
                    user_id=current_user.id,
                    title=(
                        f"اشتراک {plan_title} برای شما رزرو شد"
                        if reserved
                        else f"اشتراک {plan_title} فعال شد"
                    ),
                    body=(
                        f"پرداخت شما با کد پیگیری {payment.ref_code or payment.dp_id} با موفقیت ثبت شد. "
                        "این اشتراک بلافاصله پس از پایان اشتراک فعلی شما به‌صورت خودکار فعال می‌شود."
                        if reserved
                        else f"پرداخت شما با کد پیگیری {payment.ref_code or payment.dp_id} تأیید شد و اشتراک {plan_title} هم‌اکنون فعال است."
                    ),
                    kind="success",
                    action_url="/setting/subscription",
                    action_label="مشاهده اشتراک",
                    expires_at=grant_ends_at,
                )
            )
    db.commit()

    record_app_log(
        db,
        level="info",
        source="payment",
        event="dongipay.payment_verified",
        message=(
            f"پرداخت اشتراک {payment.plan_id} به مبلغ {payment.amount_toman:,} تومان تأیید و رزرو شد."
            if reserved
            else f"پرداخت اشتراک {payment.plan_id} به مبلغ {payment.amount_toman:,} تومان با موفقیت تأیید شد."
        ),
        user_id=current_user.id,
        store_id=payment.store_id,
        details={
            "dp_id": payment.dp_id,
            "ref_code": payment.ref_code,
            "plan_id": payment.plan_id,
            "reserved": reserved,
            "starts_at": grant_starts_at.isoformat(),
            "ends_at": grant_ends_at.isoformat(),
        },
        notify_telegram=True,
    )
    return {
        "verified": True,
        "plan_id": payment.plan_id,
        "amount_toman": payment.amount_toman,
        "ref_code": payment.ref_code,
        "reserved": reserved,
        "starts_at": grant_starts_at.isoformat(),
        "ends_at": grant_ends_at.isoformat(),
        "entitlement": entitlement_for_user(db, current_user),
    }
