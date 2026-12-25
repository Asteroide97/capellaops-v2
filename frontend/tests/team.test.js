import test from "node:test";
import assert from "node:assert/strict";
import { emptyFilters, matchesMember, warehouseSummary } from "../src/lib/team.js";

const user = { full_name: "José Peña", email: "qa@example.com", is_active: true, role: "user", warehouse_ids: ["a"] };
const places = [{ id: "a", nombre: "Norte" }, { id: "b", nombre: "Sur" }];
const match = (filters, row = user) => matchesMember(row, { ...emptyFilters, ...filters });

test("Nombre sin acentos y correo", () => {
  assert.ok(match({query: " jose PENA "}));
  assert.ok(match({query: "QA@"}));
  assert.ok(!match({query:"Ana"}));
});
test("Filtros combinados", () => {
  assert.ok(match({role:"user", status:"active", warehouse:"a"}));
  for (const f of [{role:"admin"}, {status:"inactive"}, {warehouse:"b"}]) assert.ok(!match(f));
});
test("Alcance por rol y almacenes activos", () => {
  for (const role of ["admin","owner"]) {
    assert.ok(match({warehouse:"b"}, {...user,role}));
    assert.equal(warehouseSummary({role},places),"Todos");
  }
  for (const role of ["user","almacenista","cajero","comprador","supervisor"]) {
    assert.equal(warehouseSummary({...user,role},places),"Norte");
    assert.equal(warehouseSummary({...user,role},[]),"Sin asignación");
  }
  for (const role of ["ejecutivo_comercial","gerente_proyectos"]) {
    assert.ok(!match({warehouse:"a"}, {...user,role}));
    assert.equal(warehouseSummary({...user,role},places),"No aplica");
  }
});
