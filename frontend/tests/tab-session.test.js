import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createTabSession } from "../src/auth/tabSession.js";
import { physicalPercent, progressSource } from "../src/pages/pm/physicalProgress.js";

function storage() {
  const items = new Map();
  return {
    items,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key),
  };
}

function browser() {
  const shared = storage();
  function open() {
    return Object.assign(new EventTarget(), {
      document: new EventTarget(), localStorage: shared, sessionStorage: storage(),
      crypto: { randomUUID },
    });
  }
  return { shared, open };
}

test("reload keeps each tab's identity and selected company, never a browser-wide credential", () => {
  const { shared, open } = browser();
  const a = open(), b = open();
  const first = createTabSession(a);
  first.save("token-a", "one", { principal: "A" });
  createTabSession(b).save("token-b", "two", { principal: "B" });
  first.save("token-a", "three");
  assert.deepEqual(createTabSession(a).current,
    { token: "token-a", empresaId: "three", principal: "A", marker: null });
  assert.equal(createTabSession(b).current.token, "token-b");
  assert.equal(createTabSession(b).current.empresaId, "two");
  assert.equal(createTabSession(open()).current, null);
  assert.equal(shared.items.size, 0);
});

test("logout reaches the same account in a different company, never another principal", () => {
  const { shared, open } = browser();
  const a = open(), b = open(), c = open();
  const first = createTabSession(a), other = createTabSession(b), peer = createTabSession(c);
  first.save("token-a", "one", { principal: "A" });
  other.save("token-b", "one", { principal: "B" });
  peer.save("token-c", "two", { principal: "A" });
  let revoked = 0;
  const stop = peer.watch(() => revoked++);
  const close = other.watch(() => assert.fail("unrelated logout"));
  first.signOut();
  assert.equal(shared.items.size, 1);
  const [key] = shared.items.keys();
  assert.doesNotMatch(JSON.stringify([...shared.items]), /token-|one|two/);
  for (const win of [b, c, c]) win.dispatchEvent(Object.assign(new Event("storage"), { key }));
  assert.equal(revoked, 1);
  assert.equal(first.current, null);
  assert.equal(peer.current, null);
  assert.equal(createTabSession(c).current, null);
  assert.equal(other.current.token, "token-b");
  assert.throws(() => peer.save("token-c", "one"));
  peer.save("fresh", "two", { principal: "A" });
  c.dispatchEvent(Object.assign(new Event("storage"), { key }));
  assert.equal(createTabSession(c).current.token, "fresh");
  stop();
  close();
});

test("an inactive tab catches up on focus or reload even after the user signs in again", () => {
  const { open } = browser();
  const a = open(), b = open();
  const first = createTabSession(a), peer = createTabSession(b);
  first.save("active", "one", { principal: "A" });
  peer.save("sleeping", "one", { principal: "A" });
  let revoked = 0;
  const stop = peer.watch(() => revoked++);
  first.signOut();
  first.save("new", "one", { principal: "A" });
  assert.equal(createTabSession(b).current, null);
  b.dispatchEvent(new Event("focus"));
  assert.equal(revoked, 1);
  assert.equal(peer.current, null);
  assert.equal(first.current.token, "new");
  stop();
});

test("impersonation and return are local to one tab, logout follows the original account", () => {
  const { open } = browser();
  const a = open(), b = open();
  const first = createTabSession(a), admin = createTabSession(b);
  first.save("source", "one", { principal: "Admin" });
  admin.save("independent", "two", { principal: "Admin" });
  first.save("acting", "three", { impersonate: true });
  const restored = createTabSession(a);
  assert.equal(restored.current.original.token, "source");
  assert.equal(createTabSession(b).current.token, "independent");
  restored.save("source", "one", { restore: true });
  assert.equal(restored.current.original, undefined);
  restored.save("acting", "three", { impersonate: true });
  admin.signOut();
  assert.equal(createTabSession(a).current, null);
  assert.throws(() => restored.save("source", "one", { restore: true }));
});

test("legacy or malformed storage cannot sign a tab in", () => {
  const { open, shared } = browser();
  const win = open();
  shared.setItem("capella_ops_token", "old");
  shared.setItem("capella_ops_original_superadmin_token", "old");
  win.sessionStorage.setItem("capella_ops_tab_v1", "{");
  const tab = createTabSession(win);
  const stop = tab.watch(() => assert.fail());
  assert.equal(tab.current, null);
  assert.throws(() => tab.save("unknown", "one"));
  assert.equal(shared.items.size, 0);
  assert.equal(win.sessionStorage.items.size, 0);
  stop();
});

test("physical progress is displayed independently from the completed task count", () => {
  assert.equal(physicalPercent("51.25"), "51.25%");
  const row = { tareas_computables: 2, tareas_completadas: 0, metodo_avance: "horas" };
  assert.equal(progressSource(row), "Ponderado por horas · 0/2 tareas terminadas");
  assert.match(progressSource({ ...row, metodo_avance: "promedio" }), /Promedio simple/);
  assert.equal(progressSource({ metodo_avance: "manual" }), "Avance manual");
});
