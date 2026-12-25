import { summarize } from "./conversions.js";

const dayMs = 86400000;
export const iso = time => new Date(time).toISOString().slice(0, 10);
export const period = (days, end = iso(Date.now())) => ({
  start: iso(Date.parse(end) - (days - 1) * dayMs), end,
});

export function validRange({start, end}, today = iso(Date.now())) {
  const span = Date.parse(end) - Date.parse(start);
  return span >= 0 && span < 366 * dayMs && end <= today;
}

export function commercialStats(rows, range, mode, selected) {
  const groups = new Map();
  let qa = 0;
  for (const row of rows) {
    if (row.day < range.start || row.day > range.end) continue;
    const test = row.campaign.split("/")[2]?.startsWith("qa-") ?? false;
    if (test) qa += row.view + row.register_click + row.demo_accepted + row.verified;
    if ((mode === "qa" && !test) || (mode === "live" && test)) continue;
    if (!groups.has(row.campaign)) groups.set(row.campaign, []);
    groups.get(row.campaign).push(row);
  }
  const campaigns = [...groups].map(([key, items]) => ({key, ...summarize(items)}))
    .sort((a,b) => b.verified - a.verified || b.demo_accepted - a.demo_accepted || b.view - a.view);
  const active = groups.has(selected) ? selected : "";
  const visible = active ? groups.get(active) : [...groups.values()].flat();
  const daily = new Map();
  for (let t = Date.parse(range.start); t <= Date.parse(range.end); t += dayMs) {
    daily.set(iso(t), []);
  }
  for (const row of visible) daily.get(row.day).push(row);
  return {
    campaigns, active, qa, total: summarize(visible),
    days: Array.from(daily, ([day, items]) => ({day, ...summarize(items)})),
  };
}
