from __future__ import annotations

import uuid
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import Base, SessionLocal, engine
from app.main import app
from app.models import AppLog, LoginOtpCode
from app.services.ocr_service import parse_ocr_text
from app.services.otp_service import DEMO_PHONES, hash_otp_code


@pytest.fixture(autouse=True)
def setup_test_db():
    Base.metadata.create_all(bind=engine)
    yield


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


def test_otp_request_and_verify_log_accuracy_no_duplicates(client: TestClient):
    phone = f"0912{uuid.uuid4().int % 10_000_000:07d}"
    assert phone not in DEMO_PHONES

    with patch("app.services.sms_service.get_sms_provider") as mock_prov:
        mock_prov.return_value.send_otp.return_value = True
        req = client.post("/api/auth/otp/request", json={"phone": phone})
        assert req.status_code == 200, req.text
        assert req.json()["is_new_user"] is True

    with SessionLocal() as db:
        otp_log = db.scalar(
            select(AppLog)
            .where(AppLog.event == "otp", AppLog.message.contains(phone))
            .order_by(AppLog.id.desc())
            .limit(1)
        )
        assert otp_log is not None
        assert "کاربر جدید" in otp_log.message
        assert "کاربر ثبت‌شده" not in otp_log.message

        # Inject known OTP hash for verification test
        rec = db.scalar(
            select(LoginOtpCode)
            .where(LoginOtpCode.phone == phone)
            .order_by(LoginOtpCode.id.desc())
            .limit(1)
        )
        assert rec is not None
        rec.code_hash = hash_otp_code(phone, "54321")
        db.commit()

    ver = client.post(
        "/api/auth/otp/verify",
        json={
            "phone": phone,
            "code": "54321",
            "consent_version": "2026-11-29",
            "device_fingerprint": "fp-otp-log-test",
            "full_name": "تست دقیق",
            "store_name": "فروشگاه لاگ تست",
        },
    )
    assert ver.status_code == 200, ver.text
    user_id = ver.json()["user"]["id"]

    with SessionLocal() as db:
        signup_logs = list(
            db.scalars(
                select(AppLog).where(AppLog.user_id == user_id, AppLog.event == "signup")
            )
        )
        # Exactly ONE signup log (no duplicate between otp_service and auth router!)
        assert len(signup_logs) == 1
        assert "فروشگاه لاگ تست" in signup_logs[0].message


def test_ocr_parser_handles_bilingual_14_col_header_and_prefers_persian_net():
    md = """
فروشنده: لوازم یدکی عباسی
شماره فاکتور: ۹۹۹
تاریخ: ۱۴۰۵/۰۸/۱۸
خریدار: آقای فرحانی آبادان
جمع کل فاکتور: ۱۰,۲۷۹,۵۵۰,۰۰۰

| کد کالا | نام کالا / شرح کالا | QTY | واحد | UNIT | UNIT PRICE | PRICE | تخفیف | مبلغ کل / مبلغ خالص | مبلغ ناخالص | فی / مبلغ واحد | تعداد | واحد | مبلغ کل |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ۱۱۵۰ | سنسور اکسیژن زیمنس E | 3 | عدد | PCS | 24000000 | 72000000 | 0 | 72000000 | 72000000 | 24000000 | 3 | عدد | 72000000 |
| ۱۱۵۱ | استپر موتور پراید | 2 | عدد | PCS | 5000000 | 10000000 | 0 | 10000000 | 10000000 | 5000000 | 2 | عدد | 10000000 |
"""
    parsed = parse_ocr_text(md, currency_preference="rial", invoice_type="sale")
    lines = parsed["lines"]
    assert len(lines) == 2
    assert lines[0]["name_raw"] == "سنسور اکسیژن زیمنس E"
    assert lines[0]["quantity"] == 3
    # Rial -> Toman conversion
    assert lines[0]["unit_price"] == 2_400_000
    assert lines[0]["line_total"] == 7_200_000
    assert lines[0]["verified"] is True


def test_ocr_parser_warns_on_10x_printed_total_mismatch():
    md = """
فروشنده: پخش تست
شماره فاکتور: ۱۰۰
جمع کل فاکتور: ۱,۰۰۰,۰۰۰

| ردیف | شرح کالا | تعداد | واحد | فی | مبلغ کل |
| --- | --- | --- | --- | --- | --- |
| 1 | کالای اول | 2 | عدد | 50000 | 100000 |
"""
    parsed = parse_ocr_text(md, currency_preference="toman", invoice_type="purchase")
    warnings = parsed.get("quality", {}).get("warnings") or []
    assert any("۱۰ برابری" in w for w in warnings)


def test_ocr_parser_handwritten_invoice_skips_note_rows_and_warns_mixed_unit_and_balance():
    md = """
فروشنده: سرای آرا
شماره فاکتور: ۲۱۰۵
تاریخ: ۱۴۰۵/۰۹/۱۷
جمع کل فاکتور: ۲۴۵,۰۰۰,۰۰۰
پیش پرداخت: ۲۵۰,۰۰۰,۰۰۰
مانده فاکتور: ۲۴۵,۰۰۰,۰۰۰
توضیح: باقی‌مانده به تومان نقدی پرداخت می‌شود

| ردیف | شرح کالا | تعداد | فی | مبلغ کل به ریال |
| --- | --- | --- | --- | --- |
| ۱ | مبل راحتی الارا دست کامل | ۱+۱+۲+۳ | | ۳۱۲/۸۰۰/- |
| ۲ | ۶ عدد صندلی ونیز | | | ۷۲/۸۰۰/- |
| ۳ | میز ۶ نفره سیدی ریتز | | | ۳۰/۲۰۰/- |
| ۴ | جلو مبلی و عسلی کد ۲۶ | | | ۳۹/۶۰۰/- |
| ۵ | تخت ۲x۱۶۰ اونتوس | | | ۲۸/۵۰۰/- |
| ۶ | رنگ چوب خود رنگ | | | |
| ۷ | رنگ پارچه کد ۹۰۹ | | | |
| ۸ | صندلی ۵ سال گارانتی می‌باشد | | | |
| ۹ | رنگ اکریلیک سفید | ۲ | ۵۰۰۰۰ | ۱۰۰۰۰۰ |

| جمع کل | ۲۴۵/۰۰۰/۰۰۰ |
| :--- | :--- |
| پیش پرداخت | ۲۵۰/۰۰۰/۰۰۰ |
| مانده فاکتور | ۲۴۵/۰۰۰/۰۰۰ |
"""
    parsed = parse_ocr_text(md, currency_preference="auto", invoice_type="purchase")
    names = [line["name_raw"] for line in parsed["lines"]]
    assert len(parsed["lines"]) == 6  # 5 furniture items + 1 priced paint item; 3 note rows + 2-col summary dropped!
    assert "رنگ اکریلیک سفید" in names
    assert not any("رنگ چوب" in n or "رنگ پارچه" in n or "گارانتی" in n for n in names)
    warnings = parsed.get("quality", {}).get("warnings") or []
    assert any("ریال" in w and "تومان" in w for w in warnings)
    assert any("پیش‌پرداخت" in w and "مانده فاکتور" in w for w in warnings)

