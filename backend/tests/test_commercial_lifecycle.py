"""Offline, synchronous checks. Exercise actual service gates on isolated memberships."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import secrets

from fastapi import HTTPException
from sqlalchemy import select, func

from app.api import deps
from app.api.routes import auth, billing, company, crm, inventory, operations, pm, pos, procurement, users
from app.models import Empresa, EmpresaUsuario, PendingRegistration, Usuario
from app.schemas.auth import RegisterStartRequest, RegisterVerifyRequest, LoginRequest
from app.services import access, seed
from tests import test_inventory_requisition_list as fixtures


PLAN = {
    'basico': (2, 1, ['inventory']),
    'pro': (3, 3, ['inventory', 'pos']),
    'total': (4, None, ['inventory', 'pos', 'crm', 'pm']),
}
ROLES = ('owner', 'admin', 'user', 'almacenista')
AT = datetime(2031, 7, 20, 17, 20, tzinfo=timezone.utc)
REQUEST = SimpleNamespace(client=None)


def outcome(check):
    try:
        check()
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        return False
    return True


class CommercialLifecycleTests(unittest.TestCase):
    def setUp(self):
        fixtures.InventoryRequisitionListTests.setUp(self)
        seed.seed_default_plans(self.db)
        self.rows = []

    tearDown = fixtures.InventoryRequisitionListTests.tearDown

    def matrix(self, plan):
        self.company.plan_code = plan
        seed.sync_company_modules(self.company, plan)
        self.db.commit()
        max_users, max_warehouses, enabled = PLAN[plan]
        for role in ROLES:
            with self.subTest(plan=plan, role=role):
                # Only one member active in the company at a time, even in Basic.
                member = Usuario(email=f'{role}-{plan}@example.com', full_name='Local fixture',
                                 password_hash='fixture', is_superadmin=False)
                link = EmpresaUsuario(empresa=self.company, usuario=member, role=role)
                self.db.add_all([member, link])
                self.db.commit()
                ctx = deps.get_tenant_context(None, {'empresa_id': self.company.id}, member, self.db)
                me = users.me(ctx, self.db)
                self.assertFalse(me.user.is_superadmin)
                self.assertEqual(me.membership.role, role)
                self.assertEqual(me.limits.usuarios_actuales, 1)
                self.assertEqual(me.limits.max_usuarios, max_users)
                self.assertEqual(me.limits.max_almacenes, max_warehouses)
                self.assertEqual(me.limits.max_facturas_mensuales, 0)
                self.assertEqual(me.limits.ventas_ilimitadas, 'pos' in enabled)
                elevated = role in ('owner', 'admin')
                shown = enabled if elevated else ['inventory'] + (['pos'] if role == 'user' and 'pos' in enabled else [])
                self.assertEqual([m.name for m in me.modules if m.enabled and not m.pending], shown)
                self.assertEqual('billing.queue' in me.permissions, elevated and 'pos' in enabled)
                checks = [
                    ('Consultar existencias sin costos', lambda: operations.stock_context(ctx), not elevated),
                    ('Solicitar material en la vista reducida', lambda: operations.request_context(ctx), role == 'almacenista'),
                    ('Recibir en la vista reducida', lambda: operations.receive_context(ctx), role == 'almacenista'),
                    ('Vender en la vista reducida', lambda: operations.sell_context(ctx), role == 'user' and 'pos' in enabled),
                    ('Perfil de empresa', lambda: company.get_company_profile(ctx), elevated),
                    ('Editar perfil', lambda: access.require_permission(ctx, 'company.edit'), role == 'owner'),
                    ('Administrar administradores', lambda: access.require_permission(ctx, 'admins.manage'), role == 'owner'),
                    ('Inventario completo', lambda: inventory.get_inventory_context(ctx), elevated),
                    ('Compras completas', lambda: procurement.get_inventory_context(ctx), elevated),
                    ('Punto de venta completo', lambda: pos.get_pos_context(ctx), elevated and 'pos' in enabled),
                    ('CRM', lambda: crm.get_crm_context(ctx), elevated and 'crm' in enabled),
                    ('Proyectos', lambda: pm.get_pm_route_context(ctx, self.db), elevated and 'pm' in enabled),
                    ('Lista de usuarios', lambda: company.list_company_users(ctx, self.db), elevated),
                    ('Bandeja de solicitudes', lambda: billing.get_billing_context(ctx), elevated and "pos" in enabled),
                    ('Superadministrador', lambda: deps.get_superadmin_context(member, {}), False),
                    ('Otra empresa', lambda: deps.get_tenant_context(self.other.id, {}, member, self.db), False),
                ]
                for name, fn, expected in checks:
                    actual = outcome(fn)
                    self.rows.append((plan, role, name, expected, actual))
                    self.assertEqual(actual, expected, name)
                link.is_active = False
                self.db.commit()
                active = outcome(lambda: deps.get_tenant_context(None, ctx.token_payload, member, self.db))
                self.rows.append((plan, role, 'Membresía desactivada', False, active))
                self.assertFalse(active)

    def test_roles_basic(self):
        self.matrix('basico')

    def test_roles_pro(self):
        self.matrix('pro')

    def test_roles_total(self):
        self.matrix('total')

    def payload(self, plan):
        return RegisterStartRequest(empresa_nombre='Prueba de registro', nombre_completo='Prueba local',
                                    email=f'prueba-{plan}@example.com', country_code='+52',
                                    phone_number='0000000000', password=secrets.token_hex(14), plan_code=plan)

    def start(self, payload):
        with patch.object(auth, 'verify_recaptcha_token'), patch.object(auth, 'datetime') as clock, \
                patch.object(auth, 'start_phone_verification') as sms:
            clock.now.return_value = AT
            first = auth.register_start(payload, REQUEST, self.db)
            sms.assert_called_once()
            with self.assertRaises(HTTPException) as retry:
                auth.register_start(payload, REQUEST, self.db)
            self.assertEqual(retry.exception.status_code, 429)
            sms.assert_called_once()
        self.assertEqual(self.db.scalar(select(func.count()).select_from(PendingRegistration)), 1)
        self.assertIsNone(self.db.scalar(select(Usuario.id).where(Usuario.email == payload.email)))
        self.assertIsNone(self.db.scalar(select(Empresa.id).where(Empresa.name == payload.empresa_nombre)))
        return RegisterVerifyRequest(pending_id=first.pending_id, code='000000')

    def signup(self, plan):
        body = self.payload(plan)
        verify = self.start(body)
        verified = AT + timedelta(minutes=4)
        with patch.object(auth, 'datetime') as clock, patch.object(auth, 'check_phone_verification', return_value=True) as provider:
            clock.now.return_value = verified
            result = auth.register_verify(verify, REQUEST, self.db)
            with self.assertRaises(HTTPException) as duplicate:
                auth.register_verify(verify, REQUEST, self.db)
            self.assertEqual(duplicate.exception.status_code, 400)
            provider.assert_called_once()
        self.assertEqual(self.db.scalar(select(func.count()).select_from(Empresa).where(
            Empresa.name == body.empresa_nombre)), 1)
        self.assertEqual(self.db.scalar(select(func.count()).select_from(Usuario).where(
            Usuario.email == body.email)), 1)
        self.assertEqual(self.db.get(PendingRegistration, verify.pending_id).status, 'verified')
        self.assertEqual(result.empresa.plan_code, plan)
        self.assertEqual(result.empresa.access_status, 'trial')
        self.assertEqual(result.user.role, 'owner')
        self.assertFalse(result.user.is_superadmin)
        end = verified + timedelta(days=15)
        self.assertEqual(auth.ensure_utc(result.empresa.trial_ends_at), end)
        signed_in = auth.login(LoginRequest(email=body.email, password=body.password), REQUEST, self.db)
        claims = deps.get_token_payload(signed_in.access_token)
        user = deps.get_current_user(claims, self.db)
        ctx = deps.get_tenant_context(None, claims, user, self.db)
        self.assertEqual(ctx.empresa.id, result.empresa.id)
        for instant, expected in ((verified, PLAN[plan][2]), (end - timedelta(microseconds=1), PLAN[plan][2]),
                                  (end, []), (end + timedelta(days=1), [])):
            with patch.object(access, 'utcnow', return_value=instant):
                me = users.me(ctx, self.db)
                self.assertEqual([item.name for item in me.modules if item.enabled and not item.pending], expected)
                self.assertEqual(outcome(lambda: inventory.get_inventory_context(ctx)), bool(expected))
                self.assertEqual(outcome(lambda: pos.get_pos_context(ctx)), 'pos' in expected)
                self.assertEqual(outcome(lambda: crm.get_crm_context(ctx)), 'crm' in expected)
                self.assertEqual(outcome(lambda: pm.get_pm_route_context(ctx, self.db)), 'pm' in expected)

    def test_trial_basic(self):
        self.signup('basico')

    def test_trial_pro(self):
        self.signup('pro')

    def test_trial_total(self):
        self.signup('total')

    def test_sms_unavailable_does_not_leave_a_registration(self):
        body = self.payload('pro')
        with patch.object(auth, 'verify_recaptcha_token'), patch.object(
                auth, 'start_phone_verification', side_effect=auth.TwilioVerifyServiceError('Simulated outage')):
            with self.assertRaises(HTTPException) as error:
                auth.register_start(body, REQUEST, self.db)
        self.assertEqual(error.exception.status_code, 503)
        self.assertIsNone(self.db.scalar(select(PendingRegistration)))
        self.assertIsNone(self.db.scalar(select(Usuario.id).where(Usuario.email == body.email)))
        self.assertIsNone(self.db.scalar(select(Empresa.id).where(Empresa.name == body.empresa_nombre)))

    def test_expiry_before_confirmation_does_not_create_company(self):
        body = self.payload('total')
        verify = self.start(body)
        end = auth.ensure_utc(self.db.get(PendingRegistration, verify.pending_id).expires_at)
        with patch.object(auth, 'datetime') as clock, patch.object(auth, 'check_phone_verification') as sms:
            clock.now.return_value = end
            with self.assertRaises(HTTPException) as error:
                auth.register_verify(verify, REQUEST, self.db)
            self.assertEqual(error.exception.status_code, 400)
            sms.assert_not_called()
        self.assertEqual(self.db.get(PendingRegistration, verify.pending_id).status, 'expired')
        self.assertIsNone(self.db.scalar(select(Usuario.id).where(Usuario.email == body.email)))
        self.assertIsNone(self.db.scalar(select(Empresa.id).where(Empresa.name == body.empresa_nombre)))
