import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { registrationPlans } from "../src/lib/registrationPlans.js";

const catalog = JSON.parse(readFileSync(new URL("../src/commercial.json", import.meta.url), "utf8"));
const plans = registrationPlans(catalog);

test("Precios de registro en USD con descuento redondeado sobre el total", () => {
  assert.equal(catalog.annualDiscount, 15);
  assert.equal(catalog.trialDays, 15);
  assert.deepEqual(plans.map(p => [p.label, p.price, p.annualPrice]), [
    ["Básico", "$14.99 USD al mes", "$152.90 USD al año"],
    ["Pro", "$24.99 USD al mes", "$254.90 USD al año"],
    ["Total", "$39.99 USD al mes", "$407.90 USD al año"],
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
