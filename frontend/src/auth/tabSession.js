// Only a logout marker is shared. Credentials and the active company belong to one tab.
const KEY = "capella_ops_tab_v1";
const logoutKey = id => "capella_ops_logout:" + id;
const legacy = ["capella_ops_token", "capella_ops_empresa_id",
  "capella_ops_original_superadmin_token", "capella_ops_original_superadmin_empresa_id"];

export function createTabSession(win) {
  let current = null;
  const marker = id => win.localStorage.getItem(logoutKey(id));
  const valid = record => {
    if (!record?.token || !record.empresaId || !record.principal) return false;
    try {
      return record.marker === marker(record.principal);
    } catch {
      return false;
    }
  };
  try {
    const saved = JSON.parse(win.sessionStorage.getItem(KEY));
    if (valid(saved)) current = saved;
  } catch {
    // Unreadable sessions always start signed out.
  }

  function clear() {
    current = null;
    try { win.sessionStorage.removeItem(KEY); } catch { /* storage disabled */ }
  }

  function save(token, empresaId, { principal, impersonate = false, restore = false } = {}) {
    if (!token || !empresaId || !principal && !valid(current)) {
      throw new Error("La sesión venció. Inicia sesión de nuevo.");
    }
    let next;
    try {
      if (principal) {
        next = { token, empresaId, principal, marker: marker(principal) };
      } else {
        next = { ...current, token, empresaId };
        if (impersonate && !current.original) {
          next.original = { token: current.token, empresaId: current.empresaId };
        }
        if (restore) delete next.original;
      }
      win.sessionStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      throw new Error("Permite el almacenamiento de esta pestaña para iniciar sesión.");
    }
    current = next;
  }

  function signOut() {
    try {
      if (valid(current)) {
        win.localStorage.setItem(logoutKey(current.principal), win.crypto.randomUUID());
      }
    } finally {
      clear();
    }
  }

  function watch(onRevoked) {
    // A legacy browser-wide credential cannot be attributed to a specific tab.
    try { for (const key of legacy) win.localStorage.removeItem(key); } catch { /* blocked */ }
    if (!current) clear();
    function check() {
      if (current && !valid(current)) {
        clear();
        onRevoked();
      }
    }
    function changed(event) {
      if (current && (event.key === null || event.key === logoutKey(current.principal))) check();
    }
    win.addEventListener("storage", changed);
    win.addEventListener("pageshow", check);
    win.addEventListener("focus", check);
    win.document.addEventListener("visibilitychange", check);
    check();
    return () => {
      win.removeEventListener("storage", changed);
      win.removeEventListener("pageshow", check);
      win.removeEventListener("focus", check);
      win.document.removeEventListener("visibilitychange", check);
    };
  }

  return { get current() { return current; }, clear, save, signOut, watch };
}
