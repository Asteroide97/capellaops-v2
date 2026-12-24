from datetime import datetime

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.api.deps import TenantContext, get_tenant_context
from app.db.session import get_db
from app.models import EmpresaUsuario
from app.schemas.common import CompanyLimitsSummary, MeResponse, MembershipSummary, UserSummary
from app.services import access
from app.services.staff_roles import active_ids
from app.services.company import company_summary, get_company_plan_limits


router = APIRouter(tags=["users"])


def parse_impersonation_ends_at(raw_value: str | None) -> datetime | None:
    if not raw_value:
        return None
    try:
        return datetime.fromisoformat(raw_value)
    except ValueError:
        return None


@router.get("/me", response_model=MeResponse)
def me(
    context: TenantContext = Depends(get_tenant_context),
    db: Session = Depends(get_db),
) -> MeResponse:
    memberships = db.scalars(
        select(EmpresaUsuario)
        .options(selectinload(EmpresaUsuario.empresa))
        .where(
            EmpresaUsuario.usuario_id == context.user.id,
            EmpresaUsuario.is_active == True,
        )
    ).all()
    limits = get_company_plan_limits(db, context.empresa)

    now = access.utcnow()
    allowed = access.permissions_for(context.user, context.empresa, context.membership, now=now)
    return MeResponse(
        user=UserSummary(
            id=context.user.id,
            email=context.user.email,
            full_name=context.user.full_name,
            is_superadmin=context.user.is_superadmin,
            role=context.membership.role,
        ),
        empresa=company_summary(context.empresa, context.membership, now=now),
        membership=MembershipSummary(
            role=context.membership.role, is_active=context.membership.is_active,
            warehouse_ids=active_ids(db, context) if "stock.read" in allowed else [],
        ),
        empresas=[
            company_summary(membership.empresa, membership, now=now)
            for membership in memberships
            if membership.empresa is not None
        ],
        limits=CompanyLimitsSummary(
            max_usuarios=limits.max_usuarios,
            usuarios_actuales=limits.usuarios_actuales,
            max_almacenes=limits.max_almacenes,
            almacenes_actuales=limits.almacenes_actuales,
            max_facturas_mensuales=limits.max_facturas_mensuales,
            productos_ilimitados=limits.productos_ilimitados,
            ventas_ilimitadas=limits.ventas_ilimitadas,
        ),
        permissions=sorted(allowed),
        modules=access.build_module_payload(context.user, context.empresa, context.membership, now=now),
        impersonation=bool(context.token_payload.get("impersonation")),
        impersonated_by=context.token_payload.get("impersonated_by"),
        impersonation_ends_at=parse_impersonation_ends_at(context.token_payload.get("impersonation_ends_at")),
    )
