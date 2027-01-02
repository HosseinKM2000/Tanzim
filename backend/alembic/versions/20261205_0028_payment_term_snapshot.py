"""Preserve the subscription term presented at checkout.

Revision ID: 20261205_0028
Revises: 20261201_0027
"""
import sqlalchemy as sa
from alembic import op

revision = "20261205_0028"
down_revision = "20261201_0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("subscription_payments", sa.Column("term_days", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("subscription_payments", "term_days")
