"""Add email verification without granting verified status to legacy addresses."""
from alembic import op
import sqlalchemy as sa

revision = "20261225_0055"
down_revision = "20261225_0054"
branch_labels = depends_on = None
depends_on = None


def upgrade():
    op.add_column("usuarios", sa.Column("email_verified_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "auth_email_challenges",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("subject_id", sa.String(36), nullable=False),
        sa.Column("nonce", sa.String(36), nullable=False),
        sa.Column("code_digest", sa.String(64), nullable=True),
        sa.Column("reset_digest", sa.String(64), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("window_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("send_count", sa.Integer(), nullable=False),
    )


def downgrade():
    raise RuntimeError("Conserva el esquema aditivo al revertir el despliegue.")
