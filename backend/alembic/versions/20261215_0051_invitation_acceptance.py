"""Single-use codes for explicit acceptance of pending invitations."""
import sqlalchemy as sa
from alembic import op

revision = "20261215_0051"
down_revision = "20261215_0050"
branch_labels = None
depends_on = None

def upgrade():
    op.add_column("empresa_usuario_invitaciones", sa.Column("code_digest", sa.String(64), nullable=True))
    op.add_column("empresa_usuario_invitaciones", sa.Column("code_expires_at", sa.DateTime(timezone=True), nullable=True))

def downgrade():
    op.drop_column("empresa_usuario_invitaciones", "code_expires_at")
    op.drop_column("empresa_usuario_invitaciones", "code_digest")
