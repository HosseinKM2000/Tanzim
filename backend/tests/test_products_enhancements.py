from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from app.database import Base, engine, SessionLocal
from app.main import app
from app.models import (
    CatalogProduct,
    Category,
    Industry,
    InventoryItem,
    ProductBarcode,
    Store,
    StoreMembership,
    User,
)


from app.services.subscription_service import seed_default_plans
from app.services.bootstrap_service import ensure_system_admin


@pytest.fixture(autouse=True)
def setup_test_db():
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db)
    yield


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


def _get_auth_headers(client: TestClient, phone: str = "09130000000") -> tuple[dict, int, int]:
    device_fp = "test-dev-1"
    req_resp = client.post("/api/auth/otp/request", json={"phone": phone})
    assert req_resp.status_code == 200
    verify_resp = client.post(
        "/api/auth/otp/verify",
        json={"consent_version": "2026-11-29", "phone": phone, "code": "12345", "device_fingerprint": device_fp},
    )
    assert verify_resp.status_code == 200
    token = verify_resp.json()["access_token"]
    user_id = verify_resp.json()["user"]["id"]
    store_id = verify_resp.json()["user"]["store_id"]
    return {
        "Authorization": f"Bearer {token}",
        "X-Device-Fingerprint": device_fp,
    }, user_id, store_id


def test_products_extended_search_and_alternatives(client: TestClient):
    headers, user_id, store_id = _get_auth_headers(client)

    with SessionLocal() as db:
        user = db.get(User, user_id)
        assert user is not None
        if not user.industry_id:
            ind = db.scalar(select(Industry).limit(1))
            if not ind:
                ind = Industry(name="Automotive")
                db.add(ind)
                db.flush()
            user.industry_id = ind.id
            store = db.get(Store, store_id)
            if store:
                store.industry_id = ind.id
            db.commit()
        industry_id = user.industry_id

        # Create category
        cat = Category(name="لنت ترمز", store_id=store_id, user_id=user_id)
        db.add(cat)
        db.flush()

        # Item 1: پژو ۴۰۵ front brake pads
        cat_prod1 = CatalogProduct(
            industry_id=industry_id,
            name="لنت جلو پژو ۴۰۵",
            brand="ایساکو",
            description="لنت ترمز دیسکی چرخ جلو شرکتی",
            is_shared=False,
        )
        db.add(cat_prod1)
        db.flush()
        item1 = InventoryItem(
            store_id=store_id,
            user_id=user_id,
            catalog_product_id=cat_prod1.id,
            category_id=cat.id,
            custom_label="لنت جلو ۴۰۵ ایساکو",
            note="قفسه A-12، کد فنی: 405-FB",
            quantity=15,
            price=450000,
            sale_price=450000,
            purchase_price=350000,
            is_catalog_backed=False,
        )
        db.add(item1)
        db.flush()

        # Add barcode to item1
        bcode = ProductBarcode(
            store_id=store_id,
            product_id=item1.id,
            value="6261234567890",
            source="manufacturer",
            is_active=True,
            is_default=True,
            lifecycle_status="active",
        )
        db.add(bcode)

        # Item 2: پژو پارس / سمند front brake pads (alternative part)
        cat_prod2 = CatalogProduct(
            industry_id=industry_id,
            name="لنت جلو سمند و پارس",
            brand="ایساکو",
            description="لنت ترمز جلو مشترک سمند و پژو پارس",
            is_shared=False,
        )
        db.add(cat_prod2)
        db.flush()
        item2 = InventoryItem(
            store_id=store_id,
            user_id=user_id,
            catalog_product_id=cat_prod2.id,
            category_id=cat.id,
            custom_label="لنت جلو پارس و سمند",
            note="قفسه A-13، معادل لنت ۴۰۵",
            quantity=8,
            price=470000,
            sale_price=470000,
            purchase_price=360000,
            is_catalog_backed=False,
        )
        db.add(item2)

        # Item 3: Different category item (روغن موتور)
        cat_prod3 = CatalogProduct(
            industry_id=industry_id,
            name="روغن موتور بهران پیشتاز",
            brand="بهران",
            description="روغن موتور 20W-50",
            is_shared=False,
        )
        db.add(cat_prod3)
        db.flush()
        item3 = InventoryItem(
            store_id=store_id,
            user_id=user_id,
            catalog_product_id=cat_prod3.id,
            custom_label="روغن بهران پیشتاز ۴ لیتری",
            note="قفسه C-01",
            quantity=20,
            price=320000,
            sale_price=320000,
            purchase_price=270000,
            is_catalog_backed=False,
        )
        db.add(item3)
        db.commit()
        item1_id = item1.id
        item2_id = item2.id

    # 1. Search by brand ("ایساکو") -> should find both item1 and item2
    resp_brand = client.get("/api/products?search=ایساکو", headers=headers)
    assert resp_brand.status_code == 200, resp_brand.json()
    brand_items = resp_brand.json()["items"]
    found_ids = {p["id"] for p in brand_items}
    assert item1_id in found_ids
    assert item2_id in found_ids

    # 2. Search by shelf / note ("قفسه A-12") -> should find item1
    resp_shelf = client.get("/api/products?search=قفسه A-12", headers=headers)
    assert resp_shelf.status_code == 200
    shelf_items = resp_shelf.json()["items"]
    assert any(p["id"] == item1_id for p in shelf_items)

    # 3. Search by barcode ("6261234567890") -> should find item1
    resp_barcode = client.get("/api/products?search=6261234567890", headers=headers)
    assert resp_barcode.status_code == 200
    barcode_items = resp_barcode.json()["items"]
    assert any(p["id"] == item1_id for p in barcode_items)

    # 4. Alternatives endpoint: GET /api/products/{item1_id}/alternatives
    resp_alt = client.get(f"/api/products/{item1_id}/alternatives", headers=headers)
    assert resp_alt.status_code == 200
    alternatives = resp_alt.json()
    # item2 shares category and brand, and is not item1
    assert any(alt["id"] == item2_id for alt in alternatives)
    assert all(alt["id"] != item1_id for alt in alternatives)
