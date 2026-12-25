export function registrationPlans(catalog) {
  const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: catalog.currency });
  return catalog.plans.map((plan) => ({
    value: plan.code,
    label: plan.name,
    note: plan.summary,
    price: currency.format(plan.monthlyPrice) + " USD al mes",
    annualPrice: currency.format(Math.round(Math.round(plan.monthlyPrice * 100) * 12 * (100 - catalog.annualDiscount) / 100) / 100) + " USD al año",
    capacity: plan.users + " usuarios · " + (plan.warehouses === null
      ? "Varios almacenes"
      : plan.warehouses + (plan.warehouses === 1 ? " almacén" : " almacenes")),
  }));
}
