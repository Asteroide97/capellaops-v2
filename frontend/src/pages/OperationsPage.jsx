import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { checkout, lineCents, money, units } from "../lib/staffOperations";
import { forgetSale, pendingSaleKey, readPending, rememberSale, saleFolio, withDeadline } from "../lib/saleRecovery";
import "./operations.css";

const quantity = value => Number(value).toLocaleString("es-MX", { maximumFractionDigits: 4 });
const prices = value => Number(value).toLocaleString("es-MX", { style: "currency", currency: "MXN", maximumFractionDigits: 4 });
const labels = { stock: "Existencias", sale: "Venta de catálogo", receive: "Recepción de compras" };

function Ticket({ ticket, onClose, copy = false }) {
  return (
    <article className="ops-panel ops-ticket" aria-label="Ticket de venta">
      <p className="eyebrow">{copy ? "Copia de ticket" : "Venta registrada"}</p>
      <h2>{ticket.empresa}</h2>
      <p>{ticket.almacen} · {ticket.folio} · {new Date(ticket.fecha).toLocaleString("es-MX")}</p>
      {ticket.productos.map((row, i) => (
        <div className="ops-between" key={i}>
          <span>{row.nombre} · {quantity(row.cantidad)} × {prices(row.precio_unitario)}</span>
          <strong>{prices(row.total_linea)}</strong>
        </div>
      ))}
      <h3>Total {prices(ticket.total)}</h3>
      <p>{ticket.metodo_pago} · Recibido {prices(ticket.monto_recibido)} · Cambio {prices(ticket.cambio ?? 0)}</p>
      <div className="ops-actions">
        <button type="button" onClick={() => window.print()}>{copy ? "Reimprimir ticket" : "Imprimir ticket"}</button>
        <button className="ops-secondary" type="button" onClick={onClose}>{copy ? "Volver a mis ventas" : "Nueva venta"}</button>
      </div>
    </article>
  );
}

function OwnSales({ token, empresaId, warehouse, onTicket, onDenied }) {
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState(null);
  const [error, fail] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, refresh] = useState(0);
  const current = useRef(false);
  const query = "?almacen_id=" + encodeURIComponent(warehouse);
  useEffect(() => {
    let active = true;
    current.current = true;
    setData(null); fail("");
    apiRequest("/operations/my-sales" + query + "&offset=" + offset, { token, empresaId })
      .then(value => { if (active) setData(value); })
      .catch(err => {
        if (!active) return;
        if ([401, 403].includes(err.status)) onDenied(err);
        else fail(err.message);
      });
    return () => { active = false; current.current = false; };
  }, [token, empresaId, query, offset, revision]);

  async function openTicket(id) {
    if (loading) return;
    setLoading(true); fail("");
    try {
      const result = await apiRequest("/operations/my-sales/" + encodeURIComponent(id) + "/ticket" + query, { token, empresaId });
      if (current.current) onTicket(result);
    } catch (err) {
      if (current.current) {
        if ([401, 403].includes(err.status)) onDenied(err);
        else { fail(err.message); setData(null); }
      }
    } finally { if (current.current) setLoading(false); }
  }
  return <section className="ops-panel" aria-label="Mis ventas">
    <h3>Mis ventas</h3>
    <p>Ventas pagadas por ti en el almacén seleccionado. Reimprimir no registra otro cobro.</p>
    {error && <p role="alert">{error}</p>}
    {!error && !data && <p role="status">Consultando ventas…</p>}
    {data?.items.length === 0 && <p>No hay ventas en esta página.</p>}
    {data?.items.map(row => <div className="ops-between" key={row.id}>
      <div><strong>{row.folio}</strong><p>{row.paid_at && new Date(row.paid_at).toLocaleString("es-MX")} · {prices(row.total)}</p></div>
      <button type="button" className="ops-secondary" disabled={loading} onClick={() => openTicket(row.id)}>Ver ticket</button>
    </div>)}
    <div className="ops-actions">
      {offset > 0 && <button type="button" disabled={loading} onClick={() => setOffset(offset - 25)}>Anterior</button>}
      {data?.more && <button type="button" disabled={loading} onClick={() => setOffset(offset + 25)}>Siguiente</button>}
      {error && <button type="button" onClick={() => refresh(v => v+1)}>Reintentar</button>}
    </div>
  </section>;
}

export default function OperationsPage({ mode }) {
  const { token, empresaId, permissions, user } = useAuth();
  return <Workspace key={[mode, empresaId, user?.id, permissions.join(",")].join(":")}
    mode={mode} token={token} empresaId={empresaId} permissions={permissions} />;
}

function Workspace({ mode, token, empresaId, permissions }) {
  const { recheckAccess, user } = useAuth();
  const selling = mode === "sale";
  const receiving = mode === "receive";
  const requesting = mode === "stock" && permissions.includes("stock.request");
  const [locations, setLocations] = useState(null);
  const [warehouse, setWarehouse] = useState("");
  const [warehouseRevision, reloadWarehouses] = useState(0);
  const [checking, setChecking] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState(null);
  const [version, reload] = useState(0);
  const [selected, select] = useState(null);
  const [amount, setAmount] = useState("");
  const [cart, setCart] = useState([]);
  const [method, setMethod] = useState("efectivo");
  const [received, setReceived] = useState("");
  const [ticket, setTicket] = useState(null);
  const [history, showHistory] = useState(false);
  const canReview = selling && permissions.includes("pos.own_tickets");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const lock = useRef(false);
  const pendingKey = selling ? pendingSaleKey(empresaId, user?.id) : null;
  const [pending, setPending] = useState(() => readPending(pendingKey));
  const [needsReview, setNeedsReview] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const shift = page?.turno_id;
  const preview = checkout(cart, method, received, warehouse, shift);
  const disabled = busy || uncertain || !!pending;

  function resetWarehouse() {
    setPage(null);
    setTicket(null);
    showHistory(false);
    clearCart();
    select(null);
    setAmount("");
    setSuccess("");
    setSearch("");
    setQuery("");
    setOffset(0);
  }

  function denyWarehouse(err) {
    resetWarehouse();
    setLocations(null);
    setWarehouse("");
    setChecking(false);
    setError(err.message);
    if ([401, 403].includes(err.status)) recheckAccess();
  }

  function checkWarehouses() {
    // Keep the route's membership snapshot in sync with a manually refreshed selector.
    recheckAccess();
    setChecking(true);
    setError("");
    setPage(null);
    setSearch("");
    setQuery("");
    setOffset(0);
    select(null);
    reloadWarehouses(n => n + 1);
  }

  useEffect(() => {
    let current = true;
    apiRequest("/operations/warehouses", { token, empresaId }).then(rows => {
      if (!current) return;
      const retained = rows.some(row => row.id === warehouse);
      if (!retained && warehouse) resetWarehouse();
      setChecking(false);
      setLocations(rows);
      setWarehouse(retained ? warehouse : rows[0]?.id || "");
      reload(n => n + 1);
    }).catch(err => { if (current) denyWarehouse(err); });
    return () => { current = false; };
  }, [token, empresaId, warehouseRevision]);

  useEffect(() => {
    if (!warehouse || checking) return;
    let current = true;
    const args = new URLSearchParams({ almacen_id: warehouse, q: query, offset });
    setPage(null);
    apiRequest("/operations/" + (receiving ? "pending" : "stock") + "?" + args, { token, empresaId })
      .then(data => { if (current) setPage(data); })
      .catch(err => {
        if (!current) return;
        if ([401, 403].includes(err.status)) denyWarehouse(err);
        else setError(err.message);
      });
    return () => { current = false; };
  }, [token, empresaId, warehouse, query, offset, receiving, version, checking]);

  function refresh() {
    setPage(null);
    setError("");
    select(null);
    setOffset(0);
    reload(n => n + 1);
  }

  function clearCart() {
    setCart([]);
    setReceived("");
    setMethod("efectivo");
  }

  function finishReview(message) {
    forgetSale(pendingKey, pending.id);
    setPending(null);
    setNeedsReview(false);
    setReviewed(false);
    clearCart();
    refresh();
    setSuccess(message);
  }

  async function checkSale() {
    if (!pending || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setReviewed(false);
    setNeedsReview(false);
    const path = "/operations/sales/" + pending.id + "/status?almacen_id=" + encodeURIComponent(pending.warehouse);
    try {
      const result = await withDeadline(signal => apiRequest(path, { token, empresaId, signal }));
      const folio = saleFolio(pending.id);
      if (result?.estatus === "pagada") finishReview("Venta registrada " + folio + ". No vuelvas a cobrar.");
      else if (result?.estatus === "cancelada") finishReview("Venta cancelada " + folio + ". Verifica el pago con administración.");
      else setError("Respuesta sin confirmar. Vuelve a consultar el folio.");
    } catch (err) {
      if ([401, 403].includes(err.status)) {
        denyWarehouse(err);
        setNeedsReview(err.status === 403);
      } else {
        setNeedsReview(err.status === 404);
        setError(err.status === 404 ? "El folio aún no aparece. Espera y consulta de nuevo antes de revisar con administración."
          : "No se pudo consultar el folio. Revisa tu conexión y vuelve a consultar.");
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function send(path, body) {
    if (disabled || lock.current || !body) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setSuccess("");
    let id;
    try {
      if (selling) {
        id = crypto.randomUUID();
        if (!rememberSale(pendingKey, id, warehouse)) {
          setPending(readPending(pendingKey));
          setError("Venta sin enviar. Revisa las operaciones pendientes y el almacenamiento de la pestaña.");
          return;
        }
        const result = await withDeadline(signal => apiRequest("/operations/sales", {
          token, empresaId, method: "POST", body: { ...body, operacion_id: id }, signal,
        }));
        if (result?.folio !== saleFolio(id) || !Array.isArray(result.productos)) throw new Error("Ticket incompleto");
        forgetSale(pendingKey, id);
        setTicket(result);
        clearCart();
      } else {
        const result = await apiRequest("/operations/" + path, { token, empresaId, method: "POST", body });
        setSuccess((receiving ? "Recepción registrada en " : "Solicitud enviada con folio ") + result.folio + ".");
      }
      refresh();
    } catch (err) {
      if (selling && !id) {
        setError("Venta sin enviar. No se pudo generar una referencia.");
      } else if (!err.status || err.status >= 500 || err.status === 408) {
        if (selling) setPending({ id, warehouse });
        else setUncertain(true);
        const ref = selling ? saleFolio(id) : selected?.folio;
        setError("No se pudo confirmar el registro. Revisa la operación antes de repetirla." +
          (ref ? " Folio " + ref : ""));
      } else {
        if (selling) forgetSale(pendingKey, id);
        if ([401, 403].includes(err.status)) denyWarehouse(err);
        else setError(err.message);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function submitQuantity(e) {
    e.preventDefault();
    if (!selected || !units(amount)) return;
    if (receiving) {
      send("pending/" + encodeURIComponent(selected.orden_id) + "/receive", {
        almacen_id: warehouse, detalle_id: selected.id, cantidad: amount, pendiente_visto: selected.pendiente,
      });
    } else if (requesting) {
      send("requests", { almacen_id: warehouse, material_id: selected.id, cantidad: amount });
    }
  }

  if (ticket) return <section className="staff-ops"><Ticket ticket={ticket} copy={history} onClose={() => setTicket(null)} /></section>;
  return (
    <section className="staff-ops">
      <header className="ops-between">
        <div>
          <p className="eyebrow">{requesting || receiving ? "Almacén" : "Operación"}</p>
          <h2>{labels[mode]}</h2>
          <p>{receiving ? "Comprueba las unidades recibidas contra la orden emitida." :
            selling ? "Registra el pago realizado en mostrador. El precio viene del catálogo." :
            requesting ? "Consulta materiales y envía solicitudes para aprobación." : "Busca por nombre, SKU o código de barras."}</p>
        </div>
        {mode !== "stock" && <Link to="/operacion">Ver existencias</Link>}
        {mode === "stock" && permissions.includes("pos.sell") && <Link to="/operacion/venta">Vender</Link>}
        {mode === "stock" && permissions.includes("stock.receive") && <Link to="/operacion/recepcion">Recibir compras</Link>}
      </header>
      {success && <div className="ops-note" role="status">{success}</div>}
      {error && <div className="ops-note ops-error" role="alert">{error}</div>}
      {pending && <section className="ops-panel" aria-label="Venta por verificar">
        <h3>Venta por verificar</h3>
        <strong>{saleFolio(pending.id)}</strong>
        <p>No vuelvas a cobrar. Consultar el estado no registra otra venta.</p>
        <button type="button" disabled={busy} onClick={checkSale}>{busy ? "Consultando…" : "Consultar estado"}</button>
        {needsReview && <>
          <label><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />
            Ya revisé el folio y el pago con administración.</label>
          <button type="button" className="ops-secondary" disabled={busy || !reviewed}
            onClick={() => finishReview("Revisión manual finalizada. Se vació el carrito sin enviar otra venta.")}>
            Finalizar revisión y vaciar carrito
          </button>
        </>}
      </section>}
      {locations?.length === 0 && <p>No tienes almacenes activos asignados. Solicita acceso al administrador.</p>}
      {(checking || (!warehouse && !locations && !error)) && <p role="status">Cargando almacenes…</p>}
      {!checking && ((!warehouse && error) || locations?.length === 0) && <button type="button" onClick={checkWarehouses}>Reintentar consulta</button>}
      {warehouse && !checking && (
        <fieldset className="ops-body" disabled={disabled}>
          <div className="ops-panel">
            <form className="ops-actions" onSubmit={e => { e.preventDefault(); setQuery(search.trim()); refresh(); }}>
              <label>Almacén
                <select value={warehouse} disabled={!!cart.length} onChange={e => {
                  setWarehouse(e.target.value); setSuccess(""); refresh();
                }}>
                  {locations.map(row => <option key={row.id} value={row.id}>{row.codigo} · {row.nombre}</option>)}
                </select>
              </label>
              {!history && <><label>Buscar
                <input type="search" placeholder={receiving ? "Folio, nombre o SKU" : "Nombre, SKU o código"} value={search}
                  onChange={e => setSearch(e.target.value)} />
              </label>
              <button type="submit">Buscar</button>
              <button type="button" className="ops-secondary" onClick={checkWarehouses}>Actualizar</button></>}
            </form>
            {canReview && <button type="button" className="ops-secondary" disabled={!!cart.length}
              aria-expanded={history} onClick={() => showHistory(!history)}>{history ? "Volver a venta" : "Mis ventas"}</button>}
            {history ? <OwnSales key={warehouse} token={token} empresaId={empresaId} warehouse={warehouse} onTicket={setTicket} onDenied={denyWarehouse} /> : <>
            {selling && page && !shift && <p className="ops-note">Se necesita un turno abierto. Pide al administrador que abra caja y pulsa Actualizar.</p>}
            {!page && !error && <p role="status">Consultando…</p>}
            {page?.items.length === 0 && <p>{receiving ? "No hay recepciones pendientes para esta búsqueda." : "Sin resultados en este almacén."}</p>}
            {page?.items.map(item => (
              <article key={item.id} className="ops-item">
                <div className="ops-between">
                  <div>
                    <strong>{item.nombre}</strong>
                    <p>{item.folio && item.folio + " · "}{item.sku}{item.precio != null && " · " + prices(item.precio)}</p>
                  </div>
                  <span>{receiving ? "Pendiente " : "Disponible "}{quantity(receiving ? item.pendiente : item.existencia)} {item.unidad}</span>
                  {selling && <button type="button" disabled={!shift || !units(item.precio) || !units(item.existencia) || cart.length >= 100 || cart.some(row => row.id === item.id)}
                    onClick={() => setCart([...cart, { ...item, cantidad: Number(item.existencia) < 1 ? String(item.existencia) : "1" }])}>
                    {cart.some(row => row.id === item.id) ? "Agregado" : "Agregar"}
                  </button>}
                  {(receiving || requesting) && <button type="button" className="ops-secondary"
                    onClick={() => { select(item); setAmount(""); setError(""); setSuccess(""); }}>
                    {receiving ? "Recibir" : "Solicitar"}
                  </button>}
                </div>
                {selected?.id === item.id && (
                  <form className="ops-actions ops-line" onSubmit={submitQuantity}>
                    <label>{receiving ? "Cantidad recibida" : "Cantidad solicitada"}
                      <input required type="number" min="0.0001" max={receiving ? item.pendiente : undefined} step="0.0001"
                        value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" />
                    </label>
                    <button type="submit" disabled={!units(amount)}>{receiving ? "Confirmar recepción" : "Enviar solicitud"}</button>
                    <button type="button" className="ops-secondary" onClick={() => select(null)}>Cancelar</button>
                  </form>
                )}
              </article>
            ))}
            {(offset > 0 || page?.more) && <div className="ops-between">
              <button type="button" disabled={!offset} onClick={() => { select(null); setOffset(offset - 25); }}>Anterior</button>
              <span>Página {1 + offset / 25}</span>
              <button type="button" disabled={!page?.more} onClick={() => { select(null); setOffset(offset + 25); }}>Siguiente</button>
            </div>}
            </>}
          </div>
          {selling && !history && <form className="ops-panel ops-basket" onSubmit={e => { e.preventDefault(); send("sales", preview?.payload); }}>
            <div className="ops-between"><h3>Venta actual</h3>
              {cart.length > 0 && <button type="button" className="ops-secondary" onClick={clearCart}>Vaciar</button>}
            </div>
            {!cart.length && <p>Agrega artículos para comenzar.</p>}
            {cart.map(item => (
              <div className="ops-item" key={item.id}>
                <strong>{item.nombre} · {prices(item.precio)}</strong>
                <div className="ops-actions">
                  <label>Cantidad en {item.unidad}
                    <input required type="number" step="0.0001" min="0.0001" max={item.existencia} inputMode="decimal"
                      value={item.cantidad} onChange={e => setCart(cart.map(row => row.id === item.id ? { ...row, cantidad: e.target.value } : row))} />
                  </label>
                  <button type="button" className="ops-secondary" onClick={() => setCart(cart.filter(row => row.id !== item.id))}>Quitar</button>
                </div>
                {lineCents(item) == null ? <p className="ops-error">Revisa existencias y cantidad. El importe debe quedar en centavos.</p> : <p>{money(lineCents(item))}</p>}
              </div>
            ))}
            {!!cart.length && <>
              <h3>Total {money(preview?.total)} MXN</h3>
              <label>Pago recibido
                <select value={method} onChange={e => { setMethod(e.target.value); setReceived(""); }}>
                  <option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="transferencia">Transferencia</option>
                </select>
              </label>
              {method === "efectivo" ? <><label>Importe recibido
                <input required type="number" min="0.01" step="0.01" inputMode="decimal" value={received} onChange={e => setReceived(e.target.value)} />
              </label><p>Cambio {money(preview?.change)}</p></> : <p>Verifica el pago en tu terminal o banco antes de registrarlo.</p>}
              <button disabled={!preview?.payload} type="submit">{busy ? "Registrando…" : "Confirmar pago recibido"}</button>
            </>}
          </form>}
        </fieldset>
      )}
    </section>
  );
}
