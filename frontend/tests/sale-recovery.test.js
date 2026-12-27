import test from "node:test";
import assert from "node:assert/strict";
import { pendingSaleKey, readPending, rememberSale, forgetSale, saleFolio, withDeadline } from "../src/lib/saleRecovery.js";

const id = "12345678-1000-4000-8000-123456789abc";
const key = pendingSaleKey("company", "seller");

test("pending references are scoped to company, seller and tab", t => {
  const old = globalThis.window;
  t.after(() => { if (old === undefined) delete globalThis.window; else globalThis.window = old; });
  const map = new Map();
  globalThis.window = { sessionStorage: {
    getItem: name => map.get(name) ?? null, setItem: (name, val) => map.set(name, val), removeItem: name => map.delete(name),
  } };
  assert.equal(rememberSale(key, id, "A"), true);
  assert.deepEqual(JSON.parse(map.get(key)), { id, warehouse: "A" });
  assert.equal(saleFolio(id), "VTA-12345678100040008000123456789ABC");
  assert.equal(readPending(pendingSaleKey("foreign", "seller")), null);
  assert.equal(readPending(pendingSaleKey("company", "other")), null);
  assert.equal(rememberSale(key, id, "B"), false);
  forgetSale(key, "late");
  assert.deepEqual(readPending(key), { id, warehouse: "A" });
  forgetSale(key, id);
  assert.equal(readPending(key), null);
  map.set(key, "invalid");
  assert.equal(readPending(key), null);
  map.set(key, JSON.stringify({ id: "bad", warehouse: "A" }));
  assert.equal(readPending(key), null);
  globalThis.window = {};
  assert.equal(rememberSale(key, id, "A"), false);
  assert.equal(rememberSale(null, id, "A"), false);
});

test("timeout aborts once even if transport ignores the signal and returns late", async () => {
  let count = 0, signal, done;
  const req = withDeadline(s => {
    count++;
    signal = s;
    return new Promise(resolve => { done = resolve; });
  }, 5);
  await assert.rejects(req, /tiempo/);
  assert.equal(signal.aborted, true);
  done("late");
  await assert.rejects(req, /tiempo/);
  assert.equal(count, 1);
});

test("completed responses and definitive errors retain their meaning", async () => {
  assert.equal(await withDeadline(async () => "ok"), "ok");
  const conflict = Object.assign(new Error("shift"), { status: 409 });
  await assert.rejects(withDeadline(async () => { throw conflict; }), err => err === conflict);
});
