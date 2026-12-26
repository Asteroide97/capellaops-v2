import { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { notifyAccessChange } from "../auth/accessWatch";
import "./staffAssignment.css";

export default function StaffAssignment({ kind, recordId, onSaved }) {
  const { empresaId, token, permissions } = useAuth();
  const permission = kind === "clients" ? "crm.manage" : "pm.manage";
  if (!recordId || !permissions?.includes(permission)) return null;
  return <AssignmentEditor key={[empresaId, kind, recordId].join(":")} kind={kind}
    recordId={recordId} token={token} empresaId={empresaId} onSaved={onSaved} />;
}

function AssignmentEditor({ kind, recordId, token, empresaId, onSaved }) {
  const client = kind === "clients";
  const url = "/specialists/assignments/" + kind + "/" + encodeURIComponent(recordId);
  const [data, setData] = useState(null);
  const [selected, select] = useState("");
  const [transfer, setTransfer] = useState(false);
  const [revision, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, fail] = useState("");
  const [message, notify] = useState("");
  useEffect(() => {
    let current = true;
    setData(null);
    fail("");
    apiRequest(url, { token, empresaId }).then(value => {
      if (current) {
        setData(value);
        select(value.user_id ?? "");
        setTransfer(false);
      }
    }).catch(err => { if (current) fail(err.message); });
    return () => { current = false; };
  }, [url, token, empresaId, revision]);

  async function save() {
    if (saving || !data) return;
    setSaving(true);
    fail("");
    notify("");
    try {
      const body = { previous_id: data.user_id, user_id: selected || null, transfer_open: transfer };
      const result = await apiRequest(url, { token, empresaId, method: "PUT", body });
      notifyAccessChange(empresaId);
      setData({ ...data, user_id: result.user_id });
      setTransfer(false);
      notify((result.user_id ? "Asignación guardada." : "Asignación retirada.") +
        (transfer ? " Oportunidades transferidas: " + result.transferred + "." : ""));
      onSaved?.();
    } catch (err) {
      fail(err.message);
      if ([403, 404, 409].includes(err.status)) setData(null);
    } finally { setSaving(false); }
  }

  const label = client ? "Ejecutivo comercial asignado" : "Gerente responsable";
  const unavailable = data?.user_id && !data.options.some(row => row.id === data.user_id);
  return <section className="staff-assignment" aria-label={label}>
    {data ? <>
      <div className="staff-assignment-row">
        <label>{label}
          <select value={selected} disabled={saving} onChange={e => {
            select(e.target.value); setTransfer(false); fail(""); notify("");
          }}>
            <option value="">Sin asignar</option>
            {unavailable && <option value={data.user_id} disabled>Responsable fuera del rol actual</option>}
            {data.options.map(u => <option key={u.id} value={u.id}>{u.full_name}</option>)}
          </select>
        </label>
        <button type="button" onClick={save} disabled={saving || (!transfer && selected === (data.user_id ?? ""))}>
          {saving ? "Guardando…" : selected ? "Guardar asignación" : "Retirar asignación"}
        </button>
      </div>
      {!data.options.length && <p>En Empresa → Usuarios, activa una cuenta con el rol de {client ? "Ejecutivo comercial" : "Gerente de proyectos"}.</p>}
      <p>{client
        ? "El ejecutivo verá este cliente, sus propias oportunidades y las cotizaciones del cliente sin oportunidad o vinculadas a sus oportunidades."
        : "El gerente asignado puede editar el proyecto y sus tareas. Agregar miembros al equipo no concede este acceso."}</p>
      {client && selected && <label className="staff-transfer">
        <input type="checkbox" checked={transfer} disabled={saving} onChange={e => setTransfer(e.target.checked)} />
        Transferir también todas las oportunidades abiertas de este cliente y el acceso a sus cotizaciones
      </label>}
    </> : !error && <p role="status">Consultando asignación…</p>}
    {error && <div role="alert">{error} <button type="button" onClick={() => refresh(v => v+1)}>Actualizar</button></div>}
    {message && <p role="status">{message}</p>}
  </section>;
}
