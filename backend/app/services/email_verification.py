"""Transactional email for account verification. No credentials or codes in logs."""
from datetime import timedelta, timezone
from hashlib import sha256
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


def send_email(email, purpose, code, nonce, minutes):
    settings = get_settings()
    key = settings.resend_api_key
    if not key or not key.get_secret_value().strip():
        raise DeliveryError()
    action = {"employee": "aceptar tu invitación", "register": "activar tu empresa",
              "reset": "restablecer tu contraseña"}[purpose]
    message = {
        "from": settings.resend_from,
        "to": [email],
        "subject": f"Capella Ops · Código para {action}",
        "text": (f"Tu código para {action} en Capella Ops es {code}.\n\n"
                 f"Vence en {minutes} minutos. Úsalo únicamente en app.capellaops.com.\n"
                 "No lo compartas con nadie. Si no solicitaste este código, ignora el mensaje."),
    }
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
    settings = get_settings()
    key = key_for(purpose, email)
    row = lock(db, key)
    if row is None:
        row = EmailChallenge(id=key, window_start=now, send_count=0)
        db.add(row)
    else:
        if now < utc(row.sent_at) + timedelta(seconds=max(60, settings.pending_registration_resend_cooldown_seconds)):
            raise HTTPException(429, "Espera un minuto antes de pedir otro código.")
        if now >= utc(row.window_start) + timedelta(hours=1):
            row.window_start, row.send_count = now, 0
        if row.send_count >= 5:
            raise HTTPException(429, "Alcanzaste el límite de envíos. Inténtalo más tarde.")
    minutes = max(1, min(10, settings.pending_registration_ttl_minutes))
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
        raise HTTPException(429 if exhausted else 400, error)
    row.code_digest = None
    return row
