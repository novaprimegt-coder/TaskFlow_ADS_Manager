// Registro administrativo de cuentas TaskFlow. Independiente de la personalización publicitaria.
// Firebase ID tokens verificados, RLS sin acceso público, lectura admin solamente.
import {createClient} from "npm:@supabase/supabase-js@2.57.0";
import {createRemoteJWKSet,jwtVerify} from "npm:jose@6.1.0";
const PROJECT="taskflow-b0ece";
const ALLOWED_ORIGIN="https://novaprimegt-coder.github.io";
const JWKS=createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const UID=/^[A-Za-z0-9_-]{3,128}$/;
const TABLE="taskflow_admin_registered_users";
const ADS_TABLE="taskflow_ads_registered_users";
const CENTRAL_EMAIL="taskflowgt.oficial@gmail.com";
function centralAdmin(account){
 return account.email.toLowerCase()===CENTRAL_EMAIL&&
  (account.admin===true||account.emailVerified===true);
}
function response(req,status,data){
 const headers=new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Vary":"Origin"});
 if(req.headers.get("origin")===ALLOWED_ORIGIN)headers.set("Access-Control-Allow-Origin",ALLOWED_ORIGIN);
 return new Response(JSON.stringify(data),{status,headers});
}
function serviceKey(){
 let key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 try{const keys=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}");
  key=keys.default||keys.service_role||key;
 }catch(_){}
 return key;
}
function database(){
 const url=Deno.env.get("SUPABASE_URL")||"",key=serviceKey();
 if(!url||!key)throw Error("STORE_UNAVAILABLE");
 return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
}
async function identity(req){
 const bearer=(req.headers.get("authorization")||"").match(/^Bearer ([^\s]+)$/);
 if(!bearer)throw Error("NO_SESSION");
 let payload;
 try{({payload}=await jwtVerify(bearer[1],JWKS,{
  algorithms:["RS256"],audience:PROJECT,issuer:"https://securetoken.google.com/"+PROJECT
 }));}catch(_){throw Error("NO_SESSION")}
 const uid=String(payload?.sub||"");
 if(!UID.test(uid))throw Error("NO_SESSION");
 const email=typeof payload.email==="string"?payload.email.trim().slice(0,254):"";
 const name=typeof payload.name==="string"?payload.name.trim().slice(0,120):"";
 return {uid,email,name,emailVerified:payload.email_verified===true,admin:payload.taskflowAdsAdmin===true,token:bearer[1]};
}
async function sync(db,account){
 const {error}=await db.rpc("taskflow_admin_registered_user_sync",{
  p_uid:account.uid,p_email:account.email,p_name:account.name,p_email_verified:account.emailVerified
 });
 if(error)throw Error("SYNC_FAILED");
 return {ok:true,accountSynced:true};
}
async function removeMe(db,account){
 const {error}=await db.from(TABLE).delete().eq("uid",account.uid);
 if(error)throw Error("DELETE_FAILED");
 return {ok:true};
}
async function adminUsers(db,account,req){
 if(!centralAdmin(account))throw Error("NO_ACCESS");
 const raw=new URL(req.url).searchParams.get("page")||"0";
 if(!/^(0|[1-9][0-9]{0,5})$/.test(raw))throw Error("BAD_INPUT");
 const page=Number(raw),size=30,offset=page*size;
 const {data,error,count}=await db.from(TABLE)
  .select("uid,email,display_name,email_verified,first_synced_at,last_seen_at",{count:"exact"})
  .order("last_seen_at",{ascending:false}).order("uid",{ascending:true})
  .range(offset,offset+size-1);
 if(error)throw Error("LIST_FAILED");
 return {ok:true,source:"firebase_verified_account_sync",historicalComplete:false,
  totalSynced:count??0,page,pageSize:size,hasMore:offset+(data?.length||0)<(count??0),users:data||[]};
}
// Comprobar el crédito al guardar el registro, aunque el panel no llegue
// a abrirse. La concesión se realiza en la misma operación idempotente
// que usa el panel. Nunca reenviar la sesión fuera de este proyecto.
async function ensureWelcomeCredit(db,account){
 const {data,error}=await db.from("taskflow_ads_promo_accounts")
  .select("owner_uid").eq("owner_uid",account.uid).maybeSingle();
 if(error)return false;
 if(data)return true;
 const url=new URL("/functions/v1/taskflow-ads-delivery/account/credit",Deno.env.get("SUPABASE_URL"));
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),7500);
 try{
  const result=await fetch(url.href,{method:"POST",cache:"no-store",redirect:"error",signal:abort.signal,
   headers:{Authorization:"Bearer "+account.token,"Content-Type":"application/json"},body:"{}"});
  const payload=await result.json();
  if(result.status===409&&payload?.error==="COUNTRY_REQUIRED")return "country";
  return result.ok&&Number.isSafeInteger(payload?.credit?.initialMinor)&&payload.credit.initialMinor>0;
 }finally{clearTimeout(timer)}
}
// Un registro ADS solo se confirma cuando existe el perfil comercial propio en
// Firestore, consultado por el SERVIDOR con el ID token Firebase del propietario.
async function adsSync(db,account){
 const firestorePath="projects/"+PROJECT+"/databases/(default)/documents/users/"+encodeURIComponent(account.uid)+"/adsManager/business";
 const abort=new AbortController();
 const timeout=setTimeout(()=>abort.abort(),10000);
 let result;
 try{
  result=await fetch("https://firestore.googleapis.com/v1/"+firestorePath,{
   method:"GET",headers:{Authorization:"Bearer "+account.token},
   cache:"no-store",signal:abort.signal
  });
 }catch(_){throw Error("BUSINESS_UNAVAILABLE")}
 finally{clearTimeout(timeout)}
 if(result.status===404)throw Error("NO_BUSINESS");
 if(result.status===401||result.status===403)throw Error("NO_ACCESS");
 if(!result.ok)throw Error("BUSINESS_UNAVAILABLE");
 let document;
 try{document=await result.json()}catch(_){throw Error("BUSINESS_UNAVAILABLE")}
 if(document?.name!==firestorePath||!document?.fields||typeof document.fields!=="object")
  throw Error("BUSINESS_UNAVAILABLE");
 const field=name=>typeof document.fields[name]?.stringValue==="string"
  ?document.fields[name].stringValue.trim():"";
 const owner=field("ownerUid");
 if(owner&&owner!==account.uid)throw Error("NO_ACCESS");
 const business=field("businessName").slice(0,120);
 if(!business)throw Error("NO_BUSINESS");
 const {error}=await db.rpc("taskflow_ads_registered_user_sync",{
  p_uid:account.uid,p_email:account.email,p_name:field("ownerName")||account.name,
  p_business_name:business
 });
 if(error)throw Error("ADS_SYNC_FAILED");
 if(field("accountStatus")==="suspended")return {ok:true,accountSynced:true};
 let ready=false;
 try{ready=await ensureWelcomeCredit(db,account)}catch(_){console.warn("ADS credit pending")}
 return {ok:true,accountSynced:true,creditReady:ready===true,countryRequired:ready==="country"};
}
async function adminAdsUsers(db,account,req){
 if(!centralAdmin(account))throw Error("NO_ACCESS");
 const raw=new URL(req.url).searchParams.get("page")||"0";
 if(!/^(0|[1-9][0-9]{0,5})$/.test(raw))throw Error("BAD_INPUT");
 const page=Number(raw),pageSize=30,offset=page*pageSize;
 const {data,error,count}=await db.from(ADS_TABLE)
  .select("uid,email,display_name,business_name,first_synced_at,last_seen_at",{count:"exact"})
  .order("last_seen_at",{ascending:false}).order("uid",{ascending:true})
  .range(offset,offset+pageSize-1);
 if(error)throw Error("LIST_FAILED");
 return {ok:true,source:"verified_taskflow_ads_business_accounts",
  totalSynced:count??0,page,pageSize,hasMore:offset+(data?.length||0)<(count??0),
  users:data||[]};
}
Deno.serve(async req=>{
 const origin=req.headers.get("origin");
 if(origin&&origin!==ALLOWED_ORIGIN)return response(req,403,{error:"ORIGIN_DENIED"});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{
  "Access-Control-Allow-Origin":ALLOWED_ORIGIN,"Access-Control-Allow-Methods":"GET,POST,OPTIONS",
  "Access-Control-Allow-Headers":"Authorization,Content-Type","Cache-Control":"no-store","Vary":"Origin"
 }});
 if(!["GET","POST"].includes(req.method))return response(req,405,{error:"METHOD_NOT_ALLOWED"});
 try{
  const user=await identity(req);
  const path=new URL(req.url).pathname.replace(/\/+$/,"");
  if(req.method==="POST"&&path.endsWith("/ads/sync"))return response(req,200,await adsSync(database(),user));
  if(req.method==="POST"&&path.endsWith("/sync"))return response(req,200,await sync(database(),user));
  if(req.method==="POST"&&path.endsWith("/remove-me"))return response(req,200,await removeMe(database(),user));
  if(req.method==="GET"&&path.endsWith("/admin/users"))return response(req,200,await adminUsers(database(),user,req));
  if(req.method==="GET"&&path.endsWith("/admin/ads-users"))return response(req,200,await adminAdsUsers(database(),user,req));
  return response(req,404,{error:"NOT_FOUND"});
 }catch(err){
  const reason=String(err?.message||"");
  const status=reason==="NO_SESSION"?401:reason==="NO_ACCESS"||reason==="NO_BUSINESS"?403:reason==="BAD_INPUT"?400:503;
  console.warn("TaskFlow registered accounts:",reason);
  return response(req,status,{error:status===401?"SESSION_REQUIRED":status===403?"ADMIN_ONLY":
   status===400?"INVALID_REQUEST":"SERVICE_UNAVAILABLE"});
 }
});
