"""Least-privilege alternatives to the full management screens.

Use the same domain commands, with an explicit input contract for each role.
No unfiltered management response is returned from a specialist route.
"""
from datetime import date
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import EmailStr, Field
from sqlalchemy import select, func, or_, update
from sqlalchemy.orm import Session

from app.api.routes.invitations import locked
from app.api.deps import TenantContext, get_tenant_context
from app.api.routes import crm, pm, procurement as purchases
from app.api.routes.operations import StrictRequest, Item
from app.db.session import get_db
from app.models import EmpresaUsuario, Usuario, AuditLog
from app.models.crm import CRMCliente, CRMOportunidad, CRMCotizacion
from app.models.inventory import Material, Existencia
from app.models.pm import PMProyecto, PMTarea
from app.models.pos import Venta
from app.models.procurement import Proveedor, OrdenCompra
from app.schemas import crm as sales, pm as projects, procurement as orders
from app.services import procurement, inventory
from app.services.access import permissions_for, require_permission
from app.services.staff_roles import require_warehouse
from app.services.pm import get_pm_context, physical_progress

router = APIRouter(prefix="/specialists", tags=["specialists"])


def specialist(permission):
    def checked(context: TenantContext = Depends(get_tenant_context)):
        require_permission(context, permission)
        return context
    checked.permission = permission
    return checked


buyer = specialist("purchases.prepare")
reporter = specialist("reports.read")
executive = specialist("crm.sales")
project_manager = specialist("projects.edit")


def records(db, query):
    return [dict(row) for row in db.execute(query).mappings()]


@router.get("/report")
def report(almacen_id: str, ctx=Depends(reporter), db: Session = Depends(get_db)):
    require_warehouse(db, ctx, almacen_id)
    tenant = ctx.empresa.id
    stock = select(func.count(), func.sum(Existencia.cantidad)).where(
        Existencia.empresa_id == tenant, Existencia.almacen_id == almacen_id, Existencia.cantidad > 0
    )
    materials, units = db.execute(stock).one()
    result = {"productos_con_stock": materials, "unidades": units or 0}
    if "reports.sales" in permissions_for(ctx.user, ctx.empresa, ctx.membership):
        count, amount = db.execute(select(func.count(), func.sum(Venta.total)).where(
            Venta.empresa_id == tenant, Venta.almacen_id == almacen_id, Venta.estatus == "pagada"
        )).one()
        result.update(ventas_pagadas=count, importe=amount or 0)
    return result


class Supplier(StrictRequest):
    nombre: str = Field(min_length=1, max_length=160)
    correo: EmailStr | None = None
    telefono: str | None = Field(default=None, max_length=40)


class OrderLine(Item):
    costo_unitario: Decimal = Field(gt=0, max_digits=14, decimal_places=4)


class Draft(StrictRequest):
    proveedor_id: str = Field(min_length=1, max_length=36)
    items: list[OrderLine] = Field(min_length=1, max_length=100)


@router.get("/buying")
def buying(almacen_id: str, ctx=Depends(buyer), db: Session = Depends(get_db)):
    require_warehouse(db, ctx, almacen_id)
    tenant = ctx.empresa.id
    return {
        "proveedores": records(db, select(Proveedor.id, Proveedor.nombre, Proveedor.correo, Proveedor.telefono)
                               .where(Proveedor.empresa_id == tenant, Proveedor.activo == True).order_by(Proveedor.nombre)),
        "materiales": records(db, select(Material.id, Material.sku, Material.nombre, Material.unidad)
                             .where(Material.empresa_id == tenant, Material.activo == True).order_by(Material.nombre)),
        "ordenes": records(db, select(OrdenCompra.folio, OrdenCompra.estatus, OrdenCompra.total,
                                     Proveedor.nombre.label("proveedor")).join(Proveedor, Proveedor.id == OrdenCompra.proveedor_id)
                          .where(OrdenCompra.empresa_id == tenant, Proveedor.empresa_id == tenant,
                                 OrdenCompra.almacen_destino_id == almacen_id)
                          .order_by(OrdenCompra.created_at.desc(), OrdenCompra.id).limit(100)),
    }


@router.post("/buying/suppliers", status_code=201)
def new_supplier(almacen_id: str, payload: Supplier, request: Request, ctx=Depends(buyer), db: Session = Depends(get_db)):
    require_warehouse(db, ctx, almacen_id)
    result = purchases.create_supplier_endpoint(orders.SupplierCreateRequest(**payload.model_dump()), request, ctx, db)
    return {"id": result.id, "nombre": result.nombre}


@router.put("/buying/suppliers/{supplier_id}")
def edit_supplier(supplier_id: str, almacen_id: str, payload: Supplier, request: Request,
                  ctx=Depends(buyer), db: Session = Depends(get_db)):
    require_warehouse(db, ctx, almacen_id)
    result = purchases.update_supplier_endpoint(supplier_id, orders.SupplierUpdateRequest(**payload.model_dump()),
                                                request, ctx, db)
    return {"id": result.id, "nombre": result.nombre}


@router.post("/buying/orders", status_code=201)
def new_order(almacen_id: str, payload: Draft, request: Request, ctx=Depends(buyer), db: Session = Depends(get_db)):
    def prepare():
        require_warehouse(db, ctx, almacen_id)
        if len({x.material_id for x in payload.items}) != len(payload.items):
            raise HTTPException(422, "Agrupa los renglones del mismo material.")
        actor = dict(empresa=ctx.empresa, user=ctx.user, ip_address=request.client.host if request.client else None)
        draft = procurement.create_purchase_order(db, **actor, folio=None, proveedor_id=payload.proveedor_id,
                                                  almacen_destino_id=almacen_id, notas=None)
        for line in payload.items:
            item = inventory.get_material_for_company(db, ctx.empresa.id, line.material_id)
            if not item.activo:
                raise HTTPException(409, "El material ya no está activo.")
            draft = procurement.add_purchase_order_detail(db, **actor, order_id=draft.id, **line.model_dump())
        return {"folio": draft.folio, "estatus": draft.estatus}
    return purchases.run_inventory_write(db, "buyer_draft", prepare)


class Client(StrictRequest):
    nombre_comercial: str = Field(min_length=1, max_length=180)
    email: EmailStr | None = None
    telefono: str | None = Field(default=None, max_length=40)


class Opportunity(StrictRequest):
    cliente_id: str = Field(min_length=1, max_length=36)
    titulo: str = Field(min_length=1, max_length=180)
    monto_estimado: Decimal = Field(ge=0, max_digits=14, decimal_places=2)


class Stage(StrictRequest):
    etapa: Literal["nueva", "contactado", "propuesta", "negociacion"]


class QuoteLine(StrictRequest):
    descripcion: str = Field(min_length=1, max_length=500)
    cantidad: Decimal = Field(gt=0, max_digits=12, decimal_places=4)
    precio_unitario: Decimal = Field(gt=0, max_digits=12, decimal_places=2)


class Quote(StrictRequest):
    cliente_id: str = Field(min_length=1, max_length=36)
    titulo: str = Field(min_length=1, max_length=180)
    items: list[QuoteLine] = Field(min_length=1, max_length=100)


def assigned_clients(ctx):
    return select(CRMCliente.id).where(
        CRMCliente.empresa_id == ctx.empresa.id, CRMCliente.estatus == "activo",
        CRMCliente.ejecutivo_user_id == ctx.user.id,
    )


def require_client(db, ctx, client_id):
    query = assigned_clients(ctx).where(CRMCliente.id == client_id).with_for_update().with_hint(
        CRMCliente, "WITH (UPDLOCK, ROWLOCK)", dialect_name="mssql")
    if not db.scalar(query):
        raise HTTPException(404, "Cliente no disponible.")


@router.get("/commercial")
def commercial(ctx=Depends(executive), db: Session = Depends(get_db)):
    tenant = ctx.empresa.id
    clients = assigned_clients(ctx)
    opportunities = select(CRMOportunidad.id).where(
        CRMOportunidad.empresa_id == tenant, CRMOportunidad.responsable_user_id == ctx.user.id,
        CRMOportunidad.activa == True, CRMOportunidad.cliente_id.in_(clients),
    )
    return {
        "clientes": records(db, select(CRMCliente.id, CRMCliente.nombre_comercial, CRMCliente.email, CRMCliente.telefono)
                            .where(CRMCliente.id.in_(clients))
                            .order_by(CRMCliente.nombre_comercial)),
        "oportunidades": records(db, select(CRMOportunidad.id, CRMOportunidad.cliente_id, CRMOportunidad.titulo,
                                         CRMOportunidad.etapa, CRMOportunidad.monto_estimado)
                                 .where(CRMOportunidad.id.in_(opportunities))
                                 .order_by(CRMOportunidad.created_at.desc()).limit(100)),
        "cotizaciones": records(db, select(CRMCotizacion.folio, CRMCotizacion.titulo, CRMCotizacion.cliente_id,
                                         CRMCotizacion.total, CRMCotizacion.moneda, CRMCotizacion.estatus)
                                .where(CRMCotizacion.empresa_id == tenant, CRMCotizacion.activo == True,
                                       CRMCotizacion.cliente_id.in_(clients),
                                       or_(CRMCotizacion.oportunidad_id == None,
                                           CRMCotizacion.oportunidad_id.in_(opportunities)))
                                .order_by(CRMCotizacion.created_at.desc()).limit(100)),
    }


@router.post("/commercial/clients", status_code=201)
def new_client(payload: Client, request: Request, ctx=Depends(executive), db: Session = Depends(get_db)):
    data = sales.CRMClientCreateRequest(**payload.model_dump(), tipo="cliente")
    result = crm.crm_create_client(data, request, ctx, db)
    return {"id": result.id}


@router.post("/commercial/opportunities", status_code=201)
def new_opportunity(payload: Opportunity, request: Request, ctx=Depends(executive), db: Session = Depends(get_db)):
    require_client(db, ctx, payload.cliente_id)
    data = sales.CRMOpportunityCreateRequest(**payload.model_dump(), responsable_user_id=ctx.user.id)
    result = crm.crm_create_opportunity(data, request, ctx, db)
    return {"id": result.id}


@router.patch("/commercial/opportunities/{opportunity_id}")
def change_stage(opportunity_id: str, payload: Stage, request: Request, ctx=Depends(executive), db: Session = Depends(get_db)):
    client_id = db.scalar(select(CRMOportunidad.cliente_id).where(
        CRMOportunidad.id == opportunity_id, CRMOportunidad.empresa_id == ctx.empresa.id,
        CRMOportunidad.responsable_user_id == ctx.user.id))
    if not client_id:
        raise HTTPException(404, "Oportunidad no disponible.")
    require_client(db, ctx, client_id)
    row = locked(db, CRMOportunidad, CRMOportunidad.id == opportunity_id,
                 CRMOportunidad.empresa_id == ctx.empresa.id, CRMOportunidad.activa == True,
                 CRMOportunidad.cliente_id == client_id, CRMOportunidad.responsable_user_id == ctx.user.id)
    if not row:
        raise HTTPException(404, "Oportunidad no disponible.")
    if row.etapa in {"ganada", "perdida"}:
        raise HTTPException(409, "La oportunidad ya fue cerrada.")
    data = sales.CRMOpportunityUpdateRequest(etapa=payload.etapa)
    result = crm.crm_update_opportunity(opportunity_id, data, request, ctx, db)
    return {"id": result.id, "etapa": result.etapa}


@router.post("/commercial/quotes", status_code=201)
def new_quote(payload: Quote, request: Request, ctx=Depends(executive), db: Session = Depends(get_db)):
    require_client(db, ctx, payload.cliente_id)
    result = crm.crm_create_quote(sales.CRMCotizacionCreate(**payload.model_dump()), request, ctx, db)
    return {"folio": result.folio, "estatus": result.estatus}


class Project(StrictRequest):
    nombre: str = Field(min_length=1, max_length=180)
    fecha_fin_planificada: date | None = None


class Task(StrictRequest):
    titulo: str = Field(min_length=1, max_length=180)
    fecha_vencimiento: date | None = None


class Progress(StrictRequest):
    porcentaje_avance: Decimal = Field(ge=0, le=100, decimal_places=2)


@router.get("/projects")
def project_list(ctx=Depends(project_manager), db: Session = Depends(get_db)):
    state = get_pm_context(db, ctx)
    tenant = state.empresa_id
    assigned = db.execute(select(
        PMProyecto.id, PMProyecto.empresa_id, PMProyecto.nombre, PMProyecto.estatus,
        PMProyecto.fecha_fin_planificada, PMProyecto.porcentaje_avance,
    ).where(PMProyecto.empresa_id == tenant, PMProyecto.responsable_user_id == ctx.user.id,
            PMProyecto.activo == True).order_by(PMProyecto.nombre)).all()
    grouped = {project.id: [] for project in assigned}
    tasks = []
    if state.config.pm_tareas_enabled:
        rows = db.execute(select(
            PMTarea.id, PMTarea.empresa_id, PMTarea.proyecto_id, PMTarea.titulo, PMTarea.estatus,
            PMTarea.porcentaje_avance, PMTarea.fecha_vencimiento, PMTarea.activo, PMTarea.estimacion_horas,
        ).join(PMProyecto, PMProyecto.id == PMTarea.proyecto_id).where(
            PMTarea.empresa_id == tenant, PMProyecto.empresa_id == tenant,
            PMProyecto.responsable_user_id == ctx.user.id, PMProyecto.activo == True, PMTarea.activo == True,
        ).order_by(PMTarea.orden, PMTarea.id))
        for task in rows:
            if task.proyecto_id in grouped:
                grouped[task.proyecto_id].append(task)
                tasks.append(dict(id=task.id, proyecto_id=task.proyecto_id, titulo=task.titulo,
                                  estatus=task.estatus, porcentaje_avance=task.porcentaje_avance,
                                  fecha_vencimiento=task.fecha_vencimiento))
    project_rows = []
    for project in assigned:
        row = dict(id=project.id, nombre=project.nombre, estatus=project.estatus,
                   fecha_fin_planificada=project.fecha_fin_planificada)
        if state.config.pm_tareas_enabled:
            summary = physical_progress(project, grouped[project.id])
            row.update(porcentaje_avance=summary.value, **summary.metadata())
        project_rows.append(row)
    return {"proyectos": project_rows, "tareas": tasks, "tareas_habilitadas": state.config.pm_tareas_enabled}


@router.post("/projects", status_code=201)
def new_project(payload: Project, request: Request, ctx=Depends(project_manager), db: Session = Depends(get_db)):
    state = get_pm_context(db, ctx)
    data = projects.PMProyectoCreate(**payload.model_dump(), estatus="activo", responsable_user_id=ctx.user.id)
    return {"id": pm.create_project_endpoint(data, request, state, db).id}


@router.put("/projects/{project_id}")
def edit_project(project_id: str, payload: Project, request: Request, ctx=Depends(project_manager), db: Session = Depends(get_db)):
    state = get_pm_context(db, ctx)
    data = projects.PMProyectoUpdate(**payload.model_dump(exclude_none=True))
    return {"id": pm.update_project_endpoint(project_id, data, request, state, db).id}


@router.post("/projects/{project_id}/tasks", status_code=201)
def new_task(project_id: str, payload: Task, request: Request, ctx=Depends(project_manager), db: Session = Depends(get_db)):
    state = get_pm_context(db, ctx)
    data = projects.PMTareaCreate(**payload.model_dump())
    return {"id": pm.create_task_endpoint(project_id, data, request, state, db).id}


@router.patch("/tasks/{task_id}")
def update_progress(task_id: str, payload: Progress, request: Request, ctx=Depends(project_manager), db: Session = Depends(get_db)):
    state = get_pm_context(db, ctx)
    percentage = payload.porcentaje_avance
    stage = "completada" if percentage == 100 else "en_progreso" if percentage else "pendiente"
    data = projects.PMTareaUpdate(porcentaje_avance=percentage, estatus=stage)
    item = pm.update_task_endpoint(task_id, data, request, state, db)
    return {"id": item.id, "avance": item.porcentaje_avance}


class Assignment(StrictRequest):
    user_id: str | None = Field(..., min_length=1, max_length=36)
    previous_id: str | None = Field(..., min_length=1, max_length=36)
    transfer_open: bool = False


def assignment_record(kind, key, ctx, db, *, writing=False):
    if kind == "projects":
        require_permission(ctx, "pm.manage")
        get_pm_context(db, ctx)
        model, field, role = PMProyecto, "responsable_user_id", "gerente_proyectos"
    else:
        require_permission(ctx, "crm.manage")
        model, field, role = CRMCliente, "ejecutivo_user_id", "ejecutivo_comercial"
    filters = (model.empresa_id == ctx.empresa.id, model.id == key)
    item = locked(db, model, *filters) if writing else db.scalar(select(model).where(*filters))
    if item is None:
        raise HTTPException(404, "Registro no disponible.")
    if writing and kind == "projects" and not item.activo:
        raise HTTPException(409, "Reactiva el proyecto antes de cambiar su responsable.")
    return item, field, role


def candidates(ctx, role):
    return (select(Usuario.id, Usuario.full_name)
            .join(EmpresaUsuario, EmpresaUsuario.usuario_id == Usuario.id)
            .where(EmpresaUsuario.empresa_id == ctx.empresa.id, EmpresaUsuario.is_active == True,
                   EmpresaUsuario.role == role, Usuario.is_active == True))


@router.get("/assignments/{kind}/{key}")
def get_assignment(kind: Literal["clients", "projects"], key: str,
                   ctx: TenantContext = Depends(get_tenant_context), db: Session = Depends(get_db)):
    item, field, role = assignment_record(kind, key, ctx, db)
    return {"user_id": getattr(item, field),
            "options": records(db, candidates(ctx, role).order_by(Usuario.full_name, Usuario.id))}


@router.put("/assignments/{kind}/{key}")
def set_assignment(kind: Literal["clients", "projects"], key: str, payload: Assignment, request: Request,
                   ctx: TenantContext = Depends(get_tenant_context), db: Session = Depends(get_db)):
    def change():
        item, field, role = assignment_record(kind, key, ctx, db, writing=True)
        previous = getattr(item, field)
        if previous != payload.previous_id:
            raise HTTPException(409, "La asignación cambió. Actualiza antes de guardar.")
        if payload.transfer_open and (kind != "clients" or not payload.user_id):
            raise HTTPException(422, "Selecciona un ejecutivo para transferir oportunidades.")
        if payload.user_id:
            user = db.execute(candidates(ctx, role).where(Usuario.id == payload.user_id)).one_or_none()
            if user is None:
                raise HTTPException(403, "El usuario no está disponible para esta asignación.")
            if kind == "projects":
                item.responsable_nombre_snapshot = user.full_name[:160]
        elif kind == "projects":
            item.responsable_nombre_snapshot = None
        setattr(item, field, payload.user_id)
        transferred = 0
        if payload.transfer_open:
            transferred = db.execute(update(CRMOportunidad).where(
                CRMOportunidad.empresa_id == ctx.empresa.id, CRMOportunidad.cliente_id == key,
                CRMOportunidad.activa == True, CRMOportunidad.etapa.not_in(("ganada", "perdida")),
            ).values(responsable_user_id=payload.user_id)).rowcount
        db.add(AuditLog(empresa_id=ctx.empresa.id, usuario_id=ctx.user.id,
                        action=f"staff.assign.{kind}", entity_name=item.__tablename__, entity_id=key,
                        ip_address=request.client.host if request.client else None,
                        metadata_json={"previous_user_id": previous, "user_id": payload.user_id,
                                       "opportunities": transferred}))
        return {"user_id": payload.user_id, "transferred": transferred}
    runner = pm.run_pm_write if kind == "projects" else crm.run_crm_write
    return runner(db, "staff_assignment", change)
