from __future__ import annotations

import hashlib
import uuid
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import (
    AppLog,
    CatalogProduct,
    Industry,
    InventoryItem,
    InventoryMovement,
    InventoryTransaction,
    Invoice,
    ProductSku,
    Store,
    StoreActivity,
    SyncChange,
)
from app.services.bootstrap_service import ensure_system_admin
from app.services.subscription_service import seed_default_plans
from app.services.voice_assistant_service import _extract_price_toman


def _mobile(seed: str) -> str:
    digits = int(hashlib.sha256(seed.encode()).hexdigest()[:12], 16) % 1_000_000_000
    return f"09{digits:09d}"


def _setup_owner(tag: str) -> tuple[TestClient, dict[str, str], dict]:
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db)

    client = TestClient(app)
    unique = f"{tag}-{uuid.uuid4().hex[:8]}"
    fp = f"dev-{unique}"
    signup = client.post(
        "/api/auth/signup",
        json={
            "consent_version": "2026-11-29",
            "first_name": "رضا",
            "last_name": "صوتی",
            "username": unique,
            "phone": _mobile(unique),
            "password": "StrongPass123!",
            "device_fingerprint": fp,
        },
    )
    assert signup.status_code == 201, signup.text
    body = signup.json()
    headers = {
        "Authorization": f"Bearer {body['access_token']}",
        "X-Device-Fingerprint": fp,
        "X-Client-Data-Schema": "2",
    }
    return client, headers, body["user"]


def test_persian_compound_price_parser():
    assert _extract_price_toman("قیمت رو بکن ۲۵۰ هزار تومان") == 250_000
    assert _extract_price_toman("یک و نیم میلیون تومان") == 1_500_000
    assert _extract_price_toman("۲ میلیون و ۵۰۰ هزار تومان") == 2_500_000
    assert _extract_price_toman("پانصد هزار تومن") == 500_000
    assert _extract_price_toman("۴۵۰۰۰۰۰ ریال") == 450_000


def test_voice_assistant_v2_full_lifecycle_summary_create_edit_sync_and_isolation():
    client, headers, user = _setup_owner("voice-v2")
    other_client, other_headers, _ = _setup_owner("voice-v2-other")
    store_id = user["store_id"]

    # Permissions-Policy must allow microphone=(self)
    status_res = client.get("/api/voice/status", headers=headers)
    assert status_res.status_code == 200, status_res.text
    assert status_res.json()["enabled"] is True
    assert "microphone=(self)" in status_res.headers.get("Permissions-Policy", "")

    with SessionLocal() as db:
        ind = Industry(name=f"یدکی صدا {uuid.uuid4().hex[:6]}", is_active=True)
        db.add(ind)
        db.flush()
        store = db.get(Store, store_id)
        assert store is not None
        store.industry_id = ind.id
        cp = CatalogProduct(industry_id=ind.id, name="شمع موتور پایه کوتاه", is_shared=False, is_active=True)
        db.add(cp)
        db.flush()
        item = InventoryItem(
            store_id=store_id,
            user_id=user["id"],
            catalog_product_id=cp.id,
            custom_label="شمع ایریدیوم بوش",
            quantity=8,
            price=300_000,
            sale_price=300_000,
            purchase_price=210_000,
            low_stock_threshold=10,
            low_stock_alert=True,
        )
        db.add(item)
        db.flush()
        sku = ProductSku(
            store_id=store_id,
            product_id=item.id,
            raw_value="BOSCH-IR-99",
            canonical_value="BOSCHIR99",
            source="manual",
            status="active",
            is_primary=True,
        )
        db.add(sku)
        inv = Invoice(
            store_id=store_id,
            invoice_type="sale",
            title="فروش نقدی امروز",
            counterparty="آقای کریمی",
            status="posted",
            inventory_effect="applied",
            total_amount=900_000,
            invoice_number="INV-VOICE-1",
            document_code="DOC-VOICE-1",
            post_operation_id=f"op-{uuid.uuid4().hex[:8]}",
            actor_user_id=user["id"],
            actor_membership_id=1,
        )
        db.add(inv)
        db.commit()
        item_id = item.id

    with patch("app.services.voice_assistant_service._call_dongigpt_intent", return_value=None):
        # 1) Search by custom_label & SKU
        by_label = client.post("/api/voice/command", headers=headers, json={"text": "موجودی شمع ایریدیوم چقدره؟"})
        assert by_label.status_code == 200, by_label.text
        assert by_label.json()["matched_products"][0]["item_id"] == item_id
        assert by_label.json()["matched_products"][0]["sku"] == "BOSCH-IR-99"

        by_sku = client.post("/api/voice/command", headers=headers, json={"text": "BOSCH-IR-99"})
        assert by_sku.status_code == 200
        assert by_sku.json()["matched_products"][0]["item_id"] == item_id

        # 2) Inventory summary & sales summary
        inv_sum = client.post("/api/voice/command", headers=headers, json={"text": "گزارش کلی انبار"})
        assert inv_sum.status_code == 200
        assert inv_sum.json()["intent"] == "inventory_summary"
        assert inv_sum.json()["data"]["summary"]["total_items"] == 1
        assert inv_sum.json()["data"]["summary"]["total_units"] == 8
        assert inv_sum.json()["data"]["summary"]["total_sale_value_toman"] == 2_400_000

        sale_sum = client.post("/api/voice/command", headers=headers, json={"text": "فروش امروز چقدر بوده؟"})
        assert sale_sum.status_code == 200
        assert sale_sum.json()["intent"] == "sales_summary"
        assert sale_sum.json()["data"]["sales_summary"]["sale_count"] == 1
        assert sale_sum.json()["data"]["sales_summary"]["sale_total_toman"] == 900_000

        # 3) Stock-in preview (does NOT mutate) + confirmed execution
        stock_cmd = client.post("/api/voice/command", headers=headers, json={"text": "۴ تا به شمع ایریدیوم بوش اضافه کن"})
        assert stock_cmd.status_code == 200
        assert stock_cmd.json()["requires_confirmation"] is True
        assert stock_cmd.json()["preview"]["quantity"] == 4

        # Cross-tenant isolation: another store cannot execute on this item_id
        forbidden = other_client.post(
            "/api/voice/execute",
            headers=other_headers,
            json={"action": "stock_in", "item_id": item_id, "quantity": 4},
        )
        assert forbidden.status_code == 404

        exec_stock = client.post(
            "/api/voice/execute",
            headers=headers,
            json={"action": "stock_in", "item_id": item_id, "quantity": 4},
        )
        assert exec_stock.status_code == 200, exec_stock.text
        assert exec_stock.json()["quantity"] == 12

        # 4) Price update with compound Persian price
        price_cmd = client.post(
            "/api/voice/command",
            headers=headers,
            json={"text": "قیمت فروش شمع ایریدیوم بوش رو بکن یک و نیم میلیون تومان"},
        )
        assert price_cmd.status_code == 200
        assert price_cmd.json()["requires_confirmation"] is True
        assert price_cmd.json()["preview"]["sale_price"] == 1_500_000

        exec_price = client.post(
            "/api/voice/execute",
            headers=headers,
            json={"action": "update_price", "item_id": item_id, "sale_price": 1_500_000},
        )
        assert exec_price.status_code == 200, exec_price.text
        assert exec_price.json()["sale_price"] == 1_500_000

        # 5) Create new product via voice preview + confirmation
        create_cmd = client.post(
            "/api/voice/command",
            headers=headers,
            json={"text": "کالای جدید اضافه کن فیلتر روغن پراید ۱۵ عدد قیمت فروش ۱۸۰ هزار تومان"},
        )
        assert create_cmd.status_code == 200
        assert create_cmd.json()["intent"] == "create_product"
        assert create_cmd.json()["requires_confirmation"] is True
        assert create_cmd.json()["preview"]["quantity"] == 15
        assert create_cmd.json()["preview"]["sale_price"] == 180_000

        exec_create = client.post(
            "/api/voice/execute",
            headers=headers,
            json={
                "action": "create_product",
                "product_name": "فیلتر روغن پراید",
                "quantity": 15,
                "sale_price": 180_000,
                "purchase_price": 120_000,
            },
        )
        assert exec_create.status_code == 200, exec_create.text
        created_id = exec_create.json()["item_id"]
        assert exec_create.json()["quantity"] == 15

    # 6) Verify /api/sync/changes validates cleanly (NO Pydantic 500 error!)
    changes_res = client.get("/api/sync/changes?cursor=0", headers=headers)
    assert changes_res.status_code == 200, changes_res.text
    changed_ids = {c["entity_id"] for c in changes_res.json()["changes"]}
    assert item_id in changed_ids
    assert created_id in changed_ids

    with SessionLocal() as db:
        assert db.scalar(
            select(InventoryMovement).where(
                InventoryMovement.store_id == store_id,
                InventoryMovement.product_id == item_id,
                InventoryMovement.scan_source == "voice",
            )
        ) is not None
        assert db.scalar(
            select(InventoryTransaction).where(
                InventoryTransaction.store_id == store_id,
                InventoryTransaction.inventory_item_id == item_id,
            )
        ) is not None
        assert db.scalar(
            select(StoreActivity).where(
                StoreActivity.store_id == store_id,
                StoreActivity.action == "voice.stock_in",
            )
        ) is not None
        voice_logs = list(
            db.scalars(
                select(AppLog).where(
                    AppLog.store_id == store_id,
                    AppLog.path == "/api/voice/execute",
                )
            )
        )
        assert any("ویرایش کالا با دستیار صوتی" in r.message for r in voice_logs)
        assert any("کالای جدید در انبار ثبت شد" in r.message and "فیلتر روغن پراید" in r.message for r in voice_logs)
