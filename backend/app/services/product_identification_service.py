from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import StoreIdentificationSettings


SKU_NORMALIZATION_VERSION = 1
_WHITESPACE = re.compile(r"\s+")


def normalize_sku(value: str) -> tuple[str, str]:
    """Return the audit-preserved raw value and the v1 lookup key."""
    if not isinstance(value, str):
        raise ValueError("SKU_VALUE_INVALID")
    raw = value
    normalized = unicodedata.normalize("NFKC", value)
    if any(unicodedata.category(character) in {"Cc", "Cs"} for character in normalized):
        raise ValueError("SKU_CONTROL_CHARACTER_INVALID")
    canonical = _WHITESPACE.sub(" ", normalized.strip()).upper()
    if not canonical:
        raise ValueError("SKU_EMPTY")
    if len(canonical) > 160:
        raise ValueError("SKU_TOO_LONG")
    return raw, canonical


def legacy_identification_settings(store_id: int) -> StoreIdentificationSettings:
    return StoreIdentificationSettings(
        store_id=store_id,
        sku_mode="legacy",
        barcode_mode="legacy",
        sku_separator="-",
        sequence_width=6,
        allow_manual_override=False,
        default_internal_symbology="datamatrix",
        version=0,
    )


def get_identification_settings(db: Session, store_id: int) -> StoreIdentificationSettings:
    return db.get(StoreIdentificationSettings, store_id) or legacy_identification_settings(store_id)


def update_identification_settings(
    db: Session,
    *,
    store_id: int,
    membership_id: int,
    expected_version: int,
    values: dict[str, object],
) -> StoreIdentificationSettings:
    current = db.scalar(
        select(StoreIdentificationSettings)
        .where(StoreIdentificationSettings.store_id == store_id)
        .with_for_update()
    )
    actual_version = current.version if current is not None else 0
    if expected_version != actual_version:
        raise HTTPException(status_code=409, detail="IDENTIFICATION_SETTINGS_VERSION_CONFLICT")
    if current is None:
        current = StoreIdentificationSettings(store_id=store_id)
        db.add(current)
    for field, value in values.items():
        setattr(current, field, value)
    current.version = actual_version + 1
    current.updated_by_membership_id = membership_id
    current.updated_at = datetime.now(timezone.utc)
    db.flush()
    return current
