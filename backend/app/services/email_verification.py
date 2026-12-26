"""Transactional email for account verification. No credentials or codes in logs."""
from datetime import timedelta, timezone
from hashlib import sha256
from html import escape
from http.client import HTTPSConnection
import hmac
import json
import secrets
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select

from app.core.config import get_settings
from app.db.session import reserve_sqlite_writer
from app.models.user import EmailChallenge


class DeliveryError(Exception):
    pass


def utc(value):
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def mask(email):
    local, domain = email.rsplit("@", 1)
    return f"{local[:1]}***@{domain}"


def lifetime_minutes():
    return max(1, min(10, get_settings().pending_registration_ttl_minutes))


def resend_seconds():
    return max(60, get_settings().pending_registration_resend_cooldown_seconds)


def verification_message(purpose, code, minutes):
    # Navigation only. A mail scanner or a GET must never consume or issue a challenge.
    action, instruction, link = {
        "employee": (
            "aceptar tu invitación",
            "Vuelve a la pestaña donde solicitaste el código. Si la cerraste, usa el enlace "
            "y ten a mano la clave de invitación que te dio tu administrador.",
            "https://app.capellaops.com/login#invitacion",
        ),
        "register": (
            "activar tu empresa",
            "Vuelve a la pestaña de registro y escribe el código en «Verifica tu correo». "
            "Si cerraste el registro, inicia uno nuevo y usa solo el nuevo código.",
            None,
        ),
        "reset": (
            "restablecer tu contraseña",
            "Vuelve a la pantalla de recuperación. Si la cerraste, usa el enlace y escribe "
            "tu correo y el código que aparece arriba.",
            "https://app.capellaops.com/login#recuperacion",
        ),
    }[purpose]
    duration = "1 minuto" if minutes == 1 else f"{minutes} minutos"
    expiry = f"Vence en {duration} desde su emisión. Solo sirve el último código solicitado."
    safety = "No compartas este código. Si no hiciste la solicitud, ignora el mensaje."
    title = f"Código para {action}"
    text_link = f"\n\nContinuar en Capella Ops\n{link}" if link else ""
    button = (f'<p><a href="{link}" style="color:#12614d;font-weight:600">Continuar en Capella Ops</a></p>'
              if link else "")
    return {
        "subject": f"Capella Ops · {title}",
        "text": f"{title} en Capella Ops\n\n{code}\n\n{expiry}\n\n{instruction}{text_link}\n\n{safety}",
        "html": (
            '<div lang="es" style="font-family:Arial,sans-serif;max-width:500px;color:#152622;line-height:1.5">'
            f'<strong style="color:#12614d">Capella Ops</strong><h2>{title}</h2>'
            f'<p style="font-size:30px;font-weight:bold;letter-spacing:4px">{escape(code)}</p>'
            f'<p>{expiry}</p><p>{instruction}</p>{button}<p style="color:#52615d">{safety}</p></div>'
        ),
    }


def send_email(email, purpose, code, nonce, minutes):
    settings = get_settings()
    key = settings.resend_api_key
    if not key or not key.get_secret_value().strip():
        raise DeliveryError()
    message = {"from": settings.resend_from, "to": [email], **verification_message(purpose, code, minutes)}
    conn = HTTPSConnection("api.resend.com", timeout=8)
    try:
        conn.request("POST", "/emails", body=json.dumps(message).encode(), headers={
            "Authorization": "Bearer " + key.get_secret_value().strip(),
            "User-Agent": "CapellaOps/1.0", "Content-Type": "application/json",
            "Idempotency-Key": "capella-auth/" + nonce,
        })
        result = conn.getresponse()
        if result.status not in (200, 201, 202) or not json.loads(result.read(8192)).get("id"):
            raise DeliveryError()
    except Exception:
        raise DeliveryError() from None
    finally:
        conn.close()


def key_for(purpose, email):
    return sha256(f"{purpose}:{email.strip().lower()}".encode()).hexdigest()


def lock(db, key):
    reserve_sqlite_writer(db)
    return db.scalar(select(EmailChallenge).where(EmailChallenge.id == key)
                     .with_hint(EmailChallenge, "WITH (UPDLOCK, HOLDLOCK)", dialect_name="mssql")
                     .with_for_update().execution_options(populate_existing=True))


def digest(row, code):
    secret = get_settings().secret_key
    if not secret or secret == "change-this-secret-key":
        raise DeliveryError()
    value = f"email-otp:{row.id}:{row.subject_id}:{row.nonce}:{code}".encode()
    return hmac.new(secret.encode(), value, sha256).hexdigest()


def issue(db, purpose, email, subject_id, now):
    key = key_for(purpose, email)
    row = lock(db, key)
    if row is None:
        row = EmailChallenge(id=key, window_start=now, send_count=0)
        db.add(row)
    else:
        if now < utc(row.sent_at) + timedelta(seconds=resend_seconds()):
            raise HTTPException(429, "Espera un minuto antes de pedir otro código.")
        if now >= utc(row.window_start) + timedelta(hours=1):
            row.window_start, row.send_count = now, 0
        if row.send_count >= 5:
            raise HTTPException(429, "Alcanzaste el límite de envíos. Inténtalo más tarde.")
    minutes = lifetime_minutes()
    row.send_count += 1
    row.sent_at, row.expires_at = now, now + timedelta(minutes=minutes)
    row.subject_id, row.nonce = subject_id, str(uuid4())
    row.attempts, row.reset_digest = 0, None
    code = f"{secrets.randbelow(1_000_000):06d}"
    row.code_digest = digest(row, code)
    db.flush()
    send_email(email, purpose, code, row.nonce, minutes)
    return row


def consume(db, purpose, email, subject_id, code, now, pending=None):
    row = lock(db, key_for(purpose, email))
    error = "Código inválido o vencido. Revisa el último correo o solicita otro código."
    limit = max(1, min(5, get_settings().pending_registration_max_attempts))
    if (not row or not row.code_digest or row.subject_id != subject_id
            or utc(row.expires_at) <= now or row.attempts >= limit):
        raise HTTPException(400, error)
    if not hmac.compare_digest(row.code_digest, digest(row, code)):
        row.attempts += 1
        if pending is not None:
            pending.attempts = row.attempts
        exhausted = row.attempts >= limit
        if exhausted:
            row.code_digest = None
            if pending is not None:
                pending.status = "expired"
        db.commit()
        if exhausted:
            raise HTTPException(429, "Alcanzaste el límite de intentos. Solicita un código nuevo.")
        raise HTTPException(400, error)
    row.code_digest = None
    return row
