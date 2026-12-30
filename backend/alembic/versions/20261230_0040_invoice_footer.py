"""Store-specific optional invoice footer and legacy currency compatibility."""
import sqlalchemy as sa
from alembic import op

revision = "20261230_0040"
down_revision = "20261222_0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("stores")}
    if "currency_unit" not in columns:
        op.add_column("stores", sa.Column("currency_unit", sa.String(10), nullable=False, server_default="toman"))
        op.execute("UPDATE stores SET currency_unit = 'rial' WHERE price_display_unit = 'RIAL'")
    op.add_column("stores", sa.Column("invoice_address", sa.String(160)))
    op.add_column("stores", sa.Column("invoice_account", sa.String(34)))


def downgrade() -> None:
    # currency_unit predates this migration on existing installations.
    op.drop_column("stores", "invoice_account")
    op.drop_column("stores", "invoice_address")
