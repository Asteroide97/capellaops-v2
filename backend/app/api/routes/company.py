from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.api.deps import TenantContext, get_tenant_context
from app.services.access import require_permission
from app.api.routes.invitations import lock_company
from app.services.staff_roles import ALL_ROLES, assignable_roles, choices, validate_grants
from app.db.session import get_db
from app.models import AuditLog, EmpresaUsuario, Usuario
from app.models.user import EmpresaUsuarioInvitacion
from app.schemas.common import CompanyLimitsSummary
from app.schemas.company import (
    CompanyLogoDeleteResponse,
    CompanyLogoUploadResponse,
    CompanyProfileResponse,
    CompanyProfileUpdateRequest,
    CompanyUserDeactivateResponse,
    CompanyUserInviteRequest,
    CompanyUserInviteResponse,
    CompanyUserItem,
    CompanyUsersListResponse,
    CompanyUserUpdateRequest,
)
from app.services.company import (
    ensure_membership_can_manage_users,
    ensure_membership_can_edit_company_profile,
    ensure_within_company_user_limit,
    get_company_plan_limits,
    get_pending_invitation_for_company_email,
    normalize_company_email,
    normalize_company_postal_code,
    normalize_company_rfc,
    normalize_optional_text,
    normalize_company_role,
)
from app.services.storage import StorageConfigurationError, upload_company_logo


router = APIRouter(prefix="/company", tags=["company"])


def normalize_email(email: str) -> str:
    return email.strip().lower()


def build_limits_summary(db: Session, empresa) -> CompanyLimitsSummary:
    limits = get_company_plan_limits(db, empresa)
    return CompanyLimitsSummary(
        max_usuarios=limits.max_usuarios,
        usuarios_actuales=limits.usuarios_actuales,
        max_almacenes=limits.max_almacenes,
        almacenes_actuales=limits.almacenes_actuales,
        max_facturas_mensuales=limits.max_facturas_mensuales,
        productos_ilimitados=limits.productos_ilimitados,
        ventas_ilimitadas=limits.ventas_ilimitadas,
    )


def build_membership_item(membership: EmpresaUsuario) -> CompanyUserItem:
    user = membership.usuario
    return CompanyUserItem(
        id=membership.id,
        kind="member",
        usuario_id=user.id if user else None,
        email=user.email if user else "",
        full_name=user.full_name if user else None,
        role=membership.role,
        warehouse_ids=membership.warehouse_ids or [],
        status="active" if membership.is_active and user and user.is_active else "inactive",
        is_active=bool(membership.is_active and user and user.is_active),
        last_login_at=user.last_login_at if user else None,
        created_at=membership.created_at,
    )


def build_invitation_item(invitation: EmpresaUsuarioInvitacion) -> CompanyUserItem:
    return CompanyUserItem(
        id=invitation.id,
        kind="invitation",
        usuario_id=invitation.linked_user_id,
        email=invitation.email,
        full_name=invitation.full_name,
        role=invitation.role,
        warehouse_ids=invitation.warehouse_ids or [],
        status=invitation.status,
        is_active=False,
        last_login_at=invitation.linked_user.last_login_at if invitation.linked_user else None,
        invited_by_user_id=invitation.invited_by_user_id,
        created_at=invitation.created_at,
    )


def build_company_profile(empresa) -> CompanyProfileResponse:
    return CompanyProfileResponse(
        id=empresa.id,
        name=empresa.name,
        slug=empresa.slug,
        nombre_comercial=empresa.nombre_comercial,
        razon_social=empresa.razon_social,
        rfc=empresa.rfc,
        email_contacto=empresa.email_contacto,
        telefono=empresa.telefono,
        sitio_web=empresa.sitio_web,
        direccion=empresa.direccion,
        ciudad=empresa.ciudad,
        estado=empresa.estado,
        pais=empresa.pais,
        codigo_postal=empresa.codigo_postal,
        logo_url=empresa.logo_url,
    )


def get_company_user_membership(
    db: Session,
    *,
    empresa_id: str,
    membership_id: str,
) -> EmpresaUsuario:
    membership = db.scalar(
        select(EmpresaUsuario)
        .options(selectinload(EmpresaUsuario.usuario))
        .with_hint(EmpresaUsuario, "WITH (UPDLOCK, HOLDLOCK)", dialect_name="mssql")
        .with_for_update().execution_options(populate_existing=True)
        .where(
            EmpresaUsuario.id == membership_id,
            EmpresaUsuario.empresa_id == empresa_id,
        )
    )
    if not membership or membership.usuario is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario de empresa no encontrado.")
    return membership


@router.get("/profile", response_model=CompanyProfileResponse)
def get_company_profile(
    context: TenantContext = Depends(get_tenant_context),
) -> CompanyProfileResponse:
    require_permission(context, "company.read")
    return build_company_profile(context.empresa)


@router.put("/profile", response_model=CompanyProfileResponse)
def update_company_profile(
    payload: CompanyProfileUpdateRequest,
    request: Request,
    context: TenantContext = Depends(get_tenant_context),
    db: Session = Depends(get_db),
) -> CompanyProfileResponse:
    require_permission(context, "company.edit")
    ensure_membership_can_edit_company_profile(context.membership)
    empresa = context.empresa

    empresa.nombre_comercial = normalize_optional_text(payload.nombre_comercial)
    empresa.razon_social = normalize_optional_text(payload.razon_social)
    empresa.rfc = normalize_company_rfc(payload.rfc)
    empresa.email_contacto = normalize_company_email(payload.email_contacto)
    empresa.telefono = normalize_optional_text(payload.telefono)
    empresa.sitio_web = normalize_optional_text(payload.sitio_web)
    empresa.direccion = normalize_optional_text(payload.direccion)
    empresa.ciudad = normalize_optional_text(payload.ciudad)
    empresa.estado = normalize_optional_text(payload.estado)
    empresa.pais = normalize_optional_text(payload.pais)
    empresa.codigo_postal = normalize_company_postal_code(payload.codigo_postal)

    db.add(
        AuditLog(
            empresa_id=empresa.id,
            usuario_id=context.user.id,
            action="company.profile.update",
            entity_name="empresa",
            entity_id=empresa.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={
                "nombre_comercial": empresa.nombre_comercial,
                "rfc": empresa.rfc,
                "logo_configurado": bool(empresa.logo_url),
            },
        )
    )
    db.commit()
    db.refresh(empresa)
    return build_company_profile(empresa)


@router.post("/logo-upload", response_model=CompanyLogoUploadResponse, status_code=status.HTTP_201_CREATED)
async def upload_company_logo_endpoint(
    request: Request,
    file: UploadFile = File(...),
    context: TenantContext = Depends(get_tenant_context),
    db: Session = Depends(get_db),
) -> CompanyLogoUploadResponse:
    require_permission(context, "company.edit")
    ensure_membership_can_edit_company_profile(context.membership)
    try:
        upload = await upload_company_logo(file, context.empresa.id)
    except StorageConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc
    finally:
        await file.close()

    context.empresa.logo_url = upload.logo_url
    context.empresa.logo_blob_path = upload.blob_path
    db.add(
        AuditLog(
            empresa_id=context.empresa.id,
            usuario_id=context.user.id,
            action="company.logo.upload",
            entity_name="empresa",
            entity_id=context.empresa.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={"logo_url": upload.logo_url, "blob_path": upload.blob_path},
        )
    )
    db.add(context.empresa)
    db.commit()
    db.refresh(context.empresa)

    return CompanyLogoUploadResponse(
        logo_url=upload.logo_url,
        filename=upload.filename,
        content_type=upload.content_type,
        size_bytes=upload.size_bytes,
    )


@router.delete("/logo", response_model=CompanyLogoDeleteResponse)
def delete_company_logo(
    request: Request,
    context: TenantContext = Depends(get_tenant_context),
    db: Session = Depends(get_db),
) -> CompanyLogoDeleteResponse:
    require_permission(context, "company.edit")
    ensure_membership_can_edit_company_profile(context.membership)
    context.empresa.logo_url = None
    context.empresa.logo_blob_path = None
    db.add(
        AuditLog(
            empresa_id=context.empresa.id,
            usuario_id=context.user.id,
            action="company.logo.delete",
            entity_name="empresa",
            entity_id=context.empresa.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={"logo_configurado": False},
        )
    )
    db.commit()
    db.refresh(context.empresa)
    return CompanyLogoDeleteResponse(
        ok=True,
        message="Logo eliminado correctamente.",
        logo_url=context.empresa.logo_url,
    )


def check_user_change(context: TenantContext, target: EmpresaUsuario | None, role: str | None) -> None:
    if target is not None:
        if target.empresa_id != context.empresa.id or target.usuario_id == context.user.id or target.role == "owner":
            raise HTTPException(status_code=403, detail="No puedes modificar esta cuenta.")
        if target.role not in ALL_ROLES:
            raise HTTPException(status_code=403, detail="Este rol requiere revisión.")
    if role == "admin" or (target is not None and target.role == "admin"):
        require_permission(context, "admins.manage")


def user_management_context(context: TenantContext = Depends(get_tenant_context)) -> TenantContext:
    require_permission(context, "users.manage")
    return context


@router.get("/users", response_model=CompanyUsersListResponse)
def list_company_users(
    context: TenantContext = Depends(user_management_context),
    db: Session = Depends(get_db),
) -> CompanyUsersListResponse:
    require_permission(context, "users.manage")
    ensure_membership_can_manage_users(context.membership)
    memberships = db.scalars(
        select(EmpresaUsuario)
        .options(selectinload(EmpresaUsuario.usuario))
        .where(EmpresaUsuario.empresa_id == context.empresa.id)
    ).all()
    invitations = db.scalars(
        select(EmpresaUsuarioInvitacion)
        .options(selectinload(EmpresaUsuarioInvitacion.linked_user))
        .where(
            EmpresaUsuarioInvitacion.empresa_id == context.empresa.id,
            EmpresaUsuarioInvitacion.status == "pending",
        )
    ).all()

    items = [build_membership_item(item) for item in memberships if item.usuario is not None]
    items.extend(build_invitation_item(item) for item in invitations)
    items.sort(key=lambda item: (item.kind != "member", item.role != "owner", item.email.lower()))

    return CompanyUsersListResponse(
        warehouses=choices(db, context.empresa.id) if "user" in assignable_roles(context) else [],
        assignable_roles=assignable_roles(context),
        empresa_id=context.empresa.id,
        empresa_nombre=context.empresa.name,
        plan_code=context.empresa.plan_code,
        limits=build_limits_summary(db, context.empresa),
        items=items,
    )


@router.get("/users/{membership_id}/history")
def membership_history(membership_id: str, context: TenantContext = Depends(user_management_context),
                       db: Session = Depends(get_db)):
    require_permission(context, "users.manage")
    ensure_membership_can_manage_users(context.membership)
    target = db.scalar(select(EmpresaUsuario).where(
        EmpresaUsuario.id == membership_id, EmpresaUsuario.empresa_id == context.empresa.id))
    if target is None:
        raise HTTPException(404, "Usuario de empresa no encontrado.")
    check_user_change(context, target, None)
    records = db.scalars(select(AuditLog).where(
        AuditLog.empresa_id == context.empresa.id, AuditLog.entity_name == "empresa_usuario",
        AuditLog.entity_id == target.id, AuditLog.action.in_((
            "company.user.link_existing", "company.user.update", "company.user.deactivate",
            "company.user.reactivate")),
    ).order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(20))
    result = []
    for row in records:
        data = row.metadata_json or {}
        result.append({
            "at": row.created_at, "action": row.action,
            "role": data.get("role"), "previous_role": data.get("previous_role"),
            "warehouse_ids": data.get("warehouse_ids"),
            "previous_warehouse_ids": data.get("previous_warehouse_ids"),
            "active": data.get("is_active"),
        })
    return result


@router.post("/users/invite", response_model=CompanyUserInviteResponse)
def invite_company_user(
    payload: CompanyUserInviteRequest,
    request: Request,
    context: TenantContext = Depends(user_management_context),
    db: Session = Depends(get_db),
) -> CompanyUserInviteResponse:
    require_permission(context, "users.manage")
    ensure_membership_can_manage_users(context.membership)
    lock_company(db, context.empresa.id)
    db.refresh(context.membership)
    require_permission(context, "users.manage")
    email = normalize_email(payload.email)
    role = normalize_company_role(payload.role)
    full_name = payload.full_name.strip() if payload.full_name else None

    existing_membership = db.scalar(
        select(EmpresaUsuario)
        .join(Usuario, EmpresaUsuario.usuario_id == Usuario.id)
        .options(selectinload(EmpresaUsuario.usuario))
        .where(
            EmpresaUsuario.empresa_id == context.empresa.id,
            Usuario.email == email,
        )
    )
    check_user_change(context, existing_membership, role)
    grants = validate_grants(db, context, role, payload.warehouse_ids)
    if existing_membership and existing_membership.usuario is not None and existing_membership.is_active:
        return CompanyUserInviteResponse(
            status="already_member",
            message="Ese correo ya pertenece a esta empresa.",
            item=build_membership_item(existing_membership),
            limits=build_limits_summary(db, context.empresa),
        )

    pending_invitation = get_pending_invitation_for_company_email(db, context.empresa.id, email)
    if pending_invitation:
        check_user_change(context, None, pending_invitation.role)
        if role != pending_invitation.role or sorted(pending_invitation.warehouse_ids or []) != grants:
            raise HTTPException(409, "La invitación tiene otros permisos. Cancélala antes de cambiar el acceso.")
        return CompanyUserInviteResponse(
            status="invited",
            message="Ya hay una invitación pendiente. Genera un código y compártelo con la persona invitada.",
            item=build_invitation_item(pending_invitation),
            limits=build_limits_summary(db, context.empresa),
        )

    ensure_within_company_user_limit(db, context.empresa)
    existing_user = db.scalar(select(Usuario).where(Usuario.email == email))

    if existing_membership and existing_membership.usuario is not None and not existing_membership.is_active:
        existing_membership.is_active = True
        existing_membership.role = role
        existing_membership.warehouse_ids = grants
        db.add(
            AuditLog(
                empresa_id=context.empresa.id,
                usuario_id=context.user.id,
                action="company.user.reactivate",
                entity_name="empresa_usuario",
                entity_id=existing_membership.id,
                ip_address=request.client.host if request.client else None,
                metadata_json={"email": email, "role": role, "warehouse_ids": grants},
            )
        )
        db.commit()
        db.refresh(existing_membership)
        return CompanyUserInviteResponse(
            status="linked_existing_user",
            message="El usuario existente fue reactivado y vinculado a la empresa.",
            item=build_membership_item(existing_membership),
            limits=build_limits_summary(db, context.empresa),
        )

    if existing_user:
        membership = EmpresaUsuario(
            empresa_id=context.empresa.id,
            usuario_id=existing_user.id,
            role=role,
            warehouse_ids=grants,
            is_active=True,
        )
        db.add(membership)
        db.flush()
        db.add(
            AuditLog(
                empresa_id=context.empresa.id,
                usuario_id=context.user.id,
                action="company.user.link_existing",
                entity_name="empresa_usuario",
                entity_id=membership.id,
                ip_address=request.client.host if request.client else None,
                metadata_json={"email": email, "role": role, "warehouse_ids": grants},
            )
        )
        db.commit()
        db.refresh(membership)
        db.refresh(existing_user)
        membership.usuario = existing_user
        return CompanyUserInviteResponse(
            status="linked_existing_user",
            message="El usuario existente fue vinculado a la empresa.",
            item=build_membership_item(membership),
            limits=build_limits_summary(db, context.empresa),
        )

    invitation = EmpresaUsuarioInvitacion(
        empresa_id=context.empresa.id,
        email=email,
        full_name=full_name,
        role=role,
        warehouse_ids=grants,
        status="pending",
        invited_by_user_id=context.user.id,
    )
    db.add(invitation)
    db.flush()
    db.add(
        AuditLog(
            empresa_id=context.empresa.id,
            usuario_id=context.user.id,
            action="company.user.invite",
            entity_name="empresa_usuario_invitacion",
            entity_id=invitation.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={"email": email, "role": role, "warehouse_ids": grants},
        )
    )
    db.commit()
    db.refresh(invitation)
    return CompanyUserInviteResponse(
        status="invited",
        message="Invitación guardada. Genera un código en Invitaciones pendientes y entrégalo a la persona invitada.",
        item=build_invitation_item(invitation),
        limits=build_limits_summary(db, context.empresa),
    )


@router.patch("/users/{membership_id}", response_model=CompanyUserDeactivateResponse)
def update_company_user(
    membership_id: str,
    payload: CompanyUserUpdateRequest,
    request: Request,
    context: TenantContext = Depends(user_management_context),
    db: Session = Depends(get_db),
) -> CompanyUserDeactivateResponse:
    require_permission(context, "users.manage")
    ensure_membership_can_manage_users(context.membership)
    lock_company(db, context.empresa.id)
    db.refresh(context.membership)
    require_permission(context, "users.manage")
    membership = get_company_user_membership(db, empresa_id=context.empresa.id, membership_id=membership_id)

    if membership.role == "owner":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="El usuario owner no se puede modificar desde esta operacion.",
        )

    requested_role = normalize_company_role(payload.role) if payload.role is not None else None
    check_user_change(context, membership, requested_role)
    old_role = membership.role
    old_grants = membership.warehouse_ids or []
    next_role = requested_role or old_role
    if requested_role or payload.is_active or "warehouse_ids" in payload.model_fields_set:
        ids = payload.warehouse_ids if "warehouse_ids" in payload.model_fields_set else (
            old_grants if old_role == next_role and membership.is_active else []
        )
        membership.warehouse_ids = validate_grants(db, context, next_role, ids)
    membership.role = next_role
    if payload.is_active is False:
        membership.warehouse_ids = []
    if payload.is_active is not None:
        if payload.is_active and not membership.is_active:
            ensure_within_company_user_limit(db, context.empresa)
        membership.is_active = payload.is_active

    db.add(
        AuditLog(
            empresa_id=context.empresa.id,
            usuario_id=context.user.id,
            action="company.user.update",
            entity_name="empresa_usuario",
            entity_id=membership.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={"role": membership.role, "is_active": membership.is_active,
                           "previous_role": old_role, "previous_warehouse_ids": old_grants,
                           "warehouse_ids": membership.warehouse_ids or []},
        )
    )
    db.commit()
    db.refresh(membership)

    return CompanyUserDeactivateResponse(
        ok=True,
        message="Usuario de empresa actualizado.",
        item=build_membership_item(membership),
        limits=build_limits_summary(db, context.empresa),
    )


@router.post("/users/{membership_id}/deactivate", response_model=CompanyUserDeactivateResponse)
def deactivate_company_user(
    membership_id: str,
    request: Request,
    context: TenantContext = Depends(user_management_context),
    db: Session = Depends(get_db),
) -> CompanyUserDeactivateResponse:
    require_permission(context, "users.manage")
    ensure_membership_can_manage_users(context.membership)
    lock_company(db, context.empresa.id)
    db.refresh(context.membership)
    require_permission(context, "users.manage")
    membership = get_company_user_membership(db, empresa_id=context.empresa.id, membership_id=membership_id)

    if membership.role == "owner":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="No puedes desactivar al owner de la empresa.",
        )

    check_user_change(context, membership, None)
    if not membership.is_active:
        return CompanyUserDeactivateResponse(
            ok=True,
            message="El usuario ya estaba desactivado.",
            item=build_membership_item(membership),
            limits=build_limits_summary(db, context.empresa),
        )

    membership.is_active = False
    membership.warehouse_ids = []
    db.add(
        AuditLog(
            empresa_id=context.empresa.id,
            usuario_id=context.user.id,
            action="company.user.deactivate",
            entity_name="empresa_usuario",
            entity_id=membership.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={"role": membership.role, "email": membership.usuario.email},
        )
    )
    db.commit()
    db.refresh(membership)

    return CompanyUserDeactivateResponse(
        ok=True,
        message="Usuario desactivado correctamente.",
        item=build_membership_item(membership),
        limits=build_limits_summary(db, context.empresa),
    )
