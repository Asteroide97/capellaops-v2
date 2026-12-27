from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from uuid import uuid4

import sqlalchemy as sa
from sqlalchemy import create_engine, event, inspect, select, text
from sqlalchemy.dialects import mssql
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.schema import CreateIndex, CreateTable
from sqlalchemy.exc import IntegrityError

from app.models import Empresa, EmpresaUsuario, Plan, Usuario
from app.models.pm import EmpresaPMConfig, PMPresupuesto, PMPresupuestoPartida, PMPresupuestoTaskLink, PMProyecto
from app.services.pm import PMContext, create_budget_item, get_project_costs


class PMBudgetSchemaRepairMigrationTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.backend_dir = Path(__file__).resolve().parents[1]
        cls.temp_root = Path(tempfile.mkdtemp(prefix="pm-budget-schema-repair-"))
        cls.template_0044_path = cls.temp_root / "template_0044.db"
        cls.template_0045_path = cls.temp_root / "template_0045.db"
        cls._create_template(cls.template_0044_path, "20260621_0044")
        cls._create_template(cls.template_0045_path, "20260805_0045")

    @classmethod
    def tearDownClass(cls) -> None:
        shutil.rmtree(cls.temp_root, ignore_errors=True)

    @classmethod
    def _create_template(cls, target_path: Path, revision: str) -> None:
        env = dict(__import__("os").environ)
        env["DATABASE_URL"] = f"sqlite:///{target_path.as_posix()}"
        result = subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", revision],
            cwd=cls.backend_dir,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            raise RuntimeError(
                f"Alembic template upgrade to {revision} failed:\nSTDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}"
            )

    @classmethod
    def _load_migration_module(cls, filename: str, module_name: str):
        migration_path = cls.backend_dir / "alembic" / "versions" / filename
        spec = importlib.util.spec_from_file_location(module_name, migration_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"No se pudo cargar la migracion {filename}")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    @staticmethod
    def _fake_mssql_bind_with_rows(rows: list[dict]):
        class FakeMappingsResult:
            def __init__(self, payload: list[dict]) -> None:
                self.payload = payload

            def all(self) -> list[dict]:
                return self.payload

        class FakeExecuteResult:
            def __init__(self, payload: list[dict]) -> None:
                self.payload = payload

            def mappings(self) -> FakeMappingsResult:
                return FakeMappingsResult(self.payload)

        class FakeBind:
            dialect = type("FakeDialect", (), {"name": "mssql"})()

            def __init__(self, payload: list[dict]) -> None:
                self.payload = payload

            def execute(self, _statement, _params=None) -> FakeExecuteResult:
                return FakeExecuteResult(self.payload)

        return FakeBind(rows)

    def setUp(self) -> None:
        self.db_path = self.temp_root / f"{self._testMethodName}.db"
        self.engine = None
        self.db = None
        self.SessionLocal = None

    def tearDown(self) -> None:
        if self.db is not None:
            self.db.close()
        if self.engine is not None:
            self.engine.dispose()
        if self.db_path.exists():
            self.db_path.unlink()

    def _prepare_database(self, template_path: Path) -> None:
        shutil.copyfile(template_path, self.db_path)
        self._connect_current_database()

    def _connect_current_database(self) -> None:
        self.engine = create_engine(f"sqlite:///{self.db_path.as_posix()}", future=True)

        @event.listens_for(self.engine, "connect")
        def _enable_sqlite_foreign_keys(dbapi_connection, _connection_record) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        self.SessionLocal = sessionmaker(bind=self.engine, autoflush=False, autocommit=False, class_=Session)
        self.db = self.SessionLocal()

    def _upgrade(self, revision: str = "head") -> None:
        env = dict(__import__("os").environ)
        env["DATABASE_URL"] = f"sqlite:///{self.db_path.as_posix()}"
        if self.db is not None:
            self.db.close()
            self.db = None
        if self.engine is not None:
            self.engine.dispose()
            self.engine = None
        result = subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", revision],
            cwd=self.backend_dir,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            self.fail(f"Alembic upgrade to {revision} failed:\nSTDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}")
        self._connect_current_database()

    def _seed_company_context(self, *, suffix: str) -> tuple[Empresa, Usuario, PMContext, PMProyecto, PMPresupuesto]:
        plan = Plan(code=f"basic-{suffix}", name=f"Basic {suffix}", modules=["pm"])
        company = Empresa(
            name=f"Empresa {suffix}",
            slug=f"empresa-{suffix}",
            plan_code=plan.code,
            access_status="active",
            trial_ends_at=datetime.now(timezone.utc) + timedelta(days=30),
        )
        user = Usuario(
            id=str(uuid4()),
            email=f"{suffix}@example.com",
            full_name=f"User {suffix}",
            password_hash="hash",
            is_active=True,
            is_superadmin=False,
        )
        # 0044/0045 predate email_verified_at and warehouse_ids. Insert only historical fields.
        self.db.add_all([plan, company])
        self.db.execute(Usuario.__table__.insert().values(
            id=user.id, email=user.email, full_name=user.full_name, password_hash=user.password_hash,
            is_active=user.is_active, is_superadmin=user.is_superadmin,
        ))
        self.db.flush()

        self.db.execute(EmpresaUsuario.__table__.insert().values(
            empresa_id=company.id,
            usuario_id=user.id,
            role="admin",
            is_active=True,
        ))
        config = EmpresaPMConfig(
            empresa_id=company.id,
            pm_enabled=True,
            pm_tareas_enabled=True,
            pm_materiales_enabled=True,
            pm_tiempo_enabled=True,
            pm_templates_enabled=False,
            pm_comercial_enabled=False,
            pm_portal_enabled=True,
        )
        project = PMProyecto(
            empresa_id=company.id,
            nombre=f"Proyecto {suffix}",
            codigo=None,
            estatus="activo",
            prioridad="media",
            created_by=user.id,
            updated_by=user.id,
        )
        self.db.add_all([config, project])
        self.db.flush()
        budget = PMPresupuesto(
            empresa_id=company.id,
            proyecto_id=project.id,
            nombre="Presupuesto base",
            version=1,
            estatus="borrador",
            moneda="MXN",
            activo=True,
        )
        self.db.add(budget)
        self.db.flush()
        self.db.commit()

        pm_context = PMContext(user=user, empresa_id=company.id, membership_role="admin", config=config)
        return company, user, pm_context, project, budget

    def _insert_budget_item_without_lineage(
        self,
        *,
        company_id: str,
        budget_id: str,
        project_id: str,
        item_id: str | None = None,
        parent_id: str | None = None,
        codigo: str | None = None,
        nombre: str = "Partida base",
        tipo: str = "partida",
    ) -> str:
        item_id = item_id or str(uuid4())
        now = datetime.now(timezone.utc)
        is_partida = tipo == "partida"
        self.db.execute(
            text(
                """
                INSERT INTO pm_presupuesto_partidas (
                    id,
                    empresa_id,
                    presupuesto_id,
                    proyecto_id,
                    parent_id,
                    codigo,
                    nombre,
                    descripcion,
                    tipo,
                    unidad,
                    cantidad,
                    costo_unitario,
                    precio_unitario,
                    precio_unitario_manual,
                    subtotal_costo,
                    subtotal_venta,
                    margen_pct,
                    orden,
                    activo,
                    created_at,
                    updated_at
                ) VALUES (
                    :id,
                    :empresa_id,
                    :presupuesto_id,
                    :proyecto_id,
                    :parent_id,
                    :codigo,
                    :nombre,
                    :descripcion,
                    :tipo,
                    :unidad,
                    :cantidad,
                    :costo_unitario,
                    :precio_unitario,
                    :precio_unitario_manual,
                    :subtotal_costo,
                    :subtotal_venta,
                    :margen_pct,
                    :orden,
                    :activo,
                    :created_at,
                    :updated_at
                )
                """
            ),
            {
                "id": item_id,
                "empresa_id": company_id,
                "presupuesto_id": budget_id,
                "proyecto_id": project_id,
                "parent_id": parent_id,
                "codigo": codigo,
                "nombre": nombre,
                "descripcion": None,
                "tipo": tipo,
                "unidad": "servicio" if is_partida else None,
                "cantidad": 1,
                "costo_unitario": 0,
                "precio_unitario": 1000,
                "precio_unitario_manual": 1000 if is_partida else None,
                "subtotal_costo": 0,
                "subtotal_venta": 1000 if is_partida else 0,
                "margen_pct": 0,
                "orden": 1,
                "activo": True,
                "created_at": now,
                "updated_at": now,
            },
        )
        self.db.commit()
        return item_id

    def _insert_budget_item_with_lineage(
        self,
        *,
        company_id: str,
        budget_id: str,
        project_id: str,
        lineage_id: str | None,
        item_id: str | None = None,
        parent_id: str | None = None,
        codigo: str | None = None,
        nombre: str = "Partida con lineage",
        tipo: str = "partida",
    ) -> str:
        item_id = item_id or str(uuid4())
        now = datetime.now(timezone.utc)
        is_partida = tipo == "partida"
        self.db.execute(
            text(
                """
                INSERT INTO pm_presupuesto_partidas (
                    id,
                    empresa_id,
                    presupuesto_id,
                    proyecto_id,
                    parent_id,
                    lineage_id,
                    codigo,
                    nombre,
                    descripcion,
                    tipo,
                    unidad,
                    cantidad,
                    costo_unitario,
                    precio_unitario,
                    precio_unitario_manual,
                    subtotal_costo,
                    subtotal_venta,
                    margen_pct,
                    orden,
                    activo,
                    created_at,
                    updated_at
                ) VALUES (
                    :id,
                    :empresa_id,
                    :presupuesto_id,
                    :proyecto_id,
                    :parent_id,
                    :lineage_id,
                    :codigo,
                    :nombre,
                    :descripcion,
                    :tipo,
                    :unidad,
                    :cantidad,
                    :costo_unitario,
                    :precio_unitario,
                    :precio_unitario_manual,
                    :subtotal_costo,
                    :subtotal_venta,
                    :margen_pct,
                    :orden,
                    :activo,
                    :created_at,
                    :updated_at
                )
                """
            ),
            {
                "id": item_id,
                "empresa_id": company_id,
                "presupuesto_id": budget_id,
                "proyecto_id": project_id,
                "parent_id": parent_id,
                "lineage_id": lineage_id,
                "codigo": codigo,
                "nombre": nombre,
                "descripcion": None,
                "tipo": tipo,
                "unidad": "servicio" if is_partida else None,
                "cantidad": 1,
                "costo_unitario": 0,
                "precio_unitario": 1000,
                "precio_unitario_manual": 1000 if is_partida else None,
                "subtotal_costo": 0,
                "subtotal_venta": 1000 if is_partida else 0,
                "margen_pct": 0,
                "orden": 1,
                "activo": True,
                "created_at": now,
                "updated_at": now,
            },
        )
        self.db.commit()
        return item_id

    def _stamp_revision(self, revision: str) -> None:
        self.db.execute(text("UPDATE alembic_version SET version_num = :revision"), {"revision": revision})
        self.db.commit()

    def _reload_pm_context(self, *, user_id: str, company_id: str) -> PMContext:
        user = self.db.get(Usuario, user_id)
        config = self.db.execute(
            select(EmpresaPMConfig).where(EmpresaPMConfig.empresa_id == company_id)
        ).scalar_one()
        return PMContext(user=user, empresa_id=company_id, membership_role="admin", config=config)

    def test_upgrade_from_0044_to_head_repairs_schema_and_costs_query(self) -> None:
        self._prepare_database(self.template_0044_path)
        company, _user, pm_context, project, budget = self._seed_company_context(suffix="from0044")
        user_id = pm_context.user.id
        company_id = pm_context.empresa_id
        project_id = project.id
        self._insert_budget_item_without_lineage(
            company_id=company.id,
            budget_id=budget.id,
            project_id=project.id,
            codigo="01.01",
            nombre="Instalacion base",
        )

        self._upgrade("head")
        pm_context = self._reload_pm_context(user_id=user_id, company_id=company_id)

        inspector = inspect(self.engine)
        columns = {column["name"]: column for column in inspector.get_columns("pm_presupuesto_partidas")}
        self.assertIn("lineage_id", columns)
        self.assertFalse(columns["lineage_id"]["nullable"])
        self.assertTrue(inspector.has_table("pm_presupuesto_task_links"))
        null_count = self.db.execute(
            text("SELECT COUNT(*) FROM pm_presupuesto_partidas WHERE lineage_id IS NULL OR lineage_id = ''")
        ).scalar_one()
        self.assertEqual(null_count, 0)

        costs = get_project_costs(self.db, pm_context, project_id)
        self.assertIsNotNone(costs)

    def test_repair_stamped_0045_without_lineage_column(self) -> None:
        self._prepare_database(self.template_0044_path)
        company, _user, _pm_context, project, budget = self._seed_company_context(suffix="stamped0045")
        self._insert_budget_item_without_lineage(
            company_id=company.id,
            budget_id=budget.id,
            project_id=project.id,
            codigo="02.01",
            nombre="Partida sin lineage",
        )
        self._stamp_revision("20260805_0045")

        self._upgrade("head")

        inspector = inspect(self.engine)
        self.assertIn("lineage_id", {column["name"] for column in inspector.get_columns("pm_presupuesto_partidas")})
        self.assertTrue(inspector.has_table("pm_presupuesto_task_links"))

    def test_repair_fills_null_lineage_values_and_sets_not_null(self) -> None:
        self._prepare_database(self.template_0044_path)
        company, _user, _pm_context, project, budget = self._seed_company_context(suffix="null-lineage")
        self.db.execute(text("ALTER TABLE pm_presupuesto_partidas ADD COLUMN lineage_id VARCHAR(36)"))
        self.db.commit()
        self._insert_budget_item_with_lineage(
            company_id=company.id,
            budget_id=budget.id,
            project_id=project.id,
            lineage_id=None,
            codigo="03.01",
            nombre="Partida con lineage nulo",
        )
        self._stamp_revision("20260805_0045")

        self._upgrade("head")

        inspector = inspect(self.engine)
        lineage_column = next(column for column in inspector.get_columns("pm_presupuesto_partidas") if column["name"] == "lineage_id")
        self.assertFalse(lineage_column["nullable"])
        null_count = self.db.execute(
            text("SELECT COUNT(*) FROM pm_presupuesto_partidas WHERE lineage_id IS NULL OR lineage_id = ''")
        ).scalar_one()
        self.assertEqual(null_count, 0)

    def test_repair_creates_task_links_table_when_missing(self) -> None:
        self._prepare_database(self.template_0044_path)
        self._stamp_revision("20260805_0045")

        self._upgrade("head")

        inspector = inspect(self.engine)
        self.assertTrue(inspector.has_table("pm_presupuesto_task_links"))
        index_names = {index["name"] for index in inspector.get_indexes("pm_presupuesto_task_links")}
        self.assertIn("uq_pm_presupuesto_task_links_tarea_id_not_null", index_names)

    def test_repair_completes_partial_task_links_table_without_losing_rows(self) -> None:
        self._prepare_database(self.template_0044_path)
        company, _user, _pm_context, project, budget = self._seed_company_context(suffix="partial-links")
        self.db.execute(text("ALTER TABLE pm_presupuesto_partidas ADD COLUMN lineage_id VARCHAR(36)"))
        self.db.commit()

        lineage_id = str(uuid4())
        self._insert_budget_item_with_lineage(
            company_id=company.id,
            budget_id=budget.id,
            project_id=project.id,
            lineage_id=lineage_id,
            codigo="04.01",
            nombre="Partida con enlace parcial",
        )

        self.db.execute(
            text(
                """
                CREATE TABLE pm_presupuesto_task_links (
                    id VARCHAR(36) NOT NULL,
                    empresa_id VARCHAR(36) NOT NULL,
                    proyecto_id VARCHAR(36) NOT NULL,
                    lineage_id VARCHAR(36) NOT NULL,
                    tarea_id VARCHAR(36) NULL
                )
                """
            )
        )
        self.db.execute(
            text(
                """
                INSERT INTO pm_presupuesto_task_links (
                    id,
                    empresa_id,
                    proyecto_id,
                    lineage_id,
                    tarea_id
                ) VALUES (
                    :id,
                    :empresa_id,
                    :proyecto_id,
                    :lineage_id,
                    NULL
                )
                """
            ),
            {
                "id": str(uuid4()),
                "empresa_id": company.id,
                "proyecto_id": project.id,
                "lineage_id": lineage_id,
            },
        )
        self.db.commit()
        self._stamp_revision("20260805_0045")

        self._upgrade("head")

        inspector = inspect(self.engine)
        column_names = {column["name"] for column in inspector.get_columns("pm_presupuesto_task_links")}
        self.assertIn("source_presupuesto_id", column_names)
        self.assertIn("generated_from_budget", column_names)
        self.assertIn("sync_status", column_names)
        row_count = self.db.execute(text("SELECT COUNT(*) FROM pm_presupuesto_task_links")).scalar_one()
        self.assertEqual(row_count, 1)
        generated_value = self.db.execute(
            text("SELECT generated_from_budget, sync_status FROM pm_presupuesto_task_links")
        ).first()
        self.assertEqual(int(generated_value[0]), 0)
        self.assertEqual(generated_value[1], "linked")

    def test_repair_on_correct_0045_schema_keeps_lineage_and_does_not_duplicate_indexes(self) -> None:
        self._prepare_database(self.template_0045_path)
        company, user, pm_context, project, budget = self._seed_company_context(suffix="correct-0045")
        chapter_id = str(uuid4())
        item_id = str(uuid4())
        chapter_lineage = str(uuid4())
        item_lineage = str(uuid4())
        created_at = datetime.now(timezone.utc)
        base_insert = text(
            """
            INSERT INTO pm_presupuesto_partidas (
                empresa_id,
                presupuesto_id,
                proyecto_id,
                parent_id,
                lineage_id,
                codigo,
                nombre,
                descripcion,
                tipo,
                unidad,
                cantidad,
                costo_unitario,
                precio_unitario,
                precio_unitario_manual,
                subtotal_costo,
                subtotal_venta,
                margen_pct,
                orden,
                activo,
                id,
                created_at,
                updated_at
            ) VALUES (
                :empresa_id,
                :presupuesto_id,
                :proyecto_id,
                :parent_id,
                :lineage_id,
                :codigo,
                :nombre,
                :descripcion,
                :tipo,
                :unidad,
                :cantidad,
                :costo_unitario,
                :precio_unitario,
                :precio_unitario_manual,
                :subtotal_costo,
                :subtotal_venta,
                :margen_pct,
                :orden,
                :activo,
                :id,
                :created_at,
                :updated_at
            )
            """
        )
        self.db.execute(
            base_insert,
            {
                "empresa_id": company.id,
                "presupuesto_id": budget.id,
                "proyecto_id": project.id,
                "parent_id": None,
                "lineage_id": chapter_lineage,
                "codigo": "05",
                "nombre": "Capitulo 5",
                "descripcion": None,
                "tipo": "capitulo",
                "unidad": None,
                "cantidad": 1,
                "costo_unitario": 0,
                "precio_unitario": 0,
                "precio_unitario_manual": None,
                "subtotal_costo": 0,
                "subtotal_venta": 0,
                "margen_pct": 0,
                "orden": 1,
                "activo": True,
                "id": chapter_id,
                "created_at": created_at,
                "updated_at": created_at,
            },
        )
        self.db.execute(
            base_insert,
            {
                "empresa_id": company.id,
                "presupuesto_id": budget.id,
                "proyecto_id": project.id,
                "parent_id": chapter_id,
                "lineage_id": item_lineage,
                "codigo": "05.01",
                "nombre": "Partida estable",
                "descripcion": None,
                "tipo": "partida",
                "unidad": "servicio",
                "cantidad": 1,
                "costo_unitario": 0,
                "precio_unitario": 1000,
                "precio_unitario_manual": 1000,
                "subtotal_costo": 0,
                "subtotal_venta": 1000,
                "margen_pct": 0,
                "orden": 2,
                "activo": True,
                "id": item_id,
                "created_at": created_at,
                "updated_at": created_at,
            },
        )
        original_lineage = item_lineage
        self.db.commit()

        self._upgrade("head")

        refreshed = self.db.get(PMPresupuestoPartida, item_id)
        self.assertEqual(refreshed.lineage_id, original_lineage)
        inspector = inspect(self.engine)
        self.assertEqual(
            sum(1 for index in inspector.get_indexes("pm_presupuesto_partidas") if index["name"] == "ix_pm_presupuesto_partidas_lineage_id"),
            1,
        )
        self.assertEqual(
            sum(1 for index in inspector.get_indexes("pm_presupuesto_task_links") if index["name"] == "ix_pm_presupuesto_task_links_lineage_id"),
            1,
        )

    def test_0045_mssql_bridge_skips_conflicting_schema_changes(self) -> None:
        migration_0045 = self._load_migration_module(
            "20260805_0045_pm_budget_lineage_task_links.py",
            "pm_budget_lineage_0045_bridge",
        )
        fake_bind = type("FakeBind", (), {"dialect": type("FakeDialect", (), {"name": "mssql"})()})()

        with (
            mock.patch.object(migration_0045.op, "get_bind", return_value=fake_bind),
            mock.patch.object(migration_0045.op, "batch_alter_table") as batch_alter_table,
            mock.patch.object(migration_0045.op, "create_table") as create_table,
            mock.patch.object(migration_0045.op, "create_index") as create_index,
        ):
            migration_0045.upgrade()

        batch_alter_table.assert_not_called()
        create_table.assert_not_called()
        create_index.assert_not_called()

    def test_0046_task_link_fk_policy_compiles_without_delete_cascades_for_mssql(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_repair",
        )
        metadata = sa.MetaData()
        for table_name in (
            "empresas",
            "pm_proyectos",
            "pm_tareas",
            "pm_presupuestos",
            "pm_presupuesto_partidas",
        ):
            sa.Table(table_name, metadata, sa.Column("id", sa.String(length=36), primary_key=True))
        table = sa.Table(
            "pm_presupuesto_task_links",
            metadata,
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column("empresa_id", sa.String(length=36), nullable=False),
            sa.Column("proyecto_id", sa.String(length=36), nullable=False),
            sa.Column("lineage_id", sa.String(length=36), nullable=False),
            sa.Column("tarea_id", sa.String(length=36), nullable=True),
            sa.Column("source_presupuesto_id", sa.String(length=36), nullable=True),
            sa.Column("source_partida_id", sa.String(length=36), nullable=True),
            sa.Column("source_capitulo_id", sa.String(length=36), nullable=True),
            sa.Column("generated_from_budget", sa.Boolean(), nullable=False),
            sa.Column("sync_status", sa.String(length=20), nullable=False),
            sa.Column("source_hash", sa.String(length=64), nullable=True),
            sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint(
                migration_0046.SYNC_STATUS_CHECK,
                name="ck_pm_presupuesto_task_links_sync_status",
            ),
            sa.UniqueConstraint(
                "proyecto_id",
                "lineage_id",
                name="uq_pm_presupuesto_task_links_proyecto_lineage",
            ),
            *[
                sa.ForeignKeyConstraint(
                    spec["local_columns"],
                    [f"{spec['referred_table']}.{spec['remote_columns'][0]}"],
                    name=spec["name"],
                    ondelete=spec["ondelete"],
                )
                for spec in migration_0046.task_link_foreign_key_specs()
            ],
        )

        ddl = str(CreateTable(table).compile(dialect=mssql.dialect()))
        self.assertNotIn("ON DELETE CASCADE", ddl.upper())
        self.assertNotIn("ON DELETE SET NULL", ddl.upper())
        for spec in migration_0046.task_link_foreign_key_specs():
            self.assertIsNone(spec["ondelete"])

    def test_task_link_model_uses_portable_no_action_policy(self) -> None:
        ddl = str(CreateTable(PMPresupuestoTaskLink.__table__).compile(dialect=mssql.dialect()))
        self.assertNotIn("ON DELETE CASCADE", ddl.upper())
        self.assertNotIn("ON DELETE SET NULL", ddl.upper())

    def test_mssql_unique_definitions_fallback_when_unique_constraints_are_not_implemented(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_uniques",
        )
        fake_inspector = mock.Mock()
        fake_inspector.has_table.return_value = True
        fake_inspector.get_unique_constraints.side_effect = NotImplementedError()
        fake_inspector.get_indexes.return_value = []
        fake_bind = self._fake_mssql_bind_with_rows(
            [
                {
                    "object_name": "uq_pm_presupuesto_partidas_presupuesto_lineage",
                    "is_unique": 1,
                    "is_unique_constraint": 1,
                    "has_filter": 0,
                    "filter_definition": None,
                    "key_ordinal": 1,
                    "column_name": "presupuesto_id",
                },
                {
                    "object_name": "uq_pm_presupuesto_partidas_presupuesto_lineage",
                    "is_unique": 1,
                    "is_unique_constraint": 1,
                    "has_filter": 0,
                    "filter_definition": None,
                    "key_ordinal": 2,
                    "column_name": "lineage_id",
                },
            ]
        )

        with (
            mock.patch.object(migration_0046, "get_inspector", return_value=fake_inspector),
            mock.patch.object(migration_0046, "get_bind", return_value=fake_bind),
        ):
            definitions = migration_0046.get_unique_definitions("pm_presupuesto_partidas")

        self.assertEqual(len(definitions), 1)
        self.assertEqual(definitions[0]["name"], "uq_pm_presupuesto_partidas_presupuesto_lineage")
        self.assertEqual(definitions[0]["columns"], ("presupuesto_id", "lineage_id"))

    def test_unique_columns_exist_detects_equivalent_unique_constraint_via_mssql_fallback(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_equivalent_uniques",
        )
        fake_inspector = mock.Mock()
        fake_inspector.has_table.return_value = True
        fake_inspector.get_unique_constraints.side_effect = NotImplementedError()
        fake_inspector.get_indexes.return_value = []
        fake_bind = self._fake_mssql_bind_with_rows(
            [
                {
                    "object_name": "uq_custom_budget_lineage",
                    "is_unique": 1,
                    "is_unique_constraint": 1,
                    "has_filter": 0,
                    "filter_definition": None,
                    "key_ordinal": 1,
                    "column_name": "presupuesto_id",
                },
                {
                    "object_name": "uq_custom_budget_lineage",
                    "is_unique": 1,
                    "is_unique_constraint": 1,
                    "has_filter": 0,
                    "filter_definition": None,
                    "key_ordinal": 2,
                    "column_name": "lineage_id",
                },
            ]
        )

        with (
            mock.patch.object(migration_0046, "get_inspector", return_value=fake_inspector),
            mock.patch.object(migration_0046, "get_bind", return_value=fake_bind),
        ):
            self.assertTrue(
                migration_0046.unique_columns_exist(
                    "pm_presupuesto_partidas",
                    ["presupuesto_id", "lineage_id"],
                )
            )

    def test_unique_columns_exist_detects_filtered_unique_task_index_by_semantics(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_filtered_unique",
        )
        fake_inspector = mock.Mock()
        fake_inspector.has_table.return_value = True
        fake_inspector.get_unique_constraints.side_effect = NotImplementedError()
        fake_inspector.get_indexes.return_value = []
        fake_bind = self._fake_mssql_bind_with_rows(
            [
                {
                    "object_name": "uq_existing_task_id_filtered",
                    "is_unique": 1,
                    "is_unique_constraint": 0,
                    "has_filter": 1,
                    "filter_definition": "([tarea_id] IS NOT NULL)",
                    "key_ordinal": 1,
                    "column_name": "tarea_id",
                },
            ]
        )

        with (
            mock.patch.object(migration_0046, "get_inspector", return_value=fake_inspector),
            mock.patch.object(migration_0046, "get_bind", return_value=fake_bind),
        ):
            self.assertTrue(
                migration_0046.unique_columns_exist(
                    "pm_presupuesto_task_links",
                    ["tarea_id"],
                    filter_definition="tarea_id IS NOT NULL",
                )
            )

    def test_create_unique_index_if_missing_skips_equivalent_filtered_index(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_skip_duplicate_index",
        )
        with (
            mock.patch.object(migration_0046, "unique_name_exists", return_value=False),
            mock.patch.object(migration_0046, "unique_columns_exist", return_value=True),
            mock.patch.object(migration_0046.op, "create_index") as create_index,
        ):
            migration_0046.create_unique_index_if_missing(
                "uq_pm_presupuesto_task_links_tarea_id_not_null",
                "pm_presupuesto_task_links",
                ["tarea_id"],
                filter_definition="tarea_id IS NOT NULL",
                mssql_where=sa.text("tarea_id IS NOT NULL"),
            )

        create_index.assert_not_called()

    def test_mssql_check_constraint_fallback_when_inspector_is_not_implemented(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_check_fallback",
        )
        fake_inspector = mock.Mock()
        fake_inspector.has_table.return_value = True
        fake_inspector.get_check_constraints.side_effect = NotImplementedError()
        fake_bind = self._fake_mssql_bind_with_rows(
            [
                {
                    "constraint_name": "ck_pm_presupuesto_task_links_sync_status",
                    "definition": "([sync_status]='linked' OR [sync_status]='detached' OR [sync_status]='orphaned' OR [sync_status]='conflict')",
                    "table_name": "pm_presupuesto_task_links",
                    "schema_name": "dbo",
                }
            ]
        )

        with (
            mock.patch.object(migration_0046, "get_inspector", return_value=fake_inspector),
            mock.patch.object(migration_0046, "get_bind", return_value=fake_bind),
        ):
            definitions = migration_0046.get_check_constraint_definitions("pm_presupuesto_task_links")

        self.assertEqual(len(definitions), 1)
        self.assertEqual(definitions[0]["name"], "ck_pm_presupuesto_task_links_sync_status")
        self.assertEqual(
            definitions[0]["normalized_definition"],
            "sync_status in (conflict,detached,linked,orphaned)",
        )

    def test_equivalent_check_constraint_exists_for_same_logic_with_other_name(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_equivalent_checks",
        )
        with (
            mock.patch.object(migration_0046, "has_table", return_value=True),
            mock.patch.object(
                migration_0046,
                "get_check_constraint_definitions",
                return_value=[
                    {
                        "name": "ck_sync_status_alt",
                        "definition": "([sync_status]='linked' OR [sync_status]='detached' OR [sync_status]='orphaned' OR [sync_status]='conflict')",
                        "normalized_definition": "sync_status in (conflict,detached,linked,orphaned)",
                    }
                ],
            ),
        ):
            self.assertTrue(
                migration_0046.check_constraint_exists(
                    "pm_presupuesto_task_links",
                    "ck_pm_presupuesto_task_links_sync_status",
                    migration_0046.SYNC_STATUS_CHECK,
                )
            )

    def test_create_task_links_path_does_not_try_to_create_check_twice(self) -> None:
        migration_0046 = self._load_migration_module(
            "20260805_0046_repair_pm_budget_lineage_schema.py",
            "pm_budget_lineage_0046_create_table_once",
        )
        with (
            mock.patch.object(migration_0046, "has_table", side_effect=[False]),
            mock.patch.object(migration_0046, "create_task_links_table") as create_task_links_table,
            mock.patch.object(migration_0046, "ensure_task_link_indexes") as ensure_task_link_indexes,
            mock.patch.object(migration_0046, "ensure_task_link_columns") as ensure_task_link_columns,
            mock.patch.object(migration_0046, "backfill_task_link_values") as backfill_task_link_values,
            mock.patch.object(migration_0046, "ensure_task_link_required_values") as ensure_task_link_required_values,
            mock.patch.object(migration_0046, "ensure_valid_sync_status_values") as ensure_valid_sync_status_values,
            mock.patch.object(migration_0046.op, "batch_alter_table") as batch_alter_table,
        ):
            migration_0046.ensure_task_link_structure()

        create_task_links_table.assert_called_once()
        ensure_task_link_indexes.assert_called_once()
        ensure_task_link_columns.assert_not_called()
        backfill_task_link_values.assert_not_called()
        ensure_task_link_required_values.assert_not_called()
        ensure_valid_sync_status_values.assert_not_called()
        batch_alter_table.assert_not_called()

    def test_partial_table_with_existing_check_completes_without_duplicate_check(self) -> None:
        self._prepare_database(self.template_0044_path)
        company, _user, _pm_context, project, budget = self._seed_company_context(suffix="partial-check")
        self.db.execute(text("ALTER TABLE pm_presupuesto_partidas ADD COLUMN lineage_id VARCHAR(36)"))
        self.db.commit()

        lineage_id = str(uuid4())
        self._insert_budget_item_with_lineage(
            company_id=company.id,
            budget_id=budget.id,
            project_id=project.id,
            lineage_id=lineage_id,
            codigo="06.01",
            nombre="Partida con check previo",
        )

        self.db.execute(
            text(
                """
                CREATE TABLE pm_presupuesto_task_links (
                    id VARCHAR(36) NOT NULL,
                    empresa_id VARCHAR(36) NOT NULL,
                    proyecto_id VARCHAR(36) NOT NULL,
                    lineage_id VARCHAR(36) NOT NULL,
                    tarea_id VARCHAR(36) NULL,
                    generated_from_budget BOOLEAN NULL,
                    sync_status VARCHAR(20) NULL,
                    created_at DATETIME NULL,
                    updated_at DATETIME NULL,
                    CONSTRAINT ck_pm_presupuesto_task_links_sync_status
                        CHECK (sync_status IN ('linked', 'detached', 'orphaned', 'conflict'))
                )
                """
            )
        )
        self.db.execute(
            text(
                """
                INSERT INTO pm_presupuesto_task_links (
                    id,
                    empresa_id,
                    proyecto_id,
                    lineage_id,
                    tarea_id,
                    generated_from_budget,
                    sync_status,
                    created_at,
                    updated_at
                ) VALUES (
                    :id,
                    :empresa_id,
                    :proyecto_id,
                    :lineage_id,
                    NULL,
                    0,
                    'linked',
                    :created_at,
                    :updated_at
                )
                """
            ),
            {
                "id": str(uuid4()),
                "empresa_id": company.id,
                "proyecto_id": project.id,
                "lineage_id": lineage_id,
                "created_at": datetime.now(timezone.utc),
                "updated_at": datetime.now(timezone.utc),
            },
        )
        self.db.commit()
        self._stamp_revision("20260805_0045")

        self._upgrade("head")

        check_constraints = inspect(self.engine).get_check_constraints("pm_presupuesto_task_links")
        matching_checks = [
            constraint
            for constraint in check_constraints
            if constraint.get("name") == "ck_pm_presupuesto_task_links_sync_status"
        ]
        self.assertEqual(len(matching_checks), 1)

    def test_sync_status_check_rejects_invalid_value_after_head(self) -> None:
        self._prepare_database(self.template_0044_path)
        company, _user, _pm_context, project, budget = self._seed_company_context(suffix="invalid-sync")
        project_id = project.id
        self._upgrade("head")

        with self.assertRaises(IntegrityError):
            self.db.execute(
                text(
                    """
                    INSERT INTO pm_presupuesto_task_links (
                        id,
                        empresa_id,
                        proyecto_id,
                        lineage_id,
                        tarea_id,
                        source_presupuesto_id,
                        source_partida_id,
                        source_capitulo_id,
                        generated_from_budget,
                        sync_status,
                        source_hash,
                        last_synced_at,
                        created_at,
                        updated_at
                    ) VALUES (
                        :id,
                        :empresa_id,
                        :proyecto_id,
                        :lineage_id,
                        NULL,
                        NULL,
                        NULL,
                        NULL,
                        0,
                        'invalido',
                        NULL,
                        NULL,
                        :created_at,
                        :updated_at
                    )
                    """
                ),
                {
                    "id": str(uuid4()),
                    "empresa_id": company.id,
                    "proyecto_id": project_id,
                    "lineage_id": str(uuid4()),
                    "created_at": datetime.now(timezone.utc),
                    "updated_at": datetime.now(timezone.utc),
                },
            )
            self.db.commit()
        self.db.rollback()

    def test_filtered_task_id_index_compiles_for_mssql(self) -> None:
        metadata = sa.MetaData()
        table = sa.Table(
            "pm_presupuesto_task_links",
            metadata,
            sa.Column("tarea_id", sa.String(length=36)),
        )
        index = sa.Index(
            "uq_pm_presupuesto_task_links_tarea_id_not_null",
            table.c.tarea_id,
            unique=True,
            mssql_where=sa.text("tarea_id IS NOT NULL"),
        )
        ddl = str(CreateIndex(index).compile(dialect=mssql.dialect()))
        self.assertIn("WHERE tarea_id IS NOT NULL", ddl)


if __name__ == "__main__":
    unittest.main()
