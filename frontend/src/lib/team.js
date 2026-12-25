import { scopedRole } from "./staffOperations.js";

export const emptyFilters = { query: "", role: "", warehouse: "", status: "" };
const fold = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function matchesMember(item, filters) {
  if (filters.role && item.role !== filters.role) return false;
  if (filters.status && item.is_active !== (filters.status === "active")) return false;
  if (filters.warehouse && !["owner", "admin"].includes(item.role) &&
      (!scopedRole(item.role) || !item.warehouse_ids?.includes(filters.warehouse))) return false;
  return fold([item.full_name, item.email].join(" ")).includes(fold(filters.query.trim()));
}

export function warehouseSummary(item, warehouses) {
  if (["owner", "admin"].includes(item.role)) return "Todos";
  if (!scopedRole(item.role)) return "No aplica";
  return warehouses.filter(w => item.warehouse_ids?.includes(w.id)).map(w => w.nombre).join(", ") || "Sin asignación";
}

export const restrictions = {
  admin: "No puede administrar al propietario ni a otros administradores.",
  user: "Sin descuentos, cancelaciones ni gestión de caja.",
  almacenista: "Sin costos, ventas ni autorización de compras.",
  cajero: "Sin retiros ni cancelaciones.",
  supervisor: "Consulta sin modificar existencias.",
  comprador: "Puede preparar órdenes, sin autorizarlas.",
  gerente_proyectos: "Sin presupuestos ni autorizaciones.",
  ejecutivo_comercial: "Sin acceso directo al inventario.",
};
