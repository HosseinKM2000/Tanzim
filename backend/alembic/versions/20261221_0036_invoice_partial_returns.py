"""Track returned quantities on invoice lines.

Revision ID: 20261221_0036
Revises: 20261221_0035
"""

from alembic import op
import sqlalchemy as sa

revision = "20261221_0036"
down_revision = "20261221_0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("invoice_lines", sa.Column("returned_base_quantity", sa.BigInteger(), server_default="0", nullable=False))
    op.create_check_constraint("ck_invoice_lines_returned_quantity", "invoice_lines", "returned_base_quantity >= 0 AND returned_base_quantity <= base_quantity")


def downgrade() -> None:
    op.drop_constraint("ck_invoice_lines_returned_quantity", "invoice_lines", type_="check")
    op.drop_column("invoice_lines", "returned_base_quantity")
