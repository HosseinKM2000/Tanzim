"""Effective product projection and per-store packaging overrides."""

from __future__ import annotations

from ..models import InventoryItem
from ..schemas import InventoryOut


def normalize_packaging(
    is_packaged: object,
    pack_size: object,
) -> tuple[bool, int | None]:
    if not isinstance(is_packaged, bool):
        raise ValueError("PACKAGING_FLAG_INVALID")
    if not is_packaged:
        return False, None
    if isinstance(pack_size, bool) or not isinstance(pack_size, int) or pack_size < 1:
        raise ValueError("PACK_SIZE_REQUIRED")
    return True, pack_size


def apply_inventory_packaging(
    item: InventoryItem,
    is_packaged: bool,
    pack_size: int | None,
) -> tuple[bool, int | None]:
    """Apply store-scoped packaging without mutating shared catalog rows.

    Shared catalog defaults are inherited unless the store chooses a different
    packaging. Private catalog rows keep their historical behavior and store
    the packaging directly on the catalog row.
    """
    effective_packaged, effective_pack_size = normalize_packaging(
        is_packaged,
        pack_size,
    )
    catalog = item.catalog_product
    if catalog.is_shared:
        if (
            effective_packaged == bool(catalog.is_packaged)
            and effective_pack_size == catalog.pack_size
        ):
            item.is_packaged_override = None
            item.pack_size_override = None
        else:
            item.is_packaged_override = effective_packaged
            item.pack_size_override = effective_pack_size if effective_packaged else None
    else:
        catalog.is_packaged = effective_packaged
        catalog.pack_size = effective_pack_size
        item.is_packaged_override = None
        item.pack_size_override = None
    return effective_packaged, effective_pack_size


def inventory_out(item: InventoryItem) -> InventoryOut:
    output = InventoryOut.model_validate(item)
    output.catalog_product.is_packaged = item.effective_is_packaged
    output.catalog_product.pack_size = item.effective_pack_size
    return output


def inventory_record(item: InventoryItem) -> dict:
    return inventory_out(item).model_dump(mode="json")
