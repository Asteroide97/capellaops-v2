import test from "node:test";
import assert from "node:assert/strict";
import { commercialStats, period, validRange } from "../src/pages/superadmin/commercialStats.js";
const range = period(3,"2026-12-25");
const event = (day,campaign,view,register_click,demo_accepted,verified) =>
  ({day,campaign,view,register_click,demo_accepted,verified});
const rows = [
  event(range.start,"google/cpc/mx",7,2,1,0),
  event(range.end,"google/cpc/mx",3,1,0,1),
  event(range.end,"-",0,0,0,2),
  event(range.end,"google/cpc/qa-r13",1,1,1,1),
  event("2026-12-22","google/cpc/mx",100,0,0,0)
];
test("Excluir QA, mantener altas sin atribución y filtrar fechas inclusivas",()=>{
 const result=commercialStats(rows,range,"live","");
 assert.deepEqual(result.total,{view:10,register_click:3,demo_accepted:1,verified:3});
 assert.equal(result.qa,4);
 assert.equal(result.campaigns[0].key,"-");
});
test("Solo QA y todos los canales",()=>{
 assert.equal(commercialStats(rows,range,"qa","").total.verified,1);
 assert.equal(commercialStats(rows,range,"all","").total.verified,4);
});
test("Un día sin actividad queda en cero en la serie",()=>{
 const data=commercialStats(rows,range,"live","google/cpc/mx");
 assert.deepEqual(data.days.map(d=>d.view),[7,0,3]);
 assert.equal(data.total.verified,1);
});
test("Un filtro ausente vuelve al total de las campañas disponibles",()=>{
 assert.equal(commercialStats(rows,range,"qa","google/cpc/mx").active,"");
 assert.deepEqual(commercialStats([],range,"live","").campaigns,[]);
});
test("Fechas UTC, año bisiesto y rango de la API",()=>{
 assert.equal(period(2,"2024-03-01").start,"2024-02-29");
 assert.equal(validRange(period(366,range.end),range.end),true);
 assert.equal(validRange(period(367,range.end),range.end),false);
 assert.equal(validRange(range,"2026-12-24"),false);
 assert.equal(validRange({start:range.end,end:range.start}),false);
 assert.equal(validRange({...range,start:""}),false);
});
