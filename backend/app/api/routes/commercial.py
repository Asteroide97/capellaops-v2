"""Anonymous web events and verified company registrations, grouped in UTC."""
from datetime import date, datetime, time, timedelta, timezone
from hmac import compare_digest
import os
import re
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import Column, DateTime, String, Table, func, select, literal_column
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import SuperadminContext, get_superadmin_context
from app.db.session import get_db
from app.models import AuditLog
from app.models.base import Base

router = APIRouter()
events = Table(
    "commercial_events", Base.metadata,
    Column("id", String(36), primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False, index=True),
    Column("event", String(24), nullable=False),
    Column("path", String(24), nullable=False),
    Column("campaign", String(80), nullable=False),
    Column("plan", String(12), nullable=False),
    Column("period", String(8), nullable=False),
)


def campaign_key(value):
    pattern = (r"(google|bing|facebook|instagram|meta|linkedin|whatsapp|newsletter|chatgpt)"
               r"/(cpc|paid_social|social|email|referral|organic)/[a-z][a-z0-9_-]{0,39}")
    return value if isinstance(value, str) and re.fullmatch(pattern, value) else "-"


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    event: Literal["view", "register_click", "demo_accepted"]
    path: Literal["/", "/planes", "/producto", "/modulos", "/demo", "/distribuidores"]
    campaign: str = "-"
    plan: Literal["-", "basico", "pro", "total"] = "-"
    period: Literal["-", "mensual", "anual"] = "-"


@router.post("/commercial/events", status_code=204)
def collect(payload: Event, authorization: str = Header(default=""), db: Session = Depends(get_db)):
    key = os.getenv("CAPELLA_METRICS_KEY", "")
    if len(key) < 32 or not compare_digest(authorization.encode(), ("Bearer " + key).encode()):
        raise HTTPException(403, "Acceso denegado")
    if payload.event == "demo_accepted" and payload.path != "/demo":
        raise HTTPException(400, "Ruta incorrecta")
    row = payload.model_dump(mode="json")
    row["campaign"] = campaign_key(payload.campaign)
    try:
        db.execute(events.insert().values(**row, created_at=datetime.now(timezone.utc)))
        db.commit()
    except IntegrityError:
        db.rollback()
        if not db.scalar(select(events.c.id).where(events.c.id == row["id"])):
            raise
    return Response(status_code=204)


@router.get("/superadmin/conversions")
def report(start: date, end: date, context: SuperadminContext = Depends(get_superadmin_context),
           db: Session = Depends(get_db)):
    if end < start or (end - start).days >= 366 or end > datetime.now(timezone.utc).date():
        raise HTTPException(400, "Selecciona hasta 366 días sin fechas futuras.")
    lower = datetime.combine(start, time.min, timezone.utc)
    upper = datetime.combine(end, time.min, timezone.utc) + timedelta(days=1)
    summary = {}

    def add(day, campaign, field, count):
        row = summary.setdefault((day, campaign), dict(day=day, campaign=campaign,
            view=0, register_click=0, demo_accepted=0, verified=0))
        row[field] += count

    c = events.c
    day = func.date(c.created_at) if db.get_bind().dialect.name == "sqlite" else func.convert(
        literal_column("date"), c.created_at)
    for stamp, campaign, event, count in db.execute(
        select(day, c.campaign, c.event, func.count()).where(
            c.created_at >= lower, c.created_at < upper).group_by(day, c.campaign, c.event)
    ):
        add(str(stamp), campaign, event, count)
    seen = set()
    for company, stamp, meta in db.execute(
        select(AuditLog.empresa_id, AuditLog.created_at, AuditLog.metadata_json).where(
            AuditLog.action == "auth.register.verify", AuditLog.empresa_id.is_not(None),
            AuditLog.created_at >= lower, AuditLog.created_at < upper
        ).order_by(AuditLog.created_at, AuditLog.id)
    ):
        if company not in seen:
            seen.add(company)
            add(stamp.date().isoformat(), campaign_key((meta or {}).get("campaign")), "verified", 1)
    return {"rows": [summary[k] for k in sorted(summary, reverse=True)],
            "configured": len(os.getenv("CAPELLA_METRICS_KEY", "")) >= 32}
