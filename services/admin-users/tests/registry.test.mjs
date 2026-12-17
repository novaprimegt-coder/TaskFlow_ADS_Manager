import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext,Script} from "node:vm";
const edge=readFileSync(new URL("../supabase-edge/index.ts",import.meta.url),"utf8");
const sql=readFileSync(new URL("../registry_v1.sql",import.meta.url),"utf8");
const adminUi=readFileSync(new URL("../../../taskflow-ads-admin-users-v1.js",import.meta.url),"utf8");
const index=readFileSync(new URL("../../../index.html",import.meta.url),"utf8");
const centralUI=readFileSync(new URL("../../../taskflow-ads-central-users-v1.js",import.meta.url),"utf8");
const commercialSync=readFileSync(new URL("../../../taskflow-ads-commercial-sync-v1.js",import.meta.url),"utf8");
const adsSQL=readFileSync(new URL("../ads_registry_v1.sql",import.meta.url),"utf8");
function server({firestoreStatus=200,wrongOwner=false,credited=false,creditStatus=200}={}){
 let handler;
 const calls=[],records=[
  {uid:"firebase-user-01",email:"user@example.test",display_name:"Persona",first_synced_at:"2026-12-09T00:00:00Z",last_seen_at:"2026-12-09T00:00:00Z"}
 ],adsRecords=[
  {uid:"firebase-ads-01",email:"ads@example.test",business_name:"Prueba ADS",first_synced_at:"2026-12-09T00:00:00Z",last_seen_at:null}
 ];
 const db={
  rpc(name,params){calls.push({name,params});return Promise.resolve({error:null})},
  from(table){
   calls.push({table});
   if(table==="taskflow_ads_promo_accounts")return {
    select(){return this},eq(key,id){assert.equal(key,'owner_uid');assert.equal(id,'firebase-user-01');return this},
    async maybeSingle(){return {data:credited?{owner_uid:'firebase-user-01'}:null}}
   };
   const items=table==="taskflow_ads_registered_users"?adsRecords:records;
   return {
    select(columns,options){calls.push({columns,options});return this},
    order(){return this},
    range(min,max){calls.push({min,max});return Promise.resolve({data:items.slice(min,max+1),count:items.length,error:null})},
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
 const context={Deno,createClient:()=>db,createRemoteJWKSet:()=>({}),Response,Headers,URL,
  AbortController,setTimeout,clearTimeout,console:{warn(){}},
  fetch:async (url,options)=>{
   if(url.endsWith('/account/credit')){
    calls.push({creditUrl:url,options});
    return Response.json(creditStatus===409?{error:'COUNTRY_REQUIRED'}:{credit:{initialMinor:500000}},{status:creditStatus});
   }
   calls.push({firestoreUrl:url});
   const path="projects/taskflow-b0ece/databases/(default)/documents/users/firebase-user-01/adsManager/business";
   return {ok:firestoreStatus===200,status:firestoreStatus,json:async()=>({
    name:path,fields:{
     ownerUid:{stringValue:wrongOwner?"other-account":"firebase-user-01"},
     businessName:{stringValue:"Cuenta ADS validada"},
     ownerName:{stringValue:"Propietario ADS"}
    }
   })};
  },
  jwtVerify:async token=>{
   if(!["good-user","good-admin","central","central-unverified","central-claim"].includes(token))throw Error("Bad JWT");
   const central=token.startsWith("central");
   return {payload:{sub:"firebase-user-01",
    email:central?"taskflowgt.oficial@gmail.com":"user@example.test",
    email_verified:token!=="central-unverified",
    name:"Persona",taskflowAdsAdmin:token==="good-admin"||token==="central-claim"}};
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
 new Script(centralUI.replace(/^export /gm,""));
 new Script(commercialSync.replace(/^export /gm,""));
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
test("Solo la identidad central puede consultar usuarios, no otra cuenta administrativa",async()=>{
 const h=server();
 assert.equal((await h.handler(req("/admin/users",{token:"good-admin"}))).status,403);
 assert.equal((await h.handler(req("/admin/users",{token:"central-unverified"}))).status,403);
 const r=await h.handler(req("/admin/users?page=0",{token:"central"}));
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
 assert.equal((await h.handler(req("/admin/users?page=-1",{token:"central"}))).status,400);
 assert.equal((await h.handler(req("/admin/users",{method:"DELETE",token:"good-admin"}))).status,405);
 assert.equal((await h.handler(req("/unknown",{token:"good-admin"}))).status,404);
});
test("El panel administrativo requiere permiso firmado y no expone vistas a anunciantes",()=>{
 assert.match(index,/if\(!isAdsAdmin\)/);
 assert.match(index,/async function centralUsersToken\(\)/);
 assert.match(index,/getIdTokenResult\(true\)/);
 assert.match(index,/tfCentralUsersHubPanel/);
 assert.match(index,/tfAdsCentralUsersNav/);
 assert.match(index,/centralUsersAccount\(\)/);
 assert.match(centralUI,/Usuarios con una cuenta en TaskFlow/);
 assert.match(centralUI,/Usuarios con una cuenta en TaskFlow ADS/);
 assert.match(centralUI,/taskflow-ads-admin-users-v1.js/);
 assert.match(adminUi,/Sin inicio de sesión posterior confirmado/);
 assert.match(adminUi,/cuentas registradas/);
 assert.match(adminUi,/Cuenta histórica de Firebase/);
 assert.match(adminUi,/!user\.last_seen_at/);
 assert.match(centralUI,/registry=20261209-historical-v2/);
 assert.match(sql,/ALTER COLUMN last_seen_at DROP NOT NULL/);
 assert.doesNotMatch(adminUi,/innerHTML\s*=/);
});

test("Comerciante verificado sincroniza su cuenta ADS, sin aceptar datos del navegador",async()=>{
 const h=server();
 const r=await h.handler(req("/ads/sync",{method:"POST"}));
 assert.equal(r.status,200);
 assert.equal((await r.json()).accountSynced,true);
 const call=h.calls.find(x=>x.name==="taskflow_ads_registered_user_sync");
 assert.equal(call.params.p_uid,"firebase-user-01");
 assert.equal(call.params.p_business_name,"Cuenta ADS validada");
 assert.equal(call.params.p_email,"user@example.test");
 assert.ok(h.calls.some(x=>x.firestoreUrl?.includes("/users/firebase-user-01/adsManager/business")));
});
test("Sin perfil comercial Firebase no se puede inventar una cuenta ADS",async()=>{
 const h=server({firestoreStatus:404});
 assert.equal((await h.handler(req("/ads/sync",{method:"POST"}))).status,403);
 assert.equal(h.calls.filter(x=>x.name==="taskflow_ads_registered_user_sync").length,0);
});
test("Una referencia de negocio de otro UID se rechaza",async()=>{
 const h=server({wrongOwner:true});
 assert.equal((await h.handler(req("/ads/sync",{method:"POST"}))).status,403);
 assert.equal(h.calls.filter(x=>x.name==="taskflow_ads_registered_user_sync").length,0);
});
test("Solo el correo central autorizado puede ver las cuentas ADS",async()=>{
 const h=server();
 assert.equal((await h.handler(req("/admin/ads-users",{token:null}))).status,401);
 assert.equal((await h.handler(req("/admin/ads-users",{token:"good-admin"}))).status,403);
 assert.equal((await h.handler(req("/admin/ads-users",{token:"central-unverified"}))).status,403);
 const r=await h.handler(req("/admin/ads-users?page=0",{token:"central-claim"}));
 assert.equal(r.status,200);
 const json=await r.json();
 assert.equal(json.totalSynced,1);
 assert.equal(json.users[0].business_name,"Prueba ADS");
 assert.equal(json.source,"verified_taskflow_ads_business_accounts");
});
test("El SQL ADS protege el registro y conserva histórico sin inventar conexiones",()=>{
 assert.match(adsSQL,/ENABLE ROW LEVEL SECURITY/);
 assert.match(adsSQL,/REVOKE ALL ON public.taskflow_ads_registered_users FROM PUBLIC,anon,authenticated/);
 assert.match(adsSQL,/SECURITY INVOKER/);
 assert.match(adsSQL,/ON CONFLICT\(uid\) DO UPDATE/);
 assert.match(adsSQL,/FROM public.taskflow_ads_advertiser_enrollment/);
 assert.match(adsSQL,/NULL::timestamptz/);
});
test("El menú no se otorga a cuentas comerciales corrientes ni filtra UID privados",()=>{
 assert.match(index,/CENTRAL_USERS_EMAIL="taskflowgt\.oficial@gmail\.com"/);
 assert.match(index,/if\(name==='users'&&!centralUsersAccount\(\)\)return/);
 assert.doesNotMatch(index,/tfRegisteredUsersPanel/);
 assert.match(commercialSync,/taskflow-admin-users\/ads\/sync/);
 assert.doesNotMatch(commercialSync,/SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEYS|password/);
});

test("La navegación Usuarios está limitada a la cuenta Firebase central",()=>{
 const start=index.indexOf("function centralUsersAccount(){");
 const end=index.indexOf("\n}",start)+2;
 assert.ok(start>=0&&end>start,"No se encontró el control de autorización central");
 const code=index.slice(start,end);
 function visible({email="taskflowgt.oficial@gmail.com",verified=true,admin=false,matchUid=true}={}){
  const auth={uid:"owner",email,emailVerified:verified};
  return runInNewContext(code+";centralUsersAccount()",{
   CENTRAL_USERS_EMAIL:"taskflowgt.oficial@gmail.com",
   fbAuth:{currentUser:auth},currentUser:{id:matchUid?"owner":"other"},
   isAdsAdmin:admin
  });
 }
 assert.equal(visible(),true);
 assert.equal(visible({email:"another@gmail.com",admin:true}),false);
 assert.equal(visible({email:"taskflowgt.oficial@gmail.com",verified:false,admin:false}),false);
 assert.equal(visible({email:"taskflowgt.oficial@gmail.com",verified:false,admin:true}),true);
 assert.equal(visible({matchUid:false}),false);
});

test("El registro autenticado inicia el regalo aunque se cierre el panel, sin copiar datos del cliente",async()=>{
 const h=server();
 const result=await (await h.handler(req("/ads/sync",{method:"POST"}))).json();
 assert.equal(result.creditReady,true);
 const call=h.calls.find(x=>x.creditUrl);
 assert.equal(call.creditUrl,'https://example.supabase.co/functions/v1/taskflow-ads-delivery/account/credit');
 assert.equal(call.options.headers.Authorization,'Bearer good-user');
 assert.equal(call.options.redirect,'error');
 assert.equal(call.options.body,'{}');
});
test("Las cuentas con crédito o sin acceso no generan otra solicitud de abono",async()=>{
 for(const config of [{credited:true},{wrongOwner:true},{firestoreStatus:404}]){
  const h=server(config);
  const r=await h.handler(req("/ads/sync",{method:"POST"}));
  assert.equal(r.status,config.credited?200:403);
  assert.ok(!h.calls.some(x=>x.creditUrl));
 }
});
test("Una interrupción del crédito conserva el perfil sin confirmar un saldo ficticio",async()=>{
 for(const creditStatus of [409,503]){
  const h=server({creditStatus});
  const result=await (await h.handler(req("/ads/sync",{method:"POST"}))).json();
  assert.equal(result.accountSynced,true);
  assert.equal(result.creditReady,false);
  assert.equal(result.countryRequired,creditStatus===409);
 }
});
