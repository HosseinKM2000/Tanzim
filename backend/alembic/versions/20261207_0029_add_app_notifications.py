"""Add in-app notifications tables.

Revision ID: 20261207_0029
Revises: 20261205_0028
"""
import sqlalchemy as sa
from alembic import op

revision = "20261207_0029"
down_revision = "20261205_0028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "app_notifications",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
        sa.Column("title", sa.String(length=160), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("kind", sa.String(length=24), nullable=False, server_default="info"),
        sa.Column("action_url", sa.String(length=500), nullable=True),
        sa.Column("action_label", sa.String(length=80), nullable=True),
        sa.Column("created_by_admin_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_app_notifications_user_id", "app_notifications", ["user_id"])
    op.create_index("ix_app_notifications_created_at", "app_notifications", ["created_at"])
    op.create_index("ix_app_notifications_user_created", "app_notifications", ["user_id", "created_at"])

    op.create_table(
        "app_notification_reads",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("notification_id", sa.Integer(), sa.ForeignKey("app_notifications.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("notification_id", "user_id", name="uq_app_notification_read"),
    )
    op.create_index("ix_app_notification_reads_notification_id", "app_notification_reads", ["notification_id"])
    op.create_index("ix_app_notification_reads_user_id", "app_notification_reads", ["user_id"])


def downgrade() -> None:
    op.drop_table("app_notification_reads")
    op.drop_table("app_notifications")
