"""Add per-store packaging override columns to inventory items.

Revision ID: 20261219_0033
Revises: 20261218_0032
"""
from alembic import op
import sqlalchemy as sa

revision = "20261219_0033"
down_revision = "20261218_0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("inventory_items", sa.Column("is_packaged_override", sa.Boolean(), nullable=True))
    op.add_column("inventory_items", sa.Column("pack_size_override", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_inventory_items_packaging_override",
        "inventory_items",
        "(is_packaged_override IS NULL AND pack_size_override IS NULL) OR "
        "(is_packaged_override AND pack_size_override > 0) OR "
        "(NOT is_packaged_override AND pack_size_override IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_inventory_items_packaging_override", "inventory_items", type_="check")
    op.drop_column("inventory_items", "pack_size_override")
    op.drop_column("inventory_items", "is_packaged_override")
