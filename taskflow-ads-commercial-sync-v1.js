// Registro no intrusivo de cuentas con perfil comercial Firebase confirmado.
const ENDPOINT="https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-admin-users/ads/sync";
let provider=null,pending=null,lastUid="",lastSuccess=0,retry=null,installed=false,retries=0;
const current=()=>provider?.()||null;
function cancel(){if(retry){clearTimeout(retry);retry=null}}
function schedule(uid){
 if(retry||!uid||current()?.uid!==uid)return;
 const delay=Math.min(120000,3000*2**Math.min(retries++,5));
 retry=setTimeout(()=>{retry=null;void sync()},delay);
}
export async function sync(){
 const user=current(),uid=user?.uid;
 if(!uid||typeof user.getIdToken!=="function"||navigator.onLine===false)return false;
 if(uid!==lastUid){lastUid=uid;lastSuccess=0;retries=0;cancel()}
 if(lastSuccess&&Date.now()-lastSuccess<6*3600000)return true;
 if(pending)return pending;
 pending=(async()=>{
  try{
   const token=await user.getIdToken(false);
   if(!token||current()?.uid!==uid)return false;
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
   let response;
   try{
    response=await fetch(ENDPOINT,{
     method:"POST",mode:"cors",credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",
     headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
     body:"{}",signal:controller.signal
    });
   }finally{clearTimeout(timer)}
   if(current()?.uid!==uid)return false;
   if(!response.ok)throw Error("SYNC_NOT_CONFIRMED");
   const result=await response.json();
   if(result?.ok!==true||result?.accountSynced!==true)throw Error("SYNC_NOT_CONFIRMED");
   if(result.creditReady===false){
    if(result.countryRequired!==true)schedule(uid);
    return false;
   }
   lastSuccess=Date.now();retries=0;cancel();return true;
  }catch(_){if(current()?.uid===uid)schedule(uid);return false}
 })();
 try{return await pending}finally{
  pending=null;
  if(current()?.uid&&current()?.uid!==uid){lastUid="";lastSuccess=0;void sync()}
 }
}
export function start(getUser){
 if(typeof getUser!=="function")return;
 provider=getUser;
 if(!installed){
  installed=true;
  window.addEventListener("online",()=>void sync());
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)void sync()});
 }
 void sync();
}
