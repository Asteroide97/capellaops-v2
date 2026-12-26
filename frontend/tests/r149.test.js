import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { canCreatePurchaseOrder } from "../src/pages/inventory/requisitionList.js";

const inventory = ["inventory.manage"];
const manager = [...inventory, "pm.manage"];
const ready = { id: "qa", estatus: "aprobada", cantidad_total_pendiente: "4.0000", orden_compra_id: null };
const project = { ...ready, es_proyecto: true, proyecto_id: "job" };
const page = readFileSync(new URL("../src/pages/inventory/RequisitionsPage.jsx", import.meta.url), "utf8");
const materials = readFileSync(new URL("../src/pages/pm/PMProjectMaterialsTab.jsx", import.meta.url), "utf8");

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to).trim();
}

test("R14.9 project orders require both grants, ordinary orders retain inventory access", () => {
  assert.ok(canCreatePurchaseOrder(ready, inventory));
  assert.ok(canCreatePurchaseOrder(project, manager));
  for (const grants of [[], inventory, ["pm.manage"], ["stock.receive", "stock.request"]]) {
    assert.equal(canCreatePurchaseOrder(project, grants), false);
  }
  assert.equal(canCreatePurchaseOrder({ ...ready, proyecto_id: "job" }, inventory), false);
  assert.equal(canCreatePurchaseOrder({ ...ready, es_proyecto: true }, inventory), false);
  assert.equal(canCreatePurchaseOrder(ready, []), false);
  assert.equal(canCreatePurchaseOrder(null, manager), false);
});

test("R14.9 purchase eligibility checks pending quantity and the existing order", () => {
  assert.ok(canCreatePurchaseOrder({ ...project, estatus: "parcial" }, manager));
  for (const estatus of ["borrador", "enviada", "cancelada", "rechazada", "convertida_a_oc", "surtida"]) {
    assert.equal(canCreatePurchaseOrder({ ...project, estatus }, manager), false);
  }
  for (const pending of [null, undefined, 0, -1, "0.0000", "invalid"]) {
    assert.equal(canCreatePurchaseOrder({ ...project, cantidad_total_pendiente: pending }, manager), false);
  }
  assert.equal(canCreatePurchaseOrder({ ...project, orden_compra_id: "existing" }, manager), false);
});

test("R14.9 list, detail and an already open dialog use current permissions", async () => {
  assert.match(page, /canCreatePurchaseOrder\(requisition, permissions\) \? \(/);
  assert.match(page, /canCreatePurchaseOrder\(selectedRequisition, permissions\) \? \(/);
  const handler = section(page, "async function handleCreatePurchaseOrder", "function openFulfillModal");
  const calls = [];
  const context = {
    saving: false, permissions: inventory, selectedRequisition: project, token: "local", empresaId: "company",
    purchaseOrderForm: { proveedor_id: "supplier", almacen_destino_id: "warehouse", folio: "" },
    canCreatePurchaseOrder, setSaving() {}, resetFeedback() {}, closePurchaseOrder() {},
    refreshAfterMutation() {}, navigate() {}, setError: message => assert.fail(message),
    createPurchaseOrderFromRequisition: async request => { calls.push(request); return { id: "order" }; },
  };
  const submit = runInNewContext("(" + handler + ")", context);
  await submit();
  context.permissions = manager;
  context.saving = true;
  await submit();
  context.saving = false;
  context.selectedRequisition = { ...project, orden_compra_id: "existing" };
  await submit();
  assert.equal(calls.length, 0);
  context.selectedRequisition = project;
  await submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].requisitionId, "qa");
  assert.equal(calls[0].empresaId, "company");
  assert.equal(calls[0].payload.almacen_destino_id, "warehouse");
});

test("R14.9 editing a plan preserves the selected ID despite previous filter text", () => {
  const open = section(materials, "function openEditPlanModal", "function openRequisitionModal");
  const filter = section(materials, "const filteredMaterials =", "const pendingPlans =");
  let materialSearch = "old combined name";
  let planForm;
  const edit = runInNewContext("(" + open + ")", {
    setEditingPlan() {}, setPlanForm: value => { planForm = value; },
    setShowPlanCostOptions() {}, setMaterialSearch: value => { materialSearch = value; },
    setPlanModalOpen() {}, safeDisplayText: String,
  });
  const inventoryMaterials = [{ id: "1", sku: "QA-1", nombre: "Arandela" },
    { id: "2", sku: "QA-2", nombre: "Tornillo" }];
  edit({ material_id: "1", material_sku_snapshot: "QA-1", material_nombre_snapshot: "Arandela", tarea_id: "first" });
  assert.equal(planForm.material_id, "1");
  assert.equal(planForm.tarea_id, "first");
  assert.equal(materialSearch, "");
  const visible = search => runInNewContext(filter + "\nfilteredMaterials", {
    materialSearch: search, inventoryMaterials, planForm, useMemo: fn => fn(), safeDisplayText: String,
  }).map(m => m.id);
  assert.deepEqual(visible(materialSearch), ["1", "2"]);
  assert.deepEqual(visible("tornillo"), ["1", "2"]);
  assert.deepEqual(visible("qa-1"), ["1"]);
  planForm.material_id = "";
  assert.deepEqual(visible("tornillo"), ["2"]);
});

test("R14.9 the requisition displays the real task title and preserves its ID", () => {
  const select = section(materials, 'label="Tarea asociada"', "</Field>");
  const requisition = section(materials, '<Field hint="Opcional" label="Tarea asociada">', "</Field>");
  for (const markup of [select, requisition]) {
    assert.match(markup, /value=\{task.id\}/);
    assert.match(markup, /safeDisplayText\(task.titulo\)/);
  }
});
