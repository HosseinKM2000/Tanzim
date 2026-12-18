"""add platform_settings table

Revision ID: 20261128_0025
Revises: 20261126_0024
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261128_0025"
down_revision = "20261126_0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "platform_settings",
        sa.Column("key", sa.String(length=64), primary_key=True),
        sa.Column("value_json", sa.Text(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )

    # Seed default platform settings
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "INSERT INTO platform_settings (key, value_json) VALUES "
            "('otp_enabled', 'false'), "
            "('registration_enabled', 'true'), "
            "('telewhat_alerts_enabled', 'true'), "
            "('telewhat_target', '\"-1004353847525\"'), "
            "('maintenance_mode', 'false') "
            "ON CONFLICT (key) DO NOTHING"
        )
    )


def downgrade() -> None:
    op.drop_table("platform_settings")
