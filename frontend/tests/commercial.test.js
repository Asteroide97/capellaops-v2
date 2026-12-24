import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { registrationPlans } from "../src/lib/registrationPlans.js";

const catalog = JSON.parse(readFileSync(new URL("../src/commercial.json", import.meta.url), "utf8"));
const plans = registrationPlans(catalog);

test("Precios de registro en pesos con descuento redondeado sobre el total", () => {
  assert.equal(catalog.annualDiscount, 15);
  assert.equal(catalog.trialDays, 15);
  assert.deepEqual(plans.map(p => [p.label, p.price, p.annualPrice]), [
    ["Básico", "$299 al mes", "$3,050 al año"],
    ["Pro", "$499 al mes", "$5,090 al año"],
    ["Total", "$799 al mes", "$8,150 al año"],
  ]);
});

test("El registro respeta capacidades y diferencia el punto de venta del CRM", () => {
  assert.deepEqual(plans.map(p => p.capacity), [
    "2 usuarios · 1 almacén", "3 usuarios · 3 almacenes", "4 usuarios · Varios almacenes",
  ]);
  assert.deepEqual(plans.map(p => p.note), [
    "Inventario y compras",
    "Inventario, compras y punto de venta",
    "Inventario, compras, punto de venta, CRM y proyectos",
  ]);
});
