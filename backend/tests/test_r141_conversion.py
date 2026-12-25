import unittest
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import event
from sqlalchemy.dialects import mssql
from app.models import Plan
from app.models.crm import CRMCotizacion, CRMCotizacionItem
from app.models.pm import PMProyecto, PMPresupuesto, PMPresupuestoPartida
from app.services import crm
from tests import test_crm_quote_commercial_contract as fixtures


class QuoteBudgetTests(unittest.TestCase):
    tearDown = fixtures.CrmQuoteCommercialContractTests.tearDown
    item = fixtures.CrmQuoteCommercialContractTests.item
    payload = fixtures.CrmQuoteCommercialContractTests.payload
    create = fixtures.CrmQuoteCommercialContractTests.create

    def setUp(self):
        fixtures.CrmQuoteCommercialContractTests.setUp(self)
        self.db.query(Plan).filter_by(code="total").one().modules = ["crm", "pm"]
        self.db.commit()
        self.key = self.create().id
        self.quote = self.db.get(CRMCotizacion, self.key)
        self.quote.estatus = "aceptada"
        self.db.commit()

    def convert(self, role="owner"):
        return crm.convert_crm_quote_to_project(
            self.db, empresa=self.company, user=self.user, membership_role=role,
            quote_id=self.key, nombre_proyecto=None, fecha_inicio=None, fecha_fin_estimada=None, ip_address=None,
        )

    def test_conversion_compiles_for_azure_sql(self):
        statements = []

        def capture(state):
            if state.is_update:
                sql = str(state.statement.compile(dialect=mssql.dialect()))
                if sql.startswith("UPDATE crm_cotizaciones "):
                    statements.append(sql)

        event.listen(self.db, "do_orm_execute", capture)
        try:
            self.convert()
        finally:
            event.remove(self.db, "do_orm_execute", capture)
        self.assertEqual(len(statements), 1)
        self.assertIn("crm_cotizaciones.activo = 1", statements[0])
        self.assertIn("crm_cotizaciones.proyecto_pm_id IS NULL", statements[0])
        self.assertIn("crm_cotizaciones.empresa_id =", statements[0])

    def test_net_sale_and_single_conversion(self):
        result = self.convert()
        self.db.commit()
        project = self.db.get(PMProyecto, result.project_id)
        self.assertEqual(project.presupuesto_estimado, Decimal("220.40"))
        budget = self.db.query(PMPresupuesto).filter_by(proyecto_id=project.id, empresa_id=self.company.id).one()
        self.assertEqual(budget.total_venta, 190)
        self.assertEqual(budget.total_costo, 0)
        line = self.db.query(PMPresupuestoPartida).filter_by(presupuesto_id=budget.id).one()
        self.assertEqual((line.cantidad, line.precio_unitario_manual), (2, 95))
        with self.assertRaises(HTTPException) as error:
            self.convert()
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.db.query(PMProyecto).count(), 1)

    def test_standard_r14_sale_and_cost(self):
        line = self.quote.items[0]
        line.cantidad, line.precio_unitario, line.descuento = 10, 15, 0
        line.subtotal, line.impuesto, line.total = 150, 24, 174
        crm.recalculate_quote_totals(self.quote)
        self.db.commit()
        self.convert()
        self.db.commit()
        self.assertEqual(self.db.query(PMProyecto).one().presupuesto_estimado, 174)
        self.assertEqual(self.db.query(PMPresupuesto).one().total_venta, 150)
        self.assertEqual(self.db.query(PMPresupuestoPartida).one().cantidad, 10)

    def test_admin_multiple_lines(self):
        self.db.add(CRMCotizacionItem(
            empresa_id=self.company.id, cotizacion_id=self.key, descripcion="Extra",
            cantidad=10, precio_unitario=15, descuento=0, impuesto_tasa=0,
            subtotal=150, impuesto=0, total=150, orden=2,
        ))
        self.quote.subtotal = 340
        self.quote.total = Decimal("370.40")
        self.db.commit()
        self.convert("admin")
        self.assertEqual(self.db.query(PMPresupuesto).one().total_venta, 340)
        self.assertEqual(self.db.query(PMPresupuestoPartida).count(), 2)

    def test_draft_and_unprivileged_requests(self):
        with self.assertRaises(HTTPException) as denied:
            self.convert("usuario")
        self.assertEqual(denied.exception.status_code, 403)
        self.quote.estatus = "borrador"
        with self.assertRaises(HTTPException):
            self.convert()
        self.assertEqual(self.db.query(PMProyecto).count(), 0)

    def test_no_budget_permission(self):
        self.convert("gerente_proyectos")
        self.assertEqual(self.db.query(PMPresupuesto).count(), 0)

    def test_invalid_rounding_rolls_back(self):
        self.quote.items[0].cantidad = 300
        self.db.commit()
        with self.assertRaises(HTTPException) as error:
            self.convert()
        self.assertEqual(error.exception.status_code, 409)
        self.db.rollback()
        self.assertIsNone(self.quote.proyecto_pm_id)
        self.assertEqual(self.db.query(PMProyecto).count(), 0)
