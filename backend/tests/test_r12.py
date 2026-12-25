from datetime import datetime, timezone, timedelta
from importlib.util import spec_from_file_location, module_from_spec
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4
import os

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
from sqlalchemy import create_engine, inspect, select, func

from app.api.routes import commercial as api, auth
from app.api.deps import get_superadmin_context
from app.models import AuditLog
from tests import test_commercial_lifecycle as flow


class Metrics(TestCase):
    setUp = flow.CommercialLifecycleTests.setUp
    tearDown = flow.CommercialLifecycleTests.tearDown
    start = flow.CommercialLifecycleTests.start
    payload = flow.CommercialLifecycleTests.payload
    today = datetime.now(timezone.utc).date()
    tag = "google/cpc/latam-01"

    def test_migration(self):
        path = next((Path(__file__).resolve().parents[1] / "alembic/versions").glob("*0053*"))
        spec = spec_from_file_location("revision", path)
        mod = module_from_spec(spec)
        spec.loader.exec_module(mod)
        with create_engine("sqlite:///:memory:").begin() as conn:
            conn.exec_driver_sql("CREATE TABLE preserved (id int)")
            conn.exec_driver_sql("INSERT INTO preserved VALUES (42)")
            mod.op = Operations(MigrationContext.configure(conn))
            mod.upgrade()
            self.assertEqual(conn.exec_driver_sql("SELECT id FROM preserved").scalar(), 42)
            self.assertTrue(inspect(conn).get_indexes("commercial_events"))
            self.assertEqual(set(api.events.c.keys()), {x["name"] for x in inspect(conn).get_columns("commercial_events")})

    @patch.dict(os.environ, CAPELLA_METRICS_KEY="x"*32)
    def test_ingestion(self):
        for event in ("view", "register_click", "demo_accepted"):
            message = api.Event(id=uuid4(), event=event, path="/demo", campaign=self.tag)
            with self.assertRaises(HTTPException) as denied:
                api.collect(message, "", self.db)
            self.assertEqual(denied.exception.status_code, 403)
            for retry in range(2):
                api.collect(message, "Bearer " + "x"*32, self.db)
        rows = api.report(self.today, self.today, None, self.db)["rows"]
        self.assertEqual(rows, [dict(day=str(self.today), campaign=self.tag, view=1,
            register_click=1, demo_accepted=1, verified=0)])
        yesterday = self.today - timedelta(days=1)
        self.assertFalse(api.report(yesterday, yesterday, None, self.db)["rows"])
        self.assertEqual(api.campaign_key("google/cpc/foo@example.com"), "-")

    def test_signup(self):
        verify = self.start(self.payload("pro"))
        verify.campaign = self.tag
        with patch.object(auth, "datetime") as clock, patch.object(auth, "check_phone_verification", return_value=True):
            clock.now.return_value = flow.AT + timedelta(minutes=2)
            auth.register_verify(verify, flow.REQUEST, self.db)
        row = self.db.scalar(select(AuditLog).where(AuditLog.action=="auth.register.verify"))
        self.assertEqual(row.metadata_json["campaign"], self.tag)
        self.db.add(AuditLog(empresa_id=row.empresa_id, action=row.action, entity_name="empresa"))
        self.db.add(AuditLog(empresa_id=self.other.id, action="auth.employee.verify", entity_name="empresa"))
        self.db.commit()
        result = api.report(self.today, self.today, None, self.db)
        self.assertEqual(sum(item["verified"] for item in result["rows"]), 1)
        self.assertNotIn("masked_phone", str(result))

    def test_access(self):
        for admin, impersonating in [(False,False),(True,True)]:
            self.user.is_superadmin = admin
            with self.assertRaises(HTTPException) as denied:
                get_superadmin_context(self.user, {"impersonation": impersonating})
            self.assertEqual(denied.exception.status_code, 403)
        with self.assertRaises(HTTPException):
            api.report(self.today - timedelta(days=366), self.today, None, self.db)
