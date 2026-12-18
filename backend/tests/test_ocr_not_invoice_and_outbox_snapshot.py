import json

from app.services.ocr_service import parse_ocr_text
from app.routers.sync import _sanitize_outbox_value, OutboxSnapshotIn


def test_parse_ocr_text_detects_not_an_invoice():
    parsed = parse_ocr_text("NOT_AN_INVOICE: تصویر یک شخص است و فاکتور یا لیست قیمت نیست.")
    assert parsed["lines"] == []
    assert parsed["quality"]["ok"] is False
    assert "not_an_invoice" in parsed["quality"]["warnings"]
    assert "افزودن محصول" in parsed["quality"]["message"]
    assert "تصویر یک شخص" in parsed["quality"]["message"]


def test_outbox_snapshot_sanitizes_secret_fields():
    raw = {
        "id": "u1:product-10",
        "payload": {
            "custom_label": "تست",
            "password": "secret-value",
            "access_token": "tok_123",
            "nested": {"otp_code": "123456", "price": 50000},
        },
    }
    clean = _sanitize_outbox_value(raw)
    assert clean["payload"]["custom_label"] == "تست"
    assert clean["payload"]["password"] == "[REDACTED]"
    assert clean["payload"]["access_token"] == "[REDACTED]"
    assert clean["payload"]["nested"]["otp_code"] == "[REDACTED]"
    assert clean["payload"]["nested"]["price"] == 50000

    model = OutboxSnapshotIn(total=1, actionable_pending=0, head_blocked=1, items=[raw])
    assert model.total == 1
    assert model.head_blocked == 1
