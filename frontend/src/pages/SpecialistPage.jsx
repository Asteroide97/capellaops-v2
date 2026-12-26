import { useEffect, useRef, useState } from "react";
import { physicalPercent, progressSource } from "./pm/physicalProgress";
import { assignmentKey } from "../auth/accessWatch";
import { useAuth } from "../auth/AuthContext";
import { apiRequest } from "../api/client";
import "./operations.css";

const currency = n => Number(n).toLocaleString("es-MX", { style: "currency", currency: "MXN" });
const number = n => Number(n).toLocaleString("es-MX", { maximumFractionDigits: 4 });
const stageNames = { nueva: "Nueva", contactado: "Contacto", propuesta: "Propuesta", negociacion: "Negociación" };
const choice = (items, title) => items.map(item => <option key={item.id} value={item.id}>{title(item)}</option>);

function Entry({ title, fields, onSubmit, label = "Guardar", defaults = {}, children }) {
  return <form className="ops-panel" onSubmit={e => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    onSubmit(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === "" ? null : v])));
  }}>
    <h3>{title}</h3>
    <div className="ops-actions">
      {fields.map(([name, caption, type = "text", options, optional = false]) =>
        <label key={name}>{caption}
          {type === "select" ?
            <select name={name} required defaultValue={defaults[name] ?? ""}>
              <option value="" disabled>Selecciona</option>{options}
            </select> :
            <input name={name} type={type} required={!optional} defaultValue={defaults[name] ?? ""}
              min={type === "number" ? (name === "cantidad" ? "0.0001" : "0.01") : undefined}
              step={type === "number" ? (name === "cantidad" ? "0.0001" : "0.01") : undefined}
              maxLength={type === "tel" ? 40 : 160} />}
        </label>)}
    </div>
    {children}
    <div className="ops-actions"><button type="submit">{label}</button></div>
  </form>;
}

function List({ title, items, render, empty = "Sin registros." }) {
  return <section className="ops-panel"><h3>{title} · {items.length}</h3>
    {items.length === 0 && <p>{empty}</p>}
    {items.map(item => <div key={item.id ?? item.folio} className="ops-item">{render(item)}</div>)}
  </section>;
}

function Buying({ data, send }) {
  const [supplier, edit] = useState(null);
  return <>
    <Entry title={supplier ? "Editar contacto del proveedor" : "Nuevo proveedor"} defaults={supplier ?? {}}
      key={supplier?.id ?? "new"} fields={[["nombre","Nombre"],["correo","Correo","email",null,true],["telefono","Teléfono","tel",null,true]]}
      onSubmit={values => send(supplier ? "buying/suppliers/" + supplier.id : "buying/suppliers",
        values, supplier ? "PUT" : "POST", "Proveedor guardado.")}>
      <p>El directorio de proveedores se comparte en toda la empresa.</p>
      {supplier && <button className="ops-secondary" type="button" onClick={() => edit(null)}>Cancelar edición</button>}
    </Entry>
    <List title="Proveedores" items={data.proveedores} render={row => <div className="ops-between">
      <div><strong>{row.nombre}</strong><p>{[row.correo, row.telefono].filter(Boolean).join(" · ")}</p></div>
      <button className="ops-secondary" type="button" onClick={() => edit(row)}>Editar contacto</button>
    </div>} />
    {data.proveedores.length > 0 && data.materiales.length > 0 ?
      <Entry title="Nueva orden de compra" label="Guardar borrador" fields={[
        ["proveedor_id","Proveedor","select",choice(data.proveedores,r => r.nombre)],
        ["material_id","Material","select",choice(data.materiales,r => r.sku+" · "+r.nombre+" ("+r.unidad+")")],
        ["cantidad","Cantidad","number"],["costo_unitario","Costo unitario (MXN)","number"]]}
        onSubmit={({proveedor_id,...line}) => send("buying/orders",{proveedor_id,items:[line]},"POST","Orden preparada para autorización.")}>
        <p>El propietario o un administrador revisa y emite la orden. El borrador no modifica las existencias.</p>
      </Entry> : <p className="ops-note">Para preparar una orden necesitas al menos un proveedor y un material activos.</p>}
    <List title="Órdenes recientes del almacén" items={data.ordenes}
      render={row => <div className="ops-between"><strong>{row.folio} · {row.proveedor}</strong><span>{row.estatus} · {currency(row.total)}</span></div>} />
  </>;
}

function Commercial({ data, send }) {
  const customer = ["cliente_id","Cliente","select",choice(data.clientes,r => r.nombre_comercial)];
  const clients = new Map(data.clientes.map(r => [r.id,r.nombre_comercial]));
  return <>
    <p className="ops-note">Solo ves tu cartera asignada. Los clientes que registres quedarán a tu cargo.</p>
    <Entry title="Nuevo cliente" fields={[["nombre_comercial","Nombre comercial"],["email","Correo","email",null,true],["telefono","Teléfono","tel",null,true]]}
      onSubmit={v => send("commercial/clients",v,"POST","Cliente registrado.")} />
    <List title="Clientes" items={data.clientes} render={row => <><strong>{row.nombre_comercial}</strong>
      <p>{[row.email, row.telefono].filter(Boolean).join(" · ")}</p></>} />
    {data.clientes.length > 0 && <>
      <Entry title="Nueva oportunidad" fields={[customer,["titulo","Asunto"],["monto_estimado","Monto estimado (MXN)","number"]]}
        onSubmit={v => send("commercial/opportunities",v,"POST","Oportunidad registrada.")} />
      <List title="Oportunidades recientes" items={data.oportunidades} render={row =>
        <div className="ops-between"><div><strong>{row.titulo} · {currency(row.monto_estimado)}</strong>
          <p>{clients.get(row.cliente_id)}</p></div>
          {Object.hasOwn(stageNames,row.etapa) ?
            <label>Etapa<select value={row.etapa} onChange={e => send("commercial/opportunities/"+row.id,{etapa:e.target.value},"PATCH","Etapa actualizada.")}>
              {Object.entries(stageNames).map(([code,name]) => <option key={code} value={code}>{name}</option>)}</select></label> : row.etapa}
        </div>} />
      <Entry title="Nueva cotización" label="Crear borrador" fields={[customer,["titulo","Asunto"],["descripcion","Concepto"],
        ["cantidad","Cantidad","number"],["precio_unitario","Precio unitario (MXN)","number"]]}
        onSubmit={({cliente_id,titulo,...line}) => send("commercial/quotes",{cliente_id,titulo,items:[line]},"POST","Cotización guardada.")}>
        <p>Un concepto en MXN, sin impuestos añadidos. Se guarda para revisión interna.</p>
      </Entry>
    </>}
    <List title="Cotizaciones recientes" items={data.cotizaciones} render={r => <div className="ops-between">
      <strong>{r.folio} · {r.titulo}</strong><span>{clients.get(r.cliente_id)} · {r.estatus} · {number(r.total)} {r.moneda}</span></div>} />
  </>;
}

function Projects({ data, send }) {
  const [current, edit] = useState(null);
  const projects = new Map(data.proyectos.map(row => [row.id, row.nombre]));
  return <>
    <p className="ops-note">Solo ves tus proyectos asignados y sus tareas. Serás responsable de los proyectos que crees.</p>
    <Entry title={current ? "Editar proyecto" : "Nuevo proyecto"} key={current?.id ?? "new"} defaults={current ?? {}}
      fields={[["nombre","Nombre"],["fecha_fin_planificada","Fin previsto","date",null,true]]}
      onSubmit={v => send(current ? "projects/"+current.id : "projects",v,current ? "PUT" : "POST","Proyecto guardado.")}>
      {current && <button type="button" className="ops-secondary" onClick={() => edit(null)}>Cancelar edición</button>}
    </Entry>
    <List title="Proyectos" items={data.proyectos} render={r => <div className="ops-between">
      <div>
        <strong>{r.nombre}</strong>
        <p>{r.estatus} · {r.fecha_fin_planificada ?? "Sin fecha prevista"}</p>
        {r.metodo_avance && <p>Avance físico {physicalPercent(r.porcentaje_avance)} · {progressSource(r)}</p>}
      </div>
      <button type="button" className="ops-secondary" onClick={() => edit(r)}>Editar proyecto</button>
    </div>} />
    {data.tareas_habilitadas && data.proyectos.length > 0 && <>
      <Entry title="Nueva tarea" fields={[["proyecto","Proyecto","select",choice(data.proyectos,r => r.nombre)],
        ["titulo","Tarea"],["fecha_vencimiento","Vencimiento","date",null,true]]}
        onSubmit={({proyecto,...task}) => send("projects/"+proyecto+"/tasks",task,"POST","Tarea creada.")} />
      <List title="Avance de tareas" items={data.tareas} render={r =>
        <form className="ops-actions" onSubmit={e => {
          e.preventDefault();
          send("tasks/"+r.id,{porcentaje_avance:new FormData(e.currentTarget).get("avance")},"PATCH","Avance actualizado.");
        }}>
          <div><strong>{r.titulo}</strong><p>{projects.get(r.proyecto_id)} · {r.fecha_vencimiento ?? "Sin vencimiento"}</p></div>
          <label>Avance (%)<input required type="number" name="avance" min="0" max="100" step="0.01" defaultValue={r.porcentaje_avance} /></label>
          <button type="submit">Actualizar avance</button>
        </form>} />
    </>}
  </>;
}

function Report({ data }) {
  const metrics = [["Productos con stock",data.productos_con_stock],["Unidades en existencia",number(data.unidades)]];
  if ("ventas_pagadas" in data) metrics.push(["Ventas pagadas",data.ventas_pagadas]);
  if ("importe" in data) metrics.push(["Importe de ventas",currency(data.importe)]);
  return <><p>Existencias positivas actuales y ventas pagadas acumuladas del almacén según el plan.</p>
    <div className="ops-roles">{metrics.map(([label,value]) => <article key={label} className="ops-panel"><p>{label}</p><h2>{value}</h2></article>)}</div></>;
}

const screens = { report: Report, buying: Buying, projects: Projects, commercial: Commercial };

export default function SpecialistPage({ page }) {
  const { token, empresaId, accessRevision, recheckAccess } = useAuth();
  const [warehouses, setWarehouses] = useState(null);
  const [selected, select] = useState("");
  const [data, setData] = useState(null);
  const [error, fail] = useState("");
  const [message, success] = useState("");
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const Screen = screens[page.resource];
  const accessTick = page.scoped ? 0 : accessRevision;
  const latest = useRef(0);
  function revoke(err) {
    ++latest.current;
    setData(null);
    setWarehouses(null);
    success("");
    if ([401, 403].includes(err.status)) recheckAccess();
  }
  const suffix = page.scoped ? "?almacen_id=" + encodeURIComponent(selected) : "";
  useEffect(() => {
    let alive = true;
    const seq = ++latest.current;
    // Background checks keep a valid draft. A different scope remounts the form.
    async function load() {
      if (page.scoped && !selected) {
        const list = await apiRequest("/operations/warehouses", { token, empresaId });
        if (alive && seq === latest.current) { fail(""); setWarehouses(list); select(list[0]?.id ?? ""); }
        return;
      }
      const result = await apiRequest("/specialists/"+page.resource+suffix,{ token, empresaId });
      if (alive && seq === latest.current) {
        fail("");
        setData(result);
      }
    }
    load().catch(err => {
      if (!alive || seq !== latest.current) return;
      setData(null);
      success("");
      if (page.scoped) setWarehouses(null);
      fail(err.message);
    });
    return () => { alive = false; };
  }, [token, empresaId, selected, suffix, page, revision, accessTick]);

  async function send(path, body, method, text) {
    if (lock.current) return;
    ++latest.current;
    lock.current = true; setBusy(true); fail(""); success("");
    try {
      const out = await apiRequest("/specialists/"+path+suffix,{ token, empresaId, body, method });
      success(out.folio ? text+" "+out.folio : text);
      ++latest.current;
      setData(null); refresh(n => n+1);
    } catch (err) {
      if ([401,403,404].includes(err.status)) revoke(err);
      fail(err.message || "No se pudo guardar el cambio.");
    } finally { lock.current=false; setBusy(false); }
  }

  return <section className="staff-ops">
    <header className="ops-between"><div><p className="eyebrow">Operación</p><h2>{page.name}</h2></div>
      {page.scoped && warehouses?.length > 0 && <label>Almacén autorizado
        <select disabled={busy} value={selected} onChange={e => {setData(null); success(""); select(e.target.value);}}>
          {choice(warehouses,row => row.codigo+" · "+row.nombre)}
        </select></label>}
    </header>
    {page.scoped && warehouses?.length === 0 && <p className="ops-note">Solicita al administrador que te asigne un almacén activo.</p>}
    {message && <p role="status" className="ops-note">{message}</p>}
    {error && <div className="ops-note ops-error" role="alert">{error} <button type="button" onClick={() => {select("");refresh(n => n+1);}}>Actualizar</button></div>}
    {!data && !error && warehouses?.length !== 0 && <p role="status">Cargando…</p>}
    {data && <fieldset className="ops-body" disabled={busy}><Screen key={assignmentKey(data)} data={data} send={send} /></fieldset>}
  </section>;
}
