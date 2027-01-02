from datetime import datetime, timezone
from typing import Any

from .entitlements import IMPORT_ROW_LIMITS, SUBSCRIPTION_CAPABILITIES, normalize_legacy_policy


# Plan behavior lives here as data. Callers check capabilities/limits instead
# of scattering plan-name comparisons throughout the application.
PLAN_CATALOG: dict[str, dict[str, Any]] = {
    "free": {
        "label": "رایگان",
        "price_minor": 0,
        "first_month_price_minor": None,
        "currency": "IRR",
        "duration_days": None,
        "limits": {"inventory_items": 200, "catalog_items": 100, "devices": None, "active_personnel": 0},
        "capabilities": {"inventory.read": True, "inventory.write": True,
            "categories.write": True, "export.local": True,
            "export.server": False, "backup": True, "inventory.bulk_edit": True,
            "import.xlsx": True, "labels.write": True, "personnel": False,
            "barcode.lookup": True, "barcode.manage": True, "label.print": True,
            "sync": True},
    },
    "starter": {
        "label": "Starter",
        "price_minor": None,
        "first_month_price_minor": None,
        "currency": "IRR",
        "duration_days": 30,
        "limits": {"inventory_items": 500, "catalog_items": 500, "devices": None, "active_personnel": 0},
        "capabilities": {"inventory.read": True, "inventory.write": True,
            "categories.write": True, "export.local": True,
            "export.server": True, "backup": True, "inventory.bulk_edit": True,
            "import.xlsx": True, "labels.write": True, "personnel": False,
            "barcode.lookup": True, "barcode.manage": True, "label.print": True,
            "sync": True},
    },
    "personal": {
        "label": "پلاس",
        "price_minor": 3_500_000,
        "first_month_price_minor": 2_500_000,
        "currency": "IRR",
        "duration_days": 30,
        "limits": {"inventory_items": 3000, "catalog_items": 1000, "devices": None, "active_personnel": 0},
        "capabilities": {"inventory.read": True, "inventory.write": True,
            "categories.write": True, "export.local": True,
            "export.server": True, "backup": True, "inventory.bulk_edit": True,
            "import.xlsx": True, "labels.write": True, "personnel": False,
            "barcode.lookup": True, "barcode.manage": True, "label.print": True,
            "sync": True},
    },
    "pro": {
        "label": "پرو",
        "price_minor": 6_000_000,
        "first_month_price_minor": 4_500_000,
        "currency": "IRR",
        "duration_days": 30,
        "limits": {"inventory_items": 15000, "catalog_items": 5000, "devices": None, "active_personnel": 0},
        "capabilities": {"inventory.read": True, "inventory.write": True,
            "categories.write": True, "export.local": True,
            "export.server": True, "backup": True, "inventory.bulk_edit": True,
            "import.xlsx": True, "labels.write": True, "personnel": False,
            "barcode.lookup": True, "barcode.manage": True, "label.print": True,
            "sync": True},
    },
    "vip": {
        "label": "بیزینس",
        "price_minor": 10_000_000,
        "first_month_price_minor": 7_900_000,
        "currency": "IRR",
        "duration_days": 30,
        "limits": {"inventory_items": 50000, "catalog_items": 15000, "devices": None, "active_personnel": 9},
        "capabilities": {"inventory.read": True, "inventory.write": True,
            "categories.write": True, "export.local": True,
            "export.server": True, "backup": True, "inventory.bulk_edit": True,
            "import.xlsx": True, "labels.write": True, "personnel": True,
            "barcode.lookup": True, "barcode.manage": True, "label.print": True,
            "sync": True},
    },
}

# Make the legacy observed allocations explicit for every canonical key.  This
# is compatibility data, not approval of the final V1 catalog.
for _definition in PLAN_CATALOG.values():
    _definition["capabilities"], _definition["limits"] = normalize_legacy_policy(
        _definition["capabilities"], _definition["limits"]
    )

for _plan_id, _definition in PLAN_CATALOG.items():
    _definition["limits"]["import_rows_per_file"] = IMPORT_ROW_LIMITS[_plan_id]

# TZ-V1-02B1 approves only the invoice allocation. Other observed allocations
# remain compatibility data until their own commercial decision is accepted.
for _plan_id, _enabled in {"free": True, "starter": True, "personal": True, "pro": True, "vip": True}.items():
    PLAN_CATALOG[_plan_id]["capabilities"]["invoices.purchase"] = _enabled
    PLAN_CATALOG[_plan_id]["capabilities"]["invoices.sale"] = _enabled

# No paid price or billing term has been approved. A paid offer becomes
# available only after an administrator explicitly supplies both.
# Prices are launch recommendations stored in IRR (the UI displays toman).
# Checkout remains disabled until a payment provider is configured explicitly.

ANNUAL_BILLING_MONTHS = 12
ANNUAL_TERM_DAYS = 365
ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT = 30
ANNUAL_ELIGIBLE_PLANS = frozenset({"personal", "pro", "vip"})

YALDA_CAMPAIGN: dict[str, Any] = {
    "id": "yalda-1405",
    "title": "جشنواره ویژه شب یلدا",
    "badge_prefix": "تخفیف یلدا",
    "enabled": True,
    "starts_at": datetime(2026, 12, 18, 0, 0, 0, tzinfo=timezone.utc),
    "ends_at": datetime(2026, 12, 23, 20, 29, 59, tzinfo=timezone.utc),  # پایان ۲ دی ۱۴۰۵ (۲۳:۵۹:۵۹ تهران)
    "discount_percent_by_plan": {
        "personal": 68,  # پلاس (ماهانه)
        "pro": 62,       # پرو
        "vip": 62,       # بیزینس
    },
}

SPECIAL_CAMPAIGN: dict[str, Any] = {
    "id": "special-40-14051009",
    "title": "تخفیف ویژه ۴۰ درصدی فقط تا پایان امروز",
    "badge_prefix": "تخفیف ویژه امروز",
    "enabled": True,
    "starts_at": datetime(2026, 12, 29, 20, 30, 0, tzinfo=timezone.utc),  # شروع ۹ دی ۱۴۰۵ (۰۰:۰۰:۰۰ تهران)
    "ends_at": datetime(2026, 12, 30, 20, 29, 59, tzinfo=timezone.utc),   # پایان ۹ دی ۱۴۰۵ (۲۳:۵۹:۵۹ تهران)
    "discount_percent_by_plan": {
        "personal": 40,  # پلاس
        "pro": 40,       # پرو
        "vip": 40,       # بیزینس
    },
}

CAMPAIGNS: tuple[dict[str, Any], ...] = (YALDA_CAMPAIGN, SPECIAL_CAMPAIGN)


def annual_offer_for_plan(
    plan_id: str,
    monthly_toman: int | None,
) -> dict[str, int] | None:
    """Compute canonical annual (365-day) pricing and 30% first-subscription offer from monthly price."""
    if plan_id not in ANNUAL_ELIGIBLE_PLANS or not monthly_toman or monthly_toman <= 0:
        return None
    regular_annual_toman = int(monthly_toman) * ANNUAL_BILLING_MONTHS
    discount_percent = ANNUAL_FIRST_PURCHASE_DISCOUNT_PERCENT
    first_purchase_toman = int(round(regular_annual_toman * (100 - discount_percent) / 100, -2))
    savings_toman = max(0, regular_annual_toman - first_purchase_toman)
    monthly_equivalent_toman = first_purchase_toman // ANNUAL_BILLING_MONTHS
    return {
        "annual_price_toman": regular_annual_toman,
        "annual_first_purchase_price_toman": first_purchase_toman,
        "annual_discount_percent": discount_percent,
        "annual_savings_toman": savings_toman,
        "annual_monthly_equivalent_toman": monthly_equivalent_toman,
        "annual_term_days": ANNUAL_TERM_DAYS,
    }


def active_campaign(*, as_of: datetime | None = None) -> dict[str, Any] | None:
    now = as_of or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    for campaign in CAMPAIGNS:
        if not campaign.get("enabled"):
            continue
        starts_at = campaign.get("starts_at")
        if starts_at is not None:
            if starts_at.tzinfo is None:
                starts_at = starts_at.replace(tzinfo=timezone.utc)
            if now < starts_at:
                continue
        ends_at = campaign["ends_at"]
        if ends_at.tzinfo is None:
            ends_at = ends_at.replace(tzinfo=timezone.utc)
        if now < ends_at:
            return campaign
    return None


def campaign_offer_for_plan(
    plan_id: str,
    regular_toman: int | None,
    *,
    as_of: datetime | None = None,
) -> dict[str, Any] | None:
    campaign = active_campaign(as_of=as_of)
    if campaign is None or not regular_toman or regular_toman <= 0:
        return None
    percent = campaign["discount_percent_by_plan"].get(plan_id)
    if not percent or percent <= 0 or percent >= 100:
        return None
    discounted = int(round(regular_toman * (100 - percent) / 100, -2))
    if discounted <= 0 or discounted >= regular_toman:
        return None
    return {
        "campaign_id": campaign["id"],
        "campaign_title": campaign["title"],
        "badge_prefix": campaign.get("badge_prefix", "تخفیف ویژه"),
        "discount_percent": int(percent),
        "discounted_toman": discounted,
        "ends_at": campaign["ends_at"],
    }


def subscription_expired(
    plan: str,
    expires_at: datetime | None,
    *,
    as_of: datetime | None = None,
) -> bool:
    if plan == "free" or expires_at is None:
        return False
    value = expires_at
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value <= (as_of or datetime.now(timezone.utc))
