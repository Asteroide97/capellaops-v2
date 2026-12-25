import test from "node:test";
import assert from "node:assert/strict";
import { parseMetrics, verifiedTrials, ratio } from "../src/pages/superadmin/conversions.js";

const from = Date.parse("2026-12-25"), until = from + 86400000;
const line = (i,event="view",time=from)=>"capella_r11|"+String(i).padStart(36,"0")+"|"+new Date(time).toISOString()+"|"+event+"|/demo|pro|mensual";
test("Imported events are deduplicated and bounded in UTC",()=>{
 const raw=[line(1),line(1),line(2),line(3,"demo_accepted"),line(4,"register_click"),line(5,"view",until),line(6,"trial"),line(7,"view",from-1)];
 assert.deepEqual(parseMetrics(JSON.stringify(raw),from,until),{view:2,demo_accepted:1,register_click:1});
 assert.equal(parseMetrics("empty",from,until),null);
 assert.equal(ratio(1,0),"—");
 assert.equal(ratio(1,2),"50.00 %");
});
test("Only verified companies count, across pages and without duplicate memberships",async()=>{
 const row={action:"auth.register.verify",empresa_id:"A",created_at:"2026-12-25T02:00:00"};
 const rows=[{...row,created_at:new Date(until).toISOString()},...Array(199).fill(row),{...row,empresa_id:"B"},{...row,action:"auth.login",empresa_id:"C"},{...row,empresa_id:"D",created_at:new Date(from-1).toISOString()}];
 assert.equal(await verifiedTrials(async ({offset,limit,action})=>{
  assert.equal(action,row.action);
  return {total:rows.length,items:rows.slice(offset,offset+limit)};
 },from,until),2);
});
test("Do not show an incomplete count when audit access fails",async()=>{
 await assert.rejects(verifiedTrials(async()=>{throw Error("403")},from,until),/403/);
 await assert.rejects(verifiedTrials(async()=>({total:10,items:[]}),from,until),/periodo/);
});
