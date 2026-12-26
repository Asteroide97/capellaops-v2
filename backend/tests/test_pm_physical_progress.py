"""Real Capella routes, synthetic users and a new in-memory database per test."""
import asyncio
import json
import secrets
import unittest
from decimal import Decimal as D
from types import SimpleNamespace

from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes import auth, crm, pm, procurement, specialists
from app.core.security import get_password_hash
from app.db.session import get_db
from app.models.inventory import Existencia
from app.models.pm import PMProyecto
from app.models.procurement import OrdenCompra, Proveedor
from app.services import seed
from app.services.pm import physical_progress
from tests import test_staff_permissions as fixture


class ProgressMath(unittest.TestCase):
    def test_tenant_project_status_and_hours(self):
        project = SimpleNamespace(empresa_id="tenant", id="project", porcentaje_avance=D("13"))
        def task(pct, hours, status="en_progreso", tenant="tenant", key="project", active=True):
            return SimpleNamespace(empresa_id=tenant, proyecto_id=key, activo=active,
                                   estatus=status, porcentaje_avance=D(pct), estimacion_horas=hours)
        excluded = [task(99, None, tenant="other"), task(99, 1, key="other"),
                    task(99, None, "cancelada"), task(50, 0, active=False)]
        self.assertEqual(physical_progress(project, excluded).value, D(13))
        valid = [task(25, 2), task(60, 6)]
        result = physical_progress(project, valid + excluded)
        self.assertEqual((result.value, result.count, result.completed, result.method), (D("51.25"), 2, 0, "horas"))
        for missing in (None, 0, -1):
            result = physical_progress(project, [task(25, 2), task(60, missing)])
            self.assertEqual((result.value, result.method), (D("42.5"), "promedio"))
        done = physical_progress(project, [task(0, 1, "completada"), task(0, 2)])
        self.assertEqual((done.value, done.completed), (D("33.33"), 1))


class ProjectFlow(unittest.TestCase):
    tearDown = fixture.StaffTests.tearDown
    units = fixture.StaffTests.units
    count = fixture.StaffTests.count

    def setUp(self):
        fixture.StaffTests.setUp(self)
        self.assertEqual(self.engine.url.database, ":memory:")
        self.app = FastAPI()
        for module in (auth, crm, pm, procurement, specialists):
            self.app.include_router(module.router)

        def isolated():
            with Session(self.engine, autoflush=False) as db:
                yield db
        self.app.dependency_overrides[get_db] = isolated
        self.member.role = "owner"
        self.member.warehouse_ids = []
        pwd = secrets.token_urlsafe()
        self.user.password_hash = get_password_hash(pwd)
        self.db.commit()
        self.token = None
        self.token = self.post("/auth/login", email=self.user.email, password=pwd)["access_token"]

    def request(self, url, method="GET", status=200, **payload):
        headers = [(b"content-type", b"application/json")]
        if self.token:
            headers.append((b"authorization", ("Bearer " + self.token).encode()))
        scope = dict(type="http", asgi={"version": "3.0"}, http_version="1.1", method=method,
                     scheme="http", path=url, raw_path=url.encode(), query_string=b"", headers=headers,
                     client=("127.0.0.1", 5), server=("local-test", 80))
        sent = []
        async def receive():
            return {"type": "http.request", "body": json.dumps(payload).encode(), "more_body": False}
        async def send(message):
            sent.append(message)
        asyncio.run(self.app(scope, receive, send))
        self.db.expire_all()
        data = json.loads(b"".join(m.get("body", b"") for m in sent))
        self.assertEqual(sent[0]["status"], status, (url, str(data.get("detail", ""))[:240]))
        return data

    def post(self, path, status=200, **body):
        return self.request(path, "POST", status, **body)

    def test_existing_project_and_live_task_changes(self):
        project = self.post("/pm/projects", 201, nombre="Trabajo", porcentaje_avance=13, estatus="activo")
        base = "/pm/projects/" + project["id"]
        self.assertEqual(project["metodo_avance"], "manual")
        first = self.post(base + "/tasks", 201, titulo="Uno", estimacion_horas=2, porcentaje_avance=25, estatus="en_progreso")
        second = self.post(base + "/tasks", 201, titulo="Dos", estimacion_horas=6, porcentaje_avance=60, estatus="en_progreso")
        self.assertEqual(D(self.request(base)["porcentaje_avance"]), D("51.25"))
        for endpoint, collection, field in [("/pm/projects", "items", "porcentaje_avance"),
                                             ("/pm/simple/work-progress", "items", "avance_porcentaje"),
                                             ("/pm/reports/executive", "projects", "porcentaje_avance")]:
            item = self.request(endpoint)[collection][0]
            self.assertEqual((item["metodo_avance"], D(item[field]), item["tareas_completadas"]), ("horas", D("51.25"), 0))
        self.request(base, "PUT", 409, porcentaje_avance=99)
        self.post("/pm/simple/projects/" + project["id"] + "/progress", 409, comentario="Manual", avance_porcentaje=99)
        self.request("/pm/tasks/" + second["id"], "PUT", estatus="completada")
        current = self.request(base)
        self.assertEqual((D(current["porcentaje_avance"]), current["tareas_completadas"]), (D("81.25"), 1))
        self.post("/pm/tasks/" + second["id"] + "/deactivate")
        self.assertEqual(D(self.request(base)["porcentaje_avance"]), D(25))
        self.post("/pm/tasks/" + first["id"] + "/deactivate")
        self.assertEqual(D(self.request(base)["porcentaje_avance"]), D(13))

    def test_progress_history_preserves_manual_and_calculated_values(self):
        project = self.post("/pm/projects", 201, nombre="Bitácora", estatus="activo")
        base = "/pm/projects/" + project["id"]
        path = "/pm/simple/projects/" + project["id"] + "/progress"
        manual = self.post(path, 201, comentario="Inicial", avance_porcentaje=17.5)
        self.assertEqual(D(manual["avance"]["avance_porcentaje"]), D("17.5"))
        self.assertEqual(manual["proyecto"]["metodo_avance"], "manual")
        self.post(base + "/tasks", 201, titulo="Uno", porcentaje_avance=25, estimacion_horas=2)
        second = self.post(base + "/tasks", 201, titulo="Dos", porcentaje_avance=60)
        derived = self.post(path, 201, comentario="Visita")
        self.assertEqual(derived["proyecto"]["metodo_avance"], "promedio")
        self.assertEqual(D(derived["avance"]["avance_porcentaje"]), D("42.5"))
        self.request("/pm/tasks/" + second["id"], "PUT", estimacion_horas=6)
        current = self.post(path, 201, comentario="Estimación completa")
        self.assertEqual(current["proyecto"]["metodo_avance"], "horas")
        self.assertEqual(D(current["proyecto"]["avance_porcentaje"]), D("51.25"))
        self.post(path, 409, comentario="Valor desactualizado", avance_porcentaje=42.5)
        history = self.request(path)["items"]
        self.assertEqual(len(history), 3)
        self.assertEqual({r["comentario"]: D(r["avance_porcentaje"]) for r in history},
                         {"Inicial": D("17.5"), "Visita": D("42.5"), "Estimación completa": D("51.25")})

    def test_manager_progress_follows_assignment_in_open_session(self):
        project = self.post("/pm/projects", 201, nombre="Asignado", estatus="activo")
        self.post("/pm/projects", 201, nombre="Sin asignar", estatus="activo")
        base = "/pm/projects/" + project["id"]
        task = self.post(base + "/tasks", 201, titulo="Tarea", estimacion_horas=2, porcentaje_avance=25)
        self.post(base + "/tasks", 201, titulo="Otra", estimacion_horas=6, porcentaje_avance=60)
        row = self.db.get(PMProyecto, project["id"])
        row.responsable_user_id = self.user.id
        self.member.role = "gerente_proyectos"
        self.db.commit()
        view = self.request("/specialists/projects")
        self.assertEqual([p["id"] for p in view["proyectos"]], [project["id"]])
        self.assertEqual(D(str(view["proyectos"][0]["porcentaje_avance"])), D("51.25"))
        self.assertEqual(len(view["tareas"]), 2)
        self.assertNotIn("estimacion_horas", view["tareas"][0])
        self.assertNotIn("empresa_id", view["proyectos"][0])
        self.request("/specialists/tasks/" + task["id"], "PATCH", porcentaje_avance=100)
        updated = self.request("/specialists/projects")["proyectos"][0]
        self.assertEqual((D(str(updated["porcentaje_avance"])), updated["tareas_completadas"]), (D(70), 1))
        row.responsable_user_id = None
        self.db.commit()
        view = self.request("/specialists/projects")
        self.assertEqual((view["proyectos"], view["tareas"]), ([], []))

    def test_portal_progress_excludes_cancelled_and_tracks_revocation(self):
        project = self.post("/pm/projects", 201, nombre="Visita", estatus="activo")
        base = "/pm/projects/" + project["id"]
        self.post(base + "/tasks", 201, titulo="Uno", porcentaje_avance=25, estimacion_horas=2)
        self.post(base + "/tasks", 201, titulo="Dos", porcentaje_avance=60, estimacion_horas=6)
        self.post(base + "/tasks", 201, titulo="Cancelada", estatus="cancelada", porcentaje_avance=100)
        invite = self.post(base + "/external-invites", 201, nombre="Visita de prueba")
        owner = self.token
        self.token = None
        path = "/pm/portal/" + invite["token"]
        public = self.request(path)
        self.assertEqual(D(public["porcentaje_avance"]), D("51.25"))
        self.assertFalse(public["can_comment"])
        self.assertNotIn("empresa_id", public)
        self.assertTrue(all("estimacion_horas" not in task for task in public["tasks"]))
        self.token = owner
        self.post("/pm/external-invites/" + invite["id"] + "/revoke")
        self.token = None
        self.request(path, status=403)

    def test_general_order_stays_available_on_basic_and_uses_company_supplier(self):
        self.company.plan_code = "basico"
        seed.sync_company_modules(self.company, "basico")
        supplier = Proveedor(empresa_id=self.company.id, nombre="Local")
        other = Proveedor(empresa_id=self.other.id, nombre="Otra empresa")
        self.db.add_all([supplier, other])
        self.db.commit()
        req = self.post("/inventory/requisitions", 201, folio="QA-GENERAL")
        self.assertFalse(req["es_proyecto"])
        route = "/inventory/requisitions/" + req["id"]
        lines = self.post(route + "/details", material_id=self.material.id, cantidad=4)
        self.post(route + "/submit")
        self.post(route + "/approve", items=[dict(detail_id=lines["details"][0]["id"], cantidad_aprobada=4)])
        self.post(route + "/create-purchase-order", 404, proveedor_id=other.id, almacen_destino_id=self.warehouse.id)
        self.assertEqual(self.count(OrdenCompra), 0)
        order = self.post(route + "/create-purchase-order", 201, proveedor_id=supplier.id,
                          almacen_destino_id=self.warehouse.id)
        self.assertEqual(order["requisicion_id"], req["id"])
        self.assertEqual(self.count(OrdenCompra), 1)

    def test_project_order_rechecks_live_permissions_and_plan(self):
        supplier = Proveedor(empresa_id=self.company.id, nombre="Proveedor de prueba")
        self.db.add(supplier)
        self.db.commit()
        project = self.post("/pm/projects", 201, nombre="Montaje", estatus="borrador")
        base = "/pm/projects/" + project["id"]
        task = self.post(base + "/tasks", 201, titulo="Instalación")
        plan = self.post(base + "/materials/plan", 201, material_id=self.material.id,
                         tarea_id=task["id"], cantidad_planificada=4, costo_unitario_estimado=5)
        req = self.post(base + "/requisitions", 201, tarea_id=task["id"],
                        items=[dict(plan_id=plan["id"], cantidad_solicitada=4)])
        route = "/inventory/requisitions/" + req["id"]
        convert = route + "/create-purchase-order"
        body = dict(proveedor_id=supplier.id, almacen_destino_id=self.warehouse.id)
        self.post(convert, 409, **body)
        self.post("/pm/requisitions/" + req["id"] + "/submit")
        self.post(route + "/approve", items=[dict(detail_id=req["details"][0]["id"], cantidad_aprobada=4)])
        approved = self.request(route)
        self.assertTrue(approved["es_proyecto"])
        self.assertEqual(approved["tarea_id"], task["id"])
        self.assertEqual(D(approved["cantidad_total_pendiente"]), D(4))
        for role in ("almacenista", "user", "cajero", "supervisor", "comprador", "ejecutivo_comercial", "gerente_proyectos"):
            with self.subTest(role=role):
                self.member.role = role
                self.db.commit()
                self.post(convert, 403, **body)
        self.member.role = "admin"
        self.company.plan_code = "basico"
        seed.sync_company_modules(self.company, "basico")
        self.db.commit()
        self.post(convert, 403, **body)
        self.assertEqual(self.count(OrdenCompra), 0)
        self.company.plan_code = "total"
        seed.sync_company_modules(self.company, "total")
        self.db.commit()
        order = self.post(convert, 201, **body)
        self.assertEqual(order["requisicion_id"], req["id"])
        self.assertEqual(self.request(route)["orden_compra_id"], order["id"])
        self.post(convert, 409, **body)
        self.assertEqual(self.count(OrdenCompra), 1)

    def test_quote_purchase_stock_and_costs(self):
        stock = self.db.scalar(select(Existencia).where(Existencia.empresa_id == self.company.id))
        stock.cantidad = D(0)
        supplier = Proveedor(empresa_id=self.company.id, nombre="Proveedor de prueba")
        self.db.add(supplier)
        self.db.commit()
        customer = self.post("/crm/clients", 201, nombre_comercial="Cliente de prueba")["id"]
        quote = self.post("/crm/quotes", 201, cliente_id=customer, titulo="Instalación",
                          items=[dict(descripcion="Servicio", cantidad=2, precio_unitario=150)])
        url = "/crm/quotes/" + quote["id"]
        self.post(url + "/send")
        self.post(url + "/accept")
        project_id = self.post(url + "/convert-to-project")["project_id"]
        self.post(url + "/convert-to-project", 409)
        self.assertEqual(self.count(PMProyecto), 1)
        base = "/pm/projects/" + project_id
        project = self.request(base)
        self.assertEqual((project["crm_cliente_id"], D(project["presupuesto_estimado"])), (customer, D(300)))
        self.assertEqual(self.request(url)["proyecto_pm_id"], project_id)
        material = self.material.id
        warehouse = self.warehouse.id
        plan = self.post(base + "/materials/plan", 201, material_id=material,
                         cantidad_planificada=4, costo_unitario_estimado=5)
        req = self.post(base + "/requisitions", 201, items=[dict(plan_id=plan["id"], cantidad_solicitada=4)])
        self.assertEqual(req["proyecto_id"], project_id)
        self.post("/pm/requisitions/" + req["id"] + "/submit")
        route = "/inventory/requisitions/" + req["id"]
        self.post(route + "/approve", items=[dict(detail_id=req["details"][0]["id"], cantidad_aprobada=4)])
        order_body = dict(proveedor_id=supplier.id, almacen_destino_id=warehouse, folio="OC-PRUEBA")
        order = self.post(route + "/create-purchase-order", 201, **order_body)
        self.assertEqual(order["requisicion_id"], req["id"])
        self.post(route + "/create-purchase-order", 409, **order_body)
        purchase = "/inventory/purchase-orders/" + order["id"]
        line = order["details"][0]["id"]
        self.request(purchase + "/details/" + line, "PUT", cantidad=4, costo_unitario=5)
        self.post(purchase + "/issue")
        receipt = dict(almacen_id=warehouse, items=[dict(detail_id=line, cantidad=4)])
        self.post(purchase + "/receive", **receipt)
        self.post(purchase + "/receive", 409, **receipt)
        self.assertEqual(self.units(), D(4))
        costs = base + "/costs"
        self.assertEqual(D(self.request(costs)["costo_materiales_real"]), D(0))
        details = dict(material_id=material, almacen_id=warehouse)
        self.post(base + "/materials/consume", 409, cantidad=3, **details)
        self.assertEqual(self.units(), D(4))
        self.request(base, "PUT", estatus="activo")
        self.post(base + "/materials/consume", cantidad=3, **details)
        self.assertEqual(self.units(), D(1))
        self.assertEqual(D(self.request(costs)["costo_materiales_real"]), D(15))
        self.post(base + "/materials/return", cantidad=1, **details)
        self.assertEqual(self.units(), D(2))
        final = self.request(costs)
        self.assertEqual((D(final["costo_materiales_real"]), D(final["costo_total_real"])), (D(10), D(10)))
