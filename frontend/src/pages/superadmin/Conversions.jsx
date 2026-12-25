import { useState } from "react";
import { getSuperadminAuditLogs } from "../../api/client";
import { parseMetrics, ratio, verifiedTrials } from "./conversions.js";

export default function Conversions({token}) {
  const today = new Date().toISOString().slice(0, 10);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  async function calculate(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const from = Date.parse(fields.get("from"));
    const until = Date.parse(fields.get("to")) + 86400000;
    setData(null);
    setError("");
    setBusy(true);
    try {
      if (!(until > from)) throw new Error("Revisa las fechas del periodo.");
      const file = fields.get("log");
      if (file.size > 10 * 1024 * 1024) throw new Error("Usa un archivo de hasta 10 MB.");
      const web = file.size ? parseMetrics(await file.text(), from, until) : null;
      if (file.size && !web) throw new Error("No se encontraron eventos capella_r11 en este periodo.");
      const trials = await verifiedTrials(filters => getSuperadminAuditLogs({token, filters}), from, until);
      setData({web, trials});
    } catch (e) {
      setError(e.message || "No se pudo generar el informe.");
    } finally {
      setBusy(false);
    }
  }
  return <details className="feature-card inventory-form-card" style={{gridColumn:"1 / -1"}}>
    <summary style={{cursor:"pointer",fontWeight:700}}>Conversiones comerciales</summary>
    <p>Consulta las empresas verificadas por SMS. Para incluir la web, selecciona los registros de producción de Vercel de capella-ops-landing filtrados por capella_r11. El archivo se procesa solo en este navegador.</p>
    <form onSubmit={calculate} onChange={() => {setData(null); setError("");}} className="inventory-form-grid">
      <label>Desde (UTC)<input name="from" type="date" required max={today} defaultValue={today} disabled={busy}/></label>
      <label>Hasta (UTC, incluido)<input name="to" type="date" required max={today} defaultValue={today} disabled={busy}/></label>
      <label className="inventory-form-span-2">Registros opcionales (texto, JSON o CSV)<input name="log" type="file" disabled={busy}/></label>
      <button type="submit" className="primary-button" disabled={busy}>{busy ? "Consultando…" : "Calcular"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {data && <div aria-live="polite">
      <p>Empresas verificadas en el portal <strong>{data.trials}</strong></p>
      {data.web && <>
        <p>Vistas <strong>{data.web.view}</strong> · Clics hacia registro <strong>{data.web.register_click}</strong> · Demos aceptadas por el proveedor de correo <strong>{data.web.demo_accepted}</strong></p>
        <p>Demos por vista <strong>{ratio(data.web.demo_accepted, data.web.view)}</strong> · Clics por vista <strong>{ratio(data.web.register_click, data.web.view)}</strong></p>
        <p>Se cuentan vistas, no personas únicas. Los datos de la web cubren solo los eventos del archivo. Las altas incluyen todos los canales y se contabilizan por separado.</p>
      </>}
    </div>}
  </details>;
}
