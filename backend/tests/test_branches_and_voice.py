from __future__ import annotations

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import settings
from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import CatalogProduct, Industry, InventoryItem, InventoryMovement, Store, SyncChange


@pytest.fixture(autouse=True)
def setup_test_db():
    Base.metadata.create_all(bind=engine)
    yield


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def db_session():
    with SessionLocal() as session:
        yield session


def _signup(client: TestClient, username: str, phone: str) -> tuple[dict[str, str], dict]:
    resp = client.post(
        "/api/auth/signup",
        json={
            "username": username,
            "phone": phone,
            "password": "Password123",
            "consent_version": "2026-11-29",
            "device_fingerprint": f"fp-{username}",
        },
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return {
        "Authorization": f"Bearer {data['access_token']}",
        "X-Device-Fingerprint": f"fp-{username}",
    }, data["user"]


def test_password_only_mode_blocks_otp(client: TestClient, monkeypatch):
    monkeypatch.setattr(settings, "OTP_ENABLED", False)

    cfg = client.get("/api/auth/config")
    assert cfg.status_code == 200
    assert cfg.json()["otp_enabled"] is False
    assert cfg.json()["bale_enabled"] is False

    req = client.post("/api/auth/otp/request", json={"phone": "09123456789"})
    assert req.status_code == 403
    assert req.json()["detail"] == "OTP_DISABLED"

    ver = client.post(
        "/api/auth/otp/verify",
        json={"phone": "09123456789", "code": "12345", "device_fingerprint": "fp-otp"},
    )
    assert ver.status_code == 403
    assert ver.json()["detail"] == "OTP_DISABLED"


def test_multibranch_lifecycle_and_atomic_transfer(client: TestClient, db_session):
    headers, user = _signup(client, "branch_owner", "09120000101")
    other_headers, _ = _signup(client, "other_owner", "09120000102")

    # Unlock extra branch quota for test owner
    from app.models import User
    owner_row = db_session.get(User, user["id"])
    assert owner_row is not None
    owner_row.extra_profiles_unlocked = 3

    ind = Industry(name="تست شعبه", is_active=True)
    db_session.add(ind)
    db_session.flush()
    main_store_id = user["store_id"]
    main_store = db_session.get(Store, main_store_id)
    assert main_store is not None
    main_store.industry_id = ind.id

    cp = CatalogProduct(industry_id=ind.id, name="لنت جلو تست", is_shared=False, is_active=True)
    db_session.add(cp)
    db_session.flush()
    src_item = InventoryItem(
        store_id=main_store_id,
        user_id=user["id"],
        catalog_product_id=cp.id,
        quantity=20,
        price=500000,
        sale_price=500000,
        purchase_price=350000,
        low_stock_threshold=5,
    )
    db_session.add(src_item)
    db_session.commit()

    # Create second branch
    create_resp = client.post(
        "/api/branches",
        headers=headers,
        json={"name": "شعبه غرب", "branch_code": "BR-WEST", "branch_address": "تهران، سعادت‌آباد"},
    )
    assert create_resp.status_code == 201, create_resp.text
    branch2_id = create_resp.json()["branch"]["store_id"]
    assert branch2_id != main_store_id
    assert create_resp.json()["branch"]["parent_store_id"] == main_store_id
    assert create_resp.json()["branch"]["is_main_branch"] is False

    # Consolidated branch list
    listing = client.get("/api/branches", headers=headers)
    assert listing.status_code == 200
    body = listing.json()
    assert body["owned_count"] == 2
    assert body["summary"]["total_quantity"] == 20

    # Other user cannot transfer from owner's branch
    forbidden = client.post(
        "/api/branches/transfer",
        headers=other_headers,
        json={
            "from_store_id": main_store_id,
            "to_store_id": branch2_id,
            "lines": [{"source_item_id": src_item.id, "quantity": 5}],
        },
    )
    assert forbidden.status_code == 403

    # Atomic transfer of 7 units main -> branch2
    tr = client.post(
        "/api/branches/transfer",
        headers=headers,
        json={
            "from_store_id": main_store_id,
            "to_store_id": branch2_id,
            "note": "تکمیل موجودی شعبه غرب",
            "lines": [{"source_item_id": src_item.id, "quantity": 7}],
        },
    )
    assert tr.status_code == 201, tr.text
    tr_data = tr.json()
    assert tr_data["from_store_id"] == main_store_id
    assert tr_data["to_store_id"] == branch2_id
    assert tr_data["lines"][0]["quantity"] == 7

    db_session.expire_all()
    src_after = db_session.get(InventoryItem, src_item.id)
    assert src_after is not None and src_after.quantity == 13
    dst_after = db_session.scalar(
        select(InventoryItem).where(
            InventoryItem.store_id == branch2_id,
            InventoryItem.catalog_product_id == cp.id,
        )
    )
    assert dst_after is not None and dst_after.quantity == 7

    # Both stores have auditable InventoryMovement and SyncChange rows
    src_mv = db_session.scalar(
        select(InventoryMovement).where(InventoryMovement.store_id == main_store_id, InventoryMovement.delta == -7)
    )
    dst_mv = db_session.scalar(
        select(InventoryMovement).where(InventoryMovement.store_id == branch2_id, InventoryMovement.delta == 7)
    )
    assert src_mv is not None and dst_mv is not None
    assert db_session.scalar(select(SyncChange).where(SyncChange.store_id == branch2_id)) is not None

    # Over-transfer fails cleanly
    too_much = client.post(
        "/api/branches/transfer",
        headers=headers,
        json={
            "from_store_id": main_store_id,
            "to_store_id": branch2_id,
            "lines": [{"source_item_id": src_item.id, "quantity": 999}],
        },
    )
    assert too_much.status_code == 409

    # Switch back to main branch
    sw = client.post(f"/api/branches/{main_store_id}/switch", headers=headers)
    assert sw.status_code == 200
    assert sw.json()["user"]["store_id"] == main_store_id


def test_voice_assistant_preview_and_confirmed_execution(client: TestClient, db_session):
    headers, user = _signup(client, "voice_owner", "09120000103")
    store_id = user["store_id"]

    ind = Industry(name="تست صدا", is_active=True)
    db_session.add(ind)
    db_session.flush()
    cp = CatalogProduct(industry_id=ind.id, name="شمع موتور بوش", is_shared=False, is_active=True)
    db_session.add(cp)
    db_session.flush()
    item = InventoryItem(
        store_id=store_id,
        user_id=user["id"],
        catalog_product_id=cp.id,
        quantity=10,
        price=120000,
        sale_price=120000,
        purchase_price=90000,
        low_stock_threshold=12,
    )
    db_session.add(item)
    db_session.commit()

    # Force deterministic fallback parser so test runs offline fast
    with patch("app.services.voice_assistant_service._call_dongigpt_intent", return_value=None):
        low_resp = client.post("/api/voice/command", headers=headers, json={"text": "کالاهای کم موجود رو بگو"})
        assert low_resp.status_code == 200, low_resp.text
        assert low_resp.json()["intent"] == "low_stock_report"
        assert len(low_resp.json()["data"]["low_stock_items"]) == 1

        cmd_resp = client.post("/api/voice/command", headers=headers, json={"text": "۵ تا به شمع موتور بوش اضافه کن"})
        assert cmd_resp.status_code == 200, cmd_resp.text
        cmd = cmd_resp.json()
        assert cmd["intent"] == "stock_in"
        assert cmd["requires_confirmation"] is True
        assert cmd["preview"]["item_id"] == item.id
        assert cmd["preview"]["quantity"] == 5

    # Preview MUST NOT mutate inventory before confirmation
    db_session.expire_all()
    assert db_session.get(InventoryItem, item.id).quantity == 10

    # Explicit confirmation mutates inventory + writes voice movement
    exec_resp = client.post(
        "/api/voice/execute",
        headers=headers,
        json={"action": "stock_in", "item_id": item.id, "quantity": 5},
    )
    assert exec_resp.status_code == 200, exec_resp.text
    assert exec_resp.json()["quantity"] == 15

    db_session.expire_all()
    mv = db_session.scalar(
        select(InventoryMovement).where(
            InventoryMovement.store_id == store_id,
            InventoryMovement.product_id == item.id,
            InventoryMovement.scan_source == "voice",
        )
    )
    assert mv is not None and mv.delta == 5
