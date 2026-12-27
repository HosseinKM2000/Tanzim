from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path

import pytest

TOOL_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[3]
BACKEND_DIR = REPO_ROOT / "backend"

for p in (str(TOOL_DIR), str(BACKEND_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from adapters import build_holoo_bak_payload, build_tabular_payload, detect_bak_source
from cli import main as cli_main
from mssql_bak_reader import BakDatabase, BakReaderError, read_bak_file
from normalizers import classify_auto_part, normalize_persian, normalize_phone, to_canonical_toman
from tanzim_importer import import_payload_into_store


def test_normalizers_and_currency_conversion():
    assert normalize_persian("كاسه نمد\u200cپرايد ١٢٣") == "کاسه نمد پراید 123"
    assert normalize_phone("9128722284") == "09128722284"
    assert normalize_phone("+98 912-872-2284") == "09128722284"
    assert to_canonical_toman("12500000.0000", source_currency="rial") == 1_250_000
    assert to_canonical_toman("1250000", source_currency="toman") == 1_250_000
    assert classify_auto_part("کاسه نمد سر میل لنگ پراید") == "21"
    assert classify_auto_part("فوم سپر عقب تیبا") == "14"


def test_bak_reader_rejects_non_tape_file(tmp_path: Path):
    fake = tmp_path / "bad.bak"
    fake.write_bytes(b"PK\x03\x04" + b"\x00" * 10_000)
    with pytest.raises(BakReaderError, match="TAPE"):
        read_bak_file(fake)


def test_holoo_bak_adapter_maps_articles_groups_customers_and_factors():
    db = BakDatabase(
        path=Path("HolooTest.bak"),
        backup_hint="Holoo",
        tables={
            "dbo.M_Group": [{"M_groupcode": "01", "M_groupname": "لوازم برقی"}],
            "dbo.S_Group": [{"M_groupcode": "01", "S_groupcode": "02", "S_groupname": "کلید و پریز"}],
            "dbo.ARTICLE": [
                {
                    "A_Code": "1001",
                    "A_Code_C": "EL-101",
                    "A_Name": "كليد تک پل پارس",
                    "Few": "25.0000",
                    "Buy_Price": "450000",
                    "Sel_Price": "680000",
                    "BarCode": "6261234567890",
                    "Main_Group": "01",
                    "Side_Group": "02",
                },
                {
                    "A_Code": "1002",
                    "A_Code_C": "EL-102",
                    "A_Name": "پریز ارت دار",
                    "Few": "0",
                    "Buy_Price": "500000",
                    "Sel_Price": "750000",
                    "BarCode": None,
                    "Main_Group": "01",
                    "Side_Group": "99",
                },
            ],
            "dbo.CUSTOMER": [
                {
                    "C_Code": "C01",
                    "C_Name": "پخش نور تهران",
                    "C_Mobile": "9121112233",
                    "C_Address": "لاله‌زار جنوبی",
                    "Is_Company": True,
                }
            ],
            "dbo.FB1": [
                {
                    "Fac_Code": "501",
                    "Fac_Type": "P",
                    "Fac_Date": "2026-11-10T10:00:00",
                    "C_Code": "C01",
                    "Sum_Price": "2250000",
                    "Deleted": False,
                }
            ],
            "dbo.AB1": [
                # Duplicate product lines in same factor must consolidate cleanly!
                {"Fac_Code": "501", "A_Code": "1001", "Few_Article": "2", "Price_BS": "450000", "Sum_Price": "900000"},
                {"Fac_Code": "501", "A_Code": "1001", "Few_Article": "3", "Price_BS": "450000", "Sum_Price": "1350000"},
            ],
        },
        table_columns={
            "dbo.ARTICLE": ["A_Code", "A_Code_C", "A_Name", "Few", "Buy_Price", "Sel_Price", "BarCode", "Main_Group", "Side_Group"],
        },
    )

    assert detect_bak_source(db) == "holoo"
    payload = build_holoo_bak_payload(db, currency_mode="rial")
    assert payload["source_system"] == "holoo"
    assert len(payload["items"]) == 2
    assert payload["items"][0]["title"] == "کلید تک پل پارس"
    assert payload["items"][0]["code"] == "EL-101"
    assert payload["items"][0]["barcode"] == "6261234567890"
    assert payload["items"][0]["category_name"] == "کلید و پریز"
    assert payload["items"][0]["purchase_price"] == 45_000
    assert payload["items"][0]["sale_price"] == 68_000
    assert payload["items"][1]["category_name"] == "لوازم برقی"

    assert len(payload["counterparties"]) == 1
    assert payload["counterparties"][0]["phone"] == "09121112233"

    assert len(payload["invoices"]) == 1
    inv = payload["invoices"][0]
    assert inv["invoice_type"] == "purchase"
    assert inv["status"] == "posted"
    assert inv["total_amount"] == 225_000
    assert len(inv["lines"]) == 1  # consolidated from 2 duplicate lines
    assert inv["lines"][0]["quantity"] == 5
    assert inv["lines"][0]["line_total"] == 225_000


def test_holoo_csv_export_and_cli_export(tmp_path: Path):
    csv_in = tmp_path / "holoo_items.csv"
    csv_in.write_text(
        "کد کالا,نام کالا,گروه اصلی,موجودی,قیمت خرید (ریال),قیمت فروش (ریال),بارکد\n"
        "H-01,لامپ 9 وات پارس,روشنایی,15,450000,690000,6260000000011\n"
        "H-02,سیم 2.5 افشان,سیم و کابل,4,1200000,1550000,\n",
        encoding="utf-8-sig",
    )
    payload_out = tmp_path / "holoo_payload.json"
    review_csv = tmp_path / "review.csv"

    rc = cli_main([
        "export",
        "--input", str(csv_in),
        "--source", "holoo",
        "--currency", "rial",
        "--output", str(payload_out),
        "--review-csv", str(review_csv),
    ])
    assert rc == 0
    assert payload_out.exists()
    assert review_csv.exists()
    payload = json.loads(payload_out.read_text(encoding="utf-8"))
    assert len(payload["items"]) == 2
    assert payload["items"][0]["purchase_price"] == 45_000
    assert payload["items"][0]["sale_price"] == 69_000
    assert payload["items"][0]["barcode"] == "6260000000011"

    # Regression check: purchase-only CSV + barcode before code must not cross-contaminate fields
    tricky_csv = tmp_path / "tricky_holoo.csv"
    tricky_csv.write_text(
        "بارکد,کد گروه اصلی,گروه اصلی,نام کالا,موجودی,قیمت خرید (ریال)\n"
        "6260000000099,01,ابزار,انبردست,3,250000\n",
        encoding="utf-8-sig",
    )
    tricky = build_tabular_payload(tricky_csv, source_system="holoo", currency_mode="rial")
    assert len(tricky["items"]) == 1
    assert tricky["items"][0]["code"] == "1"  # did NOT grab barcode or group code
    assert tricky["items"][0]["barcode"] == "6260000000099"
    assert tricky["items"][0]["category_name"] == "ابزار"
    assert tricky["items"][0]["purchase_price"] == 25_000
    assert tricky["items"][0]["sale_price"] is None  # did NOT grab purchase_price


def test_end_to_end_import_store_dry_run_apply_and_idempotency(tmp_path: Path):
    from sqlalchemy import func, select
    from app.database import Base, SessionLocal, engine
    from app.models import (
        Category,
        Counterparty,
        Industry,
        InventoryItem,
        Invoice,
        ProductBarcode,
        ProductSku,
        Store,
        StoreIdentificationSettings,
        StoreMembership,
        SyncChange,
        User,
    )

    Base.metadata.create_all(bind=engine)
    tag = uuid.uuid4().hex[:8]
    with SessionLocal() as db:
        ind = db.scalar(select(Industry).limit(1))
        if ind is None:
            ind = Industry(name=f"برق-{tag}", is_active=True)
            db.add(ind)
            db.flush()
        user = User(
            first_name="تست",
            last_name="هلو",
            username=f"holoo_test_{tag}",
            phone=f"0912{uuid.uuid4().int % 10_000_000:07d}",
            hashed_password="x",
        )
        db.add(user)
        db.flush()
        store = Store(name=f"فروشگاه تست {tag}", owner_user_id=user.id, industry_id=ind.id, plan="free")
        db.add(store)
        db.flush()
        membership = StoreMembership(store_id=store.id, user_id=user.id, is_owner=True, status="active")
        db.add(membership)
        db.add(Category(store_id=store.id, user_id=user.id, name="سایر دسته‌بندی‌ها", code="99", origin="system"))
        db.commit()
        store_id = store.id

    payload = {
        "schema_version": 1,
        "source_system": "holoo",
        "source_file": "HolooTest.bak",
        "source_currency": "rial",
        "counterparties": [
            {"external_party_id": "C01", "name": "پخش نور تهران", "kind": "organization", "phone": "09121112233", "address": None}
        ],
        "items": [
            {
                "external_id": "1001",
                "code": "EL-101",
                "barcode": "6261234567890",
                "title": "کلید تک پل پارس",
                "category_code": None,
                "category_name": "کلید و پریز",
                "quantity": 25,
                "purchase_price": 45_000,
                "sale_price": 68_000,
                "note": "کد هلو: EL-101",
            },
        ],
        "invoices": [
            {
                "invoice_type": "purchase",
                "status": "posted",
                "external_id": "p-501",
                "external_party_id": "C01",
                "title": "فاکتور خرید هلو شماره 501",
                "invoice_number": f"HOL-P-501-{tag}",
                "document_code": f"HOL-P-501-{tag}",
                "post_operation_id": f"holoo-import-p-501-{tag}",
                "cancel_operation_id": None,
                "date": "2026-11-10",
                "posted_at": "2026-11-10T10:00:00",
                "total_amount": 225_000,
                "lines": [{"position": 1, "external_item_id": "1001", "quantity": 5, "unit_price": 45_000, "line_total": 225_000}],
            }
        ],
    }

    # 1. Dry-run must validate everything and commit NOTHING!
    dry = import_payload_into_store(payload, store_id=store_id, apply=False, create_missing_categories=True)
    assert dry["mode"] == "DRY_RUN"
    assert dry["committed"] is False
    assert dry["items_imported"] == 1
    assert dry["barcodes_imported"] == 1
    assert dry["categories_created"] == 1

    with SessionLocal() as db:
        assert db.scalar(select(func.count(InventoryItem.id)).where(InventoryItem.store_id == store_id)) == 0

    # 2. Apply must commit atomically!
    applied = import_payload_into_store(payload, store_id=store_id, apply=True, create_missing_categories=True)
    assert applied["mode"] == "APPLY"
    assert applied["committed"] is True
    assert applied["items_imported"] == 1
    assert applied["skus_imported"] == 1
    assert applied["barcodes_imported"] == 1
    assert applied["counterparties_imported"] == 1
    assert applied["invoices_imported"] == 1
    assert applied["sync_changes_created"] == 1

    with SessionLocal() as db:
        assert db.scalar(select(func.count(InventoryItem.id)).where(InventoryItem.store_id == store_id)) == 1
        assert db.scalar(select(func.count(ProductSku.id)).where(ProductSku.store_id == store_id)) == 1
        assert db.scalar(select(func.count(ProductBarcode.id)).where(ProductBarcode.store_id == store_id)) == 1
        assert db.scalar(select(func.count(Counterparty.id)).where(Counterparty.store_id == store_id)) == 1
        assert db.scalar(select(func.count(Invoice.id)).where(Invoice.store_id == store_id)) == 1
        assert db.scalar(select(func.count(SyncChange.id)).where(SyncChange.store_id == store_id)) == 1
        st_cfg = db.get(StoreIdentificationSettings, store_id)
        assert st_cfg is not None and st_cfg.sku_mode == "hybrid"

    # 3. Re-running without --allow-non-empty must be blocked by idempotency guard!
    with pytest.raises(RuntimeError, match="تکراری"):
        import_payload_into_store(payload, store_id=store_id, apply=False)
