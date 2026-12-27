"""Narrow workflows for tenant staff. Never return management or accounting records."""
from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.api.deps import TenantContext, get_tenant_context
from app.api.routes.pos import run_pos_write
from app.api.routes.procurement import run_inventory_write
from app.db.session import get_db
from app.models.pos import Venta
from app.models.inventory import Almacen, Existencia, Material
from app.models.procurement import OrdenCompra, OrdenCompraDetalle, Requisicion
from app.schemas.pos import PosTicketResponse, SaleCreateLineRequest
from app.schemas.procurement import PurchaseOrderReceiveLineRequest
from app.schemas.quantities import Quantity4
from app.services import inventory, pos, procurement
from app.services.access import permissions_for, require_permission
from app.services.staff_roles import active_ids, require_warehouse

router = APIRouter(prefix="/operations", tags=["operations"])


class StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Item(StrictRequest):
    material_id: str = Field(min_length=1, max_length=64)
    cantidad: Quantity4 = Field(gt=0, max_digits=18, decimal_places=4)


class MaterialRequest(Item):
    almacen_id: str = Field(min_length=1, max_length=36)


class CatalogLine(Item):
    precio_visto: Decimal = Field(gt=0, max_digits=18, decimal_places=4)


class CatalogSale(StrictRequest):
    operacion_id: UUID
    almacen_id: str = Field(min_length=1, max_length=64)
    turno_id: str = Field(min_length=1, max_length=64)
    items: list[CatalogLine] = Field(min_length=1, max_length=100)
    metodo: Literal["efectivo", "tarjeta", "transferencia"]
    recibido: Decimal = Field(gt=0, max_digits=16, decimal_places=2)


class Receipt(StrictRequest):
    detalle_id: str = Field(min_length=1, max_length=64)
    cantidad: Quantity4 = Field(gt=0, max_digits=18, decimal_places=4)
    pendiente_visto: Quantity4 = Field(gt=0, max_digits=18, decimal_places=4)
    almacen_id: str = Field(min_length=1, max_length=64)


def stock_context(context: TenantContext = Depends(get_tenant_context)):
    require_permission(context, "stock.read")
    return context


def request_context(context: TenantContext = Depends(get_tenant_context)):
    require_permission(context, "stock.request")
    return context


def receive_context(context: TenantContext = Depends(get_tenant_context)):
    require_permission(context, "stock.receive")
    return context


def sell_context(context: TenantContext = Depends(get_tenant_context)):
    require_permission(context, "pos.sell")
    return context


@router.get("/warehouses")
def warehouses(context: TenantContext = Depends(stock_context), db: Session = Depends(get_db)):
    stmt = select(Almacen.id, Almacen.nombre, Almacen.codigo).where(
        Almacen.empresa_id == context.empresa.id, Almacen.activo == True,
        Almacen.id.in_(active_ids(db, context)),
    ).order_by(Almacen.nombre, Almacen.id)
    return [dict(row) for row in db.execute(stmt).mappings()]


@router.get("/stock")
def stock(almacen_id: str, q: str = "", offset: int = Query(0, ge=0),
          context: TenantContext = Depends(stock_context), db: Session = Depends(get_db)):
    tenant = context.empresa.id
    require_warehouse(db, context, almacen_id)
    pos.get_active_sale_warehouse(db, tenant, almacen_id)
    sell = "pos.sell" in permissions_for(context.user, context.empresa, context.membership)
    fields = [Material.id, Material.sku, Material.nombre, Material.unidad,
              func.coalesce(Existencia.cantidad, 0).label("existencia")]
    if sell:
        fields.append(Material.precio_venta.label("precio"))
    stmt = select(*fields).outerjoin(Existencia, and_(
        Existencia.material_id == Material.id, Existencia.empresa_id == tenant,
        Existencia.almacen_id == almacen_id,
    )).where(Material.empresa_id == tenant, Material.activo == True)
    stmt = inventory.apply_text_search(stmt, q, Material.nombre, Material.sku, Material.codigo_barras)
    rows = db.execute(stmt.order_by(Material.nombre, Material.id).offset(offset).limit(26)).mappings().all()
    shift = pos.get_active_shift_for_company(db, tenant, almacen_id) if sell else None
    return {"items": [dict(row) for row in rows[:25]], "more": len(rows) > 25,
            "turno_id": shift.id if shift else None}


@router.post("/requests", status_code=201)
def request_material(payload: MaterialRequest, request: Request, context: TenantContext = Depends(request_context),
                     db: Session = Depends(get_db)):
    def submit():
        require_warehouse(db, context, payload.almacen_id)
        material = inventory.get_material_for_company(db, context.empresa.id, payload.material_id, for_update=True)
        if not material.activo:
            raise HTTPException(409, "El material está inactivo.")
        if procurement.get_pending_requisition_for_material(db, context.empresa.id, material.id, warehouse_id=payload.almacen_id):
            raise HTTPException(409, "Ya existe una solicitud pendiente para este material.")
        actor = dict(empresa=context.empresa, user=context.user, ip_address=request.client.host if request.client else None)
        destination = db.get(Almacen, payload.almacen_id)
        draft = procurement.create_requisition(db, folio=None, notas=f"Almacén solicitante · {destination.codigo}", **actor)
        db.get(Requisicion, draft.id).almacen_solicitante_id = destination.id
        db.flush()
        procurement.add_requisition_detail(db, requisition_id=draft.id, material_id=material.id,
                                           cantidad=payload.cantidad, notas=None, **actor)
        sent = procurement.submit_requisition(db, requisition_id=draft.id, **actor)
        return {"folio": sent.folio, "estatus": sent.estatus}
    return run_inventory_write(db, "staff_request", submit)


@router.get("/pending")
def pending(almacen_id: str, q: str = "", offset: int = Query(0, ge=0),
            context: TenantContext = Depends(receive_context), db: Session = Depends(get_db)):
    tenant = context.empresa.id
    require_warehouse(db, context, almacen_id)
    procurement.ensure_active_destination_warehouse(db, tenant, almacen_id)
    line, order = OrdenCompraDetalle, OrdenCompra
    stmt = select(line.id, order.id.label("orden_id"), order.folio, Material.nombre, Material.sku,
                  Material.unidad, (line.cantidad - line.cantidad_recibida).label("pendiente")
                  ).select_from(line).join(order, line.orden_compra_id == order.id).join(
                      Material, Material.id == line.material_id).where(
        order.empresa_id == tenant, Material.empresa_id == tenant, order.almacen_destino_id == almacen_id,
        order.estatus.in_(("emitida", "recibida_parcial")), line.cantidad > line.cantidad_recibida,
    )
    stmt = inventory.apply_text_search(stmt, q, order.folio, Material.nombre, Material.sku)
    rows = db.execute(stmt.order_by(order.fecha_emitida, order.id, line.id).offset(offset).limit(26)).mappings().all()
    return {"items": [dict(row) for row in rows[:25]], "more": len(rows) > 25}


@router.post("/pending/{order_id}/receive")
def receive(order_id: str, payload: Receipt, request: Request,
            context: TenantContext = Depends(receive_context), db: Session = Depends(get_db)):
    def register():
        require_warehouse(db, context, payload.almacen_id)
        # Resolve the order inside the destination boundary before reading its lines.
        if not db.scalar(select(OrdenCompra.id).where(
            OrdenCompra.id == order_id, OrdenCompra.empresa_id == context.empresa.id,
            OrdenCompra.almacen_destino_id == payload.almacen_id,
        )):
            raise HTTPException(404, "Orden no disponible.")
        order = procurement.get_purchase_order_for_company(db, context.empresa.id, order_id, for_update=True)
        if order.almacen_destino_id != payload.almacen_id or order.estatus not in {"emitida", "recibida_parcial"}:
            raise HTTPException(409, "La orden ya no está disponible en este almacén.")
        line = db.scalar(select(OrdenCompraDetalle).where(
            OrdenCompraDetalle.orden_compra_id == order.id, OrdenCompraDetalle.id == payload.detalle_id
        ).with_for_update().execution_options(populate_existing=True))
        if not line or line.cantidad - line.cantidad_recibida != payload.pendiente_visto:
            raise HTTPException(409, "La cantidad pendiente cambió. Actualiza la lista.")
        if payload.cantidad > payload.pendiente_visto:
            raise HTTPException(409, "La cantidad supera el saldo de la orden.")
        inventory.get_material_for_company(db, context.empresa.id, line.material_id)
        result = procurement.receive_purchase_order(
            db, empresa=context.empresa, user=context.user, order_id=order.id,
            items=[PurchaseOrderReceiveLineRequest(detail_id=line.id, cantidad=payload.cantidad)],
            almacen_id=order.almacen_destino_id, documento_referencia=None, notas_recepcion=None,
            ip_address=request.client.host if request.client else None,
        )
        return {"folio": result.order.folio, "estatus": result.order.estatus}
    return run_inventory_write(db, "staff_receive", register)


@router.post("/sales", response_model=PosTicketResponse, status_code=201)
def sale(payload: CatalogSale, request: Request, context: TenantContext = Depends(sell_context),
         db: Session = Depends(get_db)):
    def register():
        require_warehouse(db, context, payload.almacen_id)
        tenant = context.empresa.id
        if len({line.material_id for line in payload.items}) != len(payload.items):
            raise HTTPException(400, "Agrupa las cantidades de cada producto.")
        items = []
        total = Decimal(0)
        for line in sorted(payload.items, key=lambda row: row.material_id):
            product = inventory.get_material_for_company(db, tenant, line.material_id, for_update=True)
            if not product.activo or not product.precio_venta or product.precio_venta != line.precio_visto:
                raise HTTPException(409, "Cambió el catálogo. Revisa el producto y su precio.")
            amount = product.precio_venta * line.cantidad
            if amount * 100 != (amount * 100).to_integral_value():
                raise HTTPException(400, "El importe del producto debe quedar en centavos exactos.")
            total += amount
            items.append(SaleCreateLineRequest(material_id=product.id, cantidad=line.cantidad))
        if payload.recibido < total or (payload.metodo != "efectivo" and payload.recibido != total):
            raise HTTPException(400, "Verifica el monto recibido y la forma de pago.")
        shift = pos.get_active_shift_for_company(db, tenant, payload.almacen_id, for_update=True)
        if not shift or shift.id != payload.turno_id:
            raise HTTPException(409, "Cambió el turno. Actualiza la pantalla antes de vender.")
        saved = pos.create_sale(
            db, empresa=context.empresa, user=context.user, almacen_id=payload.almacen_id, cliente_nombre=None,
            cliente_email=None, metodo_pago=payload.metodo, monto_recibido=payload.recibido, descuento_global=Decimal(0),
            notas=None, items=items, payments=None, ip_address=request.client.host if request.client else None,
            # Repeated submissions share the same folio. The database enforces uniqueness per company.
            operation_folio="VTA-" + payload.operacion_id.hex.upper(),
        )
        if saved.total != total:
            raise HTTPException(409, "El importe de la venta cambió. Revisa los productos.")
        return pos.get_sale_ticket(db, pos.get_sale_for_company(db, tenant, saved.id))
    return run_pos_write(db, "staff_sale", register)



@router.get("/sales/{operation_id}/status")
def sale_status(operation_id: UUID, almacen_id: str, context: TenantContext = Depends(sell_context),
                db: Session = Depends(get_db)):
    """Reconcile a lost response without granting access to ticket history."""
    require_warehouse(db, context, almacen_id)
    status = db.scalar(select(Venta.estatus).where(
        Venta.empresa_id == context.empresa.id, Venta.usuario_id == context.user.id,
        Venta.almacen_id == almacen_id, Venta.folio == "VTA-" + operation_id.hex.upper(),
        Venta.estatus.in_(("pagada", "cancelada")),
    ))
    if not status:
        raise HTTPException(404, "Sin confirmación para esta operación.")
    return {"estatus": status}


def own_sales(db, context, almacen_id):
    require_permission(context, "pos.own_tickets")
    require_warehouse(db, context, almacen_id)
    return select(Venta).where(
        Venta.empresa_id == context.empresa.id, Venta.usuario_id == context.user.id,
        Venta.almacen_id == almacen_id, Venta.estatus == "pagada",
    )


@router.get("/my-sales")
def my_sales(almacen_id: str, offset: int = Query(0, ge=0),
             context: TenantContext = Depends(get_tenant_context), db: Session = Depends(get_db)):
    query = own_sales(db, context, almacen_id).with_only_columns(
        Venta.id, Venta.folio, Venta.paid_at, Venta.total)
    rows = db.execute(query.order_by(Venta.paid_at.desc(), Venta.id.desc()).offset(offset).limit(26)).mappings().all()
    return {"items": [dict(row) for row in rows[:25]], "more": len(rows) > 25}


@router.get("/my-sales/{sale_id}/ticket")
def my_ticket(sale_id: str, almacen_id: str,
              context: TenantContext = Depends(get_tenant_context), db: Session = Depends(get_db)):
    sale = db.scalar(own_sales(db, context, almacen_id).where(Venta.id == sale_id))
    if not sale:
        raise HTTPException(404, "Ticket no disponible.")
    ticket = pos.get_sale_ticket(db, sale)
    return ticket.model_dump(include={
        "empresa": True, "almacen": True, "folio": True, "fecha": True, "total": True,
        "metodo_pago": True, "monto_recibido": True, "cambio": True,
        "productos": {"__all__": {"nombre", "cantidad", "precio_unitario", "total_linea"}},
    })
