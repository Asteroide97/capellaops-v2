"""Explicit CRM client ownership. Existing portfolios require manual assignment."""
from alembic import op
import sqlalchemy as sa

revision = "20261225_0054"
down_revision = "20261225_0053"
branch_labels = depends_on = None


def upgrade():
    if op.get_bind().dialect.name == "sqlite":
        op.execute("ALTER TABLE crm_clientes ADD COLUMN ejecutivo_user_id VARCHAR(36) NULL "
                   "CONSTRAINT fk_crm_cliente_ejecutivo REFERENCES usuarios(id)")
    else:
        op.add_column("crm_clientes", sa.Column("ejecutivo_user_id", sa.String(36), nullable=True))
        op.create_foreign_key("fk_crm_cliente_ejecutivo", "crm_clientes", "usuarios",
                              ["ejecutivo_user_id"], ["id"])
    op.create_index("ix_crm_cliente_empresa_ejecutivo", "crm_clientes", ["empresa_id", "ejecutivo_user_id"])


def downgrade():
    raise RuntimeError("Preserva las asignaciones. Para revertir la aplicación conserva el esquema aditivo.")
