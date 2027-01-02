from datetime import datetime, timezone

from app.services.central_logger_service import (
    _RECENT_ALERTS,
    _should_send_alert,
    detect_device,
    format_activity_message,
    format_app_events_batch,
    format_fa_number,
    format_tehran_time,
)


def test_persian_number_and_tehran_time():
    assert format_fa_number(1250000) == "۱٬۲۵۰٬۰۰۰"
    dt = datetime(2026, 12, 6, 10, 15, 30, tzinfo=timezone.utc)
    # Asia/Tehran is UTC+3:30 => 13:45:30
    assert format_tehran_time(dt) == "۱۳:۴۵:۳۰"


def test_device_detection_all_platforms():
    assert detect_device("Mozilla/5.0 (Linux; Android 14; wv) Tanzim", app_version="2.2.1") == "اپلیکیشن اندروید (نسخه ۲.۲.۱)"
    assert detect_device("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120") == "مرورگر اندروید"
    assert detect_device("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)") == "آیفون / iOS"
    assert detect_device("Mozilla/5.0 (Windows NT 10.0; Win64; x64)") == "ویندوز"
    assert detect_device("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)") == "مک (macOS)"
    assert detect_device("Mozilla/5.0 (X11; Linux x86_64)") == "لینوکس"


def test_all_12_categories_format_and_omit_empty_fields():
    fixed_dt = datetime(2026, 12, 6, 10, 0, 5, tzinfo=timezone.utc)

    # 1) Site visit
    m1 = format_activity_message(
        category="visit", action="page_view", title="بازدید",
        path="/blog/", location="تهران، ایران", device="Mozilla/5.0 (Linux; Android 14)",
        ip="5.52.1.1", metadata={"utm": "chatgpt"}, created_at=fixed_dt,
    )
    assert m1.splitlines()[0] == "👀 ورود / بازدید جدید کاربر"
    assert "🌐 صفحه: /blog/" in m1
    assert "📍 موقعیت: تهران، ایران" in m1
    assert "🔗 ارجاع‌دهنده" not in m1
    assert m1.splitlines()[-1] == "⏰ ساعت: ۱۳:۳۰:۰۵"

    # 2) App batch
    m2 = format_app_events_batch(
        [{"title": "افزودن کالا", "action": "product_add", "metadata": {"sku": "A12"}}],
        store_name="یدکی امید", phone="09151840332",
        device="Mozilla/5.0 (Linux; Android 14; wv)", app_version="2.2.1",
        ip="5.52.1.2", created_at=fixed_dt,
    )
    assert m2.splitlines()[0] == "📲 رویداد داخل اپلیکیشن (۱)"
    assert "🏪 فروشگاه: یدکی امید (09151840332)" in m2
    assert m2.splitlines()[-1] == "⏰ ساعت: ۱۳:۳۰:۰۵"

    # 3) OTP
    m3 = format_activity_message(
        category="auth", action="otp_request", title="OTP",
        phone="09120001122", metadata={"channel": "sms", "is_new_user": True},
        ip="1.2.3.4", created_at=fixed_dt,
    )
    assert m3.splitlines()[0] == "📲 درخواست کد تأیید ورود (OTP)"
    assert "👤 وضعیت: 🆕 کاربر جدید" in m3

    # 4) Login
    m4 = format_activity_message(
        category="auth", action="login", title="login",
        phone="09120001122", store_name="پت شاپ کارون",
        metadata={"role_label": "فروشگاه‌دار"}, created_at=fixed_dt,
    )
    assert m4.splitlines()[0] == "🔑 ورود موفق کاربر به سیستم"

    # 5) Register
    m5 = format_activity_message(
        category="auth", action="register", title="register",
        phone="09120001122", store_name="فروشگاه دی",
        metadata={"full_name": "علی احمدپور", "referral_code": "TZ10", "invited_by": "میلاد"},
        created_at=fixed_dt,
    )
    assert m5.splitlines()[0] == "🎉 ثبت‌نام کاربر جدید!"
    assert "🎁 کد معرف: TZ10 (دعوت‌شده توسط: میلاد)" in m5

    # 6) Sale
    m6 = format_activity_message(
        category="invoice", action="sale", title="فروش",
        store_name="عباس کمری",
        metadata={"total_amount": 3500000, "items_count": 4, "payment_method": "کارتخوان"},
        created_at=fixed_dt,
    )
    assert m6.splitlines()[0] == "🛒 فروش جدید ثبت شد"
    assert "💰 مبلغ کل: ۳٬۵۰۰٬۰۰۰ تومان" in m6

    # 7) Purchase
    m7 = format_activity_message(
        category="invoice", action="purchase", title="خرید",
        store_name="عباس کمری",
        metadata={"supplier_name": "پخش البرز", "invoice_number": "1045", "items_count": 12, "total_amount": 18000000},
        created_at=fixed_dt,
    )
    assert m7.splitlines()[0] == "📥 فاکتور خرید جدید در انبار ثبت شد"
    assert "💵 مبلغ خالص پرداختی: ۱۸٬۰۰۰٬۰۰۰ تومان" in m7

    # 8) OCR
    m8 = format_activity_message(
        category="ocr", action="ocr_success", title="OCR",
        store_name="عباس کمری",
        metadata={"items_count": 15, "review_count": 2, "total_amount": 9500000, "duration_seconds": 4.2},
        created_at=fixed_dt,
    )
    assert m8.splitlines()[0] == "📋 پیش‌نویس فاکتور آمادهٔ بازبینی است"
    assert "⏱️ زمان پردازش: ۴.۲ ثانیه" in m8

    # 9) AI Chat
    m9 = format_activity_message(
        category="ai_chat", action="assistant_reply", title="AI",
        store_name="عباس کمری",
        metadata={"question": "موجودی لنت چقدره؟", "answer": "۱۲ عدد موجود است.", "actionType": "stock_query"},
        created_at=fixed_dt,
    )
    assert m9.splitlines()[0] == "🤖 گفت‌وگو با دستیار هوش مصنوعی"
    assert "❓ پرسش کاربر: «موجودی لنت چقدره؟»" in m9

    # 10) Server Error
    m10 = format_activity_message(
        category="server_error", action="http_500", title="500",
        message="ZeroDivisionError", path="/api/invoices",
        metadata={"method": "POST", "traceback": "L1\nL2\nL3\nL4\nL5"},
        created_at=fixed_dt,
    )
    assert m10.splitlines()[0] == "🚨 خطای سرور (HTTP 500)"
    assert "L4" in m10 and "L5" not in m10

    # 11) Client Error
    m11 = format_activity_message(
        category="frontend", action="window.error", title="err", level="error",
        message="TypeError: x is null", path="/inventory/list",
        metadata={"app_version": "2.2.1", "version_code": 5, "stack": "at Foo (a.js:1)"},
        created_at=fixed_dt,
    )
    assert m11.splitlines()[0] == "⚠️ خطای برنامه سمت کاربر (کلاینت)"
    assert "📦 نسخه اپلیکیشن: نسخهٔ ۲.۲.۱ (کد ۵)" in m11

    # 12) Payment
    m12 = format_activity_message(
        category="payment", action="plan_purchased", title="plan",
        store_name="لوازم یدکی امید",
        metadata={"order_ref": "ORD-901", "plan_name": "پلاس", "amount": 995000, "approved_by": "ادمین"},
        created_at=fixed_dt,
    )
    assert m12.splitlines()[0] == "✅ خرید پلن"
    assert "💰 مبلغ: ۹۹۵٬۰۰۰ تومان" in m12


def test_anti_flood_dedupe():
    _RECENT_ALERTS.clear()
    assert _should_send_alert("visit:1.1.1.1:/:page_view", cooldown_seconds=3.0) is True
    assert _should_send_alert("visit:1.1.1.1:/:page_view", cooldown_seconds=3.0) is False
    assert _should_send_alert("err:500:/api/x", cooldown_seconds=180.0) is True
    assert _should_send_alert("err:500:/api/x", cooldown_seconds=180.0) is False
