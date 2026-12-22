import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import CheckConstraint, UniqueConstraint

from app.database import Base, engine
from app.main import app
from app.models import ProductSku, StoreIdentificationSettings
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
