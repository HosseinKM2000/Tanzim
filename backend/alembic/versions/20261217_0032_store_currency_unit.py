"""Add store currency_unit column (default toman, optional rial).

Revision ID: 20261217_0032
Revises: 20261212_0031
"""

import sqlalchemy as sa
from alembic import op

revision = "20261217_0032"
down_revision = "20261212_0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_columns = {col["name"] for col in inspector.get_columns("stores")}
    if "currency_unit" not in existing_columns:
        op.add_column(
            "stores",
            sa.Column(
                "currency_unit",
                sa.String(length=10),
                nullable=False,
                server_default="toman",
            ),
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_columns = {col["name"] for col in inspector.get_columns("stores")}
    if "currency_unit" in existing_columns:
        op.drop_column("stores", "currency_unit")
