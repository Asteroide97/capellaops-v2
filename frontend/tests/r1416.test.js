import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {notifyVerifiedSignup} from "../src/lib/verifiedSignup.js";
import {commercialStats} from "../src/pages/superadmin/commercialStats.js";

test("Comercial separa ambas convenciones QA sin ocultar campañas reales",()=>{
  const day = "2026-12-27", range = {start:day,end:day};
  const rows = ["qa_r16","qa-r16","mx-qa","qaestudio"].map(name=>({
    day, campaign:"google/cpc/"+name, view:1, register_click:1, demo_accepted:1, verified:1
  }));
  const live = commercialStats(rows,range,"live","");
  assert.equal(live.qa,8);
  assert.deepEqual(live.campaigns.map(c=>c.key),["google/cpc/mx-qa","google/cpc/qaestudio"]);
  assert.equal(commercialStats(rows,range,"qa","").total.verified,2);
  assert.equal(commercialStats(rows,range,"all","").total.verified,4);
});

const auth = readFileSync(new URL("../src/auth/AuthContext.jsx",import.meta.url),"utf8");
const handler = auth.slice(auth.indexOf("async function registerVerify("),auth.indexOf("function switchCompany(")).trim();
for (const scenario of ["success","employee","wrong","expired","missing","hydrate"]) {
  test("Verificación de empresa · "+scenario,async()=>{
    const alerts=[];
    const verify=runInNewContext("("+handler+")",{
      async apiRequest(route,{body}) {
        assert.equal(route,scenario==="employee"?"/auth/employee/verify":"/auth/register/verify");
        assert.ok(!("ref" in body));
        if (["wrong","expired"].includes(scenario)) throw Error(scenario);
        return {empresa:{id:scenario==="missing"?null:"qa"},user:{id:"user"},access_token:"local"};
      },
      notifyVerifiedSignup:(...args)=>alerts.push(args),
      setNotice(){}, persistSession(){},
      async hydrateSession(){if(scenario==="hydrate")throw Error("hydrate");}
    });
    const result = verify({invitation_token:scenario==="employee"?"local":undefined,code:"000000"});
    if (["wrong","expired","hydrate"].includes(scenario)) await assert.rejects(result,new RegExp(scenario));
    else await result;
    assert.deepEqual(alerts,["success","hydrate"].includes(scenario)?[[]]:[]);
  });
}

test("El portal limita el aviso al marco de la web, una vez y sin credenciales", t=>{
  const frames=[], messages=[], listeners=new Set(), timers=[];
  const ref="01234567-aaaa-4bbb-8ccc-123456789abc";
  const parent={location:new URL("https://app.capellaops.com/registro#ref="+ref+"&code=private"),
    setTimeout:fn=>timers.push(fn),addEventListener:(_,f)=>listeners.add(f),removeEventListener:(_,f)=>listeners.delete(f)};
  const doc={body:{appendChild:f=>frames.push(f)}, createElement:()=>({
    contentWindow:{postMessage:(data,to)=>messages.push({data,to})},remove(){this.removed=true;}
  })};
  for (const [key,value] of Object.entries({window:parent,document:doc,navigator:{}})) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key]);
    Object.defineProperty(globalThis,key,{configurable:true,value});
  }
  navigator.globalPrivacyControl=true; notifyVerifiedSignup();
  navigator.globalPrivacyControl=false; navigator.doNotTrack="1"; notifyVerifiedSignup();
  navigator.doNotTrack="0"; parent.location.pathname="/login"; notifyVerifiedSignup();
  parent.location.pathname="/registro"; parent.location.hash="ref=invalid"; notifyVerifiedSignup();
  assert.equal(frames.length,0);
  parent.location.hash="ref="+ref+"&code=private";
  notifyVerifiedSignup(); notifyVerifiedSignup();
  assert.equal(frames.length,1);
  const frame=frames[0], site="https://www.capellaops.com";
  assert.equal(frame.referrerPolicy,"no-referrer");
  assert.equal(frame.src,site+"/medicion/alta");
  const emit=(origin,source,data)=>listeners.forEach(f=>f({origin,source,data}));
  emit("https://example.invalid",frame.contentWindow,"capella:ready");
  emit(site,{},"capella:ready");
  emit(site,frame.contentWindow,"unrelated");
  assert.deepEqual(messages,[]);
  for(let i=0;i<3;i++) emit(site,frame.contentWindow,"capella:ready");
  assert.deepEqual(messages,[{data:{type:"capella:verified",ref},to:site}]);
  timers[0](); assert.equal(frame.removed,true); assert.equal(listeners.size,0);
});
