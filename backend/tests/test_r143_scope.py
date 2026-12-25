"""Access through actual specialist and staff routes with an isolated tenant pair."""
import asyncio
import json
import unittest

from fastapi import FastAPI
from sqlalchemy.orm import Session

from app.api.routes import operations, specialists
from app.core.security import create_access_token
from app.db.session import get_db
from app.models import EmpresaUsuario, Usuario, Venta
from app.models.crm import CRMCliente, CRMOportunidad
from app.services import seed
from tests import test_staff_permissions as staff


class AssignmentTests(unittest.TestCase):
    tearDown = staff.StaffTests.tearDown
    call = staff.StaffTests.call
    units = staff.StaffTests.units
    count = staff.StaffTests.count

    def setUp(self):
        staff.StaffTests.setUp(self)
        self.app = FastAPI()
        self.app.include_router(specialists.router)
        self.app.include_router(operations.router)

        def isolated():
            with Session(self.engine, autoflush=False) as session:
                yield session

        self.app.dependency_overrides[get_db] = isolated
        self.owner = self.add_account("owner")
        self.admin = self.add_account("admin")

    def add_account(self, role, other=False, active=True):
        label = f"QA{self.count(Usuario)}"
        user = Usuario(email=label+"@example.com", full_name=label, password_hash="fixture")
        self.db.add(EmpresaUsuario(empresa=self.other if other else self.company, usuario=user,
                                   role=role, is_active=active,
                                   warehouse_ids=[self.warehouse.id] if role == "cajero" else []))
        self.db.commit()
        return user.id

    def http(self, actor, path, expected=200, method="GET", **payload):
        path, _, query = path.partition("?")
        auth = "Bearer " + create_access_token(actor, self.company.id)
        messages = []

        async def receive():
            return {"type": "http.request", "body": json.dumps(payload).encode(), "more_body": False}

        async def send(message):
            messages.append(message)

        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                 "method": method, "scheme": "http", "path": path, "raw_path": path.encode(),
                 "query_string": query.encode(), "client": ("127.0.0.1", 1), "server": ("local", 80),
                 "headers": [(b"content-type", b"application/json"), (b"authorization", auth.encode())]}
        asyncio.run(self.app(scope, receive, send))
        result = json.loads(b"".join(m.get("body", b"") for m in messages))
        self.assertEqual(messages[0]["status"], expected, (method, path, result))
        self.db.expire_all()
        return result

    def test_projects_and_tasks_move_together(self):
        a, b = [self.add_account("gerente_proyectos") for _ in range(2)]
        route = "/specialists/projects"
        key = self.http(a, route, 201, "POST", nombre="Primero")["id"]
        project = route + "/" + key
        task = self.http(a, project + "/tasks", 201, "POST", titulo="Inicio")["id"]
        assign = "/specialists/assignments/projects/" + key
        self.assertEqual(self.http(self.admin, assign)["user_id"], a)
        self.http(b, assign, 403, "PUT", previous_id=a, user_id=b)
        self.http(self.owner, assign, 200, "PUT", previous_id=a, user_id=b)
        self.http(self.admin, assign, 409, "PUT", previous_id=a, user_id=None)
        self.assertEqual(self.http(a, route)["tareas"], [])
        self.http(a, project, 404, "PUT", nombre="Bloqueado")
        self.http(a, project + "/tasks", 404, "POST", titulo="Bloqueada")
        progress = "/specialists/tasks/" + task
        self.http(a, progress, 404, "PATCH", porcentaje_avance=80)
        current = self.http(b, route)
        self.assertEqual(current["proyectos"][0]["nombre"], "Primero")
        self.assertEqual([row["id"] for row in current["tareas"]], [task])
        self.assertEqual(float(current["tareas"][0]["porcentaje_avance"]), 0)
        self.http(b, progress, 200, "PATCH", porcentaje_avance=30)
        self.http(self.admin, assign, 200, "PUT", previous_id=b, user_id=None)
        self.http(b, progress, 404, "PATCH", porcentaje_avance=90)
        self.assertEqual(self.http(b, route)["proyectos"], [])

    def test_portfolio_and_opt_in_transfer(self):
        a, b = [self.add_account("ejecutivo_comercial") for _ in range(2)]
        route = "/specialists/commercial"
        key = self.http(a, route + "/clients", 201, "POST", nombre_comercial="QA")["id"]
        assign = "/specialists/assignments/clients/" + key
        self.assertEqual(self.http(self.owner, assign)["user_id"], a)
        self.http(a, assign, 403)
        self.http(b, assign, 403, "PUT", previous_id=a, user_id=b)
        for actor, code in [(b, 404), (a, 201)]:
            result = self.http(actor, route + "/opportunities", code, "POST", cliente_id=key,
                               titulo="Venta", monto_estimado=15)
            self.http(actor, route + "/quotes", code, "POST", cliente_id=key, titulo="QA",
                      items=[dict(descripcion="QA", cantidad=1, precio_unitario=15)])
        stage = route + "/opportunities/" + result["id"]
        closed = self.http(a, route + "/opportunities", 201, "POST", cliente_id=key,
                           titulo="Cerrada", monto_estimado=10)["id"]
        self.db.get(CRMOportunidad, closed).etapa = "ganada"
        self.db.commit()
        empty = {"clientes": [], "oportunidades": [], "cotizaciones": []}
        self.assertEqual(self.http(b, route), empty)
        self.http(self.admin, assign, 200, "PUT", previous_id=a, user_id=b)
        self.assertEqual(self.http(a, route), empty)
        self.http(a, stage, 404, "PATCH", etapa="propuesta")
        self.http(b, stage, 404, "PATCH", etapa="propuesta")
        current = self.http(b, route)
        self.assertEqual(current["oportunidades"], [])
        self.assertEqual(len(current["cotizaciones"]), 1)
        move = self.http(self.owner, assign, 200, "PUT", previous_id=b, user_id=b, transfer_open=True)
        self.assertEqual(move["transferred"], 1)
        self.assertEqual(self.db.get(CRMOportunidad, closed).responsable_user_id, a)
        self.http(b, stage, 200, "PATCH", etapa="propuesta")
        self.http(self.admin, assign, 200, "PUT", previous_id=b, user_id=None)
        self.assertEqual(self.http(b, route), empty)

    def test_candidates_and_plan(self):
        role = "ejecutivo_comercial"
        active = self.add_account(role)
        invalid = [self.add_account(role, other=True), self.add_account(role, active=False),
                   self.add_account("gerente_proyectos")]
        local = CRMCliente(empresa_id=self.company.id, nombre_comercial="Local")
        other = CRMCliente(empresa_id=self.other.id, nombre_comercial="Externo")
        self.db.add_all([local, other])
        self.db.commit()
        path = "/specialists/assignments/clients/"
        self.http(self.admin, path + other.id, 404, "PUT", previous_id=None, user_id=active)
        self.assertEqual(self.http(active, "/specialists/commercial")["clientes"], [])
        data = self.http(self.admin, path + local.id)
        self.assertEqual([u["id"] for u in data["options"]], [active])
        for uid in invalid:
            self.http(self.owner, path + local.id, 403, "PUT", previous_id=None, user_id=uid)
        self.company.plan_code = "pro"
        seed.sync_company_modules(self.company, "pro")
        self.db.commit()
        self.http(self.owner, path + local.id, 403, "PUT", previous_id=None, user_id=active)
        self.assertIsNone(local.ejecutivo_user_id)

    def test_paid_ticket_only_for_its_cashier_and_current_warehouse(self):
        shift = staff.StaffTests.opened(self).id
        self.member.role = "cajero"
        self.db.commit()
        cashier, another = self.user.id, self.add_account("cajero")
        payload = staff.StaffTests.payload(self, shift).model_dump(mode="json")
        original = self.http(cashier, "/operations/sales", 201, "POST", **payload)
        path = "/operations/my-sales"
        query = "?almacen_id=" + self.warehouse.id
        self.assertEqual(self.http(another, path + query)["items"], [])
        sale = self.http(cashier, path + query)["items"][0]
        ticket = path + "/" + sale["id"] + "/ticket" + query
        self.http(another, ticket, 404)
        for _ in range(2):
            copy = self.http(cashier, ticket)
            self.assertEqual(copy["folio"], original["folio"])
            self.assertEqual(set(copy["productos"][0]), {"nombre", "cantidad", "precio_unitario", "total_linea"})
        self.assertEqual(self.count(Venta), 1)
        self.assertEqual(self.units(), 18)
        self.member.role = "user"
        self.db.commit()
        self.http(cashier, ticket, 403)
        self.http(cashier, path + query, 403)
        self.member.role = "cajero"
        self.member.warehouse_ids = []
        self.db.commit()
        self.http(cashier, ticket, 403)
