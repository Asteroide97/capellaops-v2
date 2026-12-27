"""Financial integrity through real ASGI routes and independent connections to synthetic SQLite data."""
import unittest, asyncio, json, tempfile, sqlite3, random, threading
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal as D
from pathlib import Path
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from app.models.procurement import Proveedor, OrdenCompraRecepcion, OrdenCompra
from tests import test_pm_physical_progress as flows

class Finance(unittest.TestCase):
    request = flows.ProjectFlow.request
    post = flows.ProjectFlow.post
    count = flows.ProjectFlow.count
    units = flows.ProjectFlow.units

    def setUp(self):
        flows.ProjectFlow.setUp(self)
        self.temp = tempfile.TemporaryDirectory()
        filename = Path(self.temp.name) / 'isolated.db'
        assert self.engine.url.database == ':memory:'
        self.db.close()
        with self.engine.connect() as source, closing(sqlite3.connect(filename)) as target:
            source.connection.driver_connection.backup(target)
        self.engine.dispose()
        self.engine = create_engine('sqlite:///' + filename.as_posix(), connect_args={'timeout': 8, 'check_same_thread': False})
        with self.engine.begin() as c:
            c.exec_driver_sql('PRAGMA journal_mode=WAL')
            c.exec_driver_sql('PRAGMA foreign_keys=ON')
        self.db = Session(self.engine, autoflush=False)
        for name in ['user', 'company', 'member', 'material', 'warehouse']:
            setattr(self, name, self.db.merge(getattr(self, name), load=False))
        self.db.commit()
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(self.engine.dispose)
        self.addCleanup(self.db.close)
        p = self.post('/pm/projects', 201, nombre='QA R1410', estatus='activo', presupuesto_estimado=1000)
        self.base = '/pm/projects/' + p['id']
        self.task = self.post(self.base + '/tasks', 201, titulo='FIN-01', porcentaje_avance=0)['id']
        self.hm = self.base + '/time-entries'
        self.hr = dict(tarea_id=self.task, usuario_id=self.user.id, fecha='2026-12-26', horas=2.5, descripcion='QA-HT')
        self.material.costo_unitario = D(5)
        self.db.commit()
        self.move = dict(material_id=self.material.id, almacen_id=self.warehouse.id, tarea_id=self.task)

    def pair(self, route, body):
        barrier = threading.Barrier(2, timeout=10)

        def work(i):
            sent = []

            async def receive():
                return dict(type='http.request', body=json.dumps(body).encode(), more_body=False)

            async def send(msg):
                sent.append(msg)
            scope = dict(type='http', asgi={'version': '3.0'}, http_version='1.1', method='POST', scheme='http', path=route, raw_path=route.encode(), query_string=b'', headers=[(b'content-type', b'application/json'), (b'authorization', ('Bearer ' + self.token).encode())], client=('127.0.0.1', 10 + i), server=('local-test', 80))
            barrier.wait()
            try:
                asyncio.run(self.app(scope, receive, send))
                return sent[0]['status']
            except Exception as exc:
                return type(exc).__name__
        self.db.rollback()
        with ThreadPoolExecutor(max_workers=2) as pool:
            out = list(pool.map(work, [0, 1]))
        self.db.expire_all()
        return sorted(out, key=str)

    def tariff(self):
        return self.post('/pm/rates/users', 201, usuario_id=self.user.id, usuario_email=self.user.email, tarifa_hora=100, effective_from='2026-12-26', effective_to='2026-12-26')

    def plan(self, amt=1000):
        b = self.post(self.base + '/budget', 201, nombre='QA')
        root = '/pm/budgets/' + b['id']
        item = self.post(root + '/items', 201, nombre='QA', codigo='FIN-01', cantidad=1, precio_unitario_manual=amt)
        line = '/pm/budget-items/' + item['id']
        self.post(line + '/materials', 201, material_id=self.material.id, cantidad_por_unidad=6, costo_unitario=5)
        self.post(line + '/labor', 201, descripcion='Work', horas_por_unidad=3, tarifa_hora=100)
        self.post(root + '/indirects', 201, nombre='Overhead', monto=20)
        self.post(root + '/approve')
        self.part = item['id']

    def estimation(self, pct, label='A', **extra):
        e = self.post(self.base + '/estimations', 201, nombre='QA ' + label, **extra)
        path = '/pm/estimations/' + e['id']
        data = dict(presupuesto_partida_id=self.part, tarea_id=self.task, avance_actual_pct=pct)
        self.post(path + '/details', 201, **data)
        self.post(path + '/details', 409, **data)
        self.post(path + '/submit')
        ap = self.post(path + '/approve')
        return (path, ap)

    def test_labor_preserves_rate_on_note_change(self):
        a = self.post(self.hm, 201, **self.hr)
        self.assertEqual(D(a['costo_total_snapshot']), 0)
        self.tariff()
        self.assertEqual(D(self.request(self.base + '/costs')['costo_horas_real']), 0)
        b = self.request('/pm/time-entries/' + a['id'], 'PUT', descripcion='QA nota')
        self.assertEqual(D(b['costo_total_snapshot']), 0)
        self.post('/pm/time-entries/' + a['id'] + '/deactivate')
        c = self.post(self.hm, 201, **self.hr)
        self.assertEqual(D(c['costo_total_snapshot']), 250)
        self.assertEqual(D(self.request(self.base + '/costs')['costo_total_real']), 250)


    def test_cancellation_preserves_partial_collection(self):
        self.plan()
        path, _ = self.estimation(100)
        self.post(path + '/mark-collected', monto_cobrado=300, saldo_esperado=1000)
        self.post(path + '/cancel', 409)
        summary = self.request(self.base + '/estimations-summary')
        self.assertEqual((D(summary['total_cobrado']), D(summary['pendiente_por_cobrar'])), (300, 700))
        self.post(path + '/mark-collected', monto_cobrado=700, saldo_esperado=700)
        self.post(path + '/cancel', 409)
        self.assertEqual(D(self.request(self.base + '/estimations-summary')['total_cobrado']), 1000)

    def test_cancel_only_before_approval(self):
        self.plan()
        for submit in (False, True):
            estimate = self.post(self.base + '/estimations', 201, nombre='Preapproval')
            path = '/pm/estimations/' + estimate['id']
            if submit:
                self.post(path + '/details', 201, presupuesto_partida_id=self.part, tarea_id=self.task, avance_actual_pct=25)
                self.post(path + '/submit')
            for _ in range(2):
                self.assertEqual(self.post(path + '/cancel')['estatus'], 'cancelada')
        approved, _ = self.estimation(25)
        self.post(approved + '/cancel', 409)
        self.post(approved + '/mark-sent')
        self.post(approved + '/cancel', 409)
        self.assertEqual(D(self.request(self.base + '/estimations-summary')['pendiente_por_cobrar']), 250)

    def test_estimation_retry(self):
        self.plan()
        e, ap = self.estimation(25, retencion_pct=10, anticipo_aplicado=25)
        self.assertEqual(D(ap['monto_aprobado']), 200)
        self.post(e + '/approve', 409)
        self.post(e + '/mark-collected', 409, monto_cobrado=201)
        path = e + '/mark-collected'
        self.post(path, 409, monto_cobrado=50)
        self.post(path, monto_cobrado=50, saldo_esperado=200)
        self.post(path, 409, monto_cobrado=50, saldo_esperado=200)
        self.post(path, monto_cobrado=150, saldo_esperado=150)
        self.post(path, 409, monto_cobrado=150, saldo_esperado=150)
        self.post(path, 409, monto_cobrado=150)
        s = self.request(self.base + '/estimations-summary')
        self.assertEqual((D(s['total_cobrado']), D(s['pendiente_por_cobrar'])), (200, 0))

    def test_separate_payments_and_zero_net(self):
        self.plan()
        a, _ = self.estimation(25, anticipo_aplicado=250)
        self.post(a + '/mark-collected', monto_cobrado=0, saldo_esperado=0)
        b, _ = self.estimation(50, 'B')
        for balance in (250, 125):
            self.post(b + '/mark-collected', monto_cobrado=125, saldo_esperado=balance)
        self.assertEqual(D(self.request(self.base + '/estimations-summary')['total_cobrado']), 250)

    def test_executive_basis(self):
        self.plan()
        self.tariff()
        self.post(self.hm, 201, **self.hr)
        self.post(self.base + '/materials/consume', cantidad=5, **self.move)
        self.post(self.base + '/materials/return', cantidad=1, **self.move)
        result = self.request('/pm/reports/executive')
        row = result['projects'][0]
        self.assertEqual(tuple((D(row[k]) for k in ('presupuesto', 'costo_real', 'variacion_costo'))), (350, 270, 80))
        self.assertEqual(D(result['financial_summary']['variacion_costo']), 80)
        self.assertEqual(D(result['kpis']['margen_estimado_global']), 730)

    def test_manual_closure(self):
        self.post('/pm/projects', 409, nombre='No progress', estatus='completado')
        p = self.post('/pm/projects', 201, nombre='Manual', estatus='activo')
        url = '/pm/projects/' + p['id']
        self.request(url, 'PUT', 409, estatus='completado')
        self.request(url, 'PUT', estatus='completado', porcentaje_avance=100)
        self.post(url + '/tasks', 409, titulo='Post closure')
        self.request(url, 'PUT', estatus='activo')
        self.post(url + '/tasks', 201, titulo='After reopening')

    def test_rounding_reconciles(self):
        self.plan(100.01)
        _, a = self.estimation(50)
        _, b = self.estimation(100, 'B')
        self.assertEqual((D(a['monto_bruto']), D(b['monto_bruto'])), (D('50.01'), D('50.00')))

    def test_close(self):
        self.tariff()
        self.request(self.base, 'PUT', 409, estatus='completado')
        entry = self.post(self.hm, 201, **self.hr)
        self.request('/pm/tasks/' + self.task, 'PUT', estatus='completada')
        closed = self.request(self.base, 'PUT', estatus='completado')
        self.assertEqual(D(closed['porcentaje_avance']), 100)
        self.post(self.base + '/materials/consume', 409, cantidad=1, **self.move)
        self.post(self.base + '/materials/return', 409, cantidad=1, **self.move)
        self.assertEqual(self.pair(self.hm, dict(self.hr, descripcion='Extra')), [409, 409])
        self.request('/pm/time-entries/' + entry['id'], 'PUT', 409, horas=5)
        self.post('/pm/time-entries/' + entry['id'] + '/deactivate', 409)
        self.assertEqual(D(self.request(self.base + '/costs')['costo_horas_real']), 250)

    def test_concurrent_hour(self):
        self.tariff()
        st = self.pair(self.hm, self.hr)
        self.assertEqual(st, [201, 409])
        self.assertEqual(len(self.request(self.hm)['items']), 1)
        self.assertEqual(D(self.request(self.base + '/costs')['costo_horas_real']), 250)
        self.post(self.hm, 409, **dict(self.hr, descripcion='  qa-ht '))
        other = self.post(self.hm, 201, **dict(self.hr, descripcion='Different task detail'))
        self.request('/pm/time-entries/' + other['id'], 'PUT', 409, descripcion='QA-HT')

    def test_simultaneous_detail_approval_and_full_payment(self):
        self.plan()
        estimate = self.post(self.base + '/estimations', 201, nombre='Single')
        path = '/pm/estimations/' + estimate['id']
        data = dict(presupuesto_partida_id=self.part, tarea_id=self.task, avance_actual_pct=25)
        self.assertEqual(self.pair(path + '/details', data), [201, 409])
        self.post(path + '/submit')
        self.assertEqual(self.pair(path + '/approve', {}), [200, 409])
        self.assertEqual(self.pair(path + '/mark-collected', dict(monto_cobrado=250, saldo_esperado=250)), [200, 409])
        self.assertEqual(D(self.request(self.base + '/estimations-summary')['total_cobrado']), 250)

    def test_closed_financial_actions(self):
        self.plan()
        path, _ = self.estimation(25)
        self.request('/pm/tasks/' + self.task, 'PUT', estatus='completada')
        self.request(self.base, 'PUT', estatus='completado')
        self.post(self.base + '/estimations', 409, nombre='Extra')
        self.post(path + '/mark-collected', 409, monto_cobrado=250, saldo_esperado=250)
        self.post(self.base + '/budget', 409, nombre='Extra')
        self.request(self.base, 'PUT', estatus='activo')
        self.post(path + '/mark-collected', monto_cobrado=250, saldo_esperado=250)

    def test_concurrent_cash(self):
        self.plan()
        path, a = self.estimation(60)
        st = self.pair(path + '/mark-collected', dict(monto_cobrado=100, saldo_esperado=600))
        s = self.request(self.base + '/estimations-summary')
        self.assertEqual(st, [200, 409])
        self.assertEqual((D(s['total_cobrado']), D(s['pendiente_por_cobrar'])), (100, 500))

    def test_consume_return(self):
        expected = 20
        self.assertEqual(self.units(), expected)
        for action, v in [('consume', 16), ('return', 16), ('consume', 1), ('return', 1)]:
            st = self.pair(self.base + '/materials/' + action, dict(cantidad=v, notas='QA-' + action, **self.move))
            if v == 16:
                self.assertEqual(st, [200, 409])
            self.assertIn(st, ([200, 409], [200, 200]))
            expected += (1 if action == 'return' else -1) * v * st.count(200)
            self.assertEqual(self.units(), expected)
            self.assertTrue(0 <= self.units() <= 20)
            self.assertEqual(D(self.request(self.base + '/costs')['costo_total_real']), (20 - self.units()) * 5)

    def test_receive(self):
        s = Proveedor(empresa_id=self.company.id, nombre='QA PROV')
        self.db.add(s)
        self.db.commit()
        plan = self.post(self.base + '/materials/plan', 201, material_id=self.material.id, tarea_id=self.task, cantidad_planificada=4, costo_unitario_estimado=5)
        req = self.post(self.base + '/requisitions', 201, tarea_id=self.task, items=[dict(plan_id=plan['id'], cantidad_solicitada=4)])
        self.post('/pm/requisitions/' + req['id'] + '/submit')
        route = '/inventory/requisitions/' + req['id']
        self.post(route + '/approve', items=[dict(detail_id=req['details'][0]['id'], cantidad_aprobada=4)])
        st = self.pair(route + '/create-purchase-order', dict(proveedor_id=s.id, almacen_destino_id=self.warehouse.id, folio='QA-OC'))
        self.assertEqual(st, [201, 409])
        self.assertEqual(self.count(OrdenCompra), 1)
        pur = '/inventory/purchase-orders/' + self.db.scalar(select(OrdenCompra.id))
        line = self.request(pur)['details'][0]['id']
        self.request(pur + '/details/' + line, 'PUT', cantidad=4, costo_unitario=5)
        self.post(pur + '/issue')
        for qty in (1, 3):
            st = self.pair(pur + '/receive', dict(almacen_id=self.warehouse.id, documento_referencia='QA-REC' + str(qty), items=[dict(detail_id=line, cantidad=qty)]))
            self.assertEqual(st, [200, 409])
            self.assertEqual(self.units(), 21 if qty == 1 else 24)
            self.assertEqual(self.count(OrdenCompraRecepcion), 1 if qty == 1 else 2)
            if qty == 1:
                self.post(pur + '/receive', 409, almacen_id=self.warehouse.id, documento_referencia=' qa-rec1 ', items=[dict(detail_id=line, cantidad=1)])

    def test_monkey(self):
        rng = random.Random(1410)
        balance = 20
        ok = denied = 0
        for n in range(72):
            direction = rng.choice(['consume', 'return'])
            qty = rng.choice([1, 1, 2, 3, 5, 10, 20, 21])
            nextbal = balance + (qty if direction == 'return' else -qty)
            expected = 200 if 0 <= nextbal <= 20 else 409
            self.post(self.base + '/materials/' + direction, expected, cantidad=qty, **self.move)
            if expected == 200:
                balance = nextbal
                ok += 1
            else:
                denied += 1
            self.assertEqual(self.units(), balance)
            cost = D(self.request(self.base + '/costs')['costo_materiales_real'])
            self.assertEqual(cost, (20 - balance) * D(self.material.costo_unitario or 0))
        self.assertEqual((ok, denied, balance), (49, 23, 7))
