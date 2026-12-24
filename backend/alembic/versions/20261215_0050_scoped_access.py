"""Scope warehouse access per tenant membership. Existing grants start empty."""
import sqlalchemy as sa
from alembic import op

revision = "20261215_0050"
down_revision = "20261006_0049"
branch_labels = None
depends_on = None

def upgrade():
    for table in ("empresa_usuarios", "empresa_usuario_invitaciones"):
        op.add_column(table, sa.Column("warehouse_ids", sa.JSON(), nullable=True))
    op.add_column("requisiciones", sa.Column("almacen_solicitante_id", sa.String(36), nullable=True))

def downgrade():
    op.drop_column("requisiciones", "almacen_solicitante_id")
    for table in ("empresa_usuario_invitaciones", "empresa_usuarios"):
        op.drop_column(table, "warehouse_ids")
