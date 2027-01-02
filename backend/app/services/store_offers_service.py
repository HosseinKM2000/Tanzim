from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import SubscriptionPayment, SubscriptionPlan
from ..plans import ANNUAL_BILLING_MONTHS, ANNUAL_ELIGIBLE_PLANS
from .plan_pricing import price_toman_from_minor
from .platform_config_service import get_platform_setting

STORE_CUSTOM_OFFERS_SETTING_KEY = "store_custom_offers"
MIN_CUSTOM_OFFER_TOMAN = 1_000


def _parse_iso_utc(raw: Any) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=timezone.utc)


def _offer_already_redeemed(
    db: Session,
    *,
    store_id: int,
    plan_id: str,
    billing_cycle: str,
    final_price_toman: int,
) -> bool:
    stmt = select(SubscriptionPayment.id).where(
        SubscriptionPayment.store_id == store_id,
        SubscriptionPayment.plan_id == plan_id,
        SubscriptionPayment.status == "verified",
        SubscriptionPayment.amount_toman == final_price_toman,
    )
    if billing_cycle == "annual":
        stmt = stmt.where(SubscriptionPayment.term_days >= 360)
    else:
        stmt = stmt.where(SubscriptionPayment.term_days < 360)
    return db.scalar(stmt.limit(1)) is not None


def _compute_offer_entry(
    db: Session,
    raw: dict[str, Any],
    *,
    store_id: int,
    plan_id: str,
    billing_cycle: str,
    regular_toman: int,
    now: datetime,
) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    if raw.get("enabled", True) is not True:
        return None
    try:
        entry_store_id = int(raw.get("store_id"))
    except (TypeError, ValueError):
        return None
    if entry_store_id != int(store_id):
        return None
    if str(raw.get("plan_id") or "") != plan_id:
        return None
    if str(raw.get("billing_cycle") or "annual") != billing_cycle:
        return None
    if billing_cycle == "annual" and plan_id not in ANNUAL_ELIGIBLE_PLANS:
        return None
    if regular_toman <= 0:
        return None

    expires_at = _parse_iso_utc(raw.get("expires_at"))
    if expires_at is not None and now >= expires_at:
        return None

    final_price_raw = raw.get("final_price_toman")
    discount_pct_raw = raw.get("discount_percent")
    if final_price_raw is not None:
        try:
            final_price_toman = int(final_price_raw)
        except (TypeError, ValueError):
            return None
    elif discount_pct_raw is not None:
        try:
            pct_val = float(discount_pct_raw)
        except (TypeError, ValueError):
            return None
        if not (0 < pct_val < 100):
            return None
        final_price_toman = int(round(regular_toman * (100.0 - pct_val) / 100.0, -2))
    else:
        return None

    if final_price_toman < MIN_CUSTOM_OFFER_TOMAN or final_price_toman >= regular_toman:
        return None

    single_use = raw.get("single_use", True) is not False
    if single_use and _offer_already_redeemed(
        db,
        store_id=store_id,
        plan_id=plan_id,
        billing_cycle=billing_cycle,
        final_price_toman=final_price_toman,
    ):
        return None

    savings_toman = regular_toman - final_price_toman
    exact_percent = round((savings_toman * 100.0) / regular_toman, 2)
    rounded_percent = max(1, min(99, int(round(exact_percent))))
    monthly_equivalent_toman = (
        final_price_toman // ANNUAL_BILLING_MONTHS
        if billing_cycle == "annual"
        else final_price_toman
    )
    label = str(raw.get("label") or "تخفیف ویژه اختصاصی").strip() or "تخفیف ویژه اختصاصی"
    return {
        "id": str(raw.get("id") or f"store-{store_id}-{plan_id}-{billing_cycle}"),
        "plan_id": plan_id,
        "billing_cycle": billing_cycle,
        "regular_toman": int(regular_toman),
        "final_price_toman": int(final_price_toman),
        "discount_percent": rounded_percent,
        "discount_percent_exact": exact_percent,
        "savings_toman": int(savings_toman),
        "monthly_equivalent_toman": int(monthly_equivalent_toman),
        "label": label,
        "expires_at": expires_at.isoformat() if expires_at is not None else None,
    }


def resolve_store_custom_offer(
    db: Session,
    *,
    store_id: int | None,
    plan_id: str,
    billing_cycle: str,
    regular_toman: int | None,
    as_of: datetime | None = None,
) -> dict[str, Any] | None:
    """Resolve the best active store-scoped custom offer from PlatformSetting."""
    if store_id is None or not regular_toman or regular_toman <= 0:
        return None
    raw_offers = get_platform_setting(db, STORE_CUSTOM_OFFERS_SETTING_KEY, [])
    if not isinstance(raw_offers, list):
        return None
    now = as_of or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    best: dict[str, Any] | None = None
    for entry in raw_offers:
        resolved = _compute_offer_entry(
            db,
            entry,
            store_id=store_id,
            plan_id=plan_id,
            billing_cycle=billing_cycle,
            regular_toman=int(regular_toman),
            now=now,
        )
        if resolved is None:
            continue
        if best is None or resolved["final_price_toman"] < best["final_price_toman"]:
            best = resolved
    return best


def list_active_store_custom_offers(
    db: Session,
    *,
    store_id: int | None,
    as_of: datetime | None = None,
) -> list[dict[str, Any]]:
    """Return all active custom offers scoped strictly to the authenticated store."""
    if store_id is None:
        return []
    raw_offers = get_platform_setting(db, STORE_CUSTOM_OFFERS_SETTING_KEY, [])
    if not isinstance(raw_offers, list) or not raw_offers:
        return []
    now = as_of or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    plans_by_id = {
        p.id: p
        for p in db.scalars(select(SubscriptionPlan).where(SubscriptionPlan.is_active.is_(True)))
    }
    best_by_key: dict[tuple[str, str], dict[str, Any]] = {}
    for entry in raw_offers:
        if not isinstance(entry, dict):
            continue
        plan_id = str(entry.get("plan_id") or "")
        billing_cycle = str(entry.get("billing_cycle") or "annual")
        plan = plans_by_id.get(plan_id)
        if plan is None or plan.price_minor is None:
            continue
        monthly_toman = price_toman_from_minor(plan.price_minor)
        if not monthly_toman or monthly_toman <= 0:
            continue
        regular_toman = monthly_toman * ANNUAL_BILLING_MONTHS if billing_cycle == "annual" else monthly_toman
        resolved = _compute_offer_entry(
            db,
            entry,
            store_id=store_id,
            plan_id=plan_id,
            billing_cycle=billing_cycle,
            regular_toman=regular_toman,
            now=now,
        )
        if resolved is None:
            continue
        key = (plan_id, billing_cycle)
        existing = best_by_key.get(key)
        if existing is None or resolved["final_price_toman"] < existing["final_price_toman"]:
            best_by_key[key] = resolved
    return list(best_by_key.values())
