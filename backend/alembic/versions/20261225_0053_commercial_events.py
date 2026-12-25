"""Append anonymous commercial measurements without changing existing tables."""
import sqlalchemy as sa
from alembic import op

revision = "20261225_0053"
down_revision = "20261224_0052"
branch_labels = depends_on = None

def upgrade():
    op.create_table(
        "commercial_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("event", sa.String(24), nullable=False),
        sa.Column("path", sa.String(24), nullable=False),
        sa.Column("campaign", sa.String(80), nullable=False),
        sa.Column("plan", sa.String(12), nullable=False),
        sa.Column("period", sa.String(8), nullable=False),
    )
    op.create_index("ix_commercial_created", "commercial_events", ["created_at"])

def downgrade():
    raise RuntimeError("Preserve commercial history. Roll back application code only.")
