import hashlib
import json
import uuid
from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import (
    CatalogProduct,
    Industry,
    InventoryItem,
    Invoice,
    InvoiceLine,
    Store,
)
from app.services.bootstrap_service import ensure_system_admin
from app.services.subscription_service import seed_default_plans


def _mobile(seed: str) -> str:
    digits = int(hashlib.sha256(seed.encode()).hexdigest()[:12], 16) % 1_000_000_000
    return f"09{digits:09d}"


def _setup_owner(tag: str) -> tuple[TestClient, dict[str, str], dict, int]:
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db)
        industry = db.scalar(select(Industry).where(Industry.name == "CurrencyDeleteTest"))
        if industry is None:
            industry = Industry(name="CurrencyDeleteTest", description="Test")
            db.add(industry)
            db.commit()
            db.refresh(industry)
        industry_id = industry.id

    client = TestClient(app)
    unique = f"{tag}-{uuid.uuid4().hex[:8]}"
    signup = client.post(
        "/api/auth/signup",
        json={
            "consent_version": "2026-11-29",
            "first_name": "Store",
            "last_name": "Owner",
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
        "X-Client-Data-Schema": "2",
    }
    return client, headers, body["user"], industry_id


def _create_product_with_invoice_line(
    store_id: int, user_id: int, membership_id: int, industry_id: int, product_id: int
) -> int:
    now = datetime.now(timezone.utc)
    with SessionLocal() as db:
        catalog = CatalogProduct(
            industry_id=industry_id,
            name=f"Referenced Part {product_id}",
            is_shared=False,
        )
        db.add(catalog)
        db.flush()
        item = InventoryItem(
            id=product_id,
            store_id=store_id,
            user_id=user_id,
            catalog_product_id=catalog.id,
            quantity=10,
            price=250_000,
            sale_price=250_000,
            version=1,
            is_catalog_backed=False,
        )
        db.add(item)
        db.flush()
        invoice = Invoice(
            store_id=store_id,
            actor_user_id=user_id,
            actor_membership_id=membership_id,
            post_operation_id=f"inv-op-{uuid.uuid4().hex[:10]}",
            invoice_type="sale",
            status="posted",
            title="Test Sale",
            total_amount=250_000,
            posted_at=now,
        )
        db.add(invoice)
        db.flush()
        line = InvoiceLine(
            invoice_id=invoice.id,
            store_id=store_id,
            product_id=item.id,
            position=1,
            product_name=catalog.name,
            quantity=1,
            unit="unit",
            base_quantity=1,
            unit_price=250_000,
            line_total=250_000,
            before_quantity=11,
            after_quantity=10,
        )
        db.add(line)
        db.commit()
        return line.id


def test_sync_delete_invoice_referenced_product_soft_deletes_without_500():
    client, headers, user, industry_id = _setup_owner("sync-del")
    product_id = 910_000_001
    line_id = _create_product_with_invoice_line(
        user["store_id"], user["id"], user["membership_id"], industry_id, product_id
    )

    op_id = f"del-{uuid.uuid4().hex}"
    res = client.post(
        "/api/sync/batch",
        headers=headers,
        data={
            "operations_json": json.dumps({
                "operations": [
                    {
                        "operation_id": op_id,
                        "entity": "product",
                        "entity_id": product_id,
                        "operation": "DELETE",
                        "base_version": 1,
                    }
                ]
            })
        },
    )
    assert res.status_code == 200, res.text
    results = res.json()["results"]
    assert len(results) == 1
    assert results[0]["status"] == "applied"

    # Soft-deleted item stays in DB so InvoiceLine FK remains intact.
    with SessionLocal() as db:
        item = db.get(InventoryItem, product_id)
        assert item is not None
        assert item.deleted_at is not None
        assert item.is_hidden is True
        line = db.get(InvoiceLine, line_id)
        assert line is not None
        assert line.product_id == product_id

    # Hidden from active listings, single-item GET, and full sync snapshot (cursor=0).
    listed = client.get("/api/products", headers=headers)
    assert listed.status_code == 200
    assert all(p["id"] != product_id for p in listed.json()["items"])

    single = client.get(f"/api/products/{product_id}", headers=headers)
    assert single.status_code == 404

    snapshot = client.get("/api/sync/changes?cursor=0", headers=headers)
    assert snapshot.status_code == 200
    assert all(ch["entity_id"] != product_id for ch in snapshot.json()["changes"])

    # Repeat DELETE via sync is idempotent and succeeds.
    repeat = client.post(
        "/api/sync/batch",
        headers=headers,
        data={
            "operations_json": json.dumps({
                "operations": [
                    {
                        "operation_id": f"del-repeat-{uuid.uuid4().hex}",
                        "entity": "product",
                        "entity_id": product_id,
                        "operation": "DELETE",
                    }
                ]
            })
        },
    )
    assert repeat.status_code == 200, repeat.text
    assert repeat.json()["results"][0]["status"] == "applied"


def test_rest_delete_invoice_referenced_product_soft_deletes_without_500():
    client, headers, user, industry_id = _setup_owner("rest-del")
    product_id = 910_000_002
    line_id = _create_product_with_invoice_line(
        user["store_id"], user["id"], user["membership_id"], industry_id, product_id
    )

    res = client.delete(f"/api/products/{product_id}", headers=headers)
    assert res.status_code == 204, res.text

    with SessionLocal() as db:
        item = db.get(InventoryItem, product_id)
        assert item is not None
        assert item.deleted_at is not None
        assert item.is_hidden is True
        assert db.get(InvoiceLine, line_id) is not None

    assert client.get(f"/api/products/{product_id}", headers=headers).status_code == 404


def test_store_currency_unit_defaults_to_toman_and_persists_rial():
    client, headers, user, _ = _setup_owner("currency")
    assert user["store_currency_unit"] == "toman"

    me_before = client.get("/api/auth/me", headers=headers)
    assert me_before.status_code == 200
    assert me_before.json()["store_currency_unit"] == "toman"

    invalid = client.patch("/api/auth/me", headers=headers, json={"store_currency_unit": "usd"})
    assert invalid.status_code == 422

    updated = client.patch("/api/auth/me", headers=headers, json={"store_currency_unit": "rial"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["store_currency_unit"] == "rial"

    me_after = client.get("/api/auth/me", headers=headers)
    assert me_after.status_code == 200
    assert me_after.json()["store_currency_unit"] == "rial"

    with SessionLocal() as db:
        store = db.get(Store, user["store_id"])
        assert store is not None
        assert store.currency_unit == "rial"

    back_to_toman = client.patch("/api/auth/me", headers=headers, json={"store_currency_unit": "toman"})
    assert back_to_toman.status_code == 200
    assert back_to_toman.json()["store_currency_unit"] == "toman"
