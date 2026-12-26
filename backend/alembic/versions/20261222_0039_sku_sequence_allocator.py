"""Add the server-authoritative SKU sequence cursor.

Revision ID: 20261222_0039
Revises: 20261222_0038
"""

from alembic import op
import sqlalchemy as sa


revision = "20261222_0039"
down_revision = "20261222_0038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("store_identification_settings") as batch:
        batch.add_column(sa.Column("next_sku_sequence", sa.BigInteger(), nullable=False, server_default="1"))
        batch.create_check_constraint(
            "ck_store_identification_settings_next_sequence",
            "next_sku_sequence >= 1",
        )


def downgrade() -> None:
    with op.batch_alter_table("store_identification_settings") as batch:
        batch.drop_constraint("ck_store_identification_settings_next_sequence", type_="check")
        batch.drop_column("next_sku_sequence")
