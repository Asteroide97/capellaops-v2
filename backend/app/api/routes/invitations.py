"""Consent for pending invitations. Send the one-time code outside the application."""
from datetime import datetime, timedelta, timezone
import hashlib
import secrets

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, SecretStr
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import TenantContext, get_tenant_context, get_current_user, get_token_payload
from app.db.session import get_db, reserve_sqlite_writer
from app.models import AuditLog, Empresa, EmpresaUsuario, Usuario
from app.models.user import EmpresaUsuarioInvitacion as Invitation
from app.services.access import require_permission
from app.services.company import ensure_within_company_user_limit
from app.services.staff_roles import validate_grants

router = APIRouter(prefix="/company/invitations", tags=["company"])
INVALID = "El código no está disponible para tu cuenta. Solicita uno nuevo al administrador."


class AcceptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    invitation_token: SecretStr


def locked(db, model, *criteria):
    return db.scalar(select(model).where(*criteria)
        .with_hint(model, "WITH (UPDLOCK, HOLDLOCK)", dialect_name="mssql")
        .with_for_update().execution_options(populate_existing=True))


def lock_company(db, company_id):
    reserve_sqlite_writer(db)
    company = locked(db, Empresa, Empresa.id == company_id)
    if not company:
        raise HTTPException(404, "Empresa no disponible.")
    return company


def check_manager(ctx, invitation):
    require_permission(ctx, "users.manage")
    if invitation.role == "admin":
        require_permission(ctx, "admins.manage")


def audit(db, request, person, item, action):
    db.add(AuditLog(empresa_id=item.empresa_id, usuario_id=person.id, action="company.invitation." + action,
        entity_name="empresa_usuario_invitacion", entity_id=item.id,
        ip_address=request.client.host if request.client else None,
        metadata_json={"role": item.role, "warehouse_ids": item.warehouse_ids or []}))


def manage(db, ctx, key):
    require_permission(ctx, "users.manage")
    if ctx.token_payload.get("impersonation"):
        raise HTTPException(403, "Se requiere una sesión propia.")
    lock_company(db, ctx.empresa.id)
    db.refresh(ctx.membership)
    require_permission(ctx, "users.manage")
    item = locked(db, Invitation, Invitation.id == key, Invitation.empresa_id == ctx.empresa.id,
                  Invitation.status == "pending")
    if not item:
        raise HTTPException(404, "Invitación no disponible.")
    check_manager(ctx, item)
    return item


@router.post("/{invitation_id}/code")
def issue_code(invitation_id: str, request: Request, response: Response,
               context: TenantContext = Depends(get_tenant_context), db: Session = Depends(get_db)):
    item = manage(db, context, invitation_id)
    validate_grants(db, context, item.role, item.warehouse_ids or [])
    ensure_within_company_user_limit(db, context.empresa)
    code = secrets.token_urlsafe(24)
    expiry = datetime.now(timezone.utc) + timedelta(hours=48)
    item.code_digest = hashlib.sha256(code.encode()).hexdigest()
    item.code_expires_at = expiry
    item.invited_by_user_id = context.user.id
    audit(db, request, context.user, item, "issue")
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"code": code, "expires_at": expiry}


@router.post("/{invitation_id}/cancel")
def cancel(invitation_id: str, request: Request, context: TenantContext = Depends(get_tenant_context),
           db: Session = Depends(get_db)):
    item = manage(db, context, invitation_id)
    item.status = "cancelled"
    item.code_digest = item.code_expires_at = None
    audit(db, request, context.user, item, "cancel")
    db.commit()
    return {"ok": True}


@router.post("/accept")
def accept(payload: AcceptRequest, request: Request, token: dict = Depends(get_token_payload),
           user: Usuario = Depends(get_current_user), db: Session = Depends(get_db)):
    if token.get("impersonation") or not user.is_active or not (user.email_verified_at or user.phone_verified_at):
        raise HTTPException(403, "Inicia sesión con tu propia cuenta verificada.")
    company, item, grants = resolve_invitation(db, user.email, payload.invitation_token, user.id)
    attach_member(db, request, user, item, grants)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "La membresía ya cambió. Actualiza tu sesión.") from None
    return {"empresa_id": company.id, "role": item.role}


def code_digest(invitation_token):
    code = invitation_token.get_secret_value().strip()
    if len(code) != 32:
        raise HTTPException(400, INVALID)
    return hashlib.sha256(code.encode()).hexdigest()


def resolve_invitation(db, email, invitation_token, user_id=None):
    digest = code_digest(invitation_token)
    valid = (Invitation.status == "pending", Invitation.email == email.strip().lower(),
             Invitation.code_digest == digest)
    reserve_sqlite_writer(db)
    company_id = db.scalar(select(Invitation.empresa_id).where(*valid))
    if not company_id:
        raise HTTPException(400, INVALID)
    company = lock_company(db, company_id)
    item = locked(db, Invitation, Invitation.empresa_id == company.id, *valid)
    if not item or not item.code_expires_at or item.invited_by_user_id == user_id:
        raise HTTPException(400, INVALID)
    expiry = item.code_expires_at
    if (expiry if expiry.tzinfo else expiry.replace(tzinfo=timezone.utc)) <= datetime.now(timezone.utc):
        raise HTTPException(400, INVALID)
    issuer = db.get(Usuario, item.invited_by_user_id)
    member = locked(db, EmpresaUsuario, EmpresaUsuario.empresa_id == company.id,
                    EmpresaUsuario.usuario_id == item.invited_by_user_id)
    if not issuer or not member:
        raise HTTPException(403, "Solicita otra invitación al administrador.")
    manager = TenantContext(user=issuer, empresa=company, membership=member, token_payload={})
    check_manager(manager, item)
    grants = validate_grants(db, manager, item.role, item.warehouse_ids or [])
    ensure_within_company_user_limit(db, company)
    return company, item, grants


def attach_member(db, request, user, item, grants):
    company_id = item.empresa_id
    if locked(db, EmpresaUsuario, EmpresaUsuario.empresa_id == company_id, EmpresaUsuario.usuario_id == user.id):
        raise HTTPException(409, "Ya existe una membresía. Pide al administrador que revise tu acceso.")
    membership = EmpresaUsuario(empresa_id=company_id, usuario_id=user.id, role=item.role,
                                warehouse_ids=grants, is_active=True)
    db.add(membership)
    item.status = "accepted"
    item.linked_user_id = user.id
    item.code_digest = item.code_expires_at = None
    audit(db, request, user, item, "accept")
    return membership
