"""Record explicit acceptance without assigning consent to legacy accounts."""
from alembic import op
import sqlalchemy as sa

revision = "20261129_0026"
down_revision = "20261128_0025"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("login_otp_codes", sa.Column("bale_challenge_hash", sa.String(64)))
    op.create_index("uq_login_otp_bale_challenge", "login_otp_codes", ["bale_challenge_hash"], unique=True)
    op.add_column("login_otp_codes", sa.Column("bale_chat_id", sa.String(32)))
    op.add_column("users", sa.Column("consent_version", sa.String(32)))
    op.add_column("users", sa.Column("consent_accepted_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("login_otp_codes", "bale_chat_id")
    op.drop_index("uq_login_otp_bale_challenge", table_name="login_otp_codes")
    op.drop_column("login_otp_codes", "bale_challenge_hash")
    op.drop_column("users", "consent_accepted_at")
    op.drop_column("users", "consent_version")
