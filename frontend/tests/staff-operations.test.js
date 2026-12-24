import test from "node:test";
import assert from "node:assert/strict";
import { units, lineCents, money, checkout, canManageTarget } from "../src/lib/staffOperations.js";

const row = { id: "a", cantidad: "2", existencia: "3", precio: "17.5000" };
test("exact cash and catalog cents, no discount or override in request", () => {
  const sale = checkout([row], "efectivo", "40", "alm", "turn");
  assert.equal(sale.total, 3500n);
  assert.equal(money(sale.change), "$5.00");
  assert.deepEqual(sale.payload.items, [{ material_id:"a", cantidad:"2", precio_visto:"17.5000" }]);
  assert.equal(sale.payload.recibido, "40.00");
  assert.equal(checkout([row], "efectivo", "34.99", "a", "b").payload, null);
  assert.equal(checkout([row], "tarjeta", "90", "a", "b").payload.recibido, "35.00");
  assert.equal(checkout([row], "transferencia", "", "a", "b").change, 0n);
});
test("catalog checkout requires a warehouse, active shift and distinct available items", () => {
  for (const items of [[], [row, row], [{ ...row, existencia: 1 }], [{ ...row, precio: 0 }]]) {
    assert.equal(checkout(items,"efectivo",40,"a","b"),null);
  }
  assert.equal(checkout([row],"efectivo",40,"a",null), null);
  assert.equal(checkout([row],"efectivo",40,null,"b"), null);
  assert.equal(checkout([row],"otro",40,"a","b"), null);
  assert.equal(checkout([row],"efectivo","40.005","a","b").payload, null);
});
test("four decimals for inventory and exact cents for payment", () => {
  for (const bad of ["", "-1", "0.00001", "1e3", "NaN", null]) assert.equal(units(bad),null);
  assert.equal(lineCents({...row,cantidad:"0.0001"}),null);
  assert.equal(lineCents({...row,cantidad:"0.5"}),875n);
  assert.equal(units("2.0001"), 20001n);
  for (let i=1;i<=500;i++) {
    const line = { ...row, precio:(i/100).toFixed(2), cantidad:"3" };
    assert.equal(lineCents(line), BigInt(i*3));
  }
});
test("management rules protect owners, peers, unknown roles and self", () => {
  const owner = ["users.manage","admins.manage"];
  const admin = ["users.manage"];
  for (const perms of [admin,owner]) {
    for (const role of ["owner","unknown"]) assert.equal(canManageTarget(perms,{role,usuario_id:"other"},"me"),false);
    assert.equal(canManageTarget(perms,{role:"user",usuario_id:"me"},"me"),false);
    for (const role of ["user","almacenista"]) assert.equal(canManageTarget(perms,{role,usuario_id:"other"},"me"),true);
  }
  assert.equal(canManageTarget(owner,{role:"admin",usuario_id:"other"},"me"),true);
  assert.equal(canManageTarget(admin,{role:"admin",usuario_id:"other"},"me"),false);
  assert.equal(canManageTarget([],{role:"user",usuario_id:"other"},"me"),false);
});
