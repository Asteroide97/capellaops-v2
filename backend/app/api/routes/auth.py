import logging
import math
import re
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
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
from app.db.session import get_db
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
from app.services.phone import PhoneValidationError, mask_phone, normalize_phone, normalize_phone_e164
from app.services.recaptcha import (
    RecaptchaConfigurationError,
    RecaptchaServiceError,
    RecaptchaValidationError,
    verify_recaptcha_token,
)
from app.services.seed import build_company_modules
from app.services.twilio_verify import (
    TwilioVerifyConfigurationError,
    TwilioVerifyInvalidCodeError,
    TwilioVerifyServiceError,
    check_phone_verification,
    start_phone_verification,
)


router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)
PASSWORD_RESET_TOKEN_TTL_MINUTES = 15
PASSWORD_RESET_START_MESSAGE = "Si los datos coinciden, enviaremos un codigo de verificacion."
PASSWORD_RESET_VERIFY_ERROR_MESSAGE = "No se pudo validar el codigo. Revisa los datos e intentalo de nuevo."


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


def get_pending_registration(db: Session, email: str) -> PendingRegistration | None:
    return db.scalar(select(PendingRegistration).where(PendingRegistration.email == normalize_email(email)))


def get_pending_registration_by_id(db: Session, pending_id: str) -> PendingRegistration | None:
    return db.get(PendingRegistration, pending_id)


def get_pending_registration_by_phone(db: Session, phone_e164: str) -> PendingRegistration | None:
    return db.scalar(
        select(PendingRegistration).where(
            PendingRegistration.phone_e164 == phone_e164,
            PendingRegistration.status == "pending",
        )
    )


def get_user_by_email(db: Session, email: str) -> Usuario | None:
    return db.scalar(select(Usuario).where(Usuario.email == normalize_email(email)))


def get_active_user_for_password_reset(db: Session, email: str, phone: str) -> tuple[Usuario | None, str | None]:
    try:
        normalized_phone = normalize_phone_e164(phone)
    except PhoneValidationError:
        return None, None

    user = get_user_by_email(db, email)
    if not user or not user.is_active or not user.phone_e164:
        return None, normalized_phone["phone_e164"]
    if user.phone_e164 != normalized_phone["phone_e164"]:
        return None, normalized_phone["phone_e164"]
    return user, normalized_phone["phone_e164"]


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
        normalized_phone = normalize_phone(payload.country_code, payload.phone_number)
    except PhoneValidationError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    now = datetime.now(timezone.utc)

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
        # Release invitation locks before calling the SMS provider. Verify again at acceptance.
        db.rollback()
    else:
        company_name = payload.empresa_nombre.strip()

    existing_user_by_email = db.scalar(select(Usuario.id).where(Usuario.email == email))
    if existing_user_by_email:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe un usuario con ese correo.",
        )

    existing_user_by_phone = db.scalar(select(Usuario.id).where(Usuario.phone_e164 == normalized_phone["phone_e164"]))
    if existing_user_by_phone:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este telefono ya esta registrado.",
        )

    ensure_plan_seeded(db, plan_code)
    pending = get_pending_registration(db, email)
    pending_by_phone = get_pending_registration_by_phone(db, normalized_phone["phone_e164"])

    if pending_by_phone and (pending is None or pending_by_phone.id != pending.id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este telefono ya esta registrado.",
        )

    if pending and pending.last_sent_at:
        last_sent_at = ensure_utc(pending.last_sent_at)
        seconds_since_last_send = (now - last_sent_at).total_seconds()
        cooldown = settings.pending_registration_resend_cooldown_seconds
        if seconds_since_last_send < cooldown:
            seconds_left = math.ceil(cooldown - seconds_since_last_send)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Espera {seconds_left} segundos antes de reenviar otro codigo.",
            )

    if pending is None:
        pending = PendingRegistration(email=email)
        db.add(pending)
    elif employee or pending.invitation_digest:
        # A prior SMS session must never complete a different type of registration.
        pending.id = str(uuid4())

    pending.empresa_nombre = company_name
    for field in ("empresa_razon_social", "empresa_rfc", "empresa_giro", "empresa_telefono",
                  "empresa_pais", "empresa_estado", "empresa_ciudad", "empresa_direccion"):
        setattr(pending, field, None if employee else normalize_optional_text(getattr(payload, field)))
    pending.empresa_email_contacto = (
        normalize_email(payload.empresa_email_contacto) if not employee and payload.empresa_email_contacto else None
    )
    pending.nombre_completo = payload.nombre_completo.strip()
    pending.country_code = normalized_phone["country_code"]
    pending.phone_number = normalized_phone["phone_number"]
    pending.phone_e164 = normalized_phone["phone_e164"]
    pending.password_hash = get_password_hash(payload.password)
    pending.plan_code = plan_code
    pending.status = "pending"
    pending.attempts = 0
    pending.expires_at = now + timedelta(minutes=settings.pending_registration_ttl_minutes)
    pending.last_sent_at = now
    pending.invitation_digest = digest
    try:
        db.flush()
        start_phone_verification(normalized_phone["phone_e164"])
        db.commit()
        db.refresh(pending)
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Ya existe un registro para este correo o teléfono.") from None
    except TwilioVerifyConfigurationError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)) from exc
    except TwilioVerifyServiceError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc

    return RegisterStartResponse(
        ok=True,
        message="Te enviamos un codigo por SMS.",
        pending_id=pending.id,
        company_name=company_name if employee else None,
        masked_phone=mask_phone(normalized_phone["phone_e164"], normalized_phone["country_code"]),
        cooldown_seconds=settings.pending_registration_resend_cooldown_seconds,
    )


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
    pending = get_pending_registration_by_id(db, payload.pending_id)
    if pending and employee != (pending.invitation_digest is not None):
        raise HTTPException(400, invitations.INVALID)
    if employee and pending:
        if pending.invitation_digest != invitations.code_digest(payload.invitation_token):
            raise HTTPException(400, invitations.INVALID)

    if not pending:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No hay un registro pendiente para verificar.",
        )

    if pending.status in {"cancelled", "verified"}:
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
            detail="El codigo expiro. Solicita uno nuevo.",
        )

    if pending.attempts >= settings.pending_registration_max_attempts:
        pending.status = "expired"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Demasiados intentos. Solicita un nuevo codigo.",
        )

    if db.scalar(select(Usuario.id).where(Usuario.email == pending.email)):
        pending.status = "cancelled"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe un usuario con ese correo.",
        )

    if not pending.phone_e164 or not pending.country_code or not pending.phone_number:
        pending.status = "cancelled"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Este registro pendiente no tiene un telefono valido.",
        )

    if db.scalar(select(Usuario.id).where(Usuario.phone_e164 == pending.phone_e164)):
        pending.status = "cancelled"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este telefono ya esta registrado.",
        )

    try:
        is_valid_code = check_phone_verification(pending.phone_e164, payload.code)
    except TwilioVerifyInvalidCodeError as exc:
        pending.attempts += 1
        if pending.attempts >= settings.pending_registration_max_attempts:
            pending.status = "expired"
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Demasiados intentos. Solicita un nuevo codigo.",
            ) from exc
        db.commit()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except TwilioVerifyConfigurationError as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)) from exc
    except TwilioVerifyServiceError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc

    if not is_valid_code:
        pending.attempts += 1
        if pending.attempts >= settings.pending_registration_max_attempts:
            pending.status = "expired"
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Demasiados intentos. Solicita un nuevo codigo.",
            )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Codigo incorrecto.",
        )

    if employee:
        empresa, item, grants = invitations.resolve_invitation(db, pending.email, payload.invitation_token)
        current = invitations.locked(db, PendingRegistration, PendingRegistration.id == payload.pending_id,
                                     PendingRegistration.status == "pending",
                                     PendingRegistration.invitation_digest == item.code_digest)
        if not current or ensure_utc(current.expires_at) <= datetime.now(timezone.utc):
            raise HTTPException(400, invitations.INVALID)

    user = Usuario(
        email=pending.email,
        full_name=pending.nombre_completo,
        password_hash=pending.password_hash,
        country_code=pending.country_code,
        phone_number=pending.phone_number,
        phone_e164=pending.phone_e164,
        phone_verified_at=now,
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
            raise HTTPException(409, "El correo o teléfono ya está registrado.") from None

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
                "masked_phone": mask_phone(pending.phone_e164, pending.country_code),
            },
        )
    )

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="No se pudo finalizar el registro porque el correo, telefono o la empresa ya existen.",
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


@router.post("/password-reset/start", response_model=PasswordResetGenericResponse)
def password_reset_start(
    payload: PasswordResetStartRequest,
    db: Session = Depends(get_db),
) -> PasswordResetGenericResponse:
    user, phone_e164 = get_active_user_for_password_reset(db, payload.email, payload.phone)
    if user and phone_e164:
        try:
            start_phone_verification(phone_e164)
        except (TwilioVerifyConfigurationError, TwilioVerifyServiceError):
            pass

    return PasswordResetGenericResponse(ok=True, message=PASSWORD_RESET_START_MESSAGE)


@router.post("/password-reset/verify", response_model=PasswordResetVerifyResponse)
def password_reset_verify(
    payload: PasswordResetVerifyRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> PasswordResetVerifyResponse:
    now = datetime.now(timezone.utc)
    normalized_email = normalize_email(payload.email)
    user, phone_e164 = get_active_user_for_password_reset(db, payload.email, payload.phone)
    if not user or not phone_e164:
        logger.info(
            "password_reset.verify.rejected identity_mismatch email=%s phone=%s ip=%s",
            normalized_email,
            phone_e164 or "invalid",
            request.client.host if request.client else None,
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=PASSWORD_RESET_VERIFY_ERROR_MESSAGE,
        )

    try:
        is_valid_code = check_phone_verification(phone_e164, payload.code)
    except TwilioVerifyInvalidCodeError as exc:
        logger.info(
            "password_reset.verify.rejected invalid_code email=%s phone=%s ip=%s",
            normalized_email,
            phone_e164,
            request.client.host if request.client else None,
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=PASSWORD_RESET_VERIFY_ERROR_MESSAGE,
        ) from exc
    except TwilioVerifyConfigurationError as exc:
        logger.warning(
            "password_reset.verify.provider_error config email=%s phone=%s ip=%s detail=%s",
            normalized_email,
            phone_e164,
            request.client.host if request.client else None,
            str(exc),
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=PASSWORD_RESET_VERIFY_ERROR_MESSAGE,
        ) from exc
    except TwilioVerifyServiceError as exc:
        logger.warning(
            "password_reset.verify.provider_error service email=%s phone=%s ip=%s detail=%s",
            normalized_email,
            phone_e164,
            request.client.host if request.client else None,
            str(exc),
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=PASSWORD_RESET_VERIFY_ERROR_MESSAGE,
        ) from exc
    except HTTPException as exc:
        if exc.status_code == status.HTTP_401_UNAUTHORIZED:
            logger.warning(
                "password_reset.verify.unexpected_401 email=%s phone=%s ip=%s",
                normalized_email,
                phone_e164,
                request.client.host if request.client else None,
            )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=PASSWORD_RESET_VERIFY_ERROR_MESSAGE,
            ) from exc
        raise

    if not is_valid_code:
        logger.info(
            "password_reset.verify.rejected not_approved email=%s phone=%s ip=%s",
            normalized_email,
            phone_e164,
            request.client.host if request.client else None,
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=PASSWORD_RESET_VERIFY_ERROR_MESSAGE,
        )

    invalidate_password_reset_tokens(db, user.id, now)

    reset_token = generate_secret_token()
    db.add(
        PasswordResetToken(
            usuario_id=user.id,
            token_hash=hash_secret_token(reset_token),
            phone_e164=phone_e164,
            expires_at=now + timedelta(minutes=PASSWORD_RESET_TOKEN_TTL_MINUTES),
        )
    )
    db.commit()

    logger.info(
        "password_reset.verify.approved email=%s phone=%s ip=%s",
        normalized_email,
        phone_e164,
        request.client.host if request.client else None,
    )

    return PasswordResetVerifyResponse(
        reset_token=reset_token,
        expires_in_minutes=PASSWORD_RESET_TOKEN_TTL_MINUTES,
    )


@router.post("/password-reset/complete", response_model=PasswordResetCompleteResponse)
def password_reset_complete(
    payload: PasswordResetCompleteRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> PasswordResetCompleteResponse:
    now = datetime.now(timezone.utc)
    token_hash = hash_secret_token(payload.reset_token)
    reset_token = db.scalar(
        select(PasswordResetToken).where(
            PasswordResetToken.token_hash == token_hash,
            PasswordResetToken.used_at.is_(None),
        )
    )
    if not reset_token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El token para restablecer la contrasena no es valido o expiro.",
        )

    expires_at = ensure_utc(reset_token.expires_at)
    if expires_at is None or expires_at <= now:
        reset_token.used_at = now
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El token para restablecer la contrasena no es valido o expiro.",
        )

    user = db.get(Usuario, reset_token.usuario_id)
    if not user or not user.is_active:
        reset_token.used_at = now
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El token para restablecer la contrasena no es valido o expiro.",
        )

    user.password_hash = get_password_hash(payload.new_password)
    reset_token.used_at = now
    db.add(
        AuditLog(
            empresa_id=None,
            usuario_id=user.id,
            action="auth.password_reset.complete",
            entity_name="usuario",
            entity_id=user.id,
            ip_address=request.client.host if request.client else None,
            metadata_json={"phone_e164": reset_token.phone_e164},
        )
    )
    db.commit()

    return PasswordResetCompleteResponse(ok=True, message="Contrasena actualizada.")
