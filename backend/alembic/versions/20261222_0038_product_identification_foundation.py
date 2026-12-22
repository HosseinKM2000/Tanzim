"""Add backward-compatible product identification foundation.

Revision ID: 20261222_0038
Revises: 20261221_0037
"""

from alembic import op
import sqlalchemy as sa


revision = "20261222_0038"
down_revision = "20261221_0037"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "store_identification_settings",
        sa.Column("store_id", sa.BigInteger(), sa.ForeignKey("stores.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("sku_mode", sa.String(20), nullable=False, server_default="legacy"),
        sa.Column("barcode_mode", sa.String(20), nullable=False, server_default="legacy"),
        sa.Column("sku_prefix", sa.String(32), nullable=True),
        sa.Column("sku_suffix", sa.String(32), nullable=True),
        sa.Column("sku_separator", sa.String(4), nullable=False, server_default="-"),
        sa.Column("sequence_width", sa.Integer(), nullable=False, server_default="6"),
        sa.Column("sku_template", sa.String(160), nullable=True),
        sa.Column("allow_manual_override", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("default_internal_symbology", sa.String(20), nullable=False, server_default="datamatrix"),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("updated_by_membership_id", sa.BigInteger(), sa.ForeignKey("store_memberships.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("sku_mode IN ('legacy','manual','automatic','imported','external','hybrid')", name="ck_store_identification_settings_sku_mode"),
        sa.CheckConstraint("barcode_mode IN ('legacy','existing','internal','hybrid','external')", name="ck_store_identification_settings_barcode_mode"),
        sa.CheckConstraint("default_internal_symbology IN ('datamatrix','code128')", name="ck_store_identification_settings_symbology"),
        sa.CheckConstraint("sequence_width BETWEEN 1 AND 18", name="ck_store_identification_settings_width"),
    )

    op.create_table(
        "product_skus",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("store_id", sa.BigInteger(), sa.ForeignKey("stores.id", ondelete="CASCADE"), nullable=False),
        sa.Column("inventory_item_id", sa.BigInteger(), sa.ForeignKey("inventory_items.id", ondelete="CASCADE"), nullable=False),
        sa.Column("raw_value", sa.String(160), nullable=False),
        sa.Column("canonical_value", sa.String(160), nullable=False),
        sa.Column("source", sa.String(20), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
        sa.Column("is_primary", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("external_system", sa.String(80), nullable=True),
        sa.Column("external_reference", sa.String(160), nullable=True),
        sa.Column("replaced_by_sku_id", sa.BigInteger(), sa.ForeignKey("product_skus.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_by_membership_id", sa.BigInteger(), sa.ForeignKey("store_memberships.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("retired_by_membership_id", sa.BigInteger(), sa.ForeignKey("store_memberships.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("source IN ('manual','generated','imported','external','legacy')", name="ck_product_skus_source"),
        sa.CheckConstraint("status IN ('active','retired','pending_allocation')", name="ck_product_skus_status"),
        sa.CheckConstraint("length(raw_value) > 0", name="ck_product_skus_raw_not_empty"),
        sa.CheckConstraint("length(canonical_value) > 0", name="ck_product_skus_canonical_not_empty"),
        sa.UniqueConstraint("store_id", "canonical_value", name="uq_product_skus_store_canonical"),
        sa.UniqueConstraint("id", "store_id", name="uq_product_skus_id_store"),
        sa.ForeignKeyConstraint(
            ["inventory_item_id", "store_id"], ["inventory_items.id", "inventory_items.store_id"],
            name="fk_product_skus_inventory_store", ondelete="CASCADE",
        ),
    )
    op.create_index("ix_product_skus_store_id", "product_skus", ["store_id"])
    op.create_index("ix_product_skus_inventory_item_id", "product_skus", ["inventory_item_id"])
    op.create_index("ix_product_skus_store_status_canonical", "product_skus", ["store_id", "status", "canonical_value"])
    op.create_index("ix_product_skus_store_product_status", "product_skus", ["store_id", "inventory_item_id", "status"])
    op.create_index(
        "uq_product_skus_store_product_active",
        "product_skus",
        ["store_id", "inventory_item_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )


def downgrade() -> None:
    op.drop_table("product_skus")
    op.drop_table("store_identification_settings")
