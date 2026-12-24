"""Per-company roles and explicit active warehouse grants. Empty means none."""
from fastapi import HTTPException
from sqlalchemy import select

from app.models.inventory import Almacen

SPECIALISTS = {
    "comprador": ("inventory", "purchases.prepare", "Compras", "/operacion/compras",
                  "Gestiona proveedores y prepara pedidos para tus almacenes."),
    "supervisor": ("inventory", "reports.read", "Indicadores", "/operacion/indicadores",
                   "Consulta indicadores por almacén sin modificar la operación."),
    "ejecutivo_comercial": ("crm", "crm.sales", "Gestión comercial", "/operacion/comercial",
                            "Gestiona clientes, oportunidades y cotizaciones."),
    "gerente_proyectos": ("pm", "projects.edit", "Proyectos y tareas", "/operacion/proyectos",
                          "Organiza proyectos, fechas y avances del equipo."),
}
WAREHOUSE_ROLES = frozenset({"user", "cajero", "almacenista", "comprador", "supervisor"})
ALL_ROLES = WAREHOUSE_ROLES | set(SPECIALISTS) | {"admin", "owner"}


def assignable_roles(context):
    from app.services.access import can_access_module, permissions_for
    current = permissions_for(context.user, context.empresa, context.membership)
    if "users.manage" not in current:
        return []
    roles = ["admin"] if "admins.manage" in current else []
    def enabled(name):
        return can_access_module(context.user, context.empresa, name)
    if enabled("inventory"):
        roles.extend(["user", "almacenista", "comprador", "supervisor"])
        if enabled("pos"):
            roles.append("cajero")
    if enabled("crm"):
        roles.append("ejecutivo_comercial")
    if enabled("pm"):
        roles.append("gerente_proyectos")
    return roles


def choices(db, company_id):
    return list(db.execute(select(Almacen.id, Almacen.nombre, Almacen.codigo).where(
        Almacen.empresa_id == company_id, Almacen.activo == True
    ).order_by(Almacen.nombre, Almacen.id)).mappings())


def validate_grants(db, context, role, ids):
    if role not in assignable_roles(context):
        raise HTTPException(403, "El rol no está disponible para esta cuenta y este plan.")
    if not ids:
        return []
    if (role not in WAREHOUSE_ROLES or not isinstance(ids, list) or len(ids) > 500
            or any(not isinstance(x, str) or not 0 < len(x) <= 36 for x in ids) or len(set(ids)) != len(ids)):
        raise HTTPException(422, "La selección de almacenes no es válida para este rol.")
    allowed = {w.id for w in choices(db, context.empresa.id)}
    if not set(ids).issubset(allowed):
        raise HTTPException(403, "Selecciona solo almacenes activos de tu empresa.")
    return sorted(ids)


def active_ids(db, context):
    member = context.membership
    ids = member.warehouse_ids
    if (member.role not in WAREHOUSE_ROLES or member.empresa_id != context.empresa.id
            or not member.is_active or not isinstance(ids, list) or not ids
            or len(ids) > 500 or not all(isinstance(x, str) and 0 < len(x) <= 36 for x in ids)):
        return []
    return sorted(db.scalars(select(Almacen.id).where(
        Almacen.id.in_(ids), Almacen.activo == True, Almacen.empresa_id == context.empresa.id
    )).all())


def require_warehouse(db, context, warehouse_id):
    if warehouse_id not in active_ids(db, context):
        raise HTTPException(403, "Ese almacén no está disponible en tu asignación.")
