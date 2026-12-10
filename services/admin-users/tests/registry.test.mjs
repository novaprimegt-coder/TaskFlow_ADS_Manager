import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext,Script} from "node:vm";
const edge=readFileSync(new URL("../supabase-edge/index.ts",import.meta.url),"utf8");
const sql=readFileSync(new URL("../registry_v1.sql",import.meta.url),"utf8");
const adminUi=readFileSync(new URL("../../../taskflow-ads-admin-users-v1.js",import.meta.url),"utf8");
const index=readFileSync(new URL("../../../index.html",import.meta.url),"utf8");
function server(){
 let handler;
 const calls=[],records=[
  {uid:"firebase-user-01",email:"user@example.test",display_name:"Persona",first_synced_at:"2026-12-09T00:00:00Z",last_seen_at:"2026-12-09T00:00:00Z"}
 ];
 const db={
  rpc(name,params){calls.push({name,params});return Promise.resolve({error:null})},
  from(table){
   calls.push({table});
   return {
    select(columns,options){calls.push({columns,options});return this},
    order(){return this},
    range(min,max){calls.push({min,max});return Promise.resolve({data:records.slice(min,max+1),count:records.length,error:null})},
    delete(){return this},
    eq(key,value){calls.push({eq:key,value});return Promise.resolve({error:null})}
   };
  }
 };
 const Deno={
  env:{get(name){return name==="SUPABASE_URL"?"https://example.supabase.co":
   name==="SUPABASE_SERVICE_ROLE_KEY"?"fake_role_value":""}},
  serve(callback){handler=callback}
 };
 const context={Deno,createClient:()=>db,createRemoteJWKSet:()=>({}),Response,Headers,URL,console:{warn(){}},
  jwtVerify:async token=>{
   if(!["good-user","good-admin"].includes(token))throw Error("Bad JWT");
   return {payload:{sub:"firebase-user-01",email:"user@example.test",
    email_verified:true,name:"Persona",
    taskflowAdsAdmin:token==="good-admin"}};
  }
 };
 runInNewContext(edge.replace(/^import .*?;\s*$/gm,""),context);
 return {handler,calls};
}
function req(path,{method="GET",token="good-user",origin="https://novaprimegt-coder.github.io"}={}){
 const headers=new Headers({"Origin":origin});
 if(token)headers.set("Authorization","Bearer "+token);
 return new Request("https://example.supabase.co/functions/v1/taskflow-admin-users"+path,{method,headers});
}
test("Módulo Edge compila sin importar dependencias durante pruebas",()=>{
 new Script(edge.replace(/^import .*?;\s*$/gm,""));
 new Script(adminUi.replace(/^export /gm,""));
});
test("La base es privada y se invoca únicamente con rol de servidor",()=>{
 assert.match(sql,/ENABLE ROW LEVEL SECURITY/);
 assert.match(sql,/REVOKE ALL ON public.taskflow_admin_registered_users FROM PUBLIC,anon,authenticated/);
 assert.match(sql,/GRANT EXECUTE .* TO service_role/s);
 assert.doesNotMatch(sql,/GRANT SELECT .* TO authenticated/s);
});
test("No hay listas públicas ni con token de un usuario normal",async()=>{
 const h=server();
 assert.equal((await h.handler(req("/admin/users",{token:null}))).status,401);
 assert.equal((await h.handler(req("/admin/users",{token:"forged"}))).status,401);
 assert.equal((await h.handler(req("/admin/users"))).status,403);
 assert.equal(h.calls.length,0);
});
test("El origen externo se bloquea antes de la autenticación",async()=>{
 const h=server();
 assert.equal((await h.handler(req("/admin/users",{origin:"https://other.example"}))).status,403);
 assert.equal(h.calls.length,0);
});
test("La sincronización siempre usa datos firmados y no datos que envía el cliente",async()=>{
 const h=server();
 const r=await h.handler(req("/sync",{method:"POST"}));
 assert.equal(r.status,200);
 assert.equal((await r.json()).accountSynced,true);
 const c=h.calls.find(v=>v.name==="taskflow_admin_registered_user_sync");
 assert.equal(c.params.p_uid,"firebase-user-01");
 assert.equal(c.params.p_email,"user@example.test");
 assert.equal(c.params.p_name,"Persona");
 assert.equal(c.params.p_email_verified,true);
});
test("Solo un token con permiso administrativo firmado obtiene un listado",async()=>{
 const h=server();
 const r=await h.handler(req("/admin/users?page=0",{token:"good-admin"}));
 assert.equal(r.status,200);
 const b=await r.json();
 assert.equal(b.ok,true);
 assert.equal(b.totalSynced,1);
 assert.equal(b.historicalComplete,false);
 assert.equal(b.users.length,1);
 assert.equal(b.users[0].uid,"firebase-user-01");
 assert.equal(h.calls.find(x=>x.columns!==undefined)?.options?.count,"exact");
});
test("La eliminación del registro está restringida al propietario autenticado",async()=>{
 const h=server();
 const r=await h.handler(req("/remove-me",{method:"POST"}));
 assert.equal(r.status,200);
 assert.equal(h.calls.find(x=>x.eq==="uid").value,"firebase-user-01");
});
test("Entrada inválida y métodos ajenos no pueden enumerar usuarios",async()=>{
 const h=server();
 assert.equal((await h.handler(req("/admin/users?page=-1",{token:"good-admin"}))).status,400);
 assert.equal((await h.handler(req("/admin/users",{method:"DELETE",token:"good-admin"}))).status,405);
 assert.equal((await h.handler(req("/unknown",{token:"good-admin"}))).status,404);
});
test("El panel administrativo requiere permiso firmado y no expone vistas a anunciantes",()=>{
 assert.match(index,/if\(!isAdsAdmin\)/);
 assert.match(index,/getAdminClaim\(admin\)/);
 assert.match(index,/tfRegisteredUsersPanel/);
 assert.match(adminUi,/Sin inicio de sesión posterior confirmado/);
 assert.match(adminUi,/cuentas registradas/);
 assert.match(adminUi,/Cuenta histórica de Firebase/);
 assert.match(adminUi,/!user\.last_seen_at/);
 assert.match(index,/registry=20261209-historical-v2/);
 assert.match(sql,/ALTER COLUMN last_seen_at DROP NOT NULL/);
 assert.doesNotMatch(adminUi,/innerHTML\s*=/);
});
