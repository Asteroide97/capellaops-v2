"""Continuation of email verification with isolated QA fixtures and mocked mail."""
from datetime import datetime, timedelta, timezone
import secrets
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import func, select

from app.api.routes import auth, invitations
from app.models import Empresa, EmpresaUsuario, PendingRegistration
from app.schemas.auth import EmployeeStartRequest, EmployeeVerifyRequest
from app.services import email_verification as mail
from tests import test_employee_signup as fixture


class ResumeInvitation(unittest.TestCase):
    setUp = fixture.EmployeeSignup.setUp
    tearDown = fixture.EmployeeSignup.tearDown
    context = fixture.EmployeeSignup.context
    code = fixture.EmployeeSignup.code
    start = fixture.EmployeeSignup.start
    no_user = fixture.EmployeeSignup.no_user

    def body(self, **changes):
        fields = dict(email=self.email, invitation_token=self.token,
                      password=secrets.token_urlsafe(), code=self.input_code)
        return EmployeeVerifyRequest(**{**fields, **changes})

    def resume(self, **changes):
        return auth.employee_verify(self.body(**changes), fixture.REQ, self.db)

    def test_join_from_other_tab_preserves_company_and_role(self):
        count = self.db.scalar(select(func.count(Empresa.id)))
        self.start()
        response = self.resume(email=self.email.upper())
        member = self.db.scalars(select(EmpresaUsuario).where(EmpresaUsuario.usuario_id == response.user.id)).one()
        self.assertEqual((member.empresa_id, member.role, member.warehouse_ids),
                         (self.company.id, "almacenista", [self.w]))
        self.assertEqual(count, self.db.scalar(select(func.count(Empresa.id))))
        self.assertFalse(response.user.is_superadmin)
        with self.assertRaises(HTTPException):
            self.resume()
        self.start_mock.assert_called_once()

    def test_invalid_references_and_untrusted_fields(self):
        for change in [dict(email=None), dict(pending_id="id"), dict(role="owner"),
                       dict(warehouse_ids=[]), dict(empresa_id="other"), dict(is_superadmin=True)]:
            with self.assertRaises(ValidationError):
                self.body(**change)

    def test_wrong_address_or_invitation_does_not_disclose_pending(self):
        key = self.start()
        for changes in [dict(email="other@example.org"), dict(invitation_token=secrets.token_urlsafe(32))]:
            with self.assertRaises(HTTPException) as error:
                self.resume(**changes)
            self.assertEqual(error.exception.detail, invitations.INVALID)
        self.assertEqual(self.db.get(PendingRegistration, key).attempts, 0)
        self.no_user()

    def test_cancelled_membership_cannot_be_resumed(self):
        self.start()
        invitations.cancel(self.key, fixture.REQ, self.ctx, self.db)
        with self.assertRaises(HTTPException):
            self.resume()
        self.no_user()

    def test_shared_attempt_budget_spans_both_entry_paths(self):
        key = self.start()
        for i in range(5):
            with self.assertRaises(HTTPException) as result:
                self.resume(code="000000", **(dict(email=None, pending_id=key) if i % 2 else {}))
            self.assertEqual(result.exception.status_code, 429 if i == 4 else 400)
        with self.assertRaises(HTTPException):
            self.resume()
        self.assertEqual(self.db.get(PendingRegistration, key).status, "expired")
        self.no_user()

    def test_utc_expiration_and_cooldown(self):
        result = auth.employee_start(EmployeeStartRequest(**self.payload), fixture.REQ, self.db)
        self.assertTrue(0 < result.expires_in_seconds <= 600)
        self.assertGreaterEqual(result.cooldown_seconds, 60)
        with self.assertRaises(HTTPException) as denied:
            self.start()
        self.assertEqual(denied.exception.status_code, 429)
        row = self.db.get(PendingRegistration, result.pending_id)
        row.expires_at = (datetime.now(timezone.utc) - timedelta(seconds=1)).replace(tzinfo=None)
        self.db.commit()
        with self.assertRaises(HTTPException) as error:
            self.resume()
        self.assertIn("expiró", error.exception.detail)
        self.no_user()

    def test_resend_replaces_prior_request_and_code(self):
        first = self.start()
        row = self.db.get(mail.EmailChallenge, mail.key_for("employee", self.email))
        row.sent_at -= timedelta(minutes=2)
        self.db.commit()
        with patch.object(mail.secrets, "randbelow", return_value=135):
            second = self.start()
        self.assertNotEqual(first, second)
        with self.assertRaises(HTTPException):
            self.resume(email=None, pending_id=first, code="000135")
        with self.assertRaises(HTTPException):
            self.resume()
        self.no_user()
        self.assertEqual(self.resume(code="000135").empresa.id, self.company.id)


class EmailMessages(unittest.TestCase):
    def test_links_contain_only_the_intended_flow(self):
        for purpose, fragment in (("employee", "invitacion"), ("reset", "recuperacion"), ("register", None)):
            body = mail.verification_message(purpose, "001234", 10)
            self.assertNotIn("001234", body["subject"])
            for key in ["text", "html"]:
                self.assertEqual(body[key].count("001234"), 1)
                self.assertIn("10 minutos", body[key])
                if fragment:
                    link = "https://app.capellaops.com/login#" + fragment
                    self.assertEqual(body[key].count(link), 1)
                    self.assertEqual(body[key].count("app.capellaops.com"), 1)
                    self.assertNotIn("?", body[key])
                    self.assertIn('href="' + link + '"', body["html"])
                else:
                    self.assertNotIn("app.capellaops.com", body[key])
                    self.assertIn("pestaña de registro", body[key])

    def test_ttl_configuration_bounds(self):
        for configured, actual in [(0, 1), (5, 5), (99, 10)]:
            with patch.object(mail.get_settings(), "pending_registration_ttl_minutes", configured):
                self.assertEqual(mail.lifetime_minutes(), actual)
