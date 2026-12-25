import { useState } from "react";
import { apiRequest, getSuperadminAuditLogs } from "../../api/client";
import { parseMetrics, ratio, verifiedTrials, summarize } from "./conversions.js";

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
      if (!file.size) {
        const query = new URLSearchParams({start: fields.get("from"), end: fields.get("to")});
        const result = await apiRequest("/superadmin/conversions?" + query, {token});
        const sums = summarize(result.rows);
        setData({web: result.configured || sums.view || sums.register_click || sums.demo_accepted ? sums : null,
          trials: sums.verified, rows: result.rows, configured: result.configured});
        return;
      }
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
    <p>Consulta vistas, clics, demos y altas verificadas por SMS. Para revisar un periodo anterior puedes seleccionar un archivo capella_r11 de Vercel. Sus eventos sustituyen las métricas web del periodo y se leen solo en este navegador.</p>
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
        <p>Se cuentan vistas y altas de empresas, no visitantes únicos. Las etiquetas UTM identifican campañas declaradas. Las altas pueden proceder de cualquier canal.</p>
      </>}
      {data.configured === false && <p role="status">Recepción automática desactivada en la API. La cobertura web puede estar incompleta.</p>}
      {data.rows && <div style={{overflowX:"auto"}}>
        <table>
          <caption>Histórico por día UTC y campaña</caption>
          <thead><tr>{["Fecha","Fuente / medio / campaña","Vistas","Clics","Demos","Altas"].map(text =>
            <th key={text} scope="col">{text}</th>)}</tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.day + row.campaign}>
            <td>{row.day}</td><td>{row.campaign === "-" ? "Sin atribución" : row.campaign}</td>
            <td>{row.view}</td><td>{row.register_click}</td><td>{row.demo_accepted}</td><td>{row.verified}</td>
          </tr>)}</tbody>
        </table>
        {!data.rows.length && <p>Sin eventos registrados en estas fechas.</p>}
      </div>}
    </div>}
  </details>;
}
