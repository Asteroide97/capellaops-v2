"""Bind employee signup to the specific invitation code issued."""
from alembic import op
import sqlalchemy as sa

revision = "20261224_0052"
down_revision = "20261215_0051"
branch_labels = depends_on = None


def upgrade():
    op.add_column("pending_registrations", sa.Column("invitation_digest", sa.String(64), nullable=True))


def downgrade():
    op.drop_column("pending_registrations", "invitation_digest")
