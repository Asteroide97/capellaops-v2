"""Role and invitation tests. In-memory SQLite, no API server or delivery."""
from datetime import datetime, timezone, timedelta
import hashlib
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException, Response
from sqlalchemy import select, func

from app.api.routes import company, auth, invitations as inv
from app.api.deps import get_tenant_context
from app.models import EmpresaUsuario, Usuario, Plan, AuditLog
from app.models.user import EmpresaUsuarioInvitacion as Invitation
from app.schemas.company import CompanyUserInviteRequest as Invite, CompanyUserUpdateRequest as Edit
from app.schemas.auth import LoginRequest
from app.services import seed, staff_roles
from tests import test_staff_permissions as base

REQ = SimpleNamespace(client=None)


class InvitationTests(unittest.TestCase):
    tearDown = base.StaffTests.tearDown
    denied = base.StaffTests.denied
    context = base.StaffTests.context

    def setUp(self):
        base.StaffTests.setUp(self)
        self.ctx = self.context('owner')
        self.email = 'persona@example.com'
        self.w = self.warehouse.id
        self.initial = Invite(email=self.email, role='almacenista', warehouse_ids=[self.w])
        self.key = company.invite_company_user(self.initial, REQ, self.ctx, self.db).item.id
        self.row = self.db.get(Invitation, self.key)
        self.person = Usuario(email=self.email, full_name='Ejemplo', password_hash='local',
                              phone_verified_at=datetime.now(timezone.utc))
        self.db.add(self.person)
        self.db.commit()

    def code(self):
        r = Response()
        data = inv.issue_code(self.key, REQ, r, self.ctx, self.db)
        self.assertEqual(r.headers['Cache-Control'], 'no-store')
        self.assertEqual(self.row.code_digest, hashlib.sha256(data['code'].encode()).hexdigest())
        return data['code']

    def accept(self, code, user=None, **token):
        return inv.accept(inv.AcceptRequest(invitation_token=code), REQ, token, user or self.person, self.db)

    def invited_member(self):
        return self.db.scalar(select(EmpresaUsuario).where(EmpresaUsuario.empresa_id == self.company.id,
                              EmpresaUsuario.usuario_id == self.person.id))

    def test_register_after_invite_and_accept(self):
        repeated = company.invite_company_user(self.initial, REQ, self.ctx, self.db)
        self.assertEqual(repeated.item.id, self.key)
        self.assertIsNone(self.invited_member())
        code = self.code()
        self.assertEqual(self.accept(code)['empresa_id'], self.company.id)
        self.assertEqual((self.row.status, self.row.linked_user_id), ('accepted', self.person.id))
        self.assertIsNone(self.row.code_digest)
        self.assertIsNone(self.row.code_expires_at)
        self.assertEqual(self.invited_member().role, 'almacenista')
        self.assertEqual(self.invited_member().warehouse_ids, [self.w])
        ctx = get_tenant_context(None, {'empresa_id': self.company.id}, self.person, self.db)
        self.assertEqual(staff_roles.active_ids(self.db, ctx), [self.w])
        self.assertNotIn(self.key, [x.id for x in company.list_company_users(self.ctx, self.db).items])
        self.denied(400, self.accept, code)
        self.assertEqual(self.db.scalar(select(func.count(Invitation.id))), 1)
        self.assertEqual(self.db.scalar(select(func.count(EmpresaUsuario.id))), 2)
        self.assertNotIn(code, str(list(self.db.scalars(select(AuditLog.metadata_json)))))

    def test_rotate(self):
        first, second = self.code(), self.code()
        self.denied(400, self.accept, first)
        self.assertIsNone(self.invited_member())
        self.accept(second)

    def test_cancel(self):
        code = self.code()
        inv.cancel(self.key, REQ, self.ctx, self.db)
        self.assertEqual(self.row.status, 'cancelled')
        self.denied(400, self.accept, code)
        self.denied(404, self.code)
        self.assertIsNone(self.invited_member())

    def test_expiry(self):
        code = self.code()
        self.row.code_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        self.db.commit()
        self.denied(400, self.accept, code)
        self.assertIsNone(self.invited_member())

    def test_other_account(self):
        code = self.code()
        self.user.phone_verified_at = datetime.now(timezone.utc)
        self.db.commit()
        self.denied(400, self.accept, code, self.user)
        self.assertIsNone(self.invited_member())

    def test_unverified_or_impersonated(self):
        code = self.code()
        self.denied(403, self.accept, code, impersonation=True)
        self.person.phone_verified_at = None
        self.db.commit()
        self.denied(403, self.accept, code)
        self.assertIsNone(self.invited_member())

    def test_inactive_warehouse(self):
        code = self.code()
        self.warehouse.activo = False
        self.db.commit()
        self.denied(403, self.accept, code)
        self.assertIsNone(self.invited_member())

    def test_suspended_company(self):
        code = self.code()
        self.company.access_status = 'suspended'
        self.db.commit()
        self.denied(403, self.accept, code)
        self.assertIsNone(self.invited_member())

    def test_changed_role_on_repeat(self):
        self.denied(409, company.invite_company_user, Invite(email=self.email, role='admin'), REQ, self.ctx, self.db)
        self.assertEqual(self.row.role, 'almacenista')
        self.assertIsNone(self.invited_member())

    def test_downgraded_plan(self):
        self.row.role = 'cajero'
        self.db.commit()
        code = self.code()
        self.company.plan_code = 'basico'
        seed.sync_company_modules(self.company, 'basico')
        self.db.commit()
        self.denied(403, self.accept, code)
        self.assertIsNone(self.invited_member())

    def test_quota_at_acceptance(self):
        code = self.code()
        self.db.get(Plan, self.company.plan_code).max_usuarios = 1
        self.db.commit()
        self.denied(409, self.accept, code)
        self.assertIsNone(self.invited_member())

    def test_issuer_lost_permission(self):
        code = self.code()
        self.context('user')
        self.denied(403, self.accept, code)
        self.denied(403, self.code)
        self.assertIsNone(self.invited_member())

    def test_cannot_manage_admin_invite(self):
        self.row.role, self.row.warehouse_ids = 'admin', []
        self.db.commit()
        code = self.code()
        self.ctx = self.context('admin')
        self.denied(403, self.code)
        self.denied(403, inv.cancel, self.key, REQ, self.ctx, self.db)
        self.denied(403, self.accept, code)

    def test_foreign_invite(self):
        self.row.empresa_id = self.other.id
        self.db.commit()
        self.denied(404, self.code)
        self.denied(404, inv.cancel, self.key, REQ, self.ctx, self.db)

    def test_warehouse_revocation_after_acceptance(self):
        self.accept(self.code())
        company.deactivate_company_user(self.invited_member().id, REQ, self.ctx, self.db)
        self.assertEqual(self.invited_member().warehouse_ids, [])
        company.update_company_user(self.invited_member().id, Edit(is_active=True), REQ, self.ctx, self.db)
        self.assertEqual(self.invited_member().warehouse_ids, [])

    def test_does_not_replace_existing_access(self):
        code = self.code()
        self.db.add(EmpresaUsuario(empresa=self.company, usuario=self.person, role='user', warehouse_ids=[]))
        self.db.commit()
        self.denied(409, self.accept, code)
        self.assertEqual(self.invited_member().role, 'user')
        self.assertEqual(self.invited_member().warehouse_ids, [])

    def test_select_company_after_login(self):
        self.db.add(EmpresaUsuario(empresa=self.other, usuario=self.person, role='owner'))
        self.db.commit()
        self.accept(self.code())
        login = LoginRequest(email=self.email, password='synthetic')
        with patch.object(auth, 'verify_password', return_value=False):
            self.denied(401, auth.login, login, REQ, self.db)
        with patch.object(auth, 'verify_password', return_value=True):
            with self.assertRaises(HTTPException) as error:
                auth.login(login, REQ, self.db)
            self.assertEqual(error.exception.status_code, 409)
            detail = error.exception.detail
            self.assertEqual(detail['code'], 'select_company')
            self.assertEqual({x['id'] for x in detail['companies']}, {self.company.id, self.other.id})
            self.assertTrue(all(set(x)=={'id','name','slug'} for x in detail['companies']))
            login.empresa_id = 'unknown'
            self.denied(403, auth.login, login, REQ, self.db)
            login.empresa_id = self.company.id
            self.assertEqual(auth.login(login, REQ, self.db).membership.role, 'almacenista')
            self.person.is_active = False
            self.db.commit()
            self.denied(401, auth.login, login, REQ, self.db)

    def test_invite_dependency_checks_roles_before_body(self):
        route = next(r for r in company.router.routes if r.path == "/company/users/invite")
        self.assertIn(company.user_management_context, [d.call for d in route.dependant.dependencies])
        for role in ("owner", "admin", "user", "cajero", "almacenista", "comprador", "supervisor",
                     "ejecutivo_comercial", "gerente_proyectos"):
            ctx = self.context(role)
            if role in {"owner", "admin"}:
                self.assertIs(company.user_management_context(ctx), ctx)
            else:
                self.denied(403, company.user_management_context, ctx)

    def test_existing_account_with_no_pending_invitation(self):
        self.db.add(Usuario(email="otra@example.com", full_name="Otra", password_hash="local"))
        self.db.commit()
        data = Invite(email="otra@example.com", role="user", warehouse_ids=[self.w])
        linked = company.invite_company_user(data, REQ, self.ctx, self.db)
        self.assertEqual(linked.status, "linked_existing_user")
        self.assertEqual(linked.item.warehouse_ids, [self.w])
        self.assertEqual(company.invite_company_user(data, REQ, self.ctx, self.db).status, "already_member")

    def test_malformed_stored_grants_must_not_activate(self):
        self.row.warehouse_ids = [None]
        self.db.commit()
        self.denied(422, self.code)
        self.assertIsNone(self.invited_member())
