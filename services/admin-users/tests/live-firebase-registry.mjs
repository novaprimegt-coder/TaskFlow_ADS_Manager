import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";

const FIREBASE_JS="https://novaprimegt-coder.github.io/TaskFlow_Sistem/taskflow-firebase-v108.js";
const BASE="https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-admin-users";
const ORIGIN="https://novaprimegt-coder.github.io";
let key="",token="",uid="",deleted=false,cleaned=true,passed=0;
function pass(what){passed++;console.log("PASS "+what)}
async function call(url,{method="GET",body,auth,origin=ORIGIN}={}){
 const res=await fetch(url,{method,cache:"no-store",signal:AbortSignal.timeout(20000),
  headers:{...(origin?{Origin:origin}:{}),...(auth?{Authorization:"Bearer "+auth}:{}),
   ...(body!==undefined?{"Content-Type":"application/json"}:{})},
  ...(body!==undefined?{body:JSON.stringify(body)}:{})
 });
 const data=await res.json().catch(()=>({}));
 return {status:res.status,data};
}
async function firebase(path,body){
 const r=await call("https://identitytoolkit.googleapis.com/v1/"+path+"?key="+encodeURIComponent(key),
  {method:"POST",body,origin:null});
 if(r.status!==200)throw Error("FIREBASE_"+path+"_"+r.status+"_"+String(r.data.error?.message||""));
 return r.data;
}
async function endpoint(path,method="GET"){
 return call(BASE+path,{method,auth:token});
}
try{
 const src=await fetch(FIREBASE_JS,{signal:AbortSignal.timeout(15000)}).then(x=>x.text());
 key=src.match(/\bapiKey:'([^']+)'/)?.[1]||"";
 assert.ok(key,"Firebase configuration missing");
 const rand=randomUUID().replace(/-/g,"");
 const email="tf-registry-qa-"+rand+"@example.invalid";
 const account=await firebase("accounts:signUp",{
  email,password:"Qa-"+randomBytes(20).toString("base64url"),returnSecureToken:true
 });
 token=account.idToken;uid=account.localId;
 assert.ok(token&&/^[A-Za-z0-9_-]{3,128}$/.test(uid));
 console.log("SYNTHETIC_FIREBASE_UID="+uid);
 let r=await endpoint("/admin/users?page=0");
 assert.equal(r.status,403,JSON.stringify(r.data));
 pass("El usuario normal no puede consultar las cuentas de otros");
 r=await call(BASE+"/admin/users",{origin:ORIGIN});
 assert.equal(r.status,401);
 pass("El listado no es público");
 r=await call(BASE+"/sync",{method:"POST",auth:"forged",body:{}});
 assert.equal(r.status,401);
 pass("Firma falsa bloqueada");
 r=await endpoint("/sync","POST");
 assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal(r.data.ok,true);
 pass("Cuenta Firebase autenticada se registra en Supabase");
 r=await endpoint("/sync","POST");
 assert.equal(r.status,200,JSON.stringify(r.data));
 pass("Segundo registro no genera conflictos");
 r=await endpoint("/remove-me","POST");
 assert.equal(r.status,200,JSON.stringify(r.data));
 pass("Usuario elimina su propio registro administrativo");
 r=await call(BASE+"/sync",{method:"POST",auth:token,origin:"https://malicious.example"});
 assert.equal(r.status,403,JSON.stringify(r.data));
 pass("Origen externo no permitido");
 console.log("REGISTERED_USERS_E2E_PASSED="+passed);
}catch(e){
 console.error("E2E_FAILURE="+String(e?.message||e).slice(0,600));
 process.exitCode=1;
}finally{
 if(token){
  for(let i=0;i<3;i++){
   try{const r=await endpoint("/remove-me","POST");
    if(r.status===200)break;
    throw Error("REMOVE_"+r.status);
   }catch(e){if(i===2){cleaned=false;console.error("SYNC_CLEANUP_FAILED "+String(e))}else await new Promise(r=>setTimeout(r,1500))}}
  for(let i=0;i<3;i++){
   try{await firebase("accounts:delete",{idToken:token});deleted=true;break}
   catch(e){if(i===2){cleaned=false;console.error("FIREBASE_CLEANUP_FAILED "+String(e))}else await new Promise(r=>setTimeout(r,1500))}}
 }
 console.log("QA_ACCOUNT_CLEANED="+(cleaned&&deleted));
 if(!cleaned||token&&!deleted)process.exitCode=1;
}
