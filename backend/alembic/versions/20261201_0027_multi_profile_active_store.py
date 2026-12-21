"""add active_store_id and extra_profiles_unlocked to users for multi-profile support

Revision ID: 20261201_0027
Revises: 20261129_0026
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261201_0027"
down_revision = "20261129_0026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("active_store_id", sa.BigInteger(), nullable=True))
    op.add_column(
        "users",
        sa.Column("extra_profiles_unlocked", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_index("ix_users_active_store_id", "users", ["active_store_id"])
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute(sa.text("ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_owner_user_id_key"))
    op.drop_index("ix_stores_owner_user_id", table_name="stores")
    op.create_index("ix_stores_owner_user_id", "stores", ["owner_user_id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_stores_owner_user_id", table_name="stores")
    op.create_index("ix_stores_owner_user_id", "stores", ["owner_user_id"], unique=True)
    op.drop_index("ix_users_active_store_id", table_name="users")
    op.drop_column("users", "extra_profiles_unlocked")
    op.drop_column("users", "active_store_id")
