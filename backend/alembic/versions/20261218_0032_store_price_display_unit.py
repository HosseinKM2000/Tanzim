"""Add store-wide price display unit and backfill from currency_unit.

Revision ID: 20261218_0032
Revises: 20261217_0032
"""
from alembic import op
import sqlalchemy as sa

revision = "20261218_0032"
down_revision = "20261217_0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_columns = {col["name"] for col in inspector.get_columns("stores")}
    if "price_display_unit" not in existing_columns:
        op.add_column(
            "stores",
            sa.Column("price_display_unit", sa.String(10), nullable=False, server_default="TOMAN"),
        )
    if "currency_unit" in existing_columns:
        bind.execute(
            sa.text(
                "UPDATE stores SET price_display_unit = 'RIAL' "
                "WHERE LOWER(currency_unit) = 'rial' AND price_display_unit <> 'RIAL'"
            )
        )
    existing_checks = {c["name"] for c in inspector.get_check_constraints("stores")}
    if "ck_stores_price_display_unit" not in existing_checks:
        op.create_check_constraint(
            "ck_stores_price_display_unit",
            "stores",
            "price_display_unit IN ('TOMAN', 'RIAL')",
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_checks = {c["name"] for c in inspector.get_check_constraints("stores")}
    if "ck_stores_price_display_unit" in existing_checks:
        op.drop_constraint("ck_stores_price_display_unit", "stores", type_="check")
    existing_columns = {col["name"] for col in inspector.get_columns("stores")}
    if "price_display_unit" in existing_columns:
        op.drop_column("stores", "price_display_unit")
