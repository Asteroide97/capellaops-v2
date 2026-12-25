const pattern = /capella_r11\|([a-f0-9-]{36})\|(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\|(view|register_click|demo_accepted)\|(\/(?:planes|producto|modulos|demo|distribuidores)?)\|(basico|pro|total|-)\|(mensual|anual|-)(?![\w-])/g;

export function parseMetrics(text, from, until) {
  const seen = new Set();
  const totals = {view: 0, register_click: 0, demo_accepted: 0};
  for (const [,id,stamp,event] of text.replaceAll("\\/", "/").matchAll(pattern)) {
    const time = Date.parse(stamp);
    if (!(time >= from && time < until) || seen.has(id)) continue;
    seen.add(id);
    totals[event]++;
  }
  return seen.size ? totals : null;
}

export async function verifiedTrials(fetchPage, from, until) {
  const companies = new Set();
  for (let offset = 0; offset < 10000; offset += 200) {
    const { items, total } = await fetchPage({action: "auth.register.verify", offset, limit: 200});
    for (const row of items) {
      const stamp = row.created_at;
      const time = Date.parse(/Z|[+-]\d\d:\d\d$/.test(stamp) ? stamp : stamp + "Z");
      if (!Number.isFinite(time)) throw new Error("Fecha de registro inválida.");
      // The API sorts by creation date descending.
      if (time < from) return companies.size;
      if (time < until && row.action === "auth.register.verify" && row.empresa_id) companies.add(row.empresa_id);
    }
    if (offset + items.length >= total) return companies.size;
    if (items.length < 200) break;
  }
  throw new Error("No se pudo leer el periodo completo. Reduce el intervalo.");
}

export function ratio(n, d) {
  return d ? (100 * n / d).toFixed(2) + " %" : "—";
}

export function summarize(rows) {
  const total = {view:0, register_click:0, demo_accepted:0, verified:0};
  for (const row of rows) {
    for (const field of Object.keys(total)) total[field] += row[field];
  }
  return total;
}
