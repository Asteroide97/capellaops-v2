// A sales price is not a cost estimate. Zero is also the initial cost of an uncosted line.
export function projectBudgetView(costs, project) {
  const detailed = Boolean(costs?.budget_context?.has_detailed_budget);
  const reference = Number(costs?.budget_context?.reference_budget ?? costs?.presupuesto_estimado ?? project?.presupuesto_estimado ?? 0);
  const sale = Number(costs?.presupuesto_detallado_venta ?? 0);
  const cost = Number(costs?.presupuesto_detallado_costo ?? 0);
  const amount = detailed ? cost : reference;
  const missing = detailed && cost === 0;
  const variance = Number((detailed ? costs?.variacion_vs_presupuesto_detallado : costs?.variacion_presupuesto) ?? 0);
  return {
    detailed, sale, reference, amount, missing, variance,
    label: detailed ? "Costo presupuestado" : "Presupuesto de referencia",
    comparison: missing ? "Sin costo presupuestado" : detailed ? "Costo presupuestado − costo real" : "Referencia − costo real",
    tone: missing ? "neutral" : variance < 0 ? "danger" : "success",
  };
}
