"""Email-only auth, using isolated databases and a fake delivery boundary."""
from datetime import datetime, timedelta, timezone
import json
import secrets
import unittest
from unittest.mock import patch
from fastapi import BackgroundTasks, HTTPException
import asyncio
from pydantic import SecretStr

from app.api.routes import auth
from app.core.security import get_password_hash, verify_password
from app.models import PendingRegistration, Usuario, Empresa
from app.schemas.auth import (PasswordResetStartRequest, PasswordResetVerifyRequest,
    PasswordResetCompleteRequest, RegisterStartRequest, RegisterVerifyRequest)
from app.services import email_verification as mail
from tests import test_staff_permissions as fixture

REQ = fixture.REQ


class EmailTests(unittest.TestCase):
    tearDown = fixture.StaffTests.tearDown
    count = fixture.StaffTests.count

    def setUp(self):
        fixture.StaffTests.setUp(self)
        self.now = datetime.now(timezone.utc)
        self.settings = auth.get_settings()
        self.enterContext(patch.object(self.settings, "secret_key", secrets.token_hex(32)))
        self.send = self.enterContext(patch.object(mail, "send_email"))
        self.recaptcha = self.enterContext(patch.object(auth, "verify_recaptcha_token"))
        self.user.email_verified_at = self.now
        self.user.password_hash = get_password_hash(secrets.token_hex(16))
        self.db.commit()
        self.email = self.user.email
        self.new_password = secrets.token_hex(12)
        self.registration = RegisterStartRequest(email="owner@example.com", nombre_completo="Owner",
            empresa_nombre="Synthetic Co", plan_code="pro", password=secrets.token_hex(10))

    def reset(self, email=None, phone=None):
        tasks = BackgroundTasks()
        result = auth.password_reset_start(PasswordResetStartRequest(email=email or self.email,
                                             phone=phone), REQ, tasks, self.db)
        asyncio.run(tasks())
        self.db.expire_all()
        return result

    def verify(self, code, phone=None):
        return auth.password_reset_verify(PasswordResetVerifyRequest(email=self.email, phone=phone,
                                          code=code), REQ, self.db).reset_token

    def complete(self, token):
        return auth.password_reset_complete(PasswordResetCompleteRequest(reset_token=token,
                                            new_password=self.new_password), REQ, self.db)

    def row(self):
        return self.db.get(mail.EmailChallenge, mail.key_for("reset", self.email))

    def test_reset_once_without_phone(self):
        response = self.reset()
        self.assertEqual(response, self.reset("unknown@example.com"))
        self.send.assert_called_once()
        dest, purpose, code, nonce, minutes = self.send.call_args.args
        self.assertEqual((dest, purpose, len(code), minutes), (self.email, "reset", 6, 10))
        self.assertNotEqual(self.row().code_digest, code)
        token = self.verify(code)
        with self.assertRaises(HTTPException):
            self.verify(code)
        self.assertTrue(self.complete(token).ok)
        self.assertTrue(verify_password(self.new_password, self.user.password_hash))
        with self.assertRaises(HTTPException):
            self.complete(token)
        self.assertIsNone(self.row().reset_digest)

    def test_historical_account_requires_matching_number_without_sending_sms(self):
        self.user.email_verified_at = None
        self.user.phone_verified_at = self.now
        self.user.phone_e164 = "+528100000001"
        self.db.commit()
        generic = self.reset()
        self.assertEqual(generic, self.reset(phone="+528100000002"))
        self.send.assert_not_called()
        self.assertEqual(generic, self.reset(phone=self.user.phone_e164))
        code = self.send.call_args.args[2]
        with self.assertRaises(HTTPException):
            self.verify(code)
        token = self.verify(code, self.user.phone_e164)
        self.complete(token)
        self.assertIsNotNone(self.user.email_verified_at)
        self.assertEqual(self.user.phone_e164, "+528100000001")

    def test_unverified_legacy_no_phone_or_inactive_no_send(self):
        self.user.email_verified_at = None
        self.db.commit()
        self.reset()
        self.user.is_active = False
        self.user.email_verified_at = self.now
        self.db.commit()
        self.reset()
        self.send.assert_not_called()

    def test_code_expiry(self):
        self.reset()
        self.row().expires_at = self.now - timedelta(seconds=1)
        self.db.commit()
        with self.assertRaises(HTTPException):
            self.verify(self.send.call_args.args[2])

    def test_reset_expiry(self):
        self.reset()
        token = self.verify(self.send.call_args.args[2])
        self.row().expires_at = self.now - timedelta(seconds=1)
        self.db.commit()
        with self.assertRaises(HTTPException):
            self.complete(token)

    def test_five_failed_attempts_end_challenge(self):
        self.reset()
        code = self.send.call_args.args[2]
        wrong = f"{(int(code) + 1) % 1000000:06d}"
        for _ in range(5):
            with self.assertRaises(HTTPException):
                self.verify(wrong)
        self.assertEqual(self.row().attempts, 5)
        with self.assertRaises(HTTPException):
            self.verify(code)

    def test_throttle_and_resend(self):
        with patch.object(mail.secrets, "randbelow", side_effect=range(1, 6)):
            self.reset()
            self.reset()
            self.send.assert_called_once()
            for _ in range(5):
                self.row().sent_at = self.now - timedelta(minutes=2)
                self.db.commit()
                self.reset()
            self.assertEqual(self.send.call_count, 5)
            with self.assertRaises(HTTPException):
                self.verify("000001")
            self.verify("000005")

    def test_provider_down_and_unknown_same_response(self):
        self.send.side_effect = mail.DeliveryError()
        self.assertEqual(self.reset(), self.reset("missing@example.com"))
        self.assertIsNone(self.row())

    def test_old_reset_invalidated_when_requesting_new_code(self):
        self.reset()
        token = self.verify(self.send.call_args.args[2])
        self.row().sent_at = self.now - timedelta(minutes=2)
        self.db.commit()
        self.reset()
        with self.assertRaises(HTTPException):
            self.complete(token)

    def test_new_owner_email_and_replay(self):
        total = self.count(Empresa)
        result = auth.register_start(self.registration, REQ, self.db)
        self.assertEqual(self.count(Empresa), total)
        self.assertNotIn("masked_phone", result.model_dump())
        self.assertEqual(self.send.call_args.args[:2], (self.registration.email, "register"))
        code = self.send.call_args.args[2]
        with self.assertRaises(HTTPException):
            self.verify(code)
        verify = RegisterVerifyRequest(pending_id=result.pending_id, code=code)
        created = auth.register_verify(verify, REQ, self.db)
        user = self.db.get(Usuario, created.user.id)
        self.assertIsNotNone(user.email_verified_at)
        self.assertIsNone(user.phone_verified_at)
        self.assertIsNone(user.phone_e164)
        with self.assertRaises(HTTPException):
            auth.register_verify(verify, REQ, self.db)
        self.assertEqual(self.count(Empresa), total + 1)

    def test_expired_or_incorrect_signup_does_not_grant_access(self):
        total = self.count(Empresa)
        result = auth.register_start(self.registration, REQ, self.db)
        code = self.send.call_args.args[2]
        wrong = f"{(int(code) + 1) % 1000000:06d}"
        for value in [wrong]*5+[code]:
            with self.assertRaises(HTTPException):
                auth.register_verify(RegisterVerifyRequest(pending_id=result.pending_id, code=value), REQ, self.db)
        self.assertEqual(self.db.get(PendingRegistration, result.pending_id).status, "expired")
        self.assertEqual(self.count(Empresa), total)

    def test_reset_disabled_when_account_changes_address(self):
        self.reset()
        token = self.verify(self.send.call_args.args[2])
        self.user.email = "later@example.com"
        self.db.commit()
        with self.assertRaises(HTTPException):
            self.complete(token)


class ResendContract(unittest.TestCase):
    def test_transport_does_not_follow_redirects_or_log_provider_errors(self):
        secret = secrets.token_hex(18)
        with patch.object(mail.get_settings(), "resend_api_key", SecretStr(secret)), patch.object(
                mail, "HTTPSConnection") as client:
            response = client.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"id":"accepted"}'
            mail.send_email("recipient@example.com", "employee", "001234", "test", 10)
            call = client.return_value.request.call_args
            self.assertEqual(call.args, ("POST", "/emails"))
            self.assertEqual(call.kwargs["headers"]["Idempotency-Key"], "capella-auth/test")
            body = json.loads(call.kwargs["body"])
            self.assertEqual(body["to"], ["recipient@example.com"])
            self.assertNotIn("001234", body["subject"])
            self.assertIn("001234", body["text"])
            for status in (301, 403, 429, 500):
                response.status = status
                with self.assertRaises(mail.DeliveryError):
                    mail.send_email("recipient@example.com", "reset", "001234", "test", 10)

    def test_no_key_fails_closed(self):
        with patch.object(mail.get_settings(), "resend_api_key", None), patch.object(mail, "HTTPSConnection") as client:
            with self.assertRaises(mail.DeliveryError):
                mail.send_email("recipient@example.com", "register", "001234", "test", 10)
            client.assert_not_called()
