"""Functional contract for the staff workspace, isolated per case."""
from datetime import timezone
from uuid import uuid4
from decimal import Decimal as D
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, func

from app.api import deps
from app.api.routes import auth, billing, company, inventory, operations as ops, pos as pos_api, users
from app.models import EmpresaUsuario, Usuario, Venta
from app.models.inventory import Almacen, Existencia
from app.models.procurement import OrdenCompraRecepcion, Proveedor, Requisicion
from app.schemas.company import CompanyUserInviteRequest, CompanyUserUpdateRequest
from app.services import access, pos, procurement, seed
from tests import test_inventory_requisition_list as fixture

REQ = SimpleNamespace(client=None)


class StaffTests(unittest.TestCase):
    tearDown = fixture.InventoryRequisitionListTests.tearDown
    call = fixture.InventoryRequisitionListTests.call

    def setUp(self):
        fixture.InventoryRequisitionListTests.setUp(self)
        seed.seed_default_plans(self.db)
        self.company.plan_code = 'total'
        seed.sync_company_modules(self.company, 'total')
        self.material.precio_venta = D('17.50')
        self.member = EmpresaUsuario(empresa=self.company, usuario=self.user, role='user', warehouse_ids=[self.warehouse.id])
        self.db.add(self.member)
        self.db.commit()

    def context(self, role):
        self.member.role = role
        self.db.commit()
        return deps.get_tenant_context(None, {'empresa_id': self.company.id}, self.user, self.db)

    def denied(self, code, fn, *args, **kwargs):
        with self.assertRaises(HTTPException) as error:
            fn(*args, **kwargs)
        self.assertEqual(error.exception.status_code, code, str(error.exception))

    def count(self, model):
        return self.db.scalar(select(func.count()).select_from(model))

    def units(self):
        self.db.expire_all()
        return self.db.scalar(select(Existencia.cantidad).where(Existencia.empresa_id == self.company.id))

    def test_stock_only_in_this_company_without_costs(self):
        other = Almacen(empresa_id=self.other.id, codigo='OTHER', nombre='Other')
        self.db.add(other)
        self.db.commit()
        for role in ('almacenista', 'user'):
            ctx = ops.stock_context(self.context(role))
            self.assertEqual([row['id'] for row in ops.warehouses(ctx, self.db)], [self.warehouse.id])
            self.denied(403, ops.stock, other.id, '', 0, ctx, self.db)
            rows = ops.stock(self.warehouse.id, 'M1', 0, ctx, self.db)
            fields = {'id', 'sku', 'nombre', 'unidad', 'existencia'}
            self.assertEqual(set(rows['items'][0]), fields | ({'precio'} if role == 'user' else set()))
            self.assertEqual(rows['items'][0]['existencia'], D(20))
            self.assertIsNone(rows['turno_id'])

    def test_request_is_sent_once_without_changing_stock(self):
        ctx = ops.request_context(self.context('almacenista'))
        item = ops.MaterialRequest(almacen_id=self.warehouse.id, material_id=self.material.id, cantidad='2.375')
        out = ops.request_material(item, REQ, ctx, self.db)
        self.assertEqual(out['estatus'], 'enviada')
        self.assertEqual(set(out), {'estatus', 'folio'})
        self.denied(409, ops.request_material, item, REQ, ctx, self.db)
        self.assertEqual(self.count(Requisicion), 1)
        self.assertEqual(self.units(), D(20))

    def order(self):
        supplier = Proveedor(empresa_id=self.company.id, nombre='Proveedor local')
        self.db.add(supplier)
        self.db.commit()
        order = self.call(procurement.create_purchase_order, proveedor_id=supplier.id, folio='QA01',
                          almacen_destino_id=self.warehouse.id, notas=None)
        self.call(procurement.add_purchase_order_detail, order_id=order.id, material_id=self.material.id,
                  cantidad=D(4), costo_unitario=D(5))
        return order.id

    def test_receipt_is_partial_then_final_and_replay_rejected(self):
        key = self.order()
        ctx = ops.receive_context(self.context('almacenista'))
        def pending():
            return ops.pending(self.warehouse.id, '', 0, ctx, self.db)['items']
        self.assertFalse(pending())
        self.call(procurement.issue_purchase_order, order_id=key)
        row = pending()[0]
        self.assertEqual(set(row), {'id','orden_id','folio','nombre','sku','unidad','pendiente'})
        def payload(qty, remaining, warehouse=None):
            return ops.Receipt(detalle_id=row['id'], cantidad=qty, pendiente_visto=remaining,
                               almacen_id=warehouse or self.warehouse.id)
        def receive(item):
            return ops.receive(key, item, REQ, ctx, self.db)
        self.denied(403, receive, payload(2, 4, 'other'))
        for item in [payload(5, 4), payload(1, 3)]:
            self.denied(409, receive, item)
        self.assertEqual(self.count(OrdenCompraRecepcion), 0)
        self.assertEqual(receive(payload(1, 4))['estatus'], 'recibida_parcial')
        self.denied(409, receive, payload(1, 4))
        self.assertEqual(pending()[0]['pendiente'], D(3))
        self.assertEqual(receive(payload(3, 3))['estatus'], 'recibida')
        self.denied(409, receive, payload(3, 3))
        self.assertFalse(pending())
        self.assertEqual(self.units(), D(24))
        self.assertEqual(self.count(OrdenCompraRecepcion), 2)

    def opened(self):
        return self.call(pos.open_shift, warehouse_id=self.warehouse.id, fondo_inicial=D(1), notas=None)

    def payload(self, shift, **changes):
        data = dict(operacion_id=uuid4(), almacen_id=self.warehouse.id, turno_id=shift, metodo='efectivo', recibido='40',
                    items=[dict(material_id=self.material.id, cantidad='2', precio_visto='17.50')])
        return ops.CatalogSale(**{**data, **changes})

    def test_sale_exact_price_change_ticket_stock_and_shift(self):
        shift = self.opened()
        ctx = ops.sell_context(self.context('user'))
        stock = ops.stock(self.warehouse.id, '', 0, ctx, self.db)
        self.assertEqual(stock['turno_id'], shift.id)
        self.assertEqual(set(stock), {'items', 'more', 'turno_id'})
        ticket = ops.sale(self.payload(shift.id), REQ, ctx, self.db)
        self.assertEqual((ticket.total, ticket.cambio), (D(35), D(5)))
        self.assertEqual(self.units(), D(18))
        self.assertEqual(self.count(Venta), 1)
        self.assertEqual(pos.calculate_expected_cash(pos.get_active_shift_for_company(
            self.db, self.company.id, self.warehouse.id)), D(36))

    def test_status_rechecks_assignment_and_never_replays_sale(self):
        ctx = ops.sell_context(self.context('user'))
        body = self.payload(self.opened().id)
        args = body.operacion_id, self.warehouse.id, ctx, self.db
        self.denied(404, ops.sale_status, *args)
        ops.sale(body, REQ, ctx, self.db)
        for _ in range(3):
            self.assertEqual(ops.sale_status(*args), {'estatus': 'pagada'})
        self.denied(403, ops.my_sales, self.warehouse.id, 0, ctx, self.db)
        self.denied(403, ops.sale_status, body.operacion_id, str(uuid4()), ctx, self.db)
        self.member.warehouse_ids = []
        self.db.commit()
        self.denied(403, ops.sale_status, *args)
        self.denied(403, ops.sell_context, self.context('almacenista'))
        self.assertEqual(self.count(Venta), 1)
        self.assertEqual(self.units(), D(18))

    def test_one_operation_id_cannot_create_two_sales(self):
        ctx = ops.sell_context(self.context('user'))
        body = self.payload(self.opened().id)
        ticket = ops.sale(body, REQ, ctx, self.db)
        self.assertEqual(ticket.folio, "VTA-" + body.operacion_id.hex.upper())
        self.denied(409, ops.sale, body, REQ, ctx, self.db)
        self.assertEqual(self.count(Venta), 1)
        self.assertEqual(self.units(), D(18))

    def test_login_and_all_company_summaries_follow_each_membership(self):
        self.company.rfc = 'TEST'
        self.other.rfc = 'ANOTHER'
        self.db.add(EmpresaUsuario(empresa=self.other, usuario=self.user, role='user'))
        self.db.commit()
        for role in ('owner', 'admin', 'user', 'almacenista'):
            ctx = self.context(role)
            expected = 'TEST' if role in {'owner','admin'} else None
            self.assertEqual(auth.build_token_response(self.user, self.company, self.member).empresa.rfc, expected)
            me = users.me(ctx, self.db)
            self.assertEqual(me.empresa.rfc, expected)
            self.assertEqual({c.id:c.rfc for c in me.empresas}, {self.company.id:expected, self.other.id:None})

    def test_reject_stale_shift_or_price_payment_and_changed_items(self):
        ctx = ops.sell_context(self.context('user'))
        self.denied(409, ops.sale, self.payload('cerrado'), REQ, ctx, self.db)
        key = self.opened().id
        self.denied(409, ops.sale, self.payload('anterior'), REQ, ctx, self.db)
        for method, amount in [('efectivo', '34.99'), ('tarjeta', '36'), ('transferencia', '32')]:
            self.denied(400, ops.sale, self.payload(key, metodo=method, recibido=amount), REQ, ctx, self.db)
        self.material.precio_venta = D(18)
        self.db.commit()
        self.denied(409, ops.sale, self.payload(key), REQ, ctx, self.db)
        self.assertEqual(self.count(Venta), 0)
        self.assertEqual(self.units(), D(20))

    def test_unavailable_fields_and_excess_precision(self):
        for field in ('precio_unitario', 'descuento_unitario', 'impuesto_tasa', 'tipo_linea', 'costo'):
            with self.assertRaises(ValidationError):
                ops.CatalogLine(material_id='a', cantidad=1, precio_visto=4, **{field: 1})
        for field in ('descuento_global', 'usuario_id', 'payments', 'notas'):
            with self.assertRaises(ValidationError):
                self.payload('id', **{field: 1})
        for qty in ['-1', '0', '0.00001']:
            with self.assertRaises(ValidationError):
                ops.Item(material_id='a', cantidad=qty)

    def test_queue_requires_enabled_POS_and_queue_even_for_platform_owner(self):
        ctx = self.context('owner')
        self.user.is_superadmin = True
        self.db.commit()
        self.assertIs(billing.get_billing_context(ctx), ctx)
        for name in ('billing_pending', 'pos'):
            mod = next(m for m in self.company.modules if m.module_name == name)
            mod.is_enabled = False
            self.db.commit()
            self.denied(403, billing.get_billing_context, ctx)
            self.assertNotIn('billing.queue', users.me(ctx, self.db).permissions)
            mod.is_enabled = True
            self.db.commit()
        self.company.access_status = 'past_due'
        self.db.commit()
        self.denied(403, billing.get_billing_context, ctx)

    def test_current_role_disabled_membership_or_company_change(self):
        ctx = self.context('user')
        self.assertIs(ops.sell_context(ctx), ctx)
        self.member.role = 'almacenista'
        self.db.commit()
        self.denied(403, ops.sell_context, ctx)
        self.assertIs(ops.receive_context(ctx), ctx)
        self.member.is_active = False
        self.db.commit()
        self.denied(403, ops.stock_context, ctx)
        self.assertFalse(access.permissions_for(self.user, self.other, self.member))
        self.member.is_active = True
        self.member.role = 'unknown'
        self.db.commit()
        self.assertFalse(users.me(ctx, self.db).permissions)

    def test_admin_cannot_modify_peer_promote_or_reactivate_via_invite(self):
        ctx = self.context('admin')
        peer = Usuario(email='peer@example.com', full_name='Peer', password_hash='fixture')
        link = EmpresaUsuario(empresa=self.company, usuario=peer, role='admin')
        self.db.add_all([link, peer])
        self.db.commit()
        self.denied(403, company.deactivate_company_user, link.id, REQ, ctx, self.db)
        self.denied(403, company.update_company_user, link.id, CompanyUserUpdateRequest(role='user'), REQ, ctx, self.db)
        self.denied(403, company.deactivate_company_user, self.member.id, REQ, ctx, self.db)
        self.denied(403, company.invite_company_user, CompanyUserInviteRequest(
            email='new@example.com', role='admin'), REQ, ctx, self.db)
        link.is_active = False
        self.db.commit()
        self.denied(403, company.invite_company_user, CompanyUserInviteRequest(
            email=peer.email, role='user'), REQ, ctx, self.db)
        self.assertFalse(link.is_active)
        link.role = 'user'
        link.is_active = True
        self.db.commit()
        self.denied(403, company.update_company_user, link.id, CompanyUserUpdateRequest(role='ADMIN'), REQ, ctx, self.db)
        self.assertEqual(link.role, 'user')
        company.update_company_user(link.id, CompanyUserUpdateRequest(role='almacenista'), REQ, ctx, self.db)
        self.assertEqual(link.role, 'almacenista')
        ctx = self.context('owner')
        company.update_company_user(link.id, CompanyUserUpdateRequest(role='admin'), REQ, ctx, self.db)
        self.assertEqual(link.role, 'admin')

    def test_management_and_operations_on_expired_company(self):
        for role in ('owner', 'admin', 'user', 'almacenista'):
            ctx = self.context(role)
            for state in ('cancelled', 'suspended', 'trial'):
                self.company.access_status = state
                self.db.commit()
                with patch.object(access, 'utcnow', return_value=self.company.trial_ends_at.replace(
                        tzinfo=timezone.utc)):
                    self.assertFalse(users.me(ctx, self.db).permissions)
                    self.denied(403, company.list_company_users, ctx, self.db)
                    self.denied(403, ops.stock_context, ctx)
                    self.denied(403, billing.get_billing_context, ctx)

    def test_pro_managers_cannot_open_project_inventory_or_link_crm(self):
        ctx = self.context("admin")
        self.company.plan_code = "pro"
        seed.sync_company_modules(self.company, "pro")
        self.db.commit()
        self.denied(403, inventory.get_inventory_projects, context=ctx, db=self.db)
        self.denied(403, pos_api.unlink_sale_from_crm_endpoint, "fixture", REQ, ctx, self.db)
        self.assertIs(pos_api.get_pos_context(ctx), ctx)
