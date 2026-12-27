"""Persist invoice dates and editable document identity.

Revision ID: 20261221_0035
Revises: 20261220_0034
"""

from alembic import op
import sqlalchemy as sa

revision = "20261221_0035"
down_revision = "20261220_0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("invoices", sa.Column("invoice_date", sa.Date(), nullable=True))
    op.add_column("invoices", sa.Column("invoice_number", sa.String(length=64), nullable=True))
    op.add_column("invoices", sa.Column("document_code", sa.String(length=64), nullable=True))
    op.create_unique_constraint("uq_invoices_store_number", "invoices", ["store_id", "invoice_number"])


def downgrade() -> None:
    op.drop_constraint("uq_invoices_store_number", "invoices", type_="unique")
    op.drop_column("invoices", "document_code")
    op.drop_column("invoices", "invoice_number")
    op.drop_column("invoices", "invoice_date")
