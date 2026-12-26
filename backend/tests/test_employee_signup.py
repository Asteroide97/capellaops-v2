"""Employee enrollment with synthetic accounts and mocked email delivery only."""
from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import func, select

from app.api.routes import auth, invitations
from app.models import Empresa, EmpresaUsuario, Usuario, PendingRegistration
from app.schemas.auth import EmployeeStartRequest, EmployeeVerifyRequest, RegisterVerifyRequest
from tests import test_staff_invitations as fixture

REQ = fixture.REQ


class EmployeeSignup(unittest.TestCase):
    context = fixture.InvitationTests.context
    code = fixture.InvitationTests.code
    tearDown = fixture.InvitationTests.tearDown

    def setUp(self):
        fixture.InvitationTests.setUp(self)
        self.db.delete(self.person)
        self.db.commit()
        self.token = self.code()
        self.payload = dict(email=self.email, nombre_completo="Prueba Local", invitation_token=self.token)
        self.start_mock = self.enterContext(patch.object(auth.mail, "send_email"))
        self.enterContext(patch.object(auth.mail.secrets, "randbelow", return_value=123456))
        self.enterContext(patch.object(auth.get_settings(), "secret_key", "qa-only-" * 6))
        self.input_code = "123456"
        self.captcha = self.enterContext(patch.object(auth, "verify_recaptcha_token"))

    def start(self):
        return auth.employee_start(EmployeeStartRequest(**self.payload), REQ, self.db).pending_id

    def verify(self, key):
        return auth.employee_verify(EmployeeVerifyRequest(pending_id=key, code=self.input_code, password="synthetic-only-123",
                                    invitation_token=self.token), REQ, self.db)

    def no_user(self):
        self.assertIsNone(self.db.scalar(select(Usuario).where(Usuario.email == self.email)))

    def test_join_once(self):
        count = self.db.scalar(select(func.count(Empresa.id)))
        trial = self.company.trial_ends_at
        key = self.start()
        self.no_user()
        self.captcha.assert_called_once()
        self.start_mock.assert_called_once()
        response = self.verify(key)
        self.assertEqual(response.empresa.id, self.company.id)
        self.assertEqual(self.db.scalar(select(func.count(Empresa.id))), count)
        self.assertEqual(self.company.trial_ends_at, trial)
        self.assertFalse(response.user.is_superadmin)
        self.assertEqual(self.row.status, "accepted")
        self.assertIsNone(self.row.code_digest)
        member = self.db.scalars(select(EmpresaUsuario).where(EmpresaUsuario.usuario_id == response.user.id)).one()
        self.assertEqual((member.empresa_id, member.role, member.warehouse_ids),
                         (self.company.id, "almacenista", [self.w]))
        user = self.db.get(Usuario, member.usuario_id)
        self.assertIsNotNone(user.email_verified_at)
        self.assertIsNone(user.phone_verified_at)
        self.assertIsNone(user.phone_e164)
        with self.assertRaises(HTTPException):
            self.verify(key)

    def test_wrong_email(self):
        self.payload["email"] = "other@example.com"
        with self.assertRaises(HTTPException):
            self.start()
        self.start_mock.assert_not_called()

    def test_forbid_client_grants(self):
        for field in ("role", "warehouse_ids", "empresa_id", "plan_code", "is_superadmin"):
            with self.assertRaises(ValidationError):
                EmployeeStartRequest(**self.payload, **{field: "admin"})

    def test_wrong_email_code(self):
        key = self.start()
        self.input_code = "123457"
        with self.assertRaises(HTTPException):
            self.verify(key)
        self.assertEqual(self.db.get(PendingRegistration, key).attempts, 1)
        self.assertEqual(self.row.status, "pending")
        self.no_user()

    def test_wrong_route(self):
        key = self.start()
        with self.assertRaises(HTTPException):
            auth.register_verify(RegisterVerifyRequest(pending_id=key, code="123456"), REQ, self.db)
        self.assertEqual(self.db.get(PendingRegistration, key).attempts, 0)
        self.no_user()

    def test_cancel_after_email_code(self):
        key = self.start()
        invitations.cancel(self.key, REQ, self.ctx, self.db)
        with self.assertRaises(HTTPException):
            self.verify(key)
        self.no_user()

    def test_rotation(self):
        key = self.start()
        replacement = self.code()
        with self.assertRaises(HTTPException):
            self.verify(key)
        self.token = replacement
        with self.assertRaises(HTTPException):
            self.verify(key)
        self.no_user()

    def test_expiry(self):
        key = self.start()
        self.row.code_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        self.db.commit()
        with self.assertRaises(HTTPException):
            self.verify(key)
        self.no_user()

    def test_disabled_warehouse(self):
        key = self.start()
        self.warehouse.activo = False
        self.db.commit()
        with self.assertRaises(HTTPException):
            self.verify(key)
        self.no_user()

    def test_full_company(self):
        key = self.start()
        self.db.get(fixture.Plan, self.company.plan_code).max_usuarios = 1
        self.db.commit()
        with self.assertRaises(HTTPException) as caught:
            self.verify(key)
        self.assertEqual(caught.exception.status_code, 409)
        self.no_user()

    def test_resend_invalidates_previous_session(self):
        first = self.start()
        previous = self.db.get(auth.mail.EmailChallenge, auth.mail.key_for("employee", self.email))
        previous.sent_at = datetime.now(timezone.utc) - timedelta(minutes=2)
        self.db.commit()
        second = self.start()
        self.assertNotEqual(first, second)
        with self.assertRaises(HTTPException):
            self.verify(first)
        self.verify(second)

    def test_issuer_revoked(self):
        key = self.start()
        self.ctx.membership.is_active = False
        self.db.commit()
        with self.assertRaises(HTTPException):
            self.verify(key)
        self.no_user()

    def test_signup_migration(self):
        import runpy
        from pathlib import Path
        from sqlalchemy import create_engine, inspect
        from alembic.migration import MigrationContext
        from alembic.operations import Operations
        migration = runpy.run_path(str(Path(__file__).resolve().parents[1] /
            "alembic/versions/20261224_0052_employee_signup.py"))
        with create_engine("sqlite:///:memory:").begin() as conn:
            conn.exec_driver_sql("CREATE TABLE pending_registrations (id TEXT PRIMARY KEY, status TEXT)")
            conn.exec_driver_sql("INSERT INTO pending_registrations VALUES ('existing', 'pending')")
            with Operations.context(MigrationContext.configure(conn)):
                migration["upgrade"]()
                self.assertEqual(conn.exec_driver_sql("SELECT * FROM pending_registrations").one(),
                                 ("existing", "pending", None))
                migration["downgrade"]()
                self.assertEqual(len(inspect(conn).get_columns("pending_registrations")), 2)
                migration["upgrade"]()
                self.assertEqual(conn.exec_driver_sql("SELECT status FROM pending_registrations").scalar(), "pending")

    def test_existing_email_is_not_overwritten(self):
        self.db.add(Usuario(email=self.email, full_name="Existing", password_hash="unchanged"))
        self.db.commit()
        with self.assertRaises(HTTPException) as caught:
            self.start()
        self.assertEqual(caught.exception.status_code, 409)
        self.start_mock.assert_not_called()
        existing = self.db.scalar(select(Usuario).where(Usuario.email == self.email))
        self.assertEqual(existing.password_hash, "unchanged")

    def test_missing_invitation(self):
        self.payload["invitation_token"] = "x" * 32
        with self.assertRaises(HTTPException):
            self.start()
        self.start_mock.assert_not_called()
        self.no_user()
