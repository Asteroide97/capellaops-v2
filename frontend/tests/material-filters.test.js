import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  createMaterialReads, hasMaterialConditions, materialQuickFilters, materialQuery, readMaterialQuery, toggleMaterialFilter
} from "../src/pages/inventory/materialFilters.js";
import { getRegisteredMaterialTotal } from "../src/pages/inventory/materialsFeedback.js";

const page = readFileSync(new URL("../src/pages/inventory/MaterialsPage.jsx", import.meta.url), "utf8");
const part = (a, b) => page.slice(page.indexOf(a), page.indexOf(b, page.indexOf(a))).trim();
const initial = { q: "", limit: 25, offset: 0 };
const sample = [20,5,1,11,0,0].map((stock,i) => ({sku:"M"+(i+1),stock}));
const response = items => ({items,total:items.length,offset:0,limit:25,registered_total:6});

function fixture(getMaterials) {
  const state = { count: 0, results: sample, params: new URLSearchParams() };
  const reads = { current: createMaterialReads() };
  const ctx = {
    getMaterials, reads, getRegisteredMaterialTotal, filters: initial, token:"test", empresaId:"example",
    materialQuery, hasMaterialConditions, searchParams:state.params,
    parseBooleanFilter: value => value === "true" ? true : value === "false" ? false : undefined,
    setListState: v => { state.status = v; }, setMaterials: v => { state.results = v; },
    setFilters: v => {ctx.filters = v;}, setSelectedIds: () => {}, setMeta: v => {state.total = v.total;},
    setNotice: () => {}, setError: () => {}, setSuccess: () => {},
    setRegisteredSkuCount: v => {state.registered = v.total;},
    setSearchParams: v => {state.params = v; ctx.searchParams = v; state.count++;},
  };
  const routines = [
    part("async function loadMaterialsPage", "function revokePreviewUrl"),
    part("function syncQuery", "function applyLookupResult"),
    part("async function applyFilters", "useEffect("),
    part("async function handleMaterialSearch", "async function handleExactMaterialLookup")
  ].join("\n");
  return { state, reads, ...runInNewContext(routines+"\n({applyFilters, handleMaterialSearch})",ctx) };
}

for (const {key,label} of materialQuickFilters) {
  test("Una pulsación aplica " + label + " y permite desactivarlo", async () => {
    const calls = [];
    const f = fixture(async ({filters}) => { calls.push(filters); return response(sample); });
    const selection = toggleMaterialFilter({...initial,offset:50},key);
    await f.applyFilters(selection);
    assert.equal(f.state.params.get(key),"true");
    assert.equal(calls.length,1);
    assert.equal(calls[0][key],true);
    assert.equal(calls[0].offset,0);
    await f.applyFilters(toggleMaterialFilter(selection,key));
    assert.equal(f.state.params.has(key),false);
    assert.equal(calls[1][key],undefined);
    assert.equal(f.state.count,2);
  });
}

test("Sin stock da dos resultados de seis y Buscar no ignora el filtro al introducir un SKU", async () => {
  const f = fixture(async ({filters}) => response(sample.filter(m =>
    (!filters.sin_stock || m.stock === 0) && (!filters.q || m.sku === filters.q))));
  await f.applyFilters(toggleMaterialFilter(initial, "sin_stock"));
  assert.deepEqual(f.state.results.map(i => i.sku),["M5","M6"]);
  assert.equal(f.state.total,2);
  assert.equal(f.state.registered,6);
  await f.handleMaterialSearch("M1");
  assert.equal(f.state.total,0);
  await f.handleMaterialSearch("M5");
  assert.equal(f.state.total,1);
  assert.equal(f.state.registered,6);
});

test("Una respuesta antigua o un fallo tardío no reemplaza la última lista", async () => {
  for (const fail of [true,false]) {
    const jobs = [];
    const f = fixture(() => new Promise((resolve,reject) => jobs.push({resolve,reject})));
    const one = f.applyFilters(toggleMaterialFilter(initial,"sin_stock"));
    const two = f.applyFilters(initial);
    jobs[1].resolve(response(sample));
    await two;
    if (fail) jobs[0].reject(new Error("antigua"));
    else jobs[0].resolve(response(sample.slice(4)));
    await one;
    assert.equal(f.state.total,6);
    assert.equal(f.state.status,"ready");
    assert.equal(f.state.params.toString(),"");
  }
});

test("Un error permite reintentar sin duplicar el historial", async () => {
  let fail = true;
  const f = fixture(async () => {
    if (fail) throw new Error("sin conexión");
    return response(sample.slice(4));
  });
  const selected = toggleMaterialFilter(initial,"sin_stock");
  await assert.rejects(f.applyFilters(selected),/sin conexión/);
  assert.equal(f.state.status,"error");
  fail = false;
  await f.applyFilters(selected);
  assert.equal(f.state.status,"ready");
  assert.equal(f.state.total,2);
  assert.equal(f.state.count,1);
});

test("Cambiar de empresa invalida la consulta pendiente", async () => {
  let finish;
  const f = fixture(() => new Promise(resolve => {finish=resolve;}));
  const job = f.applyFilters(initial);
  f.reads.current.reset();
  finish(response(sample));
  await job;
  assert.equal(f.state.total,undefined);
  assert.equal(f.state.registered,undefined);
});

test("Atrás, adelante y recarga conservan combinaciones y exclusiones", () => {
  let seed=17;
  const choose = values => {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    return values[seed % values.length];
  };
  let current = {...initial,q:"A + B",activo:"false",categoria:"Unión",proveedor_principal_id:"qa"};
  const history=[];
  for(let i=0;i<300;i++){
    current = toggleMaterialFilter(current,choose(materialQuickFilters).key);
    history.push([materialQuery(current).toString(),current]);
  }
  for (const [encoded,expected] of [...history].reverse().concat(history)) {
    const restored = readMaterialQuery(new URLSearchParams(encoded),initial);
    assert.equal(materialQuery(restored).toString(),encoded);
    assert.equal(restored.q,expected.q);
    assert.equal(restored.activo,"false");
    for (const {key} of materialQuickFilters) assert.equal(restored[key]||"",expected[key]||"");
  }
  assert.match(page,/await applyFilters\(toggleMaterialFilter\(filters, key\)\)/);
  assert.match(page,/aria-pressed=\{filters\[key\] === "true"\}/);
});
