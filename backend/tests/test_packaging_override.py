import csv
import io
import json
import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, engine, SessionLocal
from app.main import app
from app.models import (
    CatalogProduct,
    Industry,
    InventoryItem,
    Store,
    SyncChange,
    User,
)
from app.services.bootstrap_service import ensure_system_admin
from app.services.subscription_service import seed_default_plans


def _mobile() -> str:
    return f"09{int(uuid.uuid4().hex[:12], 16) % 1_000_000_000:09d}"


def _sync_product_id() -> int:
    return 1_800_000_000_000 + int(uuid.uuid4().hex[:10], 16) % 9_000_000_000


@pytest.fixture
def env():
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db)

    token = uuid.uuid4().hex[:10]
    device = f"packaging-device-{token}"
    admin_device = f"packaging-admin-{token}"
    with TestClient(app) as client:
        signup = client.post(
            "/api/auth/signup",
            json={
                "consent_version": "2026-11-29",
                "first_name": "Packaging",
                "last_name": "Tester",
                "username": f"packaging-{token}",
                "phone": _mobile(),
                "password": "StrongPass123!",
                "device_fingerprint": device,
            },
        )
        assert signup.status_code == 201, signup.text
        user_id = signup.json()["user"]["id"]
        access_token = signup.json()["access_token"]

        admin_login = client.post(
            "/api/auth/login",
            json={
                "username": "HosseinKM2000",
                "password": "Test-only-system-admin-password-123!",
                "device_fingerprint": admin_device,
            },
        )
        assert admin_login.status_code == 200, admin_login.text
        admin_headers = {
            "Authorization": f"Bearer {admin_login.json()['access_token']}",
            "X-Device-Fingerprint": admin_device,
        }

        with SessionLocal() as db:
            industry = Industry(name=f"Packaging Industry {token}")
            db.add(industry)
            db.flush()
            user = db.get(User, user_id)
            store_id = user.store_memberships[0].store_id
            store = db.get(Store, store_id)
            user.industry_id = industry.id
            user.plan = "pro"
            store.plan = "pro"
            store.industry_id = industry.id
            db.commit()
            industry_id = industry.id

        yield SimpleNamespace(
            client=client,
            headers={
                "Authorization": f"Bearer {access_token}",
                "X-Device-Fingerprint": device,
                "X-Client-Data-Schema": "2",
            },
            admin_headers=admin_headers,
            user_id=user_id,
            store_id=store_id,
            industry_id=industry_id,
        )


def _make_catalog_only(
    env: SimpleNamespace,
    *,
    is_packaged: bool = False,
    pack_size: int | None = None,
    is_shared: bool = True,
) -> int:
    with SessionLocal() as db:
        catalog = CatalogProduct(
            industry_id=env.industry_id,
            name=f"Packaging item {uuid.uuid4().hex[:8]}",
            is_shared=is_shared,
            is_active=True,
            is_packaged=is_packaged,
            pack_size=pack_size,
        )
        db.add(catalog)
        db.commit()
        return catalog.id


def _make_catalog_item(
    env: SimpleNamespace,
    *,
    is_packaged: bool = False,
    pack_size: int | None = None,
    is_shared: bool = True,
    is_catalog_backed: bool = True,
    quantity: int = 10,
) -> tuple[int, int]:
    catalog_id = _make_catalog_only(
        env,
        is_packaged=is_packaged,
        pack_size=pack_size,
        is_shared=is_shared,
    )
    with SessionLocal() as db:
        item = InventoryItem(
            store_id=env.store_id,
            user_id=env.user_id,
            catalog_product_id=catalog_id,
            is_catalog_backed=is_catalog_backed,
            quantity=quantity,
            price=1000,
            sale_price=1000,
            purchase_price=500,
            custom_label="Packaging test item",
        )
        db.add(item)
        db.commit()
        return catalog_id, item.id


def _push(env: SimpleNamespace, operations: list[dict]) -> list[dict]:
    response = env.client.post(
        "/api/sync/batch",
        headers=env.headers,
        data={"operations_json": json.dumps({"operations": operations})},
    )
    assert response.status_code == 200, response.text
    return response.json()["results"]


def _operation(operation_id: str, entity_id: int, operation: str, payload: dict) -> dict:
    return {
        "operation_id": f"{operation_id}-{uuid.uuid4().hex[:8]}",
        "entity": "product",
        "entity_id": entity_id,
        "operation": operation,
        "payload": payload,
    }


def test_rest_patch_shared_catalog_packaging_override_and_inherit(env: SimpleNamespace):
    catalog_id, item_id = _make_catalog_item(env)

    response = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "true", "pack_size": "12"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["catalog_product"]["is_packaged"] is True
    assert body["catalog_product"]["pack_size"] == 12

    with SessionLocal() as db:
        catalog = db.get(CatalogProduct, catalog_id)
        item = db.get(InventoryItem, item_id)
        assert (catalog.is_packaged, catalog.pack_size) == (False, None)
        assert (item.is_packaged_override, item.pack_size_override) == (True, 12)
        assert item.effective_is_packaged is True
        assert item.effective_pack_size == 12

    fetched = env.client.get(f"/api/products/{item_id}", headers=env.headers)
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["catalog_product"]["is_packaged"] is True
    assert fetched.json()["catalog_product"]["pack_size"] == 12

    unrelated = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"quantity": "7"},
    )
    assert unrelated.status_code == 200, unrelated.text
    assert unrelated.json()["quantity"] == 7
    assert unrelated.json()["catalog_product"]["is_packaged"] is True
    assert unrelated.json()["catalog_product"]["pack_size"] == 12

    size_only = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"pack_size": "6"},
    )
    assert size_only.status_code == 200, size_only.text
    assert size_only.json()["catalog_product"]["is_packaged"] is True
    assert size_only.json()["catalog_product"]["pack_size"] == 6
    with SessionLocal() as db:
        item = db.get(InventoryItem, item_id)
        assert (item.is_packaged_override, item.pack_size_override) == (True, 6)

    cleared = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "false"},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["catalog_product"]["is_packaged"] is False
    assert cleared.json()["catalog_product"]["pack_size"] is None
    with SessionLocal() as db:
        item = db.get(InventoryItem, item_id)
        assert (item.is_packaged_override, item.pack_size_override) == (None, None)

    invalid = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "true"},
    )
    assert invalid.status_code == 422, invalid.text
    assert invalid.json()["detail"] == "PACK_SIZE_REQUIRED"


def test_catalog_default_change_propagates_to_inherited_items_but_not_overrides(env: SimpleNamespace):
    catalog_id, item_id = _make_catalog_item(env)

    first_default = env.client.patch(
        f"/api/catalog-products/{catalog_id}",
        headers=env.admin_headers,
        json={"is_packaged": True, "pack_size": 6},
    )
    assert first_default.status_code == 200, first_default.text
    inherited = env.client.get(f"/api/products/{item_id}", headers=env.headers)
    assert inherited.status_code == 200, inherited.text
    assert inherited.json()["catalog_product"]["is_packaged"] is True
    assert inherited.json()["catalog_product"]["pack_size"] == 6
    with SessionLocal() as db:
        item = db.get(InventoryItem, item_id)
        assert (item.is_packaged_override, item.pack_size_override) == (None, None)

    pinned = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "false"},
    )
    assert pinned.status_code == 200, pinned.text
    assert pinned.json()["catalog_product"]["is_packaged"] is False
    assert pinned.json()["catalog_product"]["pack_size"] is None
    with SessionLocal() as db:
        item = db.get(InventoryItem, item_id)
        assert (item.is_packaged_override, item.pack_size_override) == (False, None)

    second_default = env.client.patch(
        f"/api/catalog-products/{catalog_id}",
        headers=env.admin_headers,
        json={"is_packaged": True, "pack_size": 24},
    )
    assert second_default.status_code == 200, second_default.text
    still_unpackaged = env.client.get(f"/api/products/{item_id}", headers=env.headers)
    assert still_unpackaged.status_code == 200, still_unpackaged.text
    assert still_unpackaged.json()["catalog_product"]["is_packaged"] is False
    assert still_unpackaged.json()["catalog_product"]["pack_size"] is None

    different_size = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "true", "pack_size": "12"},
    )
    assert different_size.status_code == 200, different_size.text
    assert different_size.json()["catalog_product"]["pack_size"] == 12

    third_default = env.client.patch(
        f"/api/catalog-products/{catalog_id}",
        headers=env.admin_headers,
        json={"is_packaged": True, "pack_size": 24},
    )
    assert third_default.status_code == 200, third_default.text
    pinned_size = env.client.get(f"/api/products/{item_id}", headers=env.headers)
    assert pinned_size.json()["catalog_product"]["is_packaged"] is True
    assert pinned_size.json()["catalog_product"]["pack_size"] == 12

    reverted_to_default = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "true", "pack_size": "24"},
    )
    assert reverted_to_default.status_code == 200, reverted_to_default.text
    assert reverted_to_default.json()["catalog_product"]["pack_size"] == 24
    with SessionLocal() as db:
        item = db.get(InventoryItem, item_id)
        assert (item.is_packaged_override, item.pack_size_override) == (None, None)


def test_sync_create_and_update_shared_catalog_packaging_override(env: SimpleNamespace):
    catalog_id = _make_catalog_only(env)
    shared_item_id = _sync_product_id()

    created = _push(env, [
        _operation(
            "sync-shared-create",
            shared_item_id,
            "CREATE",
            {
                "quantity": 4,
                "sale_price": 1000,
                "custom_label": "Synced packaged item",
                "catalog_product": {
                    "id": catalog_id,
                    "name": "ignored client name",
                    "is_packaged": True,
                    "pack_size": 10,
                },
            },
        ),
    ])[0]
    assert created["status"] == "applied", created
    assert created["record"]["catalog_product"]["is_packaged"] is True
    assert created["record"]["catalog_product"]["pack_size"] == 10

    with SessionLocal() as db:
        catalog = db.get(CatalogProduct, catalog_id)
        item = db.get(InventoryItem, shared_item_id)
        assert (catalog.is_packaged, catalog.pack_size) == (False, None)
        assert item.is_catalog_backed is True
        assert (item.is_packaged_override, item.pack_size_override) == (True, 10)

    renamed = _push(env, [
        _operation("sync-shared-rename", shared_item_id, "UPDATE", {"custom_label": "Renamed"}),
    ])[0]
    assert renamed["status"] == "applied", renamed
    assert renamed["record"]["catalog_product"]["is_packaged"] is True
    assert renamed["record"]["catalog_product"]["pack_size"] == 10

    cleared = _push(env, [
        _operation(
            "sync-shared-clear",
            shared_item_id,
            "UPDATE",
            {"catalog_product": {"is_packaged": False}},
        ),
    ])[0]
    assert cleared["status"] == "applied", cleared
    assert cleared["record"]["catalog_product"]["is_packaged"] is False
    assert cleared["record"]["catalog_product"]["pack_size"] is None
    with SessionLocal() as db:
        item = db.get(InventoryItem, shared_item_id)
        assert (item.is_packaged_override, item.pack_size_override) == (None, None)

    packaged = _push(env, [
        _operation(
            "sync-shared-package",
            shared_item_id,
            "UPDATE",
            {"catalog_product": {"is_packaged": True, "pack_size": 8}},
        ),
    ])[0]
    assert packaged["status"] == "applied", packaged
    assert packaged["record"]["catalog_product"]["pack_size"] == 8

    kept_size = _push(env, [
        _operation(
            "sync-shared-keep-size",
            shared_item_id,
            "UPDATE",
            {"catalog_product": {"is_packaged": True}},
        ),
    ])[0]
    assert kept_size["status"] == "applied", kept_size
    assert kept_size["record"]["catalog_product"]["is_packaged"] is True
    assert kept_size["record"]["catalog_product"]["pack_size"] == 8

    invalid = _push(env, [
        _operation(
            "sync-shared-invalid",
            shared_item_id,
            "UPDATE",
            {"catalog_product": {"is_packaged": True, "pack_size": 0}},
        ),
    ])[0]
    assert invalid["status"] == "fatal_error", invalid
    assert invalid["error"] == "PACK_SIZE_REQUIRED"
    with SessionLocal() as db:
        item = db.get(InventoryItem, shared_item_id)
        assert (item.is_packaged_override, item.pack_size_override) == (True, 8)


def test_private_catalog_packaging_stays_on_catalog_and_clears_override(env: SimpleNamespace):
    catalog_id, item_id = _make_catalog_item(
        env,
        is_shared=False,
        is_catalog_backed=False,
    )

    packaged = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "true", "pack_size": "6"},
    )
    assert packaged.status_code == 200, packaged.text
    assert packaged.json()["catalog_product"]["is_packaged"] is True
    assert packaged.json()["catalog_product"]["pack_size"] == 6
    with SessionLocal() as db:
        catalog = db.get(CatalogProduct, catalog_id)
        item = db.get(InventoryItem, item_id)
        assert (catalog.is_packaged, catalog.pack_size) == (True, 6)
        assert (item.is_packaged_override, item.pack_size_override) == (None, None)

    unpackaged = _push(env, [
        _operation(
            "sync-private-update",
            item_id,
            "UPDATE",
            {"catalog_product": {"is_packaged": False}},
        ),
    ])[0]
    assert unpackaged["status"] == "applied", unpackaged
    assert unpackaged["record"]["catalog_product"]["is_packaged"] is False
    assert unpackaged["record"]["catalog_product"]["pack_size"] is None
    with SessionLocal() as db:
        catalog = db.get(CatalogProduct, catalog_id)
        item = db.get(InventoryItem, item_id)
        assert (catalog.is_packaged, catalog.pack_size) == (False, None)
        assert (item.is_packaged_override, item.pack_size_override) == (None, None)

    sync_item_id = _sync_product_id()
    created = _push(env, [
        _operation(
            "sync-private-create",
            sync_item_id,
            "CREATE",
            {
                "quantity": 3,
                "sale_price": 1000,
                "custom_label": "Private packaged item",
                "catalog_product": {
                    "id": 0,
                    "name": "Private packaged item",
                    "is_packaged": True,
                    "pack_size": 9,
                },
            },
        ),
    ])[0]
    assert created["status"] == "applied", created
    assert created["record"]["catalog_product"]["is_packaged"] is True
    assert created["record"]["catalog_product"]["pack_size"] == 9
    with SessionLocal() as db:
        item = db.get(InventoryItem, sync_item_id)
        catalog = item.catalog_product
        assert catalog.is_shared is False
        assert (catalog.is_packaged, catalog.pack_size) == (True, 9)
        assert (item.is_packaged_override, item.pack_size_override) == (None, None)


def test_invoice_pack_validation_and_sync_change_use_effective_packaging(env: SimpleNamespace):
    catalog_id, item_id = _make_catalog_item(env, quantity=5)
    packaged = env.client.patch(
        f"/api/products/{item_id}",
        headers=env.headers,
        data={"is_packaged": "true", "pack_size": "10"},
    )
    assert packaged.status_code == 200, packaged.text

    purchase = _push(env, [{
        "operation_id": f"pack-invoice-ok-{uuid.uuid4().hex[:8]}",
        "entity": "invoice",
        "entity_id": _sync_product_id(),
        "operation": "CREATE",
        "payload": {
            "invoice_type": "purchase",
            "title": "Pack purchase",
            "lines": [{
                "product_id": item_id,
                "product_name": "Pack line",
                "quantity": 2,
                "unit": "pack",
                "pack_size": 10,
                "unit_price": 500,
            }],
        },
    }])[0]
    assert purchase["status"] == "applied", purchase
    assert purchase["record"]["products"][0]["quantity"] == 25

    with SessionLocal() as db:
        item = db.get(InventoryItem, item_id)
        assert item.quantity == 25
        latest_change = db.scalar(
            select(SyncChange)
            .where(SyncChange.entity == "product", SyncChange.entity_id == item_id)
            .order_by(SyncChange.id.desc())
            .limit(1)
        )
        assert latest_change is not None
        payload = json.loads(latest_change.payload)
        assert payload["catalog_product"]["is_packaged"] is True
        assert payload["catalog_product"]["pack_size"] == 10

    mismatch = _push(env, [{
        "operation_id": f"pack-invoice-mismatch-{uuid.uuid4().hex[:8]}",
        "entity": "invoice",
        "entity_id": _sync_product_id(),
        "operation": "CREATE",
        "payload": {
            "invoice_type": "purchase",
            "title": "Wrong pack size",
            "lines": [{
                "product_id": item_id,
                "product_name": "Pack line",
                "quantity": 1,
                "unit": "pack",
                "pack_size": 6,
                "unit_price": 500,
            }],
        },
    }])[0]
    assert mismatch["status"] == "fatal_error", mismatch
    assert mismatch["error"] == "INVOICE_PACKAGING_MISMATCH"
    with SessionLocal() as db:
        assert db.get(InventoryItem, item_id).quantity == 25

    forced_catalog_id, forced_item_id = _make_catalog_item(
        env,
        is_packaged=True,
        pack_size=12,
        quantity=1,
    )
    assert forced_catalog_id > 0
    forced_unpackaged = env.client.patch(
        f"/api/products/{forced_item_id}",
        headers=env.headers,
        data={"is_packaged": "false"},
    )
    assert forced_unpackaged.status_code == 200, forced_unpackaged.text
    assert forced_unpackaged.json()["catalog_product"]["is_packaged"] is False
    assert forced_unpackaged.json()["catalog_product"]["pack_size"] is None

    forced_mismatch = _push(env, [{
        "operation_id": f"forced-unpacked-invoice-{uuid.uuid4().hex[:8]}",
        "entity": "invoice",
        "entity_id": _sync_product_id(),
        "operation": "CREATE",
        "payload": {
            "invoice_type": "purchase",
            "title": "Should not accept inherited pack",
            "lines": [{
                "product_id": forced_item_id,
                "product_name": "Forced unpacked line",
                "quantity": 1,
                "unit": "pack",
                "pack_size": 12,
                "unit_price": 500,
            }],
        },
    }])[0]
    assert forced_mismatch["status"] == "fatal_error", forced_mismatch
    assert forced_mismatch["error"] == "INVOICE_PACKAGING_MISMATCH"


def test_csv_export_reports_effective_packaging(env: SimpleNamespace):
    _, override_item_id = _make_catalog_item(env)
    packaged = env.client.patch(
        f"/api/products/{override_item_id}",
        headers=env.headers,
        data={"is_packaged": "true", "pack_size": "10"},
    )
    assert packaged.status_code == 200, packaged.text

    _, inherited_item_id = _make_catalog_item(env, is_packaged=True, pack_size=12)
    _, forced_item_id = _make_catalog_item(env, is_packaged=True, pack_size=12)
    forced = env.client.patch(
        f"/api/products/{forced_item_id}",
        headers=env.headers,
        data={"is_packaged": "false"},
    )
    assert forced.status_code == 200, forced.text

    response = env.client.get("/api/export/inventory/csv", headers=env.headers)
    assert response.status_code == 200, response.text
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    by_id = {int(row["ID"]): row for row in rows}

    assert by_id[override_item_id]["Is Packaged"] == "True"
    assert by_id[override_item_id]["Pack Size"] == "10"
    assert by_id[inherited_item_id]["Is Packaged"] == "True"
    assert by_id[inherited_item_id]["Pack Size"] == "12"
    assert by_id[forced_item_id]["Is Packaged"] == "False"
    assert by_id[forced_item_id]["Pack Size"] == ""
