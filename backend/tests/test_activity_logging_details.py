from __future__ import annotations

import hashlib
import json
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import AppLog, StoreActivity
from app.services.bootstrap_service import ensure_system_admin
from app.services.logging_service import _redact_alert_fields
from app.services.subscription_service import seed_default_plans


def _mobile(seed: str) -> str:
    digits = int(hashlib.sha256(seed.encode()).hexdigest()[:12], 16) % 1_000_000_000
    return f"09{digits:09d}"


def _setup_user(tag: str) -> tuple[TestClient, dict[str, str], dict]:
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
            "first_name": "سعید",
            "last_name": "لاگ‌تست",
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


def _sync_batch(client: TestClient, headers: dict[str, str], operations: list[dict]) -> dict:
    res = client.post(
        "/api/sync/batch",
        headers=headers,
        data={"operations_json": json.dumps({"operations": operations}, ensure_ascii=False)},
    )
    assert res.status_code == 200, res.text
    return res.json()


def test_sync_batch_logs_exact_product_create_edit_diff_delete_category_and_invoices():
    client, headers, user = _setup_user("sync-rich-log")
    store_id = user["store_id"]
    cat_id = 700_001 + (uuid.uuid4().int % 100_000)
    prod_id = 800_001 + (uuid.uuid4().int % 100_000)
    inv_id = 900_001 + (uuid.uuid4().int % 100_000)

    # 1) Create category + create product
    res1 = _sync_batch(
        client,
        headers,
        [
            {
                "operation_id": f"op-cat-{uuid.uuid4().hex[:8]}",
                "entity": "category",
                "entity_id": cat_id,
                "operation": "CREATE",
                "payload": {"name": "تسمه و پولی"},
            },
            {
                "operation_id": f"op-prod-create-{uuid.uuid4().hex[:8]}",
                "entity": "product",
                "entity_id": prod_id,
                "operation": "CREATE",
                "payload": {
                    "custom_label": "تسمه تایم پراید اصل",
                    "quantity": 10,
                    "purchase_price": 250_000,
                    "sale_price": 400_000,
                    "category_id": cat_id,
                },
            },
        ],
    )
    assert all(r["status"] == "applied" for r in res1["results"]), res1

    # 2) Edit product (qty 10 -> 15, sale_price 400k -> 450k, name rename)
    res2 = _sync_batch(
        client,
        headers,
        [
            {
                "operation_id": f"op-prod-upd-{uuid.uuid4().hex[:8]}",
                "entity": "product",
                "entity_id": prod_id,
                "operation": "UPDATE",
                "base_version": 1,
                "payload": {
                    "custom_label": "تسمه تایم پراید گیتس",
                    "quantity": 15,
                    "sale_price": 450_000,
                },
            }
        ],
    )
    assert res2["results"][0]["status"] == "applied", res2

    # 3) Post sale invoice, then return 1 unit, then cancel invoice
    res3 = _sync_batch(
        client,
        headers,
        [
            {
                "operation_id": f"op-inv-post-{uuid.uuid4().hex[:8]}",
                "entity": "invoice",
                "entity_id": inv_id,
                "operation": "CREATE",
                "payload": {
                    "invoice_type": "sale",
                    "title": "فاکتور فروش نقدی ۱۰۱",
                    "counterparty": "تعمیرگاه استاد رضا",
                    "lines": [
                        {
                            "product_id": prod_id,
                            "product_name": "تسمه تایم پراید گیتس",
                            "quantity": 3,
                            "unit": "unit",
                            "unit_price": 450_000,
                        }
                    ],
                },
            }
        ],
    )
    assert res3["results"][0]["status"] == "applied", res3

    res4 = _sync_batch(
        client,
        headers,
        [
            {
                "operation_id": f"op-inv-ret-{uuid.uuid4().hex[:8]}",
                "entity": "invoice",
                "entity_id": inv_id,
                "operation": "UPDATE",
                "payload": {
                    "action": "return",
                    "reason": "مغایرت سایز",
                    "items": [{"product_id": prod_id, "base_quantity": 1}],
                },
            }
        ],
    )
    assert res4["results"][0]["status"] == "applied", res4

    res5 = _sync_batch(
        client,
        headers,
        [
            {
                "operation_id": f"op-inv-can-{uuid.uuid4().hex[:8]}",
                "entity": "invoice",
                "entity_id": inv_id,
                "operation": "UPDATE",
                "payload": {
                    "action": "cancel",
                    "reason": "انصراف مشتری",
                },
            }
        ],
    )
    assert res5["results"][0]["status"] == "applied", res5

    # 4) Delete product (soft delete due to invoice ref)
    res6 = _sync_batch(
        client,
        headers,
        [
            {
                "operation_id": f"op-prod-del-{uuid.uuid4().hex[:8]}",
                "entity": "product",
                "entity_id": prod_id,
                "operation": "DELETE",
                "payload": {},
            }
        ],
    )
    assert res6["results"][0]["status"] == "applied", res6

    with SessionLocal() as db:
        logs = list(
            db.scalars(
                select(AppLog)
                .where(AppLog.store_id == store_id, AppLog.path == "/api/sync/batch")
                .order_by(AppLog.id.asc())
            )
        )
        messages = [row.message for row in logs]

        # Category created with exact name
        assert any("مدیریت دسته‌بندی‌ها" in m and "تسمه و پولی" in m for m in messages), messages
        # Product created with exact name & prices
        assert any("کالای جدید در انبار ثبت شد" in m and "تسمه تایم پراید اصل" in m and "تسمه و پولی" in m for m in messages), messages
        # Product update shows exact name & before->after diffs (NEVER vague "-")
        update_msgs = [m for m in messages if "ویرایش کالا در انبار" in m]
        assert len(update_msgs) == 1, messages
        assert "تسمه تایم پراید گیتس" in update_msgs[0]
        assert "تسمه تایم پراید اصل" in update_msgs[0]
        assert "۱۰ ← ۱۵" in update_msgs[0]
        assert "۴۰۰٬۰۰۰ تومان ← ۴۵۰٬۰۰۰ تومان" in update_msgs[0]
        assert "نمونه اقلام: -" not in update_msgs[0]

        # Sale invoice shows counterparty, item line, stock before->after, and total
        sale_msgs = [m for m in messages if "🛒 فاکتور فروش ثبت شد" in m]
        assert len(sale_msgs) == 1, messages
        assert "تعمیرگاه استاد رضا" in sale_msgs[0]
        assert "تسمه تایم پراید گیتس" in sale_msgs[0]
        assert "۱٬۳۵۰٬۰۰۰ تومان" in sale_msgs[0]

        # Return invoice logged distinctly as مرجوعی with reason & item
        ret_msgs = [m for m in messages if "مرجوعی فاکتور فروش ثبت شد" in m]
        assert len(ret_msgs) == 1, messages
        assert "مغایرت سایز" in ret_msgs[0]
        assert "تسمه تایم پراید گیتس" in ret_msgs[0]

        # Cancelled invoice logged distinctly as ابطال with reason
        can_msgs = [m for m in messages if "ابطال فاکتور فروش" in m]
        assert len(can_msgs) == 1, messages
        assert "انصراف مشتری" in can_msgs[0]

        # Delete product shows exact pre-delete product name (NEVER "-")
        del_msgs = [m for m in messages if "حذف کالا از انبار" in m]
        assert len(del_msgs) == 1, messages
        assert "تسمه تایم پراید گیتس" in del_msgs[0]

        # StoreActivity before_json captured on product UPDATE
        upd_activity = db.scalar(
            select(StoreActivity).where(
                StoreActivity.store_id == store_id,
                StoreActivity.target_entity == "product",
                StoreActivity.action == "sync.update",
            )
        )
        assert upd_activity is not None and upd_activity.before_json is not None
        before_data = json.loads(upd_activity.before_json)
        assert before_data["name"] == "تسمه تایم پراید اصل"
        assert before_data["quantity"] == 10


def test_direct_rest_endpoints_and_client_log_attribution_and_secret_redaction():
    client, headers, user = _setup_user("rest-rich-log")
    store_id = user["store_id"]

    # Counterparty create + update + delete
    cp_create = client.post(
        "/api/counterparties",
        headers=headers,
        json={"name": "پخش قطعات پارس", "kind": "organization", "phone": "09121112233"},
    )
    assert cp_create.status_code == 201, cp_create.text
    cp_id = cp_create.json()["id"]

    cp_upd = client.patch(
        f"/api/counterparties/{cp_id}",
        headers=headers,
        json={"name": "پخش قطعات پارس نوین"},
    )
    assert cp_upd.status_code == 200, cp_upd.text

    cp_del = client.delete(f"/api/counterparties/{cp_id}", headers=headers)
    assert cp_del.status_code == 204, cp_del.text

    # Price display unit switch
    unit_res = client.patch(
        "/api/profiles/active/price-display-unit",
        headers=headers,
        json={"price_display_unit": "RIAL"},
    )
    assert unit_res.status_code == 200, unit_res.text

    # Client log attribution fix (decode_access_token returns str sub, not dict)
    cli_res = client.post(
        "/api/logs/client",
        headers=headers,
        json={
            "items": [
                {
                    "level": "warn",
                    "source": "frontend",
                    "event": "client.test_attribution",
                    "message": "تست اتصال شناسه کاربر در لاگ کلاینت",
                    "path": "/inventory/list",
                }
            ]
        },
    )
    assert cli_res.status_code == 202, cli_res.text

    with SessionLocal() as db:
        cp_logs = list(
            db.scalars(
                select(AppLog).where(
                    AppLog.store_id == store_id,
                    AppLog.path.startswith("/api/counterparties"),
                )
            )
        )
        assert any("ثبت طرف حساب جدید" in r.message and "پخش قطعات پارس" in r.message for r in cp_logs)
        assert any("ویرایش طرف حساب" in r.message and "پخش قطعات پارس نوین" in r.message for r in cp_logs)
        assert any("حذف طرف حساب" in r.message and "پخش قطعات پارس نوین" in r.message for r in cp_logs)

        unit_log = db.scalar(
            select(AppLog).where(
                AppLog.store_id == store_id,
                AppLog.path == "/api/profiles/active/price-display-unit",
            )
        )
        assert unit_log is not None
        assert "تومان ← ریال" in unit_log.message

        client_log = db.scalar(
            select(AppLog).where(AppLog.event == "client.test_attribution")
        )
        assert client_log is not None
        assert client_log.user_id == user["id"]
        assert client_log.store_id == store_id

    # Redaction strips sensitive keys
    redacted = _redact_alert_fields({
        "فروشگاه": "تست",
        "password": "secret",
        "access_token": "tok",
        "temporary_password": "tmp",
        "رمز عبور": "1234",
    })
    assert redacted == {"فروشگاه": "تست"}
