"""Add store-wide price display unit.

Revision ID: 20261218_0032
Revises: 20261212_0031
"""
from alembic import op
import sqlalchemy as sa

revision = "20261218_0032"
down_revision = "20261212_0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("stores", sa.Column("price_display_unit", sa.String(10), nullable=False, server_default="TOMAN"))
    op.create_check_constraint("ck_stores_price_display_unit", "stores", "price_display_unit IN ('TOMAN', 'RIAL')")


def downgrade() -> None:
    op.drop_constraint("ck_stores_price_display_unit", "stores", type_="check")
    op.drop_column("stores", "price_display_unit")
