const currency = new Intl.NumberFormat("es-MX", {
  style: "currency", currency: "MXN", maximumFractionDigits: 0,
});

export function registrationPlans(catalog) {
  return catalog.plans.map((plan) => ({
    value: plan.code,
    label: plan.name,
    note: plan.summary,
    price: currency.format(plan.monthlyPrice) + " al mes",
    annualPrice: currency.format(Math.round(plan.monthlyPrice * 12 * (100 - catalog.annualDiscount) / 100)) + " al año",
    capacity: plan.users + " usuarios · " + (plan.warehouses === null
      ? "Varios almacenes"
      : plan.warehouses + (plan.warehouses === 1 ? " almacén" : " almacenes")),
  }));
}
