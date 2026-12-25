from datetime import datetime, timezone

from fastapi import HTTPException

from app.core.catalog import ACTIVE_COMPANY_STATUSES, MODULE_DEFINITIONS, PLAN_CATALOG

from app.models import Empresa, EmpresaUsuario, Usuario
from app.models.mixins import utcnow
from app.schemas.module import ModuleItem
from app.services.staff_roles import SPECIALISTS, WAREHOUSE_ROLES


def can_access_company(empresa: Empresa, *, now: datetime | None = None) -> bool:
    if empresa.access_status not in ACTIVE_COMPANY_STATUSES:
        return False
    if empresa.access_status != "trial":
        return True

    end = empresa.trial_ends_at
    if end is None:
        return False
    # SQLite drops tzinfo; trial instants are stored/interpreted as UTC.
    if end.tzinfo is None:
        end = end.replace(tzinfo=timezone.utc)
    current = now if now is not None else utcnow()
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    return end > current


def can_access_module(user: Usuario, empresa: Empresa, module_name: str, *, now: datetime | None = None) -> bool:
    if not user.is_active:
        return False

    if module_name == "superadmin":
        return user.is_superadmin

    if not can_access_company(empresa, now=now):
        return False

    plan_modules = set(PLAN_CATALOG.get(empresa.plan_code, []))
    if module_name not in plan_modules:
        return False

    company_overrides = {module.module_name: module for module in empresa.modules}
    override = company_overrides.get(module_name)
    if override and not override.is_enabled:
        return False

    if module_name == "billing_pending":
        # The queue requires a current membership, see permissions_for().
        return False

    return True


MANAGEMENT_ROLES = frozenset({"owner", "admin"})


def permissions_for(user: Usuario, empresa: Empresa, member: EmpresaUsuario,
                    *, now: datetime | None = None) -> set[str]:
    # The current tenant membership is loaded for each request, not taken from the token.
    now = now if now is not None else utcnow()
    if (not user.is_active or not member.is_active or member.empresa_id != empresa.id
            or member.usuario_id != user.id or not can_access_company(empresa, now=now)):
        return set()
    role = member.role
    inventory = can_access_module(user, empresa, "inventory", now=now)
    pos = can_access_module(user, empresa, "pos", now=now)
    if role in MANAGEMENT_ROLES:
        allowed = {"company.read", "users.manage"}
        if role == "owner":
            allowed.update({"company.edit", "admins.manage"})
        if inventory:
            allowed.add("inventory.manage")
        if pos:
            allowed.add("pos.manage")
        if (pos and empresa.access_status in {"active", "trial"}
                and "billing_pending" in PLAN_CATALOG.get(empresa.plan_code, [])
                and all(m.is_enabled for m in empresa.modules if m.module_name == "billing_pending")):
            allowed.add("billing.queue")
        for module in ("crm", "pm"):
            if can_access_module(user, empresa, module, now=now):
                allowed.add(f"{module}.manage")
        return allowed
    if role in SPECIALISTS:
        module, permission, _, _, _ = SPECIALISTS[role]
        if not can_access_module(user, empresa, module, now=now):
            return set()
        if role not in WAREHOUSE_ROLES:
            return {permission}
    if not inventory or role not in WAREHOUSE_ROLES or (role == "cajero" and not pos):
        return set()
    allowed = {"stock.read"}
    if role == "almacenista":
        allowed.update({"stock.request", "stock.receive"})
    if role in SPECIALISTS:
        allowed.add(SPECIALISTS[role][1])
    if role == "supervisor" and pos:
        allowed.add("reports.sales")
    if role in {"user", "cajero"} and pos:
        allowed.add("pos.sell")
        if role == "cajero":
            allowed.add("pos.own_tickets")
    return allowed


def require_permission(context, action: str) -> None:
    if action not in permissions_for(context.user, context.empresa, context.membership):
        raise HTTPException(status_code=403, detail="Tu cuenta no tiene permiso para esta operación.")


def build_module_payload(user: Usuario, empresa: Empresa, member: EmpresaUsuario, *,
                         now: datetime | None = None) -> list[ModuleItem]:
    modules: list[ModuleItem] = []
    now = now if now is not None else utcnow()
    allowed = permissions_for(user, empresa, member, now=now)
    for name in PLAN_CATALOG.get(empresa.plan_code, []):
        definition = MODULE_DEFINITIONS[name]
        pending = name == "billing_pending"
        enabled = ("billing.queue" if pending else f"{name}.manage") in allowed
        label, route, description = definition["label"], definition["route"], definition["description"]
        if name == "inventory" and "stock.read" in allowed:
            enabled, label, route = True, "Existencias", "/operacion"
            description = "Consulta las existencias disponibles por almacén."
        if member.role in SPECIALISTS:
            target, permission, title, url, detail = SPECIALISTS[member.role]
            if name == target and permission in allowed:
                enabled, label, route, description = True, title, url, detail
        if name == "pos" and "pos.sell" in allowed:
            enabled, label, route = True, "Venta de catálogo", "/operacion/venta"
            description = "Registra ventas de productos a su precio de catálogo."
        if pending:
            label, description = "Solicitudes fiscales", "Bandeja de revisión. El timbrado no está disponible."
        modules.append(ModuleItem(
            name=name, label=label, route=route if enabled else None, description=description,
            enabled=enabled, pending=pending, visible_in_sidebar=enabled, superadmin_only=False,
            reason=None if enabled else "Sin acceso para este rol o estado de la empresa.",
        ))

    if user.is_active and user.is_superadmin:
        definition = MODULE_DEFINITIONS["superadmin"]
        modules.append(
            ModuleItem(
                name="superadmin",
                label=definition["label"],
                route=definition["route"],
                description=definition["description"],
                enabled=True,
                pending=False,
                visible_in_sidebar=True,
                superadmin_only=True,
            )
        )

    return modules
