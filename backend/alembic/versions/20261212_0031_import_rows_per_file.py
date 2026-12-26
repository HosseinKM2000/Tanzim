"""Add import_rows_per_file to existing subscription plan policies.

Revision ID: 20261212_0031
Revises: 20261207_0030
"""
import json

import sqlalchemy as sa
from alembic import op

from app.entitlements import default_import_rows

revision = "20261212_0031"
down_revision = "20261207_0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    rows = connection.execute(sa.text("SELECT id, limits_json FROM subscription_plans")).mappings()
    for row in rows:
        limits = json.loads(row["limits_json"] or "{}")
        if "import_rows_per_file" in limits:
            continue
        limits["import_rows_per_file"] = default_import_rows(row["id"])
        connection.execute(
            sa.text(
                "UPDATE subscription_plans SET limits_json=:limits, "
                "policy_revision=policy_revision+1, updated_at=CURRENT_TIMESTAMP WHERE id=:id"
            ),
            {"limits": json.dumps(limits, ensure_ascii=False), "id": row["id"]},
        )


def downgrade() -> None:
    connection = op.get_bind()
    rows = connection.execute(sa.text("SELECT id, limits_json FROM subscription_plans")).mappings()
    for row in rows:
        limits = json.loads(row["limits_json"] or "{}")
        if "import_rows_per_file" not in limits:
            continue
        limits.pop("import_rows_per_file", None)
        connection.execute(
            sa.text(
                "UPDATE subscription_plans SET limits_json=:limits, "
                "policy_revision=policy_revision+1, updated_at=CURRENT_TIMESTAMP WHERE id=:id"
            ),
            {"limits": json.dumps(limits, ensure_ascii=False), "id": row["id"]},
        )
