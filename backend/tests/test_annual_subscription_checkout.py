import hashlib
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import AppNotification, PlatformSetting, Store, StorePlanGrant, SubscriptionPayment, SubscriptionPlan
from app.plans import ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT, ANNUAL_TERM_DAYS, annual_offer_for_plan
from app.services.bootstrap_service import ensure_system_admin
from app.services.platform_config_service import set_platform_setting
from app.services.store_offers_service import STORE_CUSTOM_OFFERS_SETTING_KEY
from app.services.subscription_service import entitlement_for_store, seed_default_plans


def _mobile(seed: str) -> str:
    digits = int(hashlib.sha256(seed.encode()).hexdigest()[:12], 16) % 1_000_000_000
    return f"09{digits:09d}"


def _setup_owner(tag: str) -> tuple[TestClient, dict[str, str], dict]:
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db)
        for plan_id, price_minor in (
            ("personal", 9_950_000),
            ("pro", 24_900_000),
            ("vip", 49_500_000),
        ):
            plan = db.get(SubscriptionPlan, plan_id)
            assert plan is not None
            plan.price_minor = price_minor
            plan.duration = 30
            plan.duration_unit = "day"
            plan.is_offer_available = True
        db.commit()

    client = TestClient(app)
    unique = f"{tag}-{uuid.uuid4().hex[:8]}"
    signup = client.post(
        "/api/auth/signup",
        json={
            "consent_version": "2026-11-29",
            "first_name": "Annual",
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


def test_annual_offer_calculation_has_30_percent_first_subscription_discount():
    assert ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT == 30
    assert ANNUAL_TERM_DAYS == 365
    assert annual_offer_for_plan("free", 0) is None

    personal = annual_offer_for_plan("personal", 995_000)
    assert personal == {
        "annual_price_toman": 11_940_000,
        "annual_first_purchase_price_toman": 8_358_000,
        "annual_discount_percent": 30,
        "annual_savings_toman": 3_582_000,
        "annual_monthly_equivalent_toman": 696_500,
        "annual_term_days": 365,
    }

    pro = annual_offer_for_plan("pro", 2_490_000)
    assert pro == {
        "annual_price_toman": 29_880_000,
        "annual_first_purchase_price_toman": 20_916_000,
        "annual_discount_percent": 30,
        "annual_savings_toman": 8_964_000,
        "annual_monthly_equivalent_toman": 1_743_000,
        "annual_term_days": 365,
    }

    vip = annual_offer_for_plan("vip", 4_950_000)
    assert vip == {
        "annual_price_toman": 59_400_000,
        "annual_first_purchase_price_toman": 41_580_000,
        "annual_discount_percent": 30,
        "annual_savings_toman": 17_820_000,
        "annual_monthly_equivalent_toman": 3_465_000,
        "annual_term_days": 365,
    }


def test_annual_checkout_dongipay_first_purchase_30_percent_and_renewal_reservation():
    client, headers, user = _setup_owner("annual")

    # Verify /api/plans & /api/plans/checkout-status expose annual fields
    plans_res = client.get("/api/plans", headers=headers)
    assert plans_res.status_code == 200
    by_id = {p["id"]: p for p in plans_res.json()}
    assert by_id["free"]["annual_price_toman"] is None
    assert by_id["personal"]["annual_price_toman"] == 11_940_000
    assert by_id["personal"]["annual_first_purchase_price_toman"] == 8_358_000
    assert by_id["personal"]["annual_discount_percent"] == 30
    assert by_id["personal"]["annual_monthly_equivalent_toman"] == 696_500
    assert by_id["personal"]["annual_savings_toman"] == 3_582_000
    assert by_id["personal"]["annual_term_days"] == 365

    status_res = client.get("/api/plans/checkout-status", headers=headers)
    assert status_res.status_code == 200
    status_body = status_res.json()
    assert status_body["first_month_eligible"] is True
    assert status_body["annual_first_purchase_discount_percent"] == 30
    assert status_body["annual_term_days"] == 365

    # 1) First-time annual checkout on Pro gets exact 30% discount (20,916,000 Toman, 365 days)
    dp1 = f"dp-ann-1-{uuid.uuid4().hex[:8]}"
    captured_calls: list[dict] = []

    def fake_create(**kwargs):
        captured_calls.append(kwargs)
        return {"id": dp1 if len(captured_calls) == 1 else dp2, "pay_url": "https://pdongi.ir/pay/annual"}

    dp2 = f"dp-ann-2-{uuid.uuid4().hex[:8]}"

    with patch("app.routers.plans.create_dongipay_payment", side_effect=fake_create), patch(
        "app.routers.plans.verify_dongipay_payment",
        return_value={"status": "verified", "ref_code": "REF-ANN-1"},
    ):
        co1 = client.post("/api/plans/pro/checkout", headers=headers, json={"billing_cycle": "annual"})
        assert co1.status_code == 200, co1.text
        co1_body = co1.json()
        assert co1_body["billing_cycle"] == "annual"
        assert co1_body["term_days"] == 365
        assert co1_body["amount_toman"] == 20_916_000
        assert co1_body["is_first_month_discount"] is True
        assert captured_calls[0]["amount_toman"] == 20_916_000
        assert "سالانه" in captured_calls[0]["description"]
        assert "30٪" in captured_calls[0]["description"] or "۳۰٪" in captured_calls[0]["description"]

        v1 = client.post("/api/plans/payments/verify", headers=headers, json={"dp_id": dp1})
        assert v1.status_code == 200, v1.text
        v1_body = v1.json()
        assert v1_body["verified"] is True
        assert v1_body["billing_cycle"] == "annual"
        assert v1_body["term_days"] == 365
        assert v1_body["reserved"] is False

    # Verify 365-day grant and entitlement
    with SessionLocal() as db:
        store = db.get(Store, user["store_id"])
        assert store is not None
        grants = list(db.scalars(select(StorePlanGrant).where(StorePlanGrant.store_id == store.id)))
        assert len(grants) == 1
        g1 = grants[0]
        delta_days = (g1.ends_at - g1.starts_at).total_seconds() / 86400
        assert abs(delta_days - 365) < 0.01
        assert entitlement_for_store(db, store, as_of=datetime.now(timezone.utc) + timedelta(days=200))["plan"] == "pro"
        notifs = list(db.scalars(select(AppNotification).where(AppNotification.user_id == user["id"])))
        assert any("سالانه" in n.title and "365" in n.body for n in notifs)

    # 2) Second purchase (returning customer) on Personal annual pays regular annual (11,940,000) and reserves 365d!
    with patch("app.routers.plans.create_dongipay_payment", side_effect=fake_create), patch(
        "app.routers.plans.verify_dongipay_payment",
        return_value={"status": "verified", "ref_code": "REF-ANN-2"},
    ):
        co2 = client.post("/api/plans/personal/checkout", headers=headers, json={"billing_cycle": "annual"})
        assert co2.status_code == 200, co2.text
        co2_body = co2.json()
        assert co2_body["billing_cycle"] == "annual"
        assert co2_body["term_days"] == 365
        assert co2_body["amount_toman"] == 11_940_000
        assert co2_body["is_first_month_discount"] is False

        v2 = client.post("/api/plans/payments/verify", headers=headers, json={"dp_id": dp2})
        assert v2.status_code == 200, v2.text
        v2_body = v2.json()
        assert v2_body["verified"] is True
        assert v2_body["reserved"] is True
        assert v2_body["term_days"] == 365

    with SessionLocal() as db:
        grants = list(
            db.scalars(
                select(StorePlanGrant)
                .where(StorePlanGrant.store_id == user["store_id"])
                .order_by(StorePlanGrant.starts_at.asc())
            )
        )
        assert len(grants) == 2
        assert abs((grants[1].starts_at - grants[0].ends_at).total_seconds()) < 2
        assert abs((grants[1].ends_at - grants[1].starts_at).total_seconds() / 86400 - 365) < 0.01
        payments = list(db.scalars(select(SubscriptionPayment).where(SubscriptionPayment.store_id == user["store_id"])))
        assert sorted(p.term_days for p in payments) == [365, 365]


def test_monthly_checkout_without_body_remains_backwards_compatible():
    client, headers, _ = _setup_owner("monthly-compat")
    dp = f"dp-mon-{uuid.uuid4().hex[:8]}"
    with patch(
        "app.routers.plans.create_dongipay_payment",
        return_value={"id": dp, "pay_url": "https://pdongi.ir/pay/m"},
    ):
        # No JSON body passed at all (legacy client compatibility)
        res = client.post("/api/plans/personal/checkout", headers=headers)
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["billing_cycle"] == "monthly"
        assert body["term_days"] == 30
        assert body["amount_toman"] == 555_000
        assert body["is_first_month_discount"] is True


def test_store_custom_vip_annual_offer_is_tenant_isolated_exact_and_single_use():
    client_a, headers_a, user_a = _setup_owner("vip-custom-a")
    client_b, headers_b, _ = _setup_owner("vip-custom-b")
    store_a = user_a["store_id"]

    with SessionLocal() as db:
        set_platform_setting(
            db,
            STORE_CUSTOM_OFFERS_SETTING_KEY,
            [
                {
                    "id": f"vip-annual-{store_a}",
                    "store_id": store_a,
                    "plan_id": "vip",
                    "billing_cycle": "annual",
                    "final_price_toman": 12_849_000,
                    "label": "تخفیف ویژه اختصاصی",
                    "enabled": True,
                    "single_use": True,
                    "expires_at": (datetime.now(timezone.utc) + timedelta(days=30)).isoformat(),
                }
            ],
        )

    try:
        # Store A sees its exclusive VIP annual offer (78% off -> 12,849,000 Toman)
        st_a = client_a.get("/api/plans/checkout-status", headers=headers_a)
        assert st_a.status_code == 200
        offers_a = st_a.json()["custom_offers"]
        assert len(offers_a) == 1
        assert offers_a[0]["plan_id"] == "vip"
        assert offers_a[0]["billing_cycle"] == "annual"
        assert offers_a[0]["regular_toman"] == 59_400_000
        assert offers_a[0]["final_price_toman"] == 12_849_000
        assert offers_a[0]["discount_percent"] == 78
        assert offers_a[0]["savings_toman"] == 46_551_000
        assert offers_a[0]["monthly_equivalent_toman"] == 1_070_750

        # Store B MUST NOT see Store A's custom offer and pays standard 30% annual (41,580,000)
        st_b = client_b.get("/api/plans/checkout-status", headers=headers_b)
        assert st_b.status_code == 200
        assert st_b.json()["custom_offers"] == []

        dp_b = f"dp-b-{uuid.uuid4().hex[:8]}"
        with patch(
            "app.routers.plans.create_dongipay_payment",
            return_value={"id": dp_b, "pay_url": "https://pdongi.ir/pay/b"},
        ):
            co_b = client_b.post("/api/plans/vip/checkout", headers=headers_b, json={"billing_cycle": "annual"})
            assert co_b.status_code == 200
            assert co_b.json()["amount_toman"] == 41_580_000

        # Store A checks out VIP annual at exact 12,849,000 Toman and gets 365 days of VIP
        dp_a1 = f"dp-a1-{uuid.uuid4().hex[:8]}"
        with patch(
            "app.routers.plans.create_dongipay_payment",
            return_value={"id": dp_a1, "pay_url": "https://pdongi.ir/pay/a1"},
        ), patch(
            "app.routers.plans.verify_dongipay_payment",
            return_value={"status": "verified", "ref_code": "REF-VIP-A1"},
        ):
            co_a1 = client_a.post("/api/plans/vip/checkout", headers=headers_a, json={"billing_cycle": "annual"})
            assert co_a1.status_code == 200
            assert co_a1.json()["amount_toman"] == 12_849_000
            assert co_a1.json()["term_days"] == 365

            ver_a1 = client_a.post("/api/plans/payments/verify", headers=headers_a, json={"dp_id": dp_a1})
            assert ver_a1.status_code == 200
            assert ver_a1.json()["verified"] is True
            assert ver_a1.json()["term_days"] == 365

        # Single-use offer is now consumed: Store A no longer sees it and renewal uses regular annual (59,400,000)
        st_a_after = client_a.get("/api/plans/checkout-status", headers=headers_a)
        assert st_a_after.status_code == 200
        assert st_a_after.json()["custom_offers"] == []

        dp_a2 = f"dp-a2-{uuid.uuid4().hex[:8]}"
        with patch(
            "app.routers.plans.create_dongipay_payment",
            return_value={"id": dp_a2, "pay_url": "https://pdongi.ir/pay/a2"},
        ):
            co_a2 = client_a.post("/api/plans/vip/checkout", headers=headers_a, json={"billing_cycle": "annual"})
            assert co_a2.status_code == 200
            assert co_a2.json()["amount_toman"] == 59_400_000
    finally:
        with SessionLocal() as db:
            row = db.scalar(select(PlatformSetting).where(PlatformSetting.key == STORE_CUSTOM_OFFERS_SETTING_KEY))
            if row is not None:
                db.delete(row)
                db.commit()
