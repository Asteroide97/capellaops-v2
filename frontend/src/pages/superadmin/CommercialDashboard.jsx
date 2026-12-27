import { useEffect, useState } from "react";
import { Eye, MousePointerClick, MailCheck, Building2, RefreshCw } from "lucide-react";
import { apiRequest } from "../../api/client";
import { ratio } from "./conversions.js";
import { period, iso, commercialStats, validRange } from "./commercialStats.js";
import "./commercialDashboard.css";

const metrics = [
  ["view", "Vistas", Eye, "#145c43"],
  ["register_click", "Clics a registro", MousePointerClick, "#2458ac"],
  ["demo_accepted", "Demos solicitadas", MailCheck, "#864baa"],
  ["verified", "Empresas verificadas", Building2, "#a85809"],
];
const names = key => key === "-" ? "Sin atribución" : key.split("/").join(" / ");
const number = value => value.toLocaleString("es-MX");
const short = day => day.slice(8) + "/" + day.slice(5,7);

export default function CommercialDashboard({token}) {
  const [range, setRange] = useState(() => period(30));
  const [refresh, setRefresh] = useState(0);
  const [mode, setMode] = useState("live");
  const [selected, select] = useState("");
  const [metric, setMetric] = useState("view");
  const [result, setResult] = useState(null);
  const today = iso(Date.now());
  const valid = validRange(range, today);
  useEffect(() => {
    let current = true;
    setResult(null);
    if (!valid) return;
    apiRequest("/superadmin/conversions?" + new URLSearchParams(range), {token})
      .then(data => { if (current) setResult(data); })
      .catch(() => { if (current) setResult({error:true}); });
    return () => { current = false; };
  }, [token, range, refresh, valid]);

  const {campaigns, active, qa, total, days} = commercialStats(
    result?.rows ?? [], valid ? range : period(1), mode, selected);
  const [,label,,color] = metrics.find(([key]) => key === metric);
  const peak = Math.max(1, ...days.map(d => d[metric]));
  return <section className="commercial" aria-label="Panel comercial">
    <header><div><p className="eyebrow">Superadmin · Adquisición</p>
      <h2>Rendimiento comercial</h2></div>
      <button type="button" className="ghost-button" disabled={!valid || !result}
        onClick={() => setRefresh(n => n+1)}><RefreshCw size={15}/> Actualizar</button>
    </header>
    <div className="cm-tools">
      <div className="cm-period">{[1,7,30,90].map(n =>
        <button key={n} type="button" aria-pressed={range.end === today && range.start === period(n,today).start}
          onClick={() => setRange(period(n,today))}>{n === 1 ? "Hoy" : n+" días"}</button>)}</div>
      {["start","end"].map(key => <label key={key}>{key === "start" ? "Desde" : "Hasta"} (UTC)
        <input type="date" max={today} value={range[key]} onChange={e=>setRange({...range,[key]:e.target.value})}/></label>)}
      <label>Tráfico<select value={mode} onChange={e=>{setMode(e.target.value);select("");}}>
        <option value="live">Excluir QA</option><option value="qa">Solo QA</option><option value="all">Todo</option>
      </select></label>
    </div>
    {!valid ? <p role="alert">Usa fechas en orden, sin días futuros y hasta 366 días.</p> :
     !result ? <p role="status">Consultando campañas…</p> :
     result.error ? <p role="alert">No se pudieron cargar las métricas. Revisa tu sesión y pulsa Actualizar.</p> : <>
      {!result.configured && <p role="alert">La recepción de eventos web está desactivada. Las cifras pueden estar incompletas.</p>}
      <div className="cm-filter">
        <label>Campaña<select value={active} onChange={e=>select(e.target.value)}>
          <option value="">Todas las campañas</option>
          {campaigns.map(c=><option key={c.key} value={c.key}>{names(c.key)}</option>)}
        </select></label>
        <small>{mode === "live" ? number(qa)+" eventos QA excluidos" : "QA identifica campañas con prefijo qa- o qa_"}</small>
      </div>
      <div className="cm-cards">{metrics.map(([key,title,Icon,tone]) =>
        <button key={key} type="button" aria-pressed={key===metric} style={{"--tone":tone}} onClick={()=>setMetric(key)}>
          <span><Icon size={18}/>{title}</span><strong>{number(total[key])}</strong>
          <small>{key==="view" ? "Páginas vistas" : key==="verified" ? "Altas verificadas" :
            total.view ? ratio(total[key],total.view)+" por vista" : "Sin vistas registradas"}</small>
        </button>)}</div>
      <section className="cm-panel">
        <header><h3>{label} por día</h3><small>Selecciona un indicador para cambiar la gráfica</small></header>
        {total[metric] ? <div className="cm-scroll" tabIndex={0} aria-label="Gráfica diaria">
          <div className="cm-chart" style={{minWidth:days.length*26}}>
            {days.map((d,i)=><div key={d.day} className="cm-day" title={d.day+" · "+number(d[metric])}>
              <span style={{height:(d[metric]/peak*100)+"%",background:color}}>
                {d[metric]>0 && <b>{number(d[metric])}</b>}</span>
              <small>{i%2===0 || days.length<=7 ? short(d.day) : ""}</small>
            </div>)}
          </div></div> : <p role="status">Sin datos para este indicador en el periodo y los filtros elegidos.</p>}
      </section>
      <section className="cm-panel">
        <h3>Resultados por campaña</h3>
        <div className="cm-scroll"><table>
          <thead><tr><th>Fuente / medio / campaña</th><th>Vistas</th><th>Clics</th><th>Demos</th><th>Altas</th><th>Clics / vista</th></tr></thead>
          <tbody>{campaigns.filter(c=>!active || c.key===active).map(c=>
            <tr key={c.key}><th scope="row">{names(c.key)}</th>
              {metrics.map(([key])=><td key={key}>{number(c[key])}</td>)}<td>{ratio(c.register_click,c.view)}</td></tr>)}</tbody>
        </table></div>
        {!campaigns.length && <p>Sin campañas para los filtros actuales.</p>}
        <small>Se cuentan vistas, no personas únicas. Una demo indica que el proveedor aceptó el correo. Las altas son empresas verificadas, independientemente de si contrataron. Los días usan horario UTC.</small>
      </section>
    </>}
  </section>;
}
