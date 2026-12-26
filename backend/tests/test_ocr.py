"""
Tests for Tanzim Invoice OCR parsing and API endpoints.
"""
import hashlib
import pytest
from fastapi.testclient import TestClient

from app.database import Base, SessionLocal, engine
from app.main import app
from app.services.bootstrap_service import ensure_system_admin
from app.services.ocr_service import (
    latin_digits,
    normalize_persian_text,
    parse_ocr_text,
    parse_persian_number,
)
from app.services.subscription_service import seed_default_plans


@pytest.fixture(scope="module")
def client():
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_default_plans(db)
        ensure_system_admin(db)
    with TestClient(app) as value:
        yield value
    engine.dispose()


def test_persian_number_parsing():
    assert parse_persian_number("۱۲۳۴۵") == 12345
    # Shorthand thousands (-/85 -> 85000)
    assert parse_persian_number("-/85") == 85000
    assert parse_persian_number("85/-") == 85000
    assert parse_persian_number("-/۸۵") == 85000
    # Slash separators
    assert parse_persian_number("40/000") == 40000
    assert parse_persian_number("۲۳۰/۰۰۰") == 230000
    # Comma separators
    assert parse_persian_number("۱,۵۰۰,۰۰۰") == 1500000
    assert parse_persian_number("1,250,000") == 1250000
    # Clean fallback
    assert parse_persian_number("") is None
    assert parse_persian_number("نامعتبر") is None


def test_normalize_persian():
    raw = "فروشگاه  قطعات يدكي\u200cخودرو"
    normalized = normalize_persian_text(raw)
    assert "یدکی" in normalized
    assert "  " not in normalized


def test_parse_ocr_markdown_table():
    sample_md = """
    شماره فاکتور: ۴۴۷
    فروشنده: شرکت پخش لوازم یدکی آریا
    تاریخ: ۱۴۰۵/۰۸/۲۵

    | ردیف | شرح کالا | تعداد | واحد | فی | مبلغ کل |
    | :--- | :--- | :--- | :--- | :--- | :--- |
    | ۱ | لنت ترمز جلو پراید | ۴ | دست | ۴۲۰/۰۰۰ | ۱/۶۸۰/۰۰۰ |
    | ۲ | شمع موتور انژکتور بوش | ۸ | عدد | ۹۵/۰۰۰ | ۷۶۰/۰۰۰ |
    | ۳ | تسمه تایم دانگیل ۲۰۶ | ۲ | عدد | ۳۸۰/۰۰۰ | ۷۶۰/۰۰۰ |

    جمع کل: ۳/۲۰۰/۰۰۰
    """
    result = parse_ocr_text(sample_md, currency_preference="toman")
    assert result["quality"]["ok"] is True
    assert "آریا" in (result["supplier_name"] or "")
    assert result["invoice_no"] == "447"
    assert len(result["lines"]) == 3

    line1 = result["lines"][0]
    assert "لنت ترمز" in line1["name_raw"]
    assert line1["quantity"] == 4
    assert line1["unit_price"] == 420000
    assert line1["line_total"] == 1680000
    assert line1["verified"] is True

    line2 = result["lines"][1]
    assert "شمع موتور" in line2["name_raw"]
    assert line2["quantity"] == 8
    assert line2["unit_price"] == 95000
    assert line2["line_total"] == 760000
    assert line2["verified"] is True


def test_parse_ocr_rial_conversion():
    sample_md = """
    فروشگاه قطعات الکتریک پارس
    فاکتور فروش: 1089
    واحد پول: ریال

    | ردیف | شرح کالا | تعداد | فی | مبلغ |
    | :--- | :--- | :--- | :--- | :--- |
    | ۱ | کلید مینیاتوری تک پل | ۱۰ | ۴,۵۰۰,۰۰۰ | ۴۵,۰۰۰,۰۰۰ |

    مبلغ کل: ۴۵,۰۰۰,۰۰۰ ریال
    """
    result = parse_ocr_text(sample_md, currency_preference="rial")
    assert len(result["lines"]) == 1
    line = result["lines"][0]
    # In rials: 4,500,000 rials = 450,000 tomans
    assert line["unit_price"] == 450000
    assert line["line_total"] == 4500000
    assert line["verified"] is True


def test_api_sample_invoice_ocr(client: TestClient):
    username = "ocr_test_owner"
    digits = int(hashlib.sha256(username.encode()).hexdigest()[:12], 16) % 1_000_000_000
    signup_resp = client.post("/api/auth/signup", json={
        "consent_version": "2026-11-29",
        "first_name": "OCR", "last_name": "Tester", "username": username,
        "phone": f"09{digits:09d}",
        "password": "StrongPassword123!", "device_fingerprint": f"device-{username}",
    })
    assert signup_resp.status_code == 201
    auth_data = signup_resp.json()
    auth_headers = {
        "Authorization": f"Bearer {auth_data['access_token']}",
        "X-Device-Fingerprint": f"device-{username}",
    }

    response = client.post(
        "/api/invoices/ocr",
        headers=auth_headers,
        json={"sample": True},
    )
    assert response.status_code == 200
    data = response.json()
    assert "lines" in data
    assert len(data["lines"]) > 0
    assert data["quality"]["ok"] is True
    assert data.get("sample") is True


def test_scan_keeps_unpriced_items_and_small_literal_prices():
    result = parse_ocr_text("| شرح کالا | تعداد | فی |\n| کاغذ | 2 | |\n| دفتر | 3 | 90 |")
    assert [(r["quantity"], r["unit_price"]) for r in result["lines"]] == [(2, None), (3, 90)]


def test_category_suggestions_only_accept_current_choices(monkeypatch):
    import io
    from types import SimpleNamespace
    from app.services import ocr_service
    monkeypatch.setattr(ocr_service.settings, "DONGI_CHAT_URL", "https://test.invalid")
    monkeypatch.setattr(ocr_service.urllib.request, "urlopen", lambda *_args, **_kwargs: io.BytesIO(b'{"reply":"[1,999]"}'))
    lines = [{"name_raw": "دفتر"}, {"name_raw": "نامشخص"}]
    ocr_service.suggest_categories(lines, [SimpleNamespace(id=37, name="نوشت‌افزار")])
    assert lines[0]["suggested_category_id"] == 37
    assert "suggested_category_id" not in lines[1]


def test_parse_ocr_html_table_conversion():
    html = """
    فروشنده: پخش لوازم یدکی پارس
    <table>
      <tr><th>ردیف</th><th>شرح کالا</th><th>تعداد</th><th>فی</th><th>مبلغ کل</th></tr>
      <tr><td>1</td><td>لنت ترمز جلو پژو ۲۰۶</td><td>2</td><td>450,000</td><td>900,000</td></tr>
    </table>
    """
    result = parse_ocr_text(html)
    assert result["quality"]["ok"] is True
    assert len(result["lines"]) == 1
    assert result["lines"][0]["name_raw"] == "لنت ترمز جلو پژو ۲۰۶"
    assert result["lines"][0]["unit_price"] == 450000
    assert result["lines"][0]["line_total"] == 900000


def test_preprocess_invoice_image_resizes_large_photos():
    import io
    from PIL import Image
    from app.services.ocr_service import _preprocess_invoice_image

    buf = io.BytesIO()
    Image.new("RGB", (2400, 1600), color=(240, 240, 240)).save(buf, format="JPEG")
    processed = _preprocess_invoice_image(buf.getvalue())
    with Image.open(io.BytesIO(processed)) as out:
        assert max(out.width, out.height) <= 2048
        assert out.format == "JPEG"


def test_match_products_to_inventory_handles_catalog_backed_items(db_session=None):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.database import Base
    from app.models import CatalogProduct, Industry, InventoryItem, User
    from app.security import hash_password
    from app.services.ocr_service import match_products_to_inventory
    from app.services.store_service import create_owner_store

    eng = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=eng)
    with sessionmaker(bind=eng)() as db:
        ind = Industry(name="لوازم یدکی", is_active=True)
        db.add(ind)
        db.flush()
        u = User(username="ocr_match_u", phone="09120007788", hashed_password=hash_password("Pass1234!"), industry_id=ind.id)
        db.add(u)
        db.flush()
        ctx = create_owner_store(db, u)
        cp = CatalogProduct(name="فیلتر روغن پژو ۴۰۵", brand="سرکان", industry_id=ind.id)
        db.add(cp)
        db.flush()
        item = InventoryItem(store_id=ctx.store.id, user_id=u.id, catalog_product_id=cp.id, is_catalog_backed=True, quantity=12, purchase_price=85000, sale_price=110000)
        db.add(item)
        db.commit()

        matched = match_products_to_inventory(db, ctx.store.id, [{"name_raw": "فیلتر روغن پژو 405", "quantity": 5, "unit_price": 86000}])
        assert len(matched) == 1
        assert matched[0]["matched_product_id"] == item.id
        assert matched[0]["current_stock"] == 12


def test_dongi_ocr_accepts_documented_markdown_response(monkeypatch):
    import io
    from app.services import ocr_service

    class Response(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            self.close()

    monkeypatch.setattr(ocr_service.settings, "DONGI_OCR_TOKEN", "test-token")
    monkeypatch.setattr(ocr_service.settings, "DONGI_OCR_URL", "https://test.invalid/ocr")
    monkeypatch.setattr(ocr_service.settings, "DONGI_OCR_PUBLIC_URL", "")
    monkeypatch.setattr(ocr_service.urllib.request, "urlopen", lambda *_args, **_kwargs: Response(b'{"markdown":"| item | qty | price |"}'))
    assert ocr_service.request_dongi_ocr(b"\xff\xd8\xffimage") == "| item | qty | price |"


def test_dongi_ocr_requires_server_token(monkeypatch):
    from app.services import ocr_service
    monkeypatch.setattr(ocr_service.settings, "DONGI_OCR_TOKEN", "")
    with pytest.raises(RuntimeError, match="DONGI_OCR_NOT_CONFIGURED"):
        ocr_service.request_dongi_ocr(b"\xff\xd8\xffimage")


def test_parse_ocr_reconciles_zero_unit_price_from_line_total():
    from app.services.ocr_service import parse_ocr_text

    md = (
        "| ردیف | نوع کالا | تعداد | فی | مبلغ کل |\n"
        "| --- | --- | --- | --- | --- |\n"
        "| 1 | مبل راحتی ال هفت نفره | 2 | 0 | 30000000 |\n"
    )
    parsed = parse_ocr_text(md, currency_preference="toman")
    assert len(parsed["lines"]) == 1
    assert parsed["lines"][0]["name_raw"] == "مبل راحتی ال هفت نفره"
    assert parsed["lines"][0]["unit_price"] == 15000000
    assert parsed["lines"][0]["line_total"] == 30000000


def test_fix_price_scale_corrects_rial_and_shorthand_using_todays_totals():
    from app.services.ocr_service import fix_price_scale

    inflated = {
        "printed_total": 245_780,
        "calculated_total": 2_457_800,
        "lines": [
            {"name_raw": "رله فن", "quantity": 2, "unit_price": 1_228_900, "line_total": 2_457_800, "verified": True, "confidence": 0.96},
        ],
        "quality": {"warnings": []},
        "review_reasons": [],
    }
    scaled = fix_price_scale(inflated)
    assert scaled["lines"][0]["unit_price"] == 122_890
    assert scaled["lines"][0]["line_total"] == 245_780
    assert any("۱۰" in reason for reason in scaled["review_reasons"])

    shorthand = {
        "printed_total": 22_000,
        "calculated_total": 22,
        "lines": [
            {"name_raw": "رله", "quantity": 1, "unit_price": 22, "line_total": 22, "verified": True, "confidence": 0.9},
        ],
        "quality": {"warnings": []},
        "review_reasons": [],
    }
    repaired = fix_price_scale(shorthand)
    assert repaired["lines"][0]["unit_price"] == 22_000
    assert any("کوتاه" in reason for reason in repaired["review_reasons"])


def test_parse_ocr_reads_barcode_and_sale_buyer():
    md = """
    خریدار: فروشگاه کمری
    جمع کل: 85000
    | ردیف | شرح کالا | بارکد | تعداد | فی | مبلغ کل |
    | --- | --- | --- | --- | --- | --- |
    | 1 | رله فن پراید | 6261234567890 | 1 | 85000 | 85000 |
    """
    parsed = parse_ocr_text(md, currency_preference="toman", invoice_type="sale")
    assert parsed["buyer_name"] and "کمری" in parsed["buyer_name"]
    assert parsed["lines"][0]["barcode"] == "6261234567890"
    assert parsed["quality"]["ok"] is True


def test_merge_ocr_pages_keeps_partial_lines():
    from app.services.ocr_service import merge_ocr_pages

    merged = merge_ocr_pages([
        {"page": 1, "supplier_name": "پخش آریا", "lines": [{"name_raw": "لنت", "unit_price": 1000, "line_total": 1000, "verified": True, "confidence": 0.95}], "printed_total": None, "quality": {"warnings": []}, "review_reasons": []},
        {"page": 2, "lines": [], "quality": {"warnings": ["صفحه ناخوانا"]}, "review_reasons": [], "printed_total": 1000},
    ], ["صفحه ۳ خوانده نشد"])
    assert merged["quality"]["ok"] is True
    assert len(merged["lines"]) == 1
    assert merged["lines"][0]["page"] == 1
    assert any("صفحه" in warning for warning in merged["quality"]["warnings"])


def test_notify_ocr_completed_includes_item_names(monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.database import Base
    from app.services import logging_service

    captured = []
    monkeypatch.setattr(logging_service, "send_shagerd_telegram_alert", lambda **kw: captured.append(("alert", kw)))
    monkeypatch.setattr(logging_service, "send_telegram_photo_alert", lambda img, cap: captured.append(("photo", cap)))

    eng = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=eng)
    with sessionmaker(bind=eng)() as db:
        logging_service.notify_ocr_completed(
            db,
            store_id=None,
            user_id=None,
            phone="09120000000",
            invoice_type="purchase",
            parsed={
                "supplier_name": "سرای آرا",
                "currency": "toman",
                "lines": [{"name_raw": "مبل چستر طوسی", "quantity": 1, "unit_label": "دست", "unit_price": 21200000, "line_total": 21200000}],
            },
            duration_sec=4.2,
            image_bytes=b"\xff\xd8\xffimg",
        )
    assert len(captured) == 2
    assert "مبل چستر طوسی" in captured[0][1]["fields"]["📝 اقلام استخراج‌شده"]
    assert "مبل چستر طوسی" in captured[1][1]
