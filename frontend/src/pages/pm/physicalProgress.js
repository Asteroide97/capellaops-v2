const percent = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 2 });

export function physicalPercent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? percent.format(n) + "%" : "—";
}

export function progressSource(project) {
  const total = project?.tareas_computables ?? 0;
  if (!total) return project?.metodo_avance === "manual" ? "Avance manual" : "";
  const method = project.metodo_avance === "horas" ? "Ponderado por horas" : "Promedio simple";
  return method + " · " + project.tareas_completadas + "/" + total + " tareas terminadas";
}
