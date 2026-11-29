"""add login_otp_codes table

Revision ID: 20261126_0024
Revises: 20261120_0023
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261126_0024"
down_revision = "20261120_0023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "login_otp_codes",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("phone", sa.String(32), nullable=False),
        sa.Column("code_hash", sa.String(64), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="5"),
        sa.Column("source_ip", sa.String(64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_login_otp_codes_phone", "login_otp_codes", ["phone"])
    op.create_index("ix_login_otp_phone_created", "login_otp_codes", ["phone", "created_at"])
    op.create_index("ix_login_otp_source_created", "login_otp_codes", ["source_ip", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_login_otp_source_created", table_name="login_otp_codes")
    op.drop_index("ix_login_otp_phone_created", table_name="login_otp_codes")
    op.drop_index("ix_login_otp_codes_phone", table_name="login_otp_codes")
    op.drop_table("login_otp_codes")
