"""Add explicit invoice inventory effect and auditable return documents.

Revision ID: 20261221_0037
Revises: 20261221_0036
"""

from alembic import op
import sqlalchemy as sa


revision = "20261221_0037"
down_revision = "20261221_0036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "invoices",
        sa.Column(
            "inventory_effect",
            sa.String(length=24),
            server_default="applied",
            nullable=False,
        ),
    )
    op.create_check_constraint(
        "ck_invoices_inventory_effect",
        "invoices",
        "inventory_effect IN ('not_applied', 'applied', 'partially_reversed', 'fully_reversed')",
    )

    op.create_table(
        "invoice_returns",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("store_id", sa.BigInteger(), sa.ForeignKey("stores.id", ondelete="CASCADE"), nullable=False),
        sa.Column("invoice_id", sa.BigInteger(), nullable=False),
        sa.Column("operation_id", sa.String(length=64), nullable=False),
        sa.Column("request_fingerprint", sa.String(length=64), nullable=False),
        sa.Column("document_code", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="applied"),
        sa.Column("reason", sa.String(length=500), nullable=False),
        sa.Column("note", sa.String(length=1000), nullable=True),
        sa.Column("actor_user_id", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("actor_membership_id", sa.BigInteger(), sa.ForeignKey("store_memberships.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("client_occurred_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["invoice_id", "store_id"], ["invoices.id", "invoices.store_id"],
            name="fk_invoice_returns_invoice_store", ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("store_id", "operation_id", name="uq_invoice_returns_store_operation"),
        sa.UniqueConstraint("store_id", "document_code", name="uq_invoice_returns_store_document"),
        sa.UniqueConstraint("id", "store_id", name="uq_invoice_returns_id_store"),
        sa.CheckConstraint("kind IN ('partial', 'full')", name="ck_invoice_returns_kind"),
        sa.CheckConstraint("status IN ('applied')", name="ck_invoice_returns_status"),
        sa.CheckConstraint("length(trim(reason)) > 0", name="ck_invoice_returns_reason_required"),
    )
    op.create_index(
        "ix_invoice_returns_store_invoice",
        "invoice_returns",
        ["store_id", "invoice_id", "created_at"],
    )
    op.create_index(
        "ix_invoice_returns_actor",
        "invoice_returns",
        ["store_id", "actor_user_id"],
    )

    op.create_table(
        "invoice_return_lines",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("store_id", sa.BigInteger(), sa.ForeignKey("stores.id", ondelete="CASCADE"), nullable=False),
        sa.Column("return_id", sa.BigInteger(), nullable=False),
        sa.Column("invoice_line_id", sa.BigInteger(), nullable=False),
        sa.Column("product_id", sa.BigInteger(), nullable=False),
        sa.Column("product_name", sa.String(length=200), nullable=False),
        sa.Column("quantity", sa.BigInteger(), nullable=False),
        sa.Column("before_quantity", sa.BigInteger(), nullable=False),
        sa.Column("after_quantity", sa.BigInteger(), nullable=False),
        sa.Column("delta", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["return_id", "store_id"], ["invoice_returns.id", "invoice_returns.store_id"],
            name="fk_invoice_return_lines_return_store", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["invoice_line_id", "store_id"], ["invoice_lines.id", "invoice_lines.store_id"],
            name="fk_invoice_return_lines_invoice_line_store", ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["product_id", "store_id"], ["inventory_items.id", "inventory_items.store_id"],
            name="fk_invoice_return_lines_product_store", ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("return_id", "invoice_line_id", name="uq_invoice_return_lines_return_line"),
        sa.UniqueConstraint("id", "store_id", name="uq_invoice_return_lines_id_store"),
        sa.CheckConstraint("quantity > 0", name="ck_invoice_return_lines_quantity_positive"),
        sa.CheckConstraint(
            "before_quantity >= 0 AND after_quantity >= 0",
            name="ck_invoice_return_lines_nonnegative",
        ),
        sa.CheckConstraint(
            "delta <> 0 AND delta = after_quantity - before_quantity",
            name="ck_invoice_return_lines_delta",
        ),
    )
    op.create_index("ix_invoice_return_lines_store", "invoice_return_lines", ["store_id"])

    # Backfill legacy rows written before explicit inventory_effect and return documents.
    op.execute(
        "UPDATE invoice_lines SET returned_base_quantity = base_quantity "
        "WHERE returned_base_quantity < base_quantity AND invoice_id IN "
        "(SELECT id FROM invoices WHERE status = 'cancelled')"
    )
    op.execute("UPDATE invoices SET inventory_effect = 'fully_reversed' WHERE status = 'cancelled'")
    op.execute(
        "UPDATE invoices SET inventory_effect = 'partially_reversed' "
        "WHERE status <> 'cancelled' AND EXISTS ("
        "SELECT 1 FROM invoice_lines il WHERE il.invoice_id = invoices.id "
        "AND il.returned_base_quantity > 0)"
    )
    op.execute(
        "UPDATE invoices SET inventory_effect = 'fully_reversed' "
        "WHERE status <> 'cancelled' AND EXISTS ("
        "SELECT 1 FROM invoice_lines il WHERE il.invoice_id = invoices.id) AND NOT EXISTS ("
        "SELECT 1 FROM invoice_lines il WHERE il.invoice_id = invoices.id "
        "AND il.returned_base_quantity < il.base_quantity)"
    )


def downgrade() -> None:
    op.drop_index("ix_invoice_return_lines_store", table_name="invoice_return_lines")
    op.drop_table("invoice_return_lines")
    op.drop_index("ix_invoice_returns_actor", table_name="invoice_returns")
    op.drop_index("ix_invoice_returns_store_invoice", table_name="invoice_returns")
    op.drop_table("invoice_returns")
    op.drop_constraint("ck_invoices_inventory_effect", "invoices", type_="check")
    op.drop_column("invoices", "inventory_effect")
