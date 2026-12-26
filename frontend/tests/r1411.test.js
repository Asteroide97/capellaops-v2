import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const readPage = (name) => readFileSync(new URL(`../src/pages/pm/${name}.jsx`, import.meta.url), "utf8");
const estimates = readPage("PMProjectEstimationsTab");

function extract(start, end) {
  const first = estimates.indexOf(start);
  const last = estimates.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return estimates.slice(first, last).trim();
}

test("Importes de hasta diez periodos concilian con el presupuesto al centavo", () => {
  const preview = runInNewContext(`(${extract("function buildDetailPreview", "export default function")})`);
  const steps = [[50, 100], [33.33, 66.67, 100], [25, 50, 75, 100], [10,20,30,40,50,60,70,80,90,100]];
  for (let cents = 10000; cents < 20000; cents++) {
    for (const series of steps) {
      let total = 0, previous = 0;
      for (const pct of series) {
        const result = preview({ importe_presupuestado: cents / 100, avance_estimado_anterior: previous }, pct);
        total += Math.round(result.periodAmount * 100);
        assert.equal(total, Math.round(result.accumulatedAmount * 100));
        previous = pct;
      }
      assert.equal(total, cents);
    }
  }
});

test("El formulario envía el saldo visto y no acepta un abono mayor", async () => {
  const source = extract("async function handleConfirmCollection", "async function runEstimationAction");
  for (const amount of [0, 50, 150, 151]) {
    let payload, error;
    const noop = () => {};
    const confirm = runInNewContext(`(${source})`, {
      collectTarget: { id: "qa", saldo_pendiente: "150.00" }, collectForm: { amount },
      setCollectError: (value) => { error = value; }, setCollectSubmitting: noop,
      setError: noop, setSuccess: noop, closeCollectModal: noop, loadData: noop,
      selectedEstimation: null, onChanged: noop, token: null, empresaId: "qa",
      markPmEstimationCollected: (request) => { payload = request.payload; },
    });
    await confirm();
    if (amount === 0 || amount === 151) {
      assert.equal(payload, undefined);
      assert.ok(error);
    } else {
      assert.equal(payload.saldo_esperado, 150);
      assert.equal(payload.monto_cobrado, amount);
    }
  }
});

test("El cierre bloquea la edición de horas, consumo y devoluciones", () => {
  const hours = readPage("PMProjectTimeCostsTab");
  const line = hours.match(/const readOnly = (.*);/)[1];
  for (const [estatus, activo, expected] of [["activo",true,false],["cancelado",true,true],["completado",true,true],["activo",false,true]]) {
    assert.equal(runInNewContext(line, {project:{ estatus, activo }}), expected);
  }
  assert.match(hours, /disabled=\{readOnly \|\| saving\} onClick=\{openCreateModal\}/);
  assert.equal(hours.match(/readOnly \|\| saving \|\| !canManageTimeEntry/g).length, 2);
  assert.match(readPage("PMProjectMaterialsTab"), /disabled=\{!canConsume \|\| Number\(plan.cantidad_consumida_real/);
  assert.match(readPage("PMProjectDetailPage"), /projectEditable = isPmProjectEditable\(project\) && project\?\.estatus !== "completado"/);
});
