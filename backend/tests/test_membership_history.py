"""Only manageable accounts in the current company may expose permission changes."""
import unittest

from app.api.routes import company
from app.models import AuditLog, EmpresaUsuario, Usuario
from tests import test_staff_permissions as staff


class MembershipHistory(unittest.TestCase):
    context = staff.StaffTests.context
    tearDown = staff.StaffTests.tearDown
    denied = staff.StaffTests.denied

    def setUp(self):
        staff.StaffTests.setUp(self)
        self.ctx = self.context("owner")
        self.peer = EmpresaUsuario(empresa=self.company, role="almacenista",
            usuario=Usuario(email="synthetic@example.com", full_name="QA", password_hash="fixture"))
        self.db.add(self.peer)
        self.db.commit()

    def history(self):
        return company.membership_history(self.peer.id, self.ctx, self.db)

    def test_filter_events_and_fields(self):
        for cid, action in [(self.company.id, "company.user.update"), (self.other.id, "company.user.update"),
                            (self.company.id, "company.profile.update")]:
            self.db.add(AuditLog(empresa_id=cid, entity_name="empresa_usuario", entity_id=self.peer.id,
                action=action, metadata_json={"role": "almacenista", "email": "private@example.com",
                                              "warehouse_ids": [self.warehouse.id]}))
        self.db.commit()
        rows = self.history()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["warehouse_ids"], [self.warehouse.id])
        self.assertNotIn("email", rows[0])
        self.assertNotIn("private", str(rows))

    def test_no_cross_company(self):
        self.peer.empresa = self.other
        self.db.commit()
        self.denied(404, self.history)

    def test_admin_scope(self):
        self.ctx = self.context("admin")
        self.assertEqual(self.history(), [])
        self.peer.role = "admin"
        self.db.commit()
        self.denied(403, self.history)

    def test_no_operational_access(self):
        for role in ("user", "cajero", "almacenista", "comprador", "supervisor", "ejecutivo_comercial", "gerente_proyectos"):
            self.ctx = self.context(role)
            self.denied(403, self.history)

    def test_owner_and_self_protected(self):
        self.denied(403, company.membership_history, self.member.id, self.ctx, self.db)
        self.peer.role = "owner"
        self.db.commit()
        self.denied(403, self.history)
