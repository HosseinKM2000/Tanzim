from sqlalchemy import CheckConstraint, UniqueConstraint

from app.models import ProductSku, StoreIdentificationSettings


def _constraint_names(model, constraint_type):
    return {
        constraint.name
        for constraint in model.__table__.constraints
        if isinstance(constraint, constraint_type)
    }


def test_identification_settings_are_non_disruptive_by_default() -> None:
    table = StoreIdentificationSettings.__table__

    assert table.c.sku_mode.server_default.arg == "legacy"
    assert table.c.barcode_mode.server_default.arg == "legacy"
    assert table.c.default_internal_symbology.server_default.arg == "datamatrix"
    assert {
        "ck_store_identification_settings_sku_mode",
        "ck_store_identification_settings_barcode_mode",
        "ck_store_identification_settings_symbology",
        "ck_store_identification_settings_width",
    } <= _constraint_names(StoreIdentificationSettings, CheckConstraint)


def test_sku_identity_is_store_scoped_and_history_preserving() -> None:
    table = ProductSku.__table__

    assert table.c.inventory_item_id.foreign_keys
    assert table.c.raw_value.type.length == 160
    assert table.c.canonical_value.type.length == 160
    assert table.c.status.server_default.arg == "active"
    assert "uq_product_skus_store_canonical" in _constraint_names(ProductSku, UniqueConstraint)
    assert {
        "ck_product_skus_source",
        "ck_product_skus_status",
        "ck_product_skus_raw_not_empty",
        "ck_product_skus_canonical_not_empty",
    } <= _constraint_names(ProductSku, CheckConstraint)
