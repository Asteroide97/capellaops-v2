// Work in integer units so the total shown to the operator matches the server.
export function units(value, scale = 4) {
  const raw = String(value ?? "").trim();
  if (!/^\d{1,14}(\.\d{1,4})?$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  if (/[1-9]/.test(fraction.slice(scale))) return null;
  return BigInt(whole + fraction.slice(0, scale).padEnd(scale, "0"));
}

export function money(cents) {
  if (cents == null || cents < 0n) return "—";
  return "$" + (cents / 100n).toLocaleString("es-MX") + "." + String(cents % 100n).padStart(2, "0");
}

export function lineCents(line) {
  const price = units(line.precio);
  const quantity = units(line.cantidad);
  const available = units(line.existencia);
  if (!price || !quantity || available == null || quantity > available) return null;
  const amount = price * quantity;
  return amount % 1000000n === 0n ? amount / 1000000n : null;
}

export function checkout(cart, method, received, warehouse, shift) {
  if (!cart.length || !warehouse || !shift || cart.length > 100) return null;
  if (!["efectivo", "tarjeta", "transferencia"].includes(method)) return null;
  if (new Set(cart.map(row => row.id)).size !== cart.length) return null;
  const lines = cart.map(lineCents);
  if (lines.some(value => !value)) return null;
  const total = lines.reduce((sum, amount) => sum + amount, 0n);
  const paid = method === "efectivo" ? units(received, 2) : total;
  const valid = paid != null && paid >= total;
  return {
    total,
    change: valid ? paid - total : null,
    payload: valid ? {
      turno_id: shift, almacen_id: warehouse, metodo: method,
      recibido: String(paid / 100n) + "." + String(paid % 100n).padStart(2, "0"),
      items: cart.map(row => ({ material_id: row.id, cantidad: row.cantidad, precio_visto: row.precio })),
    } : null,
  };
}

export function canManageTarget(permissions, item, currentUser) {
  if (!permissions.includes("users.manage") || !currentUser || !item.usuario_id || item.usuario_id === currentUser) return false;
  return roles.some(row => row.value === item.role && !["admin", "owner"].includes(item.role)) ||
    (item.role === "admin" && permissions.includes("admins.manage"));
}


export const roles = [
  ["owner", "Propietario", "Configura la empresa, nombra administradores y dirige la operación."],
  ["admin", "Admin", "Gestiona cuentas operativas, caja, compras y autorizaciones en toda la empresa."],
  ["user", "Usuario", "Consulta existencias. En Pro y Total puede vender a precio de catálogo."],
  ["cajero", "Cajero", "Vende a precio de catálogo, consulta sus ventas y reimprime sus tickets en almacenes asignados. Sin retiros ni cancelaciones."],
  ["almacenista", "Almacenista", "Consulta existencias, solicita material y recibe compras emitidas."],
  ["comprador", "Comprador", "Mantiene el directorio de proveedores y prepara órdenes para autorización."],
  ["supervisor", "Supervisor", "Consulta existencias e indicadores por almacén. En Pro y Total incluye ventas agregadas."],
  ["ejecutivo_comercial", "Ejecutivo comercial", "Gestiona su cartera asignada de clientes, oportunidades y cotizaciones en Total."],
  ["gerente_proyectos", "Gerente de proyectos", "Organiza sus proyectos asignados y sus tareas en Total. Sin autorizaciones ni presupuestos."],
].map(([value, label, detail]) => ({ value, label, detail }));

export const roleLabel = code => roles.find(row => row.value === code)?.label ?? "Sin asignar";
export const scopedRole = code => ["user","cajero","almacenista","comprador","supervisor"].includes(code);
export const specialistPages = [
  { path: "/operacion/compras", name: "Compras", permission: "purchases.prepare", resource: "buying", scoped: true },
  { path: "/operacion/indicadores", name: "Indicadores", permission: "reports.read", resource: "report", scoped: true },
  { path: "/operacion/comercial", name: "Gestión comercial", permission: "crm.sales", resource: "commercial" },
  { path: "/operacion/proyectos", name: "Proyectos y tareas", permission: "projects.edit", resource: "projects" },
];
