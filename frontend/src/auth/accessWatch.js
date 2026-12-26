// A notification is only a hint. Permissions and assignments always come from the API.
export const CHECK_INTERVAL_MS = 30000;

function openChannel(company) {
  try {
    return new window.BroadcastChannel("capella-access:" + company);
  } catch {
    return null;
  }
}

export function notifyAccessChange(company) {
  const channel = openChannel(company);
  try {
    channel?.postMessage("changed");
  } finally {
    channel?.close();
  }
}

export function watchAccess(company, check, poll) {
  const channel = openChannel(company);
  let closed = false;
  let pending = false;
  let running = false;
  async function request() {
    if (closed || document.visibilityState === "hidden") return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      await check();
    } finally {
      running = false;
      if (pending && !closed) {
        pending = false;
        request();
      }
    }
  }
  if (channel) channel.onmessage = event => {
    if (event.data === "changed") request();
  };
  const resume = event => { if (event.persisted) request(); };
  window.addEventListener("focus", request);
  window.addEventListener("online", request);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", request);
  const timer = poll ? window.setInterval(request, CHECK_INTERVAL_MS) : null;
  return () => {
    closed = true;
    if (timer !== null) window.clearInterval(timer);
    document.removeEventListener("visibilitychange", request);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("focus", request);
    window.removeEventListener("online", request);
    channel?.close();
  };
}

// Invalidate form state when the authorized set changes, even if the count is identical.
export function assignmentKey(data) {
  return JSON.stringify(["proyectos", "tareas", "clientes", "oportunidades", "cotizaciones"]
    .map(field => data[field]?.map(item => item.id ?? item.folio).sort()));
}
