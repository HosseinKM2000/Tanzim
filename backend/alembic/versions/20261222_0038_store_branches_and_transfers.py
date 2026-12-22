"""Add multi-branch metadata on stores and auditable inter-branch stock transfers.

Revision ID: 20261222_0038
Revises: 20261221_0037
"""

from alembic import op
import sqlalchemy as sa


revision = "20261222_0038"
down_revision = "20261221_0037"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("stores", sa.Column("parent_store_id", sa.BigInteger(), nullable=True))
    op.add_column("stores", sa.Column("branch_code", sa.String(length=32), nullable=True))
    op.add_column("stores", sa.Column("branch_address", sa.String(length=300), nullable=True))
    op.add_column("stores", sa.Column("branch_phone", sa.String(length=40), nullable=True))
    op.add_column(
        "stores",
        sa.Column("is_main_branch", sa.Boolean(), nullable=False, server_default=sa.text("true")),
    )
    op.create_index("ix_stores_parent_store_id", "stores", ["parent_store_id"])
    op.create_foreign_key(
        "fk_stores_parent_store_id",
        "stores",
        "stores",
        ["parent_store_id"],
        ["id"],
        ondelete="RESTRICT",
    )

    op.create_table(
        "branch_transfers",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("owner_user_id", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("from_store_id", sa.BigInteger(), sa.ForeignKey("stores.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("to_store_id", sa.BigInteger(), sa.ForeignKey("stores.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("actor_user_id", sa.BigInteger(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column(
            "actor_membership_id",
            sa.BigInteger(),
            sa.ForeignKey("store_memberships.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("transfer_code", sa.String(length=64), nullable=False),
        sa.Column("note", sa.String(length=500), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="completed"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("from_store_id <> to_store_id", name="ck_branch_transfers_distinct_stores"),
        sa.UniqueConstraint("transfer_code", name="uq_branch_transfers_code"),
    )
    op.create_index("ix_branch_transfers_owner_user_id", "branch_transfers", ["owner_user_id"])
    op.create_index("ix_branch_transfers_from_store_id", "branch_transfers", ["from_store_id"])
    op.create_index("ix_branch_transfers_to_store_id", "branch_transfers", ["to_store_id"])

    op.create_table(
        "branch_transfer_lines",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "transfer_id",
            sa.BigInteger(),
            sa.ForeignKey("branch_transfers.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("catalog_product_id", sa.BigInteger(), sa.ForeignKey("catalog_products.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("source_item_id", sa.BigInteger(), sa.ForeignKey("inventory_items.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("target_item_id", sa.BigInteger(), sa.ForeignKey("inventory_items.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("product_name", sa.String(length=200), nullable=False),
        sa.Column("quantity", sa.BigInteger(), nullable=False),
        sa.Column("unit_cost", sa.BigInteger(), nullable=True),
        sa.CheckConstraint("quantity > 0", name="ck_branch_transfer_lines_qty_pos"),
    )
    op.create_index("ix_branch_transfer_lines_transfer_id", "branch_transfer_lines", ["transfer_id"])


def downgrade() -> None:
    op.drop_index("ix_branch_transfer_lines_transfer_id", table_name="branch_transfer_lines")
    op.drop_table("branch_transfer_lines")
    op.drop_index("ix_branch_transfers_to_store_id", table_name="branch_transfers")
    op.drop_index("ix_branch_transfers_from_store_id", table_name="branch_transfers")
    op.drop_index("ix_branch_transfers_owner_user_id", table_name="branch_transfers")
    op.drop_table("branch_transfers")
    op.drop_constraint("fk_stores_parent_store_id", "stores", type_="foreignkey")
    op.drop_index("ix_stores_parent_store_id", table_name="stores")
    op.drop_column("stores", "is_main_branch")
    op.drop_column("stores", "branch_phone")
    op.drop_column("stores", "branch_address")
    op.drop_column("stores", "branch_code")
    op.drop_column("stores", "parent_store_id")
