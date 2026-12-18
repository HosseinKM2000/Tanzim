from __future__ import annotations

from fastapi.testclient import TestClient

from app.database import SessionLocal
from app.main import app
from app.models import User


def _signup(client: TestClient, username: str, phone: str) -> dict:
    resp = client.post(
        "/api/auth/signup",
        json={
            "first_name": "Test",
            "last_name": username,
            "username": username,
            "phone": phone,
            "password": "StrongPass123!",
            "consent_version": "2026-11-29",
            "device_fingerprint": f"dev-{username}",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_multi_profile_requires_subscription_unless_unlocked_and_caps_at_3():
    with TestClient(app, raise_server_exceptions=True) as client:
        _run_multi_profile_flow(client)


def test_owner_can_change_price_display_unit_without_rewriting_amounts():
    with TestClient(app, raise_server_exceptions=True) as client:
        auth = _signup(client, "currency_owner", "09125553300")
        headers = {
            "Authorization": f"Bearer {auth['access_token']}",
            "X-Device-Fingerprint": "dev-currency_owner",
        }
        assert auth["user"]["price_display_unit"] == "TOMAN"
        changed = client.patch(
            "/api/profiles/active/price-display-unit",
            headers=headers,
            json={"price_display_unit": "RIAL"},
        )
        assert changed.status_code == 200, changed.text
        assert changed.json()["price_display_unit"] == "RIAL"
        invalid = client.patch(
            "/api/profiles/active/price-display-unit",
            headers=headers,
            json={"price_display_unit": "USD"},
        )
        assert invalid.status_code == 422


def _run_multi_profile_flow(client: TestClient):
    auth = _signup(client, "multiprof_free", "09125551100")
    headers = {
        "Authorization": f"Bearer {auth['access_token']}",
        "X-Device-Fingerprint": "dev-multiprof_free",
    }

    # 1. Free user starts with 1 profile and cannot create a 2nd without package/allowance
    listed = client.get("/api/profiles", headers=headers)
    assert listed.status_code == 200
    data = listed.json()
    assert data["owned_count"] == 1
    assert data["max_profiles"] == 3
    assert data["requires_subscription"] is True
    assert data["can_create_more"] is False

    denied = client.post("/api/profiles", headers=headers, json={"name": "شعبه دوم"})
    assert denied.status_code == 403
    assert denied.json()["detail"] == "PROFILE_SUBSCRIPTION_REQUIRED"

    # 2. Grant free allowance (like Abbas Kamari) -> can create 2nd profile, then blocked on 3rd
    with SessionLocal() as db:
        u = db.get(User, auth["user"]["id"])
        assert u is not None
        u.extra_profiles_unlocked = 1
        db.commit()

    created2 = client.post("/api/profiles", headers=headers, json={"name": "پروفایل دوم رایگان"})
    assert created2.status_code == 201, created2.text
    store2_id = created2.json()["profile"]["store_id"]
    assert created2.json()["user"]["store_id"] == store2_id

    # 3rd requires paid plan
    denied3 = client.post("/api/profiles", headers=headers, json={"name": "پروفایل سوم"})
    assert denied3.status_code == 403

    # 3. Upgrade user/store to paid plan -> can create 3rd, then hard cap at 3
    with SessionLocal() as db:
        u = db.get(User, auth["user"]["id"])
        assert u is not None
        u.plan = "pro"
        if u.active_store_id:
            from app.models import Store
            s = db.get(Store, u.active_store_id)
            if s is not None:
                s.plan = "pro"
        db.commit()

    created3 = client.post("/api/profiles", headers=headers, json={"name": "پروفایل سوم"})
    assert created3.status_code == 201
    store3_id = created3.json()["profile"]["store_id"]

    # 4th is hard-capped at 3
    capped = client.post("/api/profiles", headers=headers, json={"name": "پروفایل چهارم"})
    assert capped.status_code == 409

    # 4. Switch back to 1st profile
    store1_id = auth["user"]["store_id"]
    sw = client.post(f"/api/profiles/{store1_id}/switch", headers=headers)
    assert sw.status_code == 200
    assert sw.json()["user"]["store_id"] == store1_id
    assert sw.json()["profile"]["is_active"] is True

    # Switching to another user's store fails
    other = _signup(client, "multiprof_other", "09125552200")
    other_store = other["user"]["store_id"]
    forbidden = client.post(f"/api/profiles/{other_store}/switch", headers=headers)
    assert forbidden.status_code == 404
    assert store3_id != store1_id
