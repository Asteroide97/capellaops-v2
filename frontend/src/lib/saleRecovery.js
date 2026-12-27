// One outstanding sale per account, company and tab. Never persist the cart or credentials.
export function pendingSaleKey(company, user) {
  return company && user ? "capella.sale.v1:" + JSON.stringify([company, user]) : null;
}

export function saleFolio(id) {
  return "VTA-" + id.replaceAll("-", "").toUpperCase();
}

export function readPending(key) {
  if (!key) return null;
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key));
    if (typeof value?.id === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.id)
        && typeof value.warehouse === "string" && value.warehouse.length > 0 && value.warehouse.length <= 64) {
      return { id: value.id, warehouse: value.warehouse };
    }
  } catch { /* Browser storage may be unavailable. The write check runs before any POST. */ }
  return null;
}

export function rememberSale(key, id, warehouse) {
  if (!key || readPending(key)) return false;
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ id, warehouse }));
    return readPending(key)?.id === id;
  } catch {
    return false;
  }
}

export function forgetSale(key, id) {
  try {
    if (readPending(key)?.id === id) window.sessionStorage.removeItem(key);
  } catch { /* A stale marker can be checked again safely. */ }
}

export async function withDeadline(request, ms = 15000) {
  const controller = new AbortController();
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Se agotó el tiempo de espera."));
        controller.abort();
      }, ms);
    });
    return await Promise.race([request(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
