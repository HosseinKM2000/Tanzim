import hashlib
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import AppNotification, Store, StorePlanGrant, SubscriptionPayment, SubscriptionPlan, User
from app.plans import campaign_offer_for_plan
from app.services.bootstrap_service import ensure_system_admin
from app.services.subscription_service import entitlement_for_store, seed_default_plans


def _mobile(seed: str) -> str:
    digits = int(hashlib.sha256(seed.encode()).hexdigest()[:12], 16) % 1_000_000_000
    return f"09{digits:09d}"


def _setup_store_owner(tag: str) -> tuple[TestClient, dict[str, str], dict]:
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db)
        for plan_id, price_minor in (
            ("personal", 3_500_000),
            ("pro", 6_000_000),
            ("vip", 10_000_000),
        ):
            plan = db.get(SubscriptionPlan, plan_id)
            assert plan is not None
            plan.price_minor = price_minor
            plan.is_offer_available = True
        db.commit()

    client = TestClient(app)
    unique = f"{tag}-{uuid.uuid4().hex[:8]}"
    signup = client.post(
        "/api/auth/signup",
        json={
            "consent_version": "2026-11-29",
            "first_name": "Yalda",
            "last_name": "Buyer",
            "username": unique,
            "phone": _mobile(unique),
            "password": "StrongPass123!",
            "device_fingerprint": f"dev-{unique}",
        },
    )
    assert signup.status_code == 201, signup.text
    body = signup.json()
    headers = {
        "Authorization": f"Bearer {body['access_token']}",
        "X-Device-Fingerprint": f"dev-{unique}",
    }
    return client, headers, body["user"]


def test_yalda_campaign_pricing_is_68_percent_monthly_and_62_percent_other_plans():
    during_yalda = datetime(2026, 12, 21, 12, 0, 0, tzinfo=timezone.utc)
    assert campaign_offer_for_plan("personal", 995_000, as_of=during_yalda)["discount_percent"] == 68
    assert campaign_offer_for_plan("personal", 995_000, as_of=during_yalda)["discounted_toman"] == 318_400
    assert campaign_offer_for_plan("pro", 2_490_000, as_of=during_yalda)["discount_percent"] == 62
    assert campaign_offer_for_plan("pro", 2_490_000, as_of=during_yalda)["discounted_toman"] == 946_200
    assert campaign_offer_for_plan("vip", 4_950_000, as_of=during_yalda)["discount_percent"] == 62
    assert campaign_offer_for_plan("vip", 4_950_000, as_of=during_yalda)["discounted_toman"] == 1_881_000

    # After campaign ends, discount disappears.
    after_end = datetime(2026, 12, 24, 0, 0, 0, tzinfo=timezone.utc)
    assert campaign_offer_for_plan("personal", 995_000, as_of=after_end) is None


def test_existing_subscriber_gets_yalda_discount_and_stacked_reservation():
    from app.plans import YALDA_CAMPAIGN

    client, headers, user = _setup_store_owner("yalda-res")
    now = datetime.now(timezone.utc)
    base_expiry = now + timedelta(days=12)

    # Simulate an existing active paid subscription on store (mirrored on owner user per legacy compatibility).
    with SessionLocal() as db:
        store = db.get(Store, user["store_id"])
        owner = db.get(User, user["id"])
        assert store is not None and owner is not None
        store.plan = "pro"
        store.subscription_started_at = now - timedelta(days=18)
        store.subscription_expires_at = base_expiry
        owner.plan = "pro"
        owner.subscription_started_at = store.subscription_started_at
        owner.subscription_expires_at = base_expiry
        db.commit()

    # Keep campaign window open relative to test execution date so this test stays deterministic.
    with patch.dict(YALDA_CAMPAIGN, {"ends_at": now + timedelta(days=2)}):
        # Check plans endpoint exposes Yalda prices for everyone.
        plans_res = client.get("/api/plans", headers=headers)
        assert plans_res.status_code == 200
        by_id = {p["id"]: p for p in plans_res.json()}
        assert by_id["personal"]["campaign_discount_percent"] == 68
        assert by_id["personal"]["campaign_price_toman"] == 112_000
        assert by_id["pro"]["campaign_discount_percent"] == 62
        assert by_id["pro"]["campaign_price_toman"] == 228_000
        assert by_id["vip"]["campaign_discount_percent"] == 62
        assert by_id["vip"]["campaign_price_toman"] == 380_000

        # First Yalda purchase (different plan: personal while on pro!) must be reserved after base_expiry.
        dp1 = f"dp-yalda-1-{uuid.uuid4().hex[:8]}"
        with patch(
            "app.routers.plans.create_dongipay_payment",
            return_value={"id": dp1, "pay_url": "https://pdongi.ir/pay/1"},
        ), patch(
            "app.routers.plans.verify_dongipay_payment",
            return_value={"status": "verified", "ref_code": "REF-Y1"},
        ):
            co1 = client.post("/api/plans/personal/checkout", headers=headers)
            assert co1.status_code == 200, co1.text
            assert co1.json()["amount_toman"] == 112_000

            v1 = client.post("/api/plans/payments/verify", headers=headers, json={"dp_id": dp1})
            assert v1.status_code == 200, v1.text
            body1 = v1.json()
            assert body1["verified"] is True
            assert body1["reserved"] is True

        # Second Yalda purchase (vip) must stack after the FIRST reserved grant!
        dp2 = f"dp-yalda-2-{uuid.uuid4().hex[:8]}"
        with patch(
            "app.routers.plans.create_dongipay_payment",
            return_value={"id": dp2, "pay_url": "https://pdongi.ir/pay/2"},
        ), patch(
            "app.routers.plans.verify_dongipay_payment",
            return_value={"status": "verified", "ref_code": "REF-Y2"},
        ):
            co2 = client.post("/api/plans/vip/checkout", headers=headers)
            assert co2.status_code == 200, co2.text
            assert co2.json()["amount_toman"] == 380_000

            v2 = client.post("/api/plans/payments/verify", headers=headers, json={"dp_id": dp2})
            assert v2.status_code == 200, v2.text
            body2 = v2.json()
            assert body2["verified"] is True
            assert body2["reserved"] is True

        # Verify checkout-status lists both queued grants in chronological order.
        status_res = client.get("/api/plans/checkout-status", headers=headers)
        assert status_res.status_code == 200
        status_body = status_res.json()
        assert status_body["campaign"]["active"] is True
        assert len(status_body["reserved_grants"]) == 2
        assert status_body["reserved_grants"][0]["plan_id"] == "personal"
        assert status_body["reserved_grants"][1]["plan_id"] == "vip"

    # Verify automatic activation transitions at exact timestamps.
    with SessionLocal() as db:
        store = db.get(Store, user["store_id"])
        assert store is not None
        assert entitlement_for_store(db, store, as_of=now + timedelta(days=1))["plan"] == "pro"
        assert entitlement_for_store(db, store, as_of=base_expiry + timedelta(seconds=10))["plan"] == "personal"
        assert entitlement_for_store(db, store, as_of=base_expiry + timedelta(days=30, seconds=10))["plan"] == "vip"

        notifs = list(db.scalars(select(AppNotification).where(AppNotification.user_id == user["id"])))
        assert any("رزرو" in n.title for n in notifs)
        grants = list(db.scalars(select(StorePlanGrant).where(StorePlanGrant.store_id == store.id).order_by(StorePlanGrant.starts_at)))
        assert len(grants) == 2
        assert abs((grants[0].starts_at.replace(tzinfo=timezone.utc) - base_expiry).total_seconds()) < 2
        assert abs((grants[1].starts_at.replace(tzinfo=timezone.utc) - grants[0].ends_at.replace(tzinfo=timezone.utc)).total_seconds()) < 2
        payments = list(db.scalars(select(SubscriptionPayment).where(SubscriptionPayment.store_id == store.id)))
        assert {p.amount_toman for p in payments} == {112_000, 380_000}
