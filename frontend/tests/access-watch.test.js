import test from "node:test";
import assert from "node:assert/strict";
import { assignmentKey, CHECK_INTERVAL_MS, notifyAccessChange, watchAccess } from "../src/auth/accessWatch.js";

function environment(t, broadcast = true) {
  const windows = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const ticks = new Set();
  const channels = new Set();
  windows.setInterval = (fn, ms) => {
    assert.equal(ms, CHECK_INTERVAL_MS);
    ticks.add(fn);
    return fn;
  };
  windows.clearInterval = key => ticks.delete(key);
  if (broadcast) windows.BroadcastChannel = class {
    constructor(name) { this.name = name; channels.add(this); }
    postMessage(data) {
      assert.equal(data, "changed");
      for (const peer of channels) {
        if (peer !== this && peer.name === this.name) peer.onmessage({ data });
      }
    }
    close() { channels.delete(this); }
  };
  globalThis.window = windows;
  globalThis.document = doc;
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  return { ticks, channels };
}

test("El aviso es por empresa y no contiene credenciales ni permisos", async t => {
  const { channels } = environment(t);
  const hits = [];
  const stop = watchAccess("A", () => hits.push("A"), true);
  const end = watchAccess("B", () => hits.push("B"), true);
  notifyAccessChange("A");
  assert.deepEqual(hits, ["A"]);
  stop();
  end();
  assert.equal(channels.size, 0);
});

test("Pestaña oculta, regreso, sondeo sin canal y desmontaje", async t => {
  const { ticks } = environment(t, false);
  let calls = 0;
  const stop = watchAccess("A", () => ++calls, true);
  assert.equal(ticks.size, 1);
  document.visibilityState = "hidden";
  const [tick] = ticks;
  await tick();
  notifyAccessChange("A");
  assert.equal(calls, 0);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  assert.equal(calls, 1);
  await tick();
  assert.equal(calls, 2);
  stop();
  assert.equal(ticks.size, 0);
  window.dispatchEvent(new Event("focus"));
  assert.equal(calls, 2);
});

test("Los avisos simultáneos dejan una sola consulta en espera y se cancelan al salir", async t => {
  const { ticks } = environment(t);
  let calls = 0;
  let finish;
  const stop = watchAccess("A", () => {
    ++calls;
    return new Promise(resolve => { finish = resolve; });
  }, false);
  assert.equal(ticks.size, 0);
  window.dispatchEvent(new Event("online"));
  notifyAccessChange("A");
  notifyAccessChange("A");
  assert.equal(calls, 1);
  finish();
  await Promise.resolve();
  assert.equal(calls, 2);
  notifyAccessChange("A");
  stop();
  finish();
  await Promise.resolve();
  assert.equal(calls, 2);
});

test("Un traspaso con el mismo número de proyectos descarta la edición anterior", () => {
  const key = (a, b) => assignmentKey({ proyectos: [{id:a},{id:b}], tareas:[{id:"t"}] });
  assert.notEqual(key("a","b"),key("a","c"));
  assert.equal(key("a","b"),key("b","a"));
  assert.notEqual(assignmentKey({ tareas:[{id:"t"}] }), assignmentKey({ tareas:[] }));
});

test("Cambia la cartera cuando cambia el cliente, la oportunidad o la cotización", () => {
  for (const field of ["clientes", "oportunidades", "cotizaciones"]) {
    assert.notEqual(assignmentKey({[field]: [{id:"a"}]}), assignmentKey({[field]: []}));
  }
  assert.notEqual(assignmentKey({cotizaciones:[{folio:"a"}]}), assignmentKey({cotizaciones:[{folio:"b"}]}));
});
