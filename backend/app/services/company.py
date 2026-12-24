from __future__ import annotations

from dataclasses import dataclass
import re

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.catalog import PLAN_CATALOG
from app.models import Empresa, EmpresaUsuario, Plan
from app.models.inventory import Almacen
from app.schemas.common import EmpresaSummary
from app.services.access import can_access_company, MANAGEMENT_ROLES
from app.models.user import EmpresaUsuarioInvitacion


from app.services.staff_roles import ALL_ROLES

ALLOWED_COMPANY_ROLES = ALL_ROLES
MANAGE_COMPANY_USER_ROLES = {"owner", "admin"}
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
RFC_PATTERN = re.compile(r"^[A-Z&\u00d1]{3,4}\d{6}[A-Z0-9]{3}$")
POSTAL_CODE_PATTERN = re.compile(r"^\d{5}$")


@dataclass
class CompanyPlanLimits:
    max_usuarios: int | None
    usuarios_actuales: int
    max_almacenes: int | None
    almacenes_actuales: int
    max_facturas_mensuales: int | None
    productos_ilimitados: bool
    ventas_ilimitadas: bool


def normalize_company_role(role: str, *, allow_owner: bool = False) -> str:
    normalized = (role or "").strip().lower()
    allowed = ALLOWED_COMPANY_ROLES if allow_owner else (ALLOWED_COMPANY_ROLES - {"owner"})
    if normalized not in allowed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Rol inválido. Usa: {', '.join(sorted(allowed))}.",
        )
    return normalized


def ensure_membership_can_manage_users(membership: EmpresaUsuario) -> None:
    if not membership.is_active or membership.role not in MANAGE_COMPANY_USER_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No tienes permiso para administrar usuarios de la empresa.",
        )


def ensure_membership_can_edit_company_profile(membership: EmpresaUsuario) -> None:
    if not membership.is_active or membership.role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No tienes permiso para editar los datos de la empresa.",
        )


def get_plan_or_raise(db: Session, plan_code: str) -> Plan:
    plan = db.get(Plan, plan_code)
    if not plan:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="El plan actual de la empresa no está configurado correctamente.",
        )
    return plan


def count_active_company_users(db: Session, empresa_id: str) -> int:
    return db.scalar(
        select(func.count(EmpresaUsuario.id)).where(
            EmpresaUsuario.empresa_id == empresa_id,
            EmpresaUsuario.is_active == True,
        )
    ) or 0


def count_active_company_warehouses(db: Session, empresa_id: str) -> int:
    return db.scalar(
        select(func.count(Almacen.id)).where(
            Almacen.empresa_id == empresa_id,
            Almacen.activo == True,
        )
    ) or 0


def get_company_plan_limits(db: Session, empresa: Empresa) -> CompanyPlanLimits:
    plan = get_plan_or_raise(db, empresa.plan_code)
    return CompanyPlanLimits(
        max_usuarios=plan.max_usuarios,
        usuarios_actuales=count_active_company_users(db, empresa.id),
        max_almacenes=plan.max_almacenes,
        almacenes_actuales=count_active_company_warehouses(db, empresa.id),
        # The billing queue prepares requests only. Preserve the stored quotas for future use.
        max_facturas_mensuales=0,
        productos_ilimitados=bool(plan.productos_ilimitados),
        ventas_ilimitadas=bool(plan.ventas_ilimitadas) and "pos" in PLAN_CATALOG.get(empresa.plan_code, ()),
    )


def ensure_within_company_user_limit(db: Session, empresa: Empresa) -> CompanyPlanLimits:
    limits = get_company_plan_limits(db, empresa)
    if limits.max_usuarios is not None and limits.usuarios_actuales >= limits.max_usuarios:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Tu plan permite hasta {limits.max_usuarios} usuarios. Actualiza tu plan para invitar más usuarios.",
        )
    return limits


def ensure_within_company_warehouse_limit(db: Session, empresa: Empresa) -> CompanyPlanLimits:
    limits = get_company_plan_limits(db, empresa)
    if limits.max_almacenes is not None and limits.almacenes_actuales >= limits.max_almacenes:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Tu plan permite hasta {limits.max_almacenes} almacén(es). Actualiza tu plan para agregar más.",
        )
    return limits


def get_pending_invitation_for_company_email(db: Session, empresa_id: str, email: str) -> EmpresaUsuarioInvitacion | None:
    return db.scalar(
        select(EmpresaUsuarioInvitacion).where(
            EmpresaUsuarioInvitacion.empresa_id == empresa_id,
            EmpresaUsuarioInvitacion.email == email,
            EmpresaUsuarioInvitacion.status == "pending",
        )
    )


def normalize_optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


def normalize_company_email(value: str | None) -> str | None:
    normalized = normalize_optional_text(value)
    if not normalized:
        return None
    lowered = normalized.lower()
    if not EMAIL_PATTERN.fullmatch(lowered):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ingresa un email valido.",
        )
    return lowered


def normalize_company_rfc(value: str | None) -> str | None:
    normalized = normalize_optional_text(value)
    if not normalized:
        return None
    compact = normalized.upper().replace(" ", "")
    if not RFC_PATTERN.fullmatch(compact):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ingresa un RFC valido.",
        )
    return compact


def normalize_company_postal_code(value: str | None) -> str | None:
    normalized = normalize_optional_text(value)
    if not normalized:
        return None
    compact = normalized.replace(" ", "")
    if not POSTAL_CODE_PATTERN.fullmatch(compact):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ingresa un codigo postal valido.",
        )
    return compact

def company_summary(empresa: Empresa, membership: EmpresaUsuario, *, now=None) -> EmpresaSummary:
    summary = EmpresaSummary(
        id=empresa.id, name=empresa.name, slug=empresa.slug, nombre_comercial=empresa.nombre_comercial,
        logo_url=empresa.logo_url, plan_code=empresa.plan_code, access_status=empresa.access_status,
        trial_ends_at=empresa.trial_ends_at, is_trial=empresa.access_status == "trial",
    )
    if (membership.empresa_id == empresa.id and membership.is_active and membership.role in MANAGEMENT_ROLES
            and can_access_company(empresa, now=now)):
        for field in ("razon_social", "rfc", "giro", "telefono", "email_contacto", "sitio_web",
                      "pais", "estado", "ciudad", "codigo_postal", "direccion"):
            setattr(summary, field, getattr(empresa, field))
    return summary
