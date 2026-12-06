from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import SessionLocal
from app.main import app
from app.models import Store, StoreMembership, StorePlanGrant, StoreRole, SubscriptionPayment, SubscriptionPlan, User
from app.services.subscription_service import seed_default_plans
from .test_profiles import _signup


def headers(auth, name):
    return {"Authorization": f"Bearer {auth['access_token']}", "X-Device-Fingerprint": f"dev-{name}"}


def test_usage_and_authority_follow_selected_membership_without_overwriting_owner_plan():
    with TestClient(app) as client:
        with SessionLocal() as db:
            seed_default_plans(db)
        actor = _signup(client, "subscription_actor", "09125777201")
        owner = _signup(client, "subscription_owner", "09125777202")
        actor_id, own_store = actor["user"]["id"], actor["user"]["store_id"]
        team_store = owner["user"]["store_id"]
        actor_headers = headers(actor, "subscription_actor")
        owner_headers = headers(owner, "subscription_owner")
        with SessionLocal() as db:
            db.get(User, owner["user"]["id"]).plan = "vip"
            db.get(Store, team_store).plan = "vip"
            role = db.scalar(select(StoreRole).where(StoreRole.store_id == team_store).order_by(StoreRole.id.desc()))
            db.add(StoreMembership(store_id=team_store, user_id=actor_id, role_id=role.id, is_owner=False, status="active"))
            db.get(User, actor_id).active_store_id = team_store
            db.commit()
        current = client.get("/api/plans/current", headers=actor_headers).json()
        assert (current["plan"], current["store_id"]) == ("vip", team_store)
        usage = client.get("/api/plans/usage", headers=actor_headers).json()
        assert (usage["plan"], usage["store_id"]) == ("vip", team_store)
        assert {meter["key"] for meter in usage["meters"]} == {"inventory_items"}
        owner_usage = client.get("/api/plans/usage", headers=owner_headers).json()
        meters = {meter["key"]: meter for meter in owner_usage["meters"]}
        assert meters["active_personnel"]["used"] == 1
        assert meters["devices"]["limit"] is None
        assert client.post("/api/plans/pro/checkout", headers=actor_headers).status_code == 403
        with SessionLocal() as db:
            assert db.get(User, actor_id).plan == db.get(Store, own_store).plan == "free"
            db.get(User, actor_id).active_store_id = own_store
            db.commit()
        current = client.get("/api/plans/current", headers=actor_headers).json()
        assert (current["plan"], current["store_id"]) == ("free", own_store)
        assert current["capabilities"]["sync"] is False


def test_payment_renewal_extends_the_same_store_without_changing_base_plan_or_replaying():
    with TestClient(app) as client:
        with SessionLocal() as db:
            seed_default_plans(db)
        auth = _signup(client, "subscription_renew", "09125777203")
        user_id, store_id = auth["user"]["id"], auth["user"]["store_id"]
        auth_headers = headers(auth, "subscription_renew")
        now = datetime.now(timezone.utc)
        previous_expiry = now + timedelta(days=4)
        with SessionLocal() as db:
            db.add(StorePlanGrant(
                request_id="usage-existing-grant", store_id=store_id, plan_id="pro", source="test",
                reason="Test renewal", starts_at=now - timedelta(days=26), ends_at=previous_expiry,
                granted_by_user_id=user_id,
            ))
            plan = db.get(SubscriptionPlan, "pro")
            plan.is_offer_available = False
            plan.duration, plan.duration_unit = 45, "day"
            db.commit()
        with patch("app.routers.plans.create_dongipay_payment", return_value={
            "id": "usage-renewal-payment", "pay_url": "https://checkout.invalid/payment",
        }) as gateway:
            blocked = client.post("/api/plans/pro/checkout", headers=auth_headers)
            assert blocked.status_code == 409 and blocked.json()["detail"] == "PLAN_OFFER_UNAVAILABLE"
            gateway.assert_not_called()
            with SessionLocal() as db:
                db.get(SubscriptionPlan, "pro").is_offer_available = True
                db.commit()
            checkout = client.post("/api/plans/pro/checkout", headers=auth_headers)
            assert checkout.status_code == 200, checkout.text
            gateway.assert_called_once()
        with SessionLocal() as db:
            assert db.get(SubscriptionPayment, checkout.json()["payment_id"]).term_days == 45
            db.get(SubscriptionPlan, "pro").duration = 30
            db.commit()
        with patch("app.routers.plans.verify_dongipay_payment", return_value={"status": "verified"}) as gateway:
            for _ in range(2):
                result = client.post("/api/plans/payments/verify", json={"dp_id": "usage-renewal-payment"}, headers=auth_headers)
                assert result.status_code == 200, result.text
                assert result.json()["entitlement"]["plan"] == "pro"
            gateway.assert_called_once()
        with SessionLocal() as db:
            grant = db.scalar(select(StorePlanGrant).where(StorePlanGrant.request_id == "dp_usage-renewal-payment"))
            assert grant.ends_at.replace(tzinfo=timezone.utc) == previous_expiry + timedelta(days=45)
            assert db.get(Store, store_id).plan == db.get(User, user_id).plan == "free"
