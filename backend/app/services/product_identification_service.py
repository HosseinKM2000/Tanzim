from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models import InventoryItem, ProductSku, StoreIdentificationSettings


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
        next_sku_sequence=1,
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


def _source_allowed(settings: StoreIdentificationSettings, source: str) -> bool:
    if source == "generated":
        return settings.sku_mode in {"automatic", "hybrid"}
    if source == "manual":
        return settings.sku_mode in {"manual", "hybrid"} or (
            settings.sku_mode == "automatic" and settings.allow_manual_override
        )
    if source == "imported":
        return settings.sku_mode in {"imported", "hybrid"}
    if source == "external":
        return settings.sku_mode in {"external", "hybrid"}
    return False


def register_sku(
    db: Session,
    *,
    store_id: int,
    membership_id: int,
    sku_id: int,
    product_id: int,
    value: str,
    source: str,
    external_system: str | None = None,
    external_reference: str | None = None,
) -> tuple[ProductSku, bool]:
    settings = get_identification_settings(db, store_id)
    if not _source_allowed(settings, source):
        raise HTTPException(status_code=409, detail="SKU_SOURCE_NOT_ALLOWED_BY_STORE_POLICY")

    product = db.scalar(select(InventoryItem).where(
        InventoryItem.id == product_id,
        InventoryItem.store_id == store_id,
        InventoryItem.deleted_at.is_(None),
    ))
    if product is None:
        raise HTTPException(status_code=404, detail="PRODUCT_NOT_FOUND")

    try:
        raw, canonical = normalize_sku(value)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    existing_id = db.get(ProductSku, sku_id)
    if existing_id is not None:
        if (
            existing_id.store_id == store_id
            and existing_id.product_id == product_id
            and existing_id.canonical_value == canonical
            and existing_id.source == source
        ):
            return existing_id, False
        raise HTTPException(status_code=409, detail="SKU_ID_CONFLICT")

    existing_value = db.scalar(select(ProductSku).where(
        ProductSku.store_id == store_id,
        ProductSku.canonical_value == canonical,
    ))
    if existing_value is not None:
        raise HTTPException(status_code=409, detail="SKU_VALUE_RESERVED")
    active_product_sku = db.scalar(select(ProductSku.id).where(
        ProductSku.store_id == store_id,
        ProductSku.product_id == product_id,
        ProductSku.status == "active",
    ).limit(1))
    if active_product_sku is not None:
        raise HTTPException(status_code=409, detail="PRODUCT_ACTIVE_SKU_EXISTS")

    sku = ProductSku(
        id=sku_id,
        store_id=store_id,
        product_id=product_id,
        raw_value=raw,
        canonical_value=canonical,
        source=source,
        status="active",
        is_primary=True,
        external_system=external_system,
        external_reference=external_reference,
        created_by_membership_id=membership_id,
    )
    try:
        with db.begin_nested():
            db.add(sku)
            db.flush()
    except IntegrityError as error:
        raise HTTPException(status_code=409, detail="SKU_REGISTRATION_CONFLICT") from error
    return sku, True


def format_generated_sku(settings: StoreIdentificationSettings, sequence: int) -> str:
    number = str(sequence).zfill(settings.sequence_width)
    parts = [part for part in (settings.sku_prefix, number, settings.sku_suffix) if part]
    value = settings.sku_separator.join(parts)
    try:
        normalize_sku(value)
    except ValueError as error:
        raise HTTPException(status_code=409, detail="SKU_GENERATION_FORMAT_INVALID") from error
    return value


def allocate_generated_sku(
    db: Session,
    *,
    store_id: int,
    membership_id: int,
    sku_id: int,
    product_id: int,
) -> tuple[ProductSku, bool]:
    existing = db.get(ProductSku, sku_id)
    if existing is not None:
        if existing.store_id == store_id and existing.product_id == product_id and existing.source == "generated":
            return existing, False
        raise HTTPException(status_code=409, detail="SKU_ID_CONFLICT")
    settings = db.scalar(
        select(StoreIdentificationSettings)
        .where(StoreIdentificationSettings.store_id == store_id)
        .with_for_update()
    )
    if settings is None or settings.sku_mode not in {"automatic", "hybrid"}:
        raise HTTPException(status_code=409, detail="SKU_SOURCE_NOT_ALLOWED_BY_STORE_POLICY")
    value = format_generated_sku(settings, settings.next_sku_sequence)
    sku, created = register_sku(
        db,
        store_id=store_id,
        membership_id=membership_id,
        sku_id=sku_id,
        product_id=product_id,
        value=value,
        source="generated",
    )
    if created:
        settings.next_sku_sequence += 1
        settings.updated_at = datetime.now(timezone.utc)
        db.flush()
    return sku, created


def retire_sku(
    db: Session,
    *,
    store_id: int,
    membership_id: int,
    sku_id: int,
    expected_version: int,
) -> ProductSku:
    sku = db.scalar(select(ProductSku).where(
        ProductSku.id == sku_id,
        ProductSku.store_id == store_id,
    ).with_for_update())
    if sku is None:
        raise HTTPException(status_code=404, detail="SKU_NOT_FOUND")
    if sku.version != expected_version:
        raise HTTPException(status_code=409, detail="SKU_VERSION_CONFLICT")
    if sku.status != "active":
        raise HTTPException(status_code=409, detail="SKU_NOT_ACTIVE")
    sku.status = "retired"
    sku.is_primary = False
    sku.retired_by_membership_id = membership_id
    sku.retired_at = datetime.now(timezone.utc)
    sku.updated_at = sku.retired_at
    sku.version += 1
    db.flush()
    return sku


def replace_sku(
    db: Session,
    *,
    store_id: int,
    membership_id: int,
    sku_id: int,
    expected_version: int,
    replacement_id: int,
    value: str,
    source: str,
) -> tuple[ProductSku, ProductSku]:
    if isinstance(replacement_id, bool) or not isinstance(replacement_id, int) or not 0 < replacement_id <= 9_007_199_254_740_991:
        raise HTTPException(status_code=422, detail="SKU_ID_INVALID")
    current = db.scalar(select(ProductSku).where(
        ProductSku.id == sku_id,
        ProductSku.store_id == store_id,
    ).with_for_update())
    if current is None:
        raise HTTPException(status_code=404, detail="SKU_NOT_FOUND")
    if current.status == "retired" and current.replaced_by_sku_id == replacement_id:
        replacement = db.get(ProductSku, replacement_id)
        if replacement is not None and replacement.store_id == store_id:
            return current, replacement
    if current.version != expected_version:
        raise HTTPException(status_code=409, detail="SKU_VERSION_CONFLICT")
    if current.status != "active":
        raise HTTPException(status_code=409, detail="SKU_NOT_ACTIVE")
    settings = get_identification_settings(db, store_id)
    if source == "generated" or not _source_allowed(settings, source):
        raise HTTPException(status_code=409, detail="SKU_SOURCE_NOT_ALLOWED_BY_STORE_POLICY")
    try:
        raw, canonical = normalize_sku(value)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if db.get(ProductSku, replacement_id) is not None:
        raise HTTPException(status_code=409, detail="SKU_ID_CONFLICT")
    if db.scalar(select(ProductSku.id).where(
        ProductSku.store_id == store_id,
        ProductSku.canonical_value == canonical,
    ).limit(1)) is not None:
        raise HTTPException(status_code=409, detail="SKU_VALUE_RESERVED")
    try:
        with db.begin_nested():
            now = datetime.now(timezone.utc)
            current.status = "retired"
            current.is_primary = False
            current.retired_by_membership_id = membership_id
            current.retired_at = now
            current.updated_at = now
            current.version += 1
            replacement = ProductSku(
                id=replacement_id,
                store_id=store_id,
                product_id=current.product_id,
                raw_value=raw,
                canonical_value=canonical,
                source=source,
                status="active",
                is_primary=True,
                created_by_membership_id=membership_id,
            )
            db.flush([current])
            db.add(replacement)
            db.flush()
            current.replaced_by_sku_id = replacement_id
            db.flush([current])
    except IntegrityError as error:
        raise HTTPException(status_code=409, detail="SKU_REGISTRATION_CONFLICT") from error
    return current, replacement
