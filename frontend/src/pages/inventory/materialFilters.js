export const materialQuickFilters = [
  { key: "stock_bajo", label: "Mostrar Bajo Stock" },
  { key: "sin_stock", label: "Sin stock" },
  { key: "sin_precio_venta", label: "Sin precio de venta" },
  { key: "sin_costo", label: "Sin costo" },
];

const conditionKeys = ["categoria", "proveedor_principal_id", "activo", ...materialQuickFilters.map(item => item.key)];
const queryKeys = ["q", ...conditionKeys];

export function toggleMaterialFilter(filters, key) {
  return { ...filters, [key]: filters[key] === "true" ? "" : "true", offset: 0 };
}

export function hasMaterialConditions(filters) {
  return conditionKeys.some(key => Boolean(filters[key]));
}

export function materialQuery(filters) {
  const params = new URLSearchParams();
  for (const key of queryKeys) {
    if (filters[key]) params.set(key, filters[key]);
  }
  return params;
}

export function readMaterialQuery(params, defaults) {
  const filters = { ...defaults };
  for (const key of queryKeys) {
    const value = params.get(key);
    if (value === null) continue;
    if (key === "q" || key === "categoria" || key === "proveedor_principal_id" || value === "true" || value === "false") {
      filters[key] = value;
    }
  }
  return filters;
}

// Each read owns a ticket. A second read or a company change supersedes it.
export function createMaterialReads() {
  let serial = 0;
  return {
    start() {
      const ticket = ++serial;
      return () => ticket === serial;
    },
    reset() { serial++; },
  };
}
