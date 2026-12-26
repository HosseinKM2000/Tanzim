import json
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import CheckConstraint, UniqueConstraint

from app.database import Base, engine
from app.main import app
from app.models import CatalogProduct, Industry, InventoryItem, ProductSku, Store, StoreIdentificationSettings, User
from app.services.product_identification_service import normalize_sku
from app.services.subscription_service import seed_default_plans
from app.database import SessionLocal


def _constraint_names(model, constraint_type):
    return {
        constraint.name
        for constraint in model.__table__.constraints
        if isinstance(constraint, constraint_type)
    }


def test_identification_settings_are_non_disruptive_by_default() -> None:
    table = StoreIdentificationSettings.__table__

    assert table.c.sku_mode.server_default.arg == "legacy"
    assert table.c.barcode_mode.server_default.arg == "legacy"
    assert table.c.default_internal_symbology.server_default.arg == "datamatrix"
    assert {
        "ck_store_identification_settings_sku_mode",
        "ck_store_identification_settings_barcode_mode",
        "ck_store_identification_settings_symbology",
        "ck_store_identification_settings_width",
    } <= _constraint_names(StoreIdentificationSettings, CheckConstraint)


def test_sku_identity_is_store_scoped_and_history_preserving() -> None:
    table = ProductSku.__table__

    assert table.c.inventory_item_id.foreign_keys
    assert table.c.raw_value.type.length == 160
    assert table.c.canonical_value.type.length == 160
    assert table.c.status.server_default.arg == "active"
    assert "uq_product_skus_store_canonical" in _constraint_names(ProductSku, UniqueConstraint)
    active_index = next(index for index in table.indexes if index.name == "uq_product_skus_store_product_active")
    assert active_index.unique is True
    assert {
        "ck_product_skus_source",
        "ck_product_skus_status",
        "ck_product_skus_raw_not_empty",
        "ck_product_skus_canonical_not_empty",
    } <= _constraint_names(ProductSku, CheckConstraint)


@pytest.mark.parametrize(
    ("value", "canonical"),
    [
        ("00123", "00123"),
        (" ab-001 ", "AB-001"),
        ("ab\u2003  001", "AB 001"),
        ("ＡＢ-００۱", "AB-00۱"),
    ],
)
def test_sku_normalization_is_explicit_and_preserves_leading_zeroes(value: str, canonical: str) -> None:
    raw, normalized = normalize_sku(value)
    assert raw == value
    assert normalized == canonical


@pytest.mark.parametrize("value", ["", "   ", "A\u0000B", "A\nB"])
def test_sku_normalization_rejects_empty_or_control_values(value: str) -> None:
    with pytest.raises(ValueError):
        normalize_sku(value)


def _mobile(token: str) -> str:
    return f"09{int(token[:12], 16) % 1_000_000_000:09d}"


def test_owner_can_update_settings_with_optimistic_concurrency() -> None:
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
    token = uuid.uuid4().hex
    device = f"identification-{token[:12]}"
    with TestClient(app) as client:
        signup = client.post("/api/auth/signup", json={
            "consent_version": "2026-11-29",
            "first_name": "Identification",
            "last_name": "Owner",
            "username": f"identification-{token[:12]}",
            "phone": _mobile(token),
            "password": "StrongPass123!",
            "device_fingerprint": device,
        })
        assert signup.status_code == 201, signup.text
        headers = {
            "Authorization": f"Bearer {signup.json()['access_token']}",
            "X-Device-Fingerprint": device,
            "X-Client-Data-Schema": "2",
        }

        initial = client.get("/api/store/product-identification", headers=headers)
        assert initial.status_code == 200, initial.text
        assert initial.json()["version"] == 0
        assert initial.json()["sku_mode"] == "legacy"

        payload = {
            "expected_version": 0,
            "sku_mode": "manual",
            "barcode_mode": "hybrid",
            "sku_prefix": "PRD",
            "sku_separator": "-",
            "sequence_width": 6,
            "allow_manual_override": True,
            "default_internal_symbology": "datamatrix",
        }
        updated = client.patch("/api/store/product-identification", headers=headers, json=payload)
        assert updated.status_code == 200, updated.text
        assert updated.json()["version"] == 1
        assert updated.json()["sku_normalization_version"] == 1

        stale = client.patch("/api/store/product-identification", headers=headers, json=payload)
        assert stale.status_code == 409, stale.text
        assert stale.json()["detail"] == "IDENTIFICATION_SETTINGS_VERSION_CONFLICT"

        product_id = 1_850_000_000_000 + int(token[:8], 16)
        with SessionLocal() as db:
            user = db.get(User, signup.json()["user"]["id"])
            store = db.get(Store, user.store_memberships[0].store_id)
            industry = Industry(name=f"Identification {token[:12]}")
            db.add(industry)
            db.flush()
            user.industry_id = industry.id
            user.plan = "pro"
            store.industry_id = industry.id
            store.plan = "pro"
            catalog = CatalogProduct(
                industry_id=industry.id,
                name=f"SKU Product {token[:12]}",
                is_active=True,
                is_shared=False,
                is_packaged=False,
            )
            db.add(catalog)
            db.flush()
            db.add(InventoryItem(
                id=product_id,
                store_id=store.id,
                user_id=user.id,
                catalog_product_id=catalog.id,
                quantity=1,
                price=100,
                sale_price=100,
                is_catalog_backed=False,
                custom_label="SKU Product",
            ))
            db.commit()

        sku_id = 1_860_000_000_000 + int(token[8:16], 16)
        created = client.post(
            f"/api/store/product-identification/products/{product_id}/skus",
            headers=headers,
            json={"id": sku_id, "value": " 00ab-01 ", "source": "manual"},
        )
        assert created.status_code == 201, created.text
        assert created.json()["raw_value"] == " 00ab-01 "
        assert created.json()["canonical_value"] == "00AB-01"
        assert created.json()["version"] == 1

        combined_product_id = product_id + 1
        combined_sku_id = sku_id + 100
        combined = client.post("/api/sync/batch", headers=headers, data={
            "operations_json": json.dumps({"operations": [{
                "operation_id": f"product-with-sku-{token[:12]}",
                "entity": "product",
                "entity_id": combined_product_id,
                "operation": "CREATE",
                "payload": {
                    "quantity": 1,
                    "sale_price": 100,
                    "custom_label": "Atomic SKU Product",
                    "catalog_product": {"id": 0, "name": "Atomic SKU Product"},
                    "initial_sku": {"id": combined_sku_id, "value": "ATOMIC-001", "source": "manual"},
                },
            }]})
        })
        assert combined.status_code == 200, combined.text
        assert combined.json()["results"][0]["status"] == "applied"
        with SessionLocal() as db:
            assert db.get(InventoryItem, combined_product_id) is not None
            assert db.get(ProductSku, combined_sku_id).canonical_value == "ATOMIC-001"

        rejected_product_id = product_id + 2
        rejected = client.post("/api/sync/batch", headers=headers, data={
            "operations_json": json.dumps({"operations": [{
                "operation_id": f"product-with-conflicting-sku-{token[:12]}",
                "entity": "product",
                "entity_id": rejected_product_id,
                "operation": "CREATE",
                "payload": {
                    "quantity": 1,
                    "sale_price": 100,
                    "custom_label": "Rejected SKU Product",
                    "catalog_product": {"id": 0, "name": "Rejected SKU Product"},
                    "initial_sku": {"id": combined_sku_id + 1, "value": "00AB-01", "source": "manual"},
                },
            }]})
        })
        assert rejected.status_code == 200, rejected.text
        assert rejected.json()["results"][0]["status"] == "fatal_error"
        assert rejected.json()["results"][0]["error"] == "SKU_VALUE_RESERVED"
        with SessionLocal() as db:
            assert db.get(InventoryItem, rejected_product_id) is None

        replay = client.post(
            f"/api/store/product-identification/products/{product_id}/skus",
            headers=headers,
            json={"id": sku_id, "value": "00AB-01", "source": "manual"},
        )
        assert replay.status_code == 200, replay.text
        assert replay.json()["id"] == sku_id

        resolved = client.get(
            "/api/store/product-identification/skus/resolve",
            headers=headers,
            params={"value": "00ab-01"},
        )
        assert resolved.status_code == 200, resolved.text
        assert resolved.json()["status"] == "found"
        assert resolved.json()["sku"]["product_id"] == product_id

        retired = client.post(
            f"/api/store/product-identification/skus/{sku_id}/retire",
            headers=headers,
            json={"expected_version": 1},
        )
        assert retired.status_code == 200, retired.text
        assert retired.json()["status"] == "retired"
        assert retired.json()["version"] == 2

        retired_resolution = client.get(
            "/api/store/product-identification/skus/resolve",
            headers=headers,
            params={"value": "00AB-01"},
        )
        assert retired_resolution.status_code == 200, retired_resolution.text
        assert retired_resolution.json()["status"] == "retired"

        snapshot = client.get("/api/sync/product-skus", headers=headers)
        assert snapshot.status_code == 200, snapshot.text
        assert [item["id"] for item in snapshot.json()["items"] if item["id"] == sku_id] == [sku_id]

        recycled = client.post(
            f"/api/store/product-identification/products/{product_id}/skus",
            headers=headers,
            json={"id": sku_id + 1, "value": "00AB-01", "source": "manual"},
        )
        assert recycled.status_code == 409, recycled.text
        assert recycled.json()["detail"] == "SKU_VALUE_RESERVED"

        sync_sku_id = sku_id + 2
        sync_create = client.post("/api/sync/batch", headers=headers, data={
            "operations_json": json.dumps({"operations": [{
                "operation_id": f"sku-create-{token[:12]}",
                "entity": "product_sku",
                "entity_id": sync_sku_id,
                "operation": "CREATE",
                "payload": {
                    "product_id": product_id,
                    "raw_value": "SYNC-001",
                    "canonical_value": "SYNC-001",
                    "source": "manual",
                    "version": 1,
                },
                "base_version": 1,
            }]})
        })
        assert sync_create.status_code == 200, sync_create.text
        assert sync_create.json()["results"][0]["status"] == "applied"
        assert sync_create.json()["results"][0]["record"]["canonical_value"] == "SYNC-001"

        sync_retire = client.post("/api/sync/batch", headers=headers, data={
            "operations_json": json.dumps({"operations": [{
                "operation_id": f"sku-retire-{token[:12]}",
                "entity": "product_sku",
                "entity_id": sync_sku_id,
                "operation": "DELETE",
                "payload": {"version": 1},
                "base_version": 1,
            }]})
        })
        assert sync_retire.status_code == 200, sync_retire.text
        assert sync_retire.json()["results"][0]["status"] == "applied"
        assert sync_retire.json()["results"][0]["record"]["status"] == "retired"

        searchable_id = sku_id + 3
        searchable = client.post(
            f"/api/store/product-identification/products/{product_id}/skus",
            headers=headers,
            json={"id": searchable_id, "value": "SEARCH-007", "source": "manual"},
        )
        assert searchable.status_code == 201, searchable.text
        result = client.get("/api/products", headers=headers, params={"search": "search-007"})
        assert result.status_code == 200, result.text
        assert [item["id"] for item in result.json()["items"]] == [product_id]
        assert result.json()["items"][0]["primary_sku"] == "SEARCH-007"

        replacement_id = searchable_id + 1
        replaced = client.post(
            f"/api/store/product-identification/skus/{searchable_id}/replace",
            headers=headers,
            json={"id": replacement_id, "expected_version": 1, "value": "SEARCH-008", "source": "manual"},
        )
        assert replaced.status_code == 200, replaced.text
        assert replaced.json()["retired"]["status"] == "retired"
        assert replaced.json()["retired"]["replaced_by_sku_id"] == replacement_id
        assert replaced.json()["replacement"]["canonical_value"] == "SEARCH-008"

        automatic_policy = {
            **payload,
            "expected_version": 1,
            "sku_mode": "automatic",
            "sku_prefix": "AUTO",
            "sequence_width": 4,
            "allow_manual_override": False,
        }
        automatic = client.patch("/api/store/product-identification", headers=headers, json=automatic_policy)
        assert automatic.status_code == 200, automatic.text
        assert automatic.json()["next_sku_preview"] == "AUTO-0001"

        generated_ids = []
        for offset in (0, 1):
            generated_product_id = product_id + 10 + offset
            generated_sku_id = sku_id + 200 + offset
            generated_ids.append(generated_sku_id)
            response = client.post("/api/sync/batch", headers=headers, data={
                "operations_json": json.dumps({"operations": [{
                    "operation_id": f"generated-product-{offset}-{token[:12]}",
                    "entity": "product",
                    "entity_id": generated_product_id,
                    "operation": "CREATE",
                    "payload": {
                        "quantity": 1,
                        "sale_price": 100,
                        "custom_label": f"Generated SKU Product {offset}",
                        "catalog_product": {"id": 0, "name": f"Generated SKU Product {offset}"},
                        "initial_sku": {"id": generated_sku_id, "source": "generated"},
                    },
                }]})
            })
            assert response.status_code == 200, response.text
            assert response.json()["results"][0]["status"] == "applied"
        with SessionLocal() as db:
            assert [db.get(ProductSku, sku_id).canonical_value for sku_id in generated_ids] == ["AUTO-0001", "AUTO-0002"]
