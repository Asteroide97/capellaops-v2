"""Commercial descriptions must match ordinary account permissions and limits."""
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import select
from app.models import EmpresaUsuario

from app.api.routes import billing, crm, pm, pos, procurement
from app.models import Plan
from app.services import access, seed
from tests import test_superadmin_trial_access as trial


CATALOG = json.loads((Path(__file__).resolve().parents[2] / "frontend/src/commercial.json").read_text(encoding="utf-8"))
ENDPOINTS = {
    "/inventory/warehouses": "inventory",
    "/inventory/suppliers": "inventory",
    "/inventory/purchase-orders": "inventory",
    "/pos/shifts": "pos",
    "/pos/sales": "pos",
    "/crm/clients": "crm",
    "/crm/quotes": "crm",
    "/pm/config": "pm",
}


class CatalogTests(unittest.TestCase):
    setUp = trial.TrialProtectedRequestTests.setUp
    tearDown = trial.TrialProtectedRequestTests.tearDown
    login = trial.TrialProtectedRequestTests.login
    http = trial.TrialProtectedRequestTests.http

    def test_catalog_contract(self):
        self.assertEqual(CATALOG["trialDays"], 15)
        self.assertEqual([item["code"] for item in CATALOG["plans"]], ["basico", "pro", "total"])
        for item in CATALOG["plans"]:
            code = item["code"]
            self.assertEqual(item["users"], seed.PLAN_SEED_DATA[code]["max_usuarios"])
            self.assertEqual(item["warehouses"], seed.PLAN_SEED_DATA[code]["max_almacenes"])
            self.assertEqual(item["modules"], [m for m in access.PLAN_CATALOG[code] if m != "billing_pending"])

    def check_plan(self, code):
        seed.seed_default_plans(self.db)
        plan = self.db.get(Plan, code)
        saved = (plan.ventas_ilimitadas, plan.max_facturas_mensuales)
        self.company.plan_code = code
        seed.sync_company_modules(self.company, code)
        self.db.commit()
        self.assertFalse(self.user.is_superadmin)
        headers = self.login()
        expected = next(p for p in CATALOG["plans"] if p["code"] == code)
        status, me = self.http("GET", "/me", headers=headers)
        self.assertEqual(status, 200)
        self.assertEqual([m["name"] for m in me["modules"] if m["enabled"] and not m["pending"]], expected["modules"])
        limits = me["limits"]
        self.assertEqual(limits["max_usuarios"], expected["users"])
        self.assertEqual(limits["max_almacenes"], expected["warehouses"])
        self.assertEqual(limits["max_facturas_mensuales"], 0)
        self.assertEqual(limits["ventas_ilimitadas"], "pos" in expected["modules"])
        self.db.refresh(plan)
        self.assertEqual((plan.ventas_ilimitadas, plan.max_facturas_mensuales), saved)
        # The fiscal work queue is role-based and does not issue CFDI.
        # The queue requires both a plan with POS and a manager membership.
        from fastapi import FastAPI

        def with_routers():
            app = FastAPI()
            for api in [billing, crm, pm, pos, procurement]:
                app.include_router(api.router)
            return app

        member = self.db.scalar(select(EmpresaUsuario).filter_by(empresa_id=self.company.id, usuario_id=self.user.id))
        with patch.object(trial, "FastAPI", side_effect=with_routers):
            for role in ["owner", "admin", "user", "almacenista"]:
                member.role = role
                self.db.commit()
                with self.subTest(role=role, operation="invoice request queue"):
                    status, _ = self.http("GET", "/billing/pos/invoice-requests", headers=headers)
                    self.assertEqual(status, 200 if role in {"owner", "admin"} and code != "basico" else 403)
                for path, module in ENDPOINTS.items():
                    with self.subTest(path=path, role=role):
                        status, _ = self.http("GET", path, headers=headers)
                        self.assertEqual(status, 200 if role in {"owner", "admin"} and module in expected["modules"] else 403)

    def test_basic(self):
        self.check_plan("basico")

    def test_pro(self):
        self.check_plan("pro")

    def test_total(self):
        self.check_plan("total")
