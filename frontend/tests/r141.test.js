import test from "node:test";
import assert from "node:assert/strict";
import { projectBudgetView } from "../src/pages/pm/projectBudgetView.js";

const quote = {
  budget_context: { has_detailed_budget: true, reference_budget: 174 },
  presupuesto_detallado_venta: 150, presupuesto_detallado_costo: 0,
  variacion_vs_presupuesto_detallado: -10, costo_total_real: 10,
};
test("R14 net sales remain separate from the tax-inclusive reference and unpriced costs", () => {
  const view = projectBudgetView(quote);
  assert.deepEqual([view.reference, view.sale, view.missing, view.tone], [174,150,true,"neutral"]);
});
test("R14 costed budget shows actual negative variance", () => {
  const view = projectBudgetView({...quote,presupuesto_detallado_costo: 6,variacion_vs_presupuesto_detallado: -4});
  assert.deepEqual([view.amount,view.missing,view.variance,view.tone],[6,false,-4,"danger"]);
});
test("R14 simple projects retain their reference", () => {
  assert.equal(projectBudgetView(null,{presupuesto_estimado: 99}).amount,99);
});

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function section(page, start, end) {
  const text = readFileSync(new URL("../src/pages/" + page + ".jsx", import.meta.url), "utf8");
  const i = text.indexOf(start);
  const j = text.indexOf(end, i + 1);
  assert.ok(i !== -1 && j > i);
  return text.slice(i, j);
}
const noop = () => {};
const ctx = { token:"local", empresaId:"qa", setSubmitting:noop, setSaving:noop, setSelectedOrder:noop, setDetailOpen:noop };
for (const fail of [false, true]) {
  test("R14 issuance refreshes pending receipts once, report failure=" + fail, async () => {
    const page = "inventory/PurchaseOrdersPage";
    const refresh = section(page, "async function refreshAfterChange", "async function loadOrderDocument");
    const emit = section(page, "async function handleEmitOrder", "async function handleCancelOrder");
    let error, success;
    const calls = [];
    const action = runInNewContext(refresh + emit + "handleEmitOrder", {
      ...ctx, filters:{}, setError:v=>error=v, setSuccess:v=>success=v,
      issuePurchaseOrder:async()=>{calls.push("issue");return {folio:"R14"};},
      loadOrderList:async()=>calls.push("list"),
      loadPendingReport:async()=>{calls.push("report");if(fail)throw Error("offline");},
    });
    await action("R14");
    assert.deepEqual(calls,["issue","list","report"]);
    assert.match(success,/emitida/);
    assert.equal(Boolean(error),fail);
    if (fail) assert.match(error,/guardado/);
  });
}
test("R14 draft and inaccessible projects disable both consumption actions", () => {
  const page = "pm/PMProjectMaterialsTab";
  const guard = section(page,"const canOperate =","const stockMap =");
  for(const [estatus,activo,canEdit,expected] of [["activo",true,true,true],["activo",false,true,false],["borrador",true,true,false],["activo",true,false,false]]) {
    assert.equal(runInNewContext(guard+"canConsume",{project:{activo,estatus},canEdit,projectEditable:true}),expected);
  }
});
test("R14 stale consumption modal cannot submit on inactive project",async()=>{
  const code = section("pm/PMProjectMaterialsTab","async function handleSaveMovement","const consumptionRowsForKardex");
  let error;
  const save = runInNewContext("("+code+")",{movementModalState:{mode:"consume"},canConsume:false,closeMovementModal:noop,setError:v=>error=v});
  await save({preventDefault:noop});
  assert.match(error,/proyecto activo/);
});
test("R14 hours without rate display an explicit zero cost warning",async()=>{
  const code = section("pm/PMProjectTimeCostsTab","async function handleSaveTimeEntry","async function handleDeactivateTimeEntry");
  let success;
  const save = runInNewContext("("+code+")",{...ctx,projectId:"qa",timeEntryForm:{descripcion:"QA",horas:1.5},
    editingTimeEntry:null,createPmProjectTimeEntry:async()=>({fuente_tarifa:"sin_tarifa"}),
    loadTimeCostsTab:noop,onChanged:noop,closeTimeModal:noop,setError:noop,setSuccess:v=>success=v});
  await save({preventDefault:noop});
  assert.match(success,/sin tarifa.*cero/);
});
