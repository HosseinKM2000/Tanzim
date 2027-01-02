"""Persian normalization, currency conversion, auto-parts classification, and CSV review helpers."""
from __future__ import annotations

import csv
import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any

FA_AR_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")

AUTO_PARTS_CATEGORY_RULES: list[tuple[str, list[str]]] = [
    ("21", ["کاسه نمد", "واشر", "اورینگ", "اورنگ", "لاستیک سوپاپ", "پکینگ", "آب بندی", "گسکت", "نمد"]),
    ("23", ["فیلتر", "فلتر", "صافی بنزین", "صافی ", "هواکش"]),
    ("22", ["روغن", "ضدیخ", "ضد یخ", "واسکازین", "گریس", "چسب", "اسپری", "مکمل", "آب رادیاتور", "آب مقطر", "شیشه شور", "مایع", "الکل"]),
    ("02", ["تسمه", "زنجیر", "هرزگرد", "تسمه سفت", "سفت کن تسمه", "فولی"]),
    ("10", ["لنت", "دیسک چرخ", "دیسک ترمز", "کاسه چرخ", "بوستر", "پمپ ترمز", "سیلندر ترمز", "سیلندر چرخ", "سیم ترمز", "شیلنگ ترمز", "کالیپر", "ترمز", "رگلاژ"]),
    ("07", ["دیسک و صفحه", "صفحه کلاچ", "صفحه کلاج", "بلبرینگ کلاچ", "بلبرینگ کلاج", "دوشاخ کلاچ", "دوشاخ کلاج", "سیم کلاچ", "سیم کلاج", "پمپ کلاچ", "پمپ کلاج", "کلاچ", "کلاج"]),
    ("06", ["گیربکس", "گیر بکس", "پلوس", "سرپلوس", "مشعلی", "ماهک", "دنده برنجی", "دنده ", "دیفرانسیل", "گاردان", "چهارشاخ", "لیور", "تعویض دنده", "میل تعویض", "دسته دنده", "میل ماهک", "کشویی"]),
    ("08", ["کمک فنر", "کمک ", "طبق", "سیبک", "موجگیر", "موج گیر", "میل موجگیر", "بوش طبق", "بوش اکسل", "اکسل", "توپی چرخ", "بلبرینگ چرخ", "سگدست", "فنر لول", "فنرلول", "ضربه گیر", "توپی سرکمک", "جلو بندی", "جلوبندی", "مفصل", "گردگیر پلوس", "قرقری", "رام ", "زیربندی", "بوش ", "بلبرینگ"]),
    ("09", ["جعبه فرمان", "جعبه فرمون", "فرمان", "فرمون", "هیدرولیک", "پمپ هیدرولیک", "میل فرمان", "سیبک فرمان", "گردگیر فرمان", "چهارشاخ فرمان"]),
    ("05", ["رادیاتور", "رادیات", "واترپمپ", "واتر پمپ", "ترموستات", "فن ", "پروانه فن", "موتور فن", "پوسته ترموستات", "منبع انبساط", "منبع ذخیره", "مخزن ارامش", "مخزن آرامش", "شیلنگ رادیاتور", "شیلنگ آب", "شیلنگ اب", "لوله اب", "لوله آب", "لوله فرعی اب", "لوله اصلی اب", "جنت ", "در رادیاتور", "خنک کن", "هوزینگ", "شیلنگ پایین", "شیلنگ بالا", "شیلنگ ورودی", "شیلنگ خروجی", "شیلنگ یو", "شیلنگ اس", "شیلنگ"]),
    ("03", ["پمپ بنزین", "انژکتور", "سوزن انژکتور", "دریچه گاز", "استپر", "کاربراتور", "باک", "شیلنگ بنزین", "لوله بنزین", "سیم گاز", "منیفولد هوا", "لوله هوا", "خرطومی هوا", "مکش", "بنزین", "گازسوز", "رگلاتور", "سوخت"]),
    ("04", ["اگزوز", "کاتالیزور", "منیفولد دود", "انبار اگزوز", "لوله اگزوز", "مفلر", "خفه کن", "واشر گلویی", "گلویی"]),
    ("12", ["سنسور", "فشنگی", "مهره آب", "مهره دنده", "مهره روغن", "ایسیو", "یونیت", "پتانسیومتر", "مپ ", "ناک ", "اکسیژن", "دور موتور", "کیلومتر", "ترموکوپل", "دمای اب", "دمای آب", "دما "]),
    ("13", ["چراغ", "لامپ", "مه شکن", "راهنما", "خطر عقب", "خطرعقب", "نور", "پروژکتور", "طلق"]),
    ("11", ["استارت", "دینام", "کوئل", "کویل", "وایر", "شمع", "رله", "فیوز", "سوکت", "دسته سیم", "سیم کشی", "باتری", "باطری", "بوق", "کلید ", "سوئیچ", "سوییچ", "سوویچ", "مغزی سوئیچ", "اتوماتیک استارت", "آفتامات", "ذغال", "زغال", "دنده استارت", "دیود", "بالابر برقی", "موتور شیشه", "لادری", "فلاشر", "برقی"]),
    ("17", ["کولر", "کمپرسور", "کندانسور", "اواپراتور", "بخاری", "رادیاتور بخاری", "موتور بخاری", "فن بخاری", "درایر", "شیر بخاری", "شیلنگ کولر", "مقاومت فن", "تهویه"]),
    ("15", ["آینه", "آیینه", "اینه", "شیشه", "برف پاک", "تیغه برف", "موتور برف", "آبپاش", "ابپاش", "بالابر"]),
    ("16", ["داشبورد", "صندلی", "رودری", "دسته در داخل", "دستگیره داخل", "کفپوش", "کنسول", "آفتابگیر", "کمربند", "دریچه کولر", "پدال", "گردگیر دنده", "سر دنده", "غربیلک", "پشت آمپر", "قاب ستون", "طاقچه", "کابین"]),
    ("14", ["سپر", "فوم سپر", "دیاق", "گلگیر", "کاپوت", "درب ", "در جلو", "در عقب", "صندوق", "جلوپنجره", "جلو پنجره", "توری سپر", "توری بالا", "شلگیر", "سینی فن", "سینی جلو", "سینی زیر", "رکاب", "ستون", "کلاف", "دستگیره", "قفل ", "لولا", "زه ", "فلاپ", "ابرویی", "چراغشور", "پوسته سپر", "نگهدارنده سپر", "براکت سپر", "پایه سپر", "شبکه سپر", "جک صندوق", "جک کاپوت", "نوار دور", "اسکلت", "شاسی", "بدنه", "عایق", "درب باک", "محافظ", "توری "]),
    ("18", ["رینگ", "لاستیک", "قالپاق", "والف", "پیچ چرخ", "مهره چرخ", "تیوب", "تایر"]),
    ("20", ["خار ", "بست ", "کلیپس", "پین ", "اشپیل", "گیره ", "ضامن"]),
    ("19", ["پیچ ", "مهره ", "گل پیچ", "رزوه", "استاد بولت", "مغزی ", "اتصال"]),
    ("24", ["روکش", "خوشبو", "جاسوئیچی", "سردنده", "آنتن", "تزئینی", "لوکس", "پلاک", "قاب پلاک", "گل پخش", "بادگیر"]),
    ("25", ["آچار", "انبر", "جک ", "ابزار", "بوکس", "تستر"]),
    ("01", ["موتور", "سرسیلندر", "سیلندر", "پیستون", "رینگ پیستون", "شاتون", "میل لنگ", "میل سوپاپ", "سوپاپ", "یاتاقان", "تایپیت", "استکانی", "انگشتی", "اسپاک", "کارتل", "اویل پمپ", "پمپ روغن", "فلایویل", "دنده فلایویل", "اویل جت", "گاید", "سیت", "اسبک", "دسته موتور", "پایه موتور", "پوسته موتور", "بلوک", "درب سوپاپ", "قالپاق سوپاپ", "در روغن", "گیج روغن", "اویل", "فشار روغن"]),
]


def normalize_persian(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).translate(FA_AR_DIGITS)
    text = text.replace("ي", "ی").replace("ك", "ک").replace("ة", "ه").replace("\u200c", " ")
    return re.sub(r"\s+", " ", text).strip()


def normalize_phone(value: Any) -> str | None:
    if value is None:
        return None
    digits = re.sub(r"\D", "", str(value).translate(FA_AR_DIGITS))
    if digits.startswith("0098") and len(digits) == 14:
        digits = "0" + digits[4:]
    elif digits.startswith("98") and len(digits) == 12:
        digits = "0" + digits[2:]
    elif len(digits) == 10 and digits.startswith("9"):
        digits = "0" + digits
    if len(digits) == 11 and digits.startswith("09"):
        return digits
    return digits[:32] if len(digits) >= 7 else None


def parse_decimal(value: Any) -> Decimal | None:
    if value is None:
        return None
    if isinstance(value, Decimal):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return Decimal(str(value))
    raw = str(value).translate(FA_AR_DIGITS).strip()
    if not raw:
        return None
    cleaned = re.sub(r"[,٬،\s_]", "", raw).replace("٫", ".")
    try:
        return Decimal(cleaned)
    except InvalidOperation:
        return None


def to_canonical_toman(value: Any, *, source_currency: str) -> int | None:
    """Convert a source monetary amount (rial or toman) into Tanzim's canonical integer Toman."""
    dec = parse_decimal(value)
    if dec is None:
        return None
    if source_currency == "rial":
        dec = dec / Decimal(10)
    amount = int(dec.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return max(0, amount)


def classify_auto_part(title: str) -> str:
    text = normalize_persian(title)
    for code, keywords in AUTO_PARTS_CATEGORY_RULES:
        if any(kw in text for kw in keywords):
            return code
    return "99"


def clean_barcode(value: Any) -> str | None:
    if value is None:
        return None
    raw = str(value).translate(FA_AR_DIGITS).strip()
    raw = re.sub(r"\s+", "", raw)
    if not raw or len(raw) < 4 or len(raw) > 64:
        return None
    return raw


def export_review_csv(payload: dict[str, Any], csv_path: str | Path) -> Path:
    """Export a UTF-8 BOM CSV preview of items so operators can inspect in Excel."""
    out = Path(csv_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    fields = [
        "external_id",
        "sku",
        "barcode",
        "title",
        "category_code",
        "category_name",
        "quantity",
        "purchase_price_toman",
        "sale_price_toman",
        "note",
    ]
    with out.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fields)
        writer.writeheader()
        for item in payload.get("items") or []:
            writer.writerow({
                "external_id": item.get("external_id") or "",
                "sku": item.get("code") or "",
                "barcode": item.get("barcode") or "",
                "title": item.get("title") or "",
                "category_code": item.get("category_code") or "",
                "category_name": item.get("category_name") or "",
                "quantity": item.get("quantity", 0),
                "purchase_price_toman": item.get("purchase_price") if item.get("purchase_price") is not None else "",
                "sale_price_toman": item.get("sale_price") if item.get("sale_price") is not None else "",
                "note": item.get("note") or "",
            })
    return out
