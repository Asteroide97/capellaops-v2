import logging
import hmac
import re
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.api.routes import invitations
from app.core.catalog import ALLOWED_PLAN_CODES, PLAN_CATALOG
from app.core.config import get_settings
from app.core.security import (
    create_access_token,
    generate_secret_token,
    get_password_hash,
    hash_secret_token,
    verify_password,
)
from app.db.session import get_db, reserve_sqlite_writer
from app.models import AuditLog, Empresa, EmpresaUsuario, PasswordResetToken, PendingRegistration, Plan, Usuario
from app.schemas.auth import (
    EmployeeStartRequest,
    EmployeeVerifyRequest,
    LoginRequest,
    PasswordResetCompleteRequest,
    PasswordResetCompleteResponse,
    PasswordResetGenericResponse,
    PasswordResetStartRequest,
    PasswordResetVerifyRequest,
    PasswordResetVerifyResponse,
    RegisterStartRequest,
    RegisterStartResponse,
    RegisterVerifyRequest,
    TokenResponse,
)
from app.schemas.common import MembershipSummary, UserSummary
from app.services.company import company_summary
from app.services.phone import PhoneValidationError, normalize_phone_e164
from app.services.recaptcha import (
    RecaptchaConfigurationError,
    RecaptchaServiceError,
    RecaptchaValidationError,
    verify_recaptcha_token,
)
from app.services.seed import build_company_modules
from app.services import email_verification as mail


router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)
PASSWORD_RESET_TOKEN_TTL_MINUTES = 15
PASSWORD_RESET_START_MESSAGE = "Si los datos coinciden, recibirás un código por correo."
PASSWORD_RESET_VERIFY_ERROR_MESSAGE = "No se pudo verificar el código. Revisa los datos y el último correo."


def slugify(value: str) -> str:
    value = value.lower().strip()
    value = re.sub(r"[^a-z0-9]+", "-", value)
    value = re.sub(r"-{2,}", "-", value).strip("-")
    return value or "empresa"


def normalize_email(email: str) -> str:
    return email.strip().lower()


def normalize_optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


def ensure_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def build_unique_slug(db: Session, company_name: str) -> str:
    base_slug = slugify(company_name)
    slug = base_slug
    counter = 2
    while db.scalar(select(Empresa.id).where(Empresa.slug == slug)):
        slug = f"{base_slug}-{counter}"
        counter += 1
    return slug


def ensure_valid_plan_code(plan_code: str) -> str:
    normalized = plan_code.strip().lower()
    if normalized not in ALLOWED_PLAN_CODES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"plan_code invalido. Usa: {', '.join(sorted(ALLOWED_PLAN_CODES))}.",
        )
    return normalized


def ensure_plan_seeded(db: Session, plan_code: str) -> Plan:
    plan = db.get(Plan, plan_code)
    if not plan:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Los planes no estan inicializados. Ejecuta el seed primero.",
        )
    return plan


def reset_user(db, email, phone):
    user = db.scalar(select(Usuario).where(Usuario.email == normalize_email(email)))
    if not user or not user.is_active:
        return None
    if user.email_verified_at:
        return user
    # A historical phone check is not evidence of control of the saved address.
    if not phone or not user.phone_e164:
        return None
    try:
        number = normalize_phone_e164(phone)["phone_e164"]
    except PhoneValidationError:
        return None
    return user if number == user.phone_e164 else None


def invalidate_password_reset_tokens(db: Session, user_id: str, now: datetime) -> None:
    tokens = db.scalars(
        select(PasswordResetToken).where(
            PasswordResetToken.usuario_id == user_id,
            PasswordResetToken.used_at.is_(None),
        )
    ).all()
    for token in tokens:
        token.used_at = now


def build_token_response(user: Usuario, empresa: Empresa, membership: EmpresaUsuario) -> TokenResponse:
    access_token = create_access_token(
        subject=user.id,
        empresa_id=empresa.id,
        extra_claims={"email": user.email},
    )
    return TokenResponse(
        access_token=access_token,
        token_type="bearer",
        user=UserSummary(
            id=user.id,
            email=user.email,
            full_name=user.full_name,
            is_superadmin=user.is_superadmin,
            role=membership.role,
        ),
        empresa=company_summary(empresa, membership),
        membership=MembershipSummary(role=membership.role, is_active=membership.is_active),
    )


@router.post("/register/start", response_model=RegisterStartResponse)
def register_start(
    payload: RegisterStartRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> RegisterStartResponse:
    return _start_registration(payload, request, db)


@router.post("/employee/start", response_model=RegisterStartResponse)
def employee_start(payload: EmployeeStartRequest, request: Request, db: Session = Depends(get_db)):
    return _start_registration(payload, request, db)


def _start_registration(payload, request, db):
    settings = get_settings()
    employee = isinstance(payload, EmployeeStartRequest)
    plan_code = None if employee else ensure_valid_plan_code(payload.plan_code)
    email = normalize_email(payload.email)

    try:
        verify_recaptcha_token(
            payload.recaptcha_token,
            remote_ip=request.client.host if request.client else None,
            expected_action="register_start",
        )
    except RecaptchaValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except RecaptchaConfigurationError as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)) from exc
    except RecaptchaServiceError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc

    digest = None
    if employee:
        company, item, _ = invitations.resolve_invitation(db, email, payload.invitation_token)
        digest, plan_code, company_name = item.code_digest, company.plan_code, company.name
        # Release invitation locks before delivery. Verify again at acceptance.
        db.rollback()
    else:
        company_name = payload.empresa_nombre.strip()

    existing_user_by_email = db.scalar(select(Usuario.id).where(Usuario.email == email))
    if existing_user_by_email:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe un usuario con ese correo.",
        )

    ensure_plan_seeded(db, plan_code)
    reserve_sqlite_writer(db)
    pending = invitations.locked(db, PendingRegistration, PendingRegistration.email == email)
    if pending is None:
        pending = PendingRegistration(email=email)
        db.add(pending)
    # A resend always replaces the previous session, including a change of invitation.
    pending.id = str(uuid4())
    pending.empresa_nombre = company_name
    for field in ("empresa_razon_social", "empresa_rfc", "empresa_giro", "empresa_telefono",
                  "empresa_pais", "empresa_estado", "empresa_ciudad", "empresa_direccion"):
        setattr(pending, field, None if employee else normalize_optional_text(getattr(payload, field)))
    pending.empresa_email_contacto = (
        normalize_email(payload.empresa_email_contacto) if not employee and payload.empresa_email_contacto else None
    )
    pending.nombre_completo = payload.nombre_completo.strip()
    pending.country_code = pending.phone_number = pending.phone_e164 = None
    # The employee sets a password only when presenting the emailed code.
    pending.password_hash = "!" if employee else get_password_hash(payload.password)
    pending.plan_code = plan_code
    pending.status = "pending"
    pending.attempts = 0
    now = datetime.now(timezone.utc)
    pending.last_sent_at = now
    pending.invitation_digest = digest
    pending.expires_at = now + timedelta(minutes=settings.pending_registration_ttl_minutes)
    try:
        db.flush()
        challenge = mail.issue(db, "employee" if employee else "register", email, pending.id, now)
        pending.expires_at = challenge.expires_at
        result = RegisterStartResponse(
            ok=True, message="Te enviamos un código por correo.", pending_id=pending.id,
            company_name=company_name if employee else None, masked_email=mail.mask(email),
            cooldown_seconds=mail.resend_seconds(),
            expires_in_seconds=max(0, int((ensure_utc(challenge.expires_at) - datetime.now(timezone.utc)).total_seconds())),
        )
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Ya existe un registro para este correo.") from None
    except HTTPException:
        db.rollback()
        raise
    except mail.DeliveryError:
        db.rollback()
        raise HTTPException(503, "No se pudo enviar el correo. Inténtalo más tarde.") from None


@router.post("/register/verify", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def register_verify(
    payload: RegisterVerifyRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> TokenResponse:
    return _verify_registration(payload, request, db)


@router.post("/employee/verify", response_model=TokenResponse, status_code=201)
def employee_verify(payload: EmployeeVerifyRequest, request: Request, db: Session = Depends(get_db)):
    return _verify_registration(payload, request, db)


def _verify_registration(payload, request, db):
    from app.api.routes.commercial import campaign_key
    settings = get_settings()
    now = datetime.now(timezone.utc)
    employee = isinstance(payload, EmployeeVerifyRequest)
    reserve_sqlite_writer(db)
    # A fresh tab has no pending ID. Require both the original invitation and the
    # matching destination, then run exactly the same OTP and membership checks.
    if employee and payload.pending_id is None:
        pending = invitations.locked(
            db, PendingRegistration,
            PendingRegistration.email == normalize_email(payload.email),
            PendingRegistration.invitation_digest == invitations.code_digest(payload.invitation_token),
        )
        if pending is None:
            raise HTTPException(400, invitations.INVALID)
    else:
        pending = invitations.locked(db, PendingRegistration, PendingRegistration.id == payload.pending_id)
    if pending and employee != (pending.invitation_digest is not None):
        raise HTTPException(400, invitations.INVALID)
    if employee and pending:
        if pending.invitation_digest != invitations.code_digest(payload.invitation_token):
            raise HTTPException(400, invitations.INVALID)

    if not pending:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="La solicitud ya no está disponible. Usa la pestaña del último envío o solicita un código nuevo.",
        )

    if pending.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Este registro pendiente ya no se puede verificar.",
        )

    expires_at = ensure_utc(pending.expires_at)
    if expires_at <= now:
        pending.status = "expired"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El código expiró. Solicita uno nuevo y usa el último correo.",
        )

    if pending.attempts >= settings.pending_registration_max_attempts:
        pending.status = "expired"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Demasiados intentos. Solicita un nuevo código.",
        )

    if db.scalar(select(Usuario.id).where(Usuario.email == pending.email)):
        pending.status = "cancelled"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe un usuario con ese correo.",
        )

    if employee:
        empresa, item, grants = invitations.resolve_invitation(db, pending.email, payload.invitation_token)
    mail.consume(db, "employee" if employee else "register", pending.email, pending.id, payload.code, now, pending=pending)
    user = Usuario(
        email=pending.email,
        full_name=pending.nombre_completo,
        password_hash=get_password_hash(payload.password) if employee else pending.password_hash,
        email_verified_at=now,
    )
    if employee:
        try:
            db.add(user)
            db.flush()
            membership = invitations.attach_member(db, request, user, item, grants)
            pending.status = "verified"
            pending.invitation_digest = None
            pending.attempts = 0
            db.flush()
            response = build_token_response(user, empresa, membership)
            db.commit()
            return response
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "El correo ya está registrado.") from None

    plan = ensure_plan_seeded(db, pending.plan_code)

    empresa = Empresa(
        name=pending.empresa_nombre,
        slug=build_unique_slug(db, pending.empresa_nombre),
        nombre_comercial=pending.empresa_nombre,
        razon_social=normalize_optional_text(pending.empresa_razon_social),
        rfc=normalize_optional_text(pending.empresa_rfc),
        giro=normalize_optional_text(pending.empresa_giro),
        telefono=normalize_optional_text(pending.empresa_telefono),
        email_contacto=normalize_email(pending.empresa_email_contacto) if pending.empresa_email_contacto else pending.email,
        pais=normalize_optional_text(pending.empresa_pais),
        estado=normalize_optional_text(pending.empresa_estado),
        ciudad=normalize_optional_text(pending.empresa_ciudad),
        direccion=normalize_optional_text(pending.empresa_direccion),
        plan_code=plan.code,
        access_status="trial",
        trial_ends_at=now + timedelta(days=15),
    )
    membership = EmpresaUsuario(role="owner", empresa=empresa, usuario=user)

    db.add_all([empresa, user, membership])
    db.flush()
    db.add_all(build_company_modules(plan.code, empresa.id))

    pending.status = "verified"
    pending.attempts = 0

    db.add(
        AuditLog(
            empresa_id=empresa.id,
            usuario_id=user.id,
            action="auth.register.verify",
            entity_name="empresa",
            entity_id=empresa.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={
                "plan_code": plan.code,
                "modules": PLAN_CATALOG[plan.code],
                "campaign": campaign_key(payload.campaign),
                "verification": "email",
            },
        )
    )

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="No se pudo finalizar el registro porque el correo o la empresa ya existen.",
        ) from exc

    db.refresh(empresa)
    db.refresh(user)
    db.refresh(membership)
    return build_token_response(user, empresa, membership)


@router.post("/login", response_model=TokenResponse)
def login(
    payload: LoginRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> TokenResponse:
    now = datetime.now(timezone.utc)
    user = db.scalar(
        select(Usuario)
        .options(selectinload(Usuario.memberships).selectinload(EmpresaUsuario.empresa))
        .where(Usuario.email == normalize_email(payload.email))
    )
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Correo o contrasena incorrectos.",
        )

    memberships = [
        membership
        for membership in user.memberships
        if membership.empresa is not None and membership.is_active
    ]
    if not memberships:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="El usuario no tiene empresas activas asociadas.",
        )

    selected_membership = None
    if payload.empresa_id:
        selected_membership = next(
            (membership for membership in memberships if membership.empresa_id == payload.empresa_id),
            None,
        )
        if not selected_membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="El usuario no pertenece a la empresa indicada.",
            )
    elif len(memberships) == 1:
        selected_membership = memberships[0]
    else:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "select_company", "message": "Selecciona la empresa para entrar.",
                    "companies": [{"id": m.empresa_id, "name": m.empresa.name, "slug": m.empresa.slug}
                                  for m in sorted(memberships, key=lambda m: (m.empresa.name, m.empresa_id))]},
        )

    user.last_login_at = now
    db.add(
        AuditLog(
            empresa_id=selected_membership.empresa_id,
            usuario_id=user.id,
            action="auth.login",
            entity_name="usuario",
            entity_id=user.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={"empresa_id": selected_membership.empresa_id},
        )
    )
    db.commit()

    return build_token_response(user, selected_membership.empresa, selected_membership)


def deliver_reset(bind, email, phone):
    # Always return the same start response before doing the lookup or sending.
    with Session(bind, autoflush=False) as db:
        try:
            user = reset_user(db, email, phone)
            if user:
                mail.issue(db, "reset", user.email, user.id, datetime.now(timezone.utc))
                db.commit()
        except (mail.DeliveryError, IntegrityError):
            db.rollback()
            logger.warning("password_reset_email_unavailable")
        except HTTPException:
            db.rollback()  # Per-address delivery budget exhausted.


@router.post("/password-reset/start", response_model=PasswordResetGenericResponse)
def password_reset_start(payload: PasswordResetStartRequest, request: Request,
                         background: BackgroundTasks, db: Session = Depends(get_db)):
    try:
        verify_recaptcha_token(payload.recaptcha_token,
                               remote_ip=request.client.host if request.client else None,
                               expected_action="password_reset")
    except RecaptchaValidationError:
        raise HTTPException(400, "No se pudo comprobar la solicitud.") from None
    except (RecaptchaConfigurationError, RecaptchaServiceError):
        raise HTTPException(503, "No se pudo verificar la solicitud. Inténtalo más tarde.") from None
    background.add_task(deliver_reset, db.get_bind(), payload.email, payload.phone)
    return PasswordResetGenericResponse(
        ok=True, message=PASSWORD_RESET_START_MESSAGE, cooldown_seconds=mail.resend_seconds(),
        expires_in_seconds=mail.lifetime_minutes() * 60,
    )


@router.post("/password-reset/verify", response_model=PasswordResetVerifyResponse)
def password_reset_verify(payload: PasswordResetVerifyRequest, request: Request, db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    user = reset_user(db, payload.email, payload.phone)
    if not user:
        raise HTTPException(400, PASSWORD_RESET_VERIFY_ERROR_MESSAGE)
    try:
        row = mail.consume(db, "reset", user.email, user.id, payload.code, now)
    except HTTPException:
        raise HTTPException(400, PASSWORD_RESET_VERIFY_ERROR_MESSAGE) from None
    # This new token is purpose-bound, single-use and independent from old SMS tokens.
    token = row.id + "." + generate_secret_token()
    row.reset_digest = hash_secret_token(token)
    row.expires_at = now + timedelta(minutes=PASSWORD_RESET_TOKEN_TTL_MINUTES)
    invalidate_password_reset_tokens(db, user.id, now)
    db.commit()
    return PasswordResetVerifyResponse(ok=True, reset_token=token,
                                       expires_in_minutes=PASSWORD_RESET_TOKEN_TTL_MINUTES)


@router.post("/password-reset/complete", response_model=PasswordResetCompleteResponse)
def password_reset_complete(payload: PasswordResetCompleteRequest, request: Request, db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    failure = "La solicitud venció o ya se utilizó. Solicita otro código."
    key = payload.reset_token.partition(".")[0]
    if not re.fullmatch("[0-9a-f]{64}", key):
        raise HTTPException(400, failure)
    row = mail.lock(db, key)
    if (not row or not row.reset_digest or ensure_utc(row.expires_at) <= now
            or not hmac.compare_digest(row.reset_digest, hash_secret_token(payload.reset_token))):
        raise HTTPException(400, failure)
    user = invitations.locked(db, Usuario, Usuario.id == row.subject_id)
    if not user or not user.is_active or mail.key_for("reset", user.email) != key:
        raise HTTPException(400, failure)
    user.password_hash = get_password_hash(payload.new_password)
    user.email_verified_at = user.email_verified_at or now
    row.reset_digest = None
    db.add(AuditLog(empresa_id=None, usuario_id=user.id, action="auth.password_reset.complete",
                    entity_name="usuario", entity_id=user.id,
                    ip_address=request.client.host if request.client else None,
                    metadata_json={"verification": "email"}))
    db.commit()
    return PasswordResetCompleteResponse(ok=True, message="Contraseña actualizada.")
