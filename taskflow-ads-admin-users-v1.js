// Vista exclusiva del panel Control ADS, con registros de Firebase verificados.
// No incluye datos de segmentación, hábitos ni conversaciones de usuarios.
const BASE="https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-admin-users/admin/users";
const fmt=new Intl.DateTimeFormat("es-GT",{dateStyle:"medium",timeStyle:"short"});
const el=(tag,cls,text)=>{
 const node=document.createElement(tag);
 if(cls)node.className=cls;
 if(text!==undefined)node.textContent=String(text);
 return node;
};
const date=value=>{try{return value?fmt.format(new Date(value)):"—"}catch{return "—"}};
export function mount(root,getToken){
 if(!root||typeof getToken!=="function")return;
 let page=0,busy=false,controller=null;
 root.replaceChildren();
 const heading=el("div","tf-ads-admin-review-head");
 const intro=el("div");
 intro.append(el("h3","","Usuarios registrados en TaskFlow"),
  el("p","","Cuentas recuperadas de Firebase Authentication y cuentas que han iniciado sesión en TaskFlow. Registro privado independiente del aprendizaje publicitario."));
 const refresh=el("button","tf-ads-admin-refresh","Actualizar");
 refresh.type="button";
 heading.append(intro,refresh);
 const stats=el("div","tf-registry-stats");
 const count=el("strong","tf-registry-count","—");
 const countLabel=el("span","","cuentas sincronizadas");
 stats.append(count,countLabel);
 const status=el("p","tf-registry-status","Consultando cuentas verificadas…");
 status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const list=el("div","tf-registry-list");
 const footer=el("div","tf-registry-footer");
 const prev=el("button","tf-ads-admin-refresh","Anterior"),next=el("button","tf-ads-admin-refresh","Siguiente");
 prev.type=next.type="button";
 const position=el("span","","Página 1");
 footer.append(prev,position,next);
 const disclaimer=el("small","tf-registry-note","El registro incluye cuentas importadas de Firebase Authentication y sesiones verificadas de TaskFlow. Las cuentas importadas muestran conexión sin confirmar hasta que vuelvan a iniciar sesión; no se incluyen hábitos, tareas ni intereses publicitarios.");
 root.append(heading,stats,status,list,footer,disclaimer);
 const css=document.createElement("style");
 css.textContent=".tf-registry-stats{display:flex;align-items:center;gap:12px;padding:12px 18px;color:#14273e;background:#f4f8fc;border-radius:12px}.tf-registry-count{font-size:30px;font-weight:850}.tf-registry-list{display:grid;gap:8px;margin:10px 14px}.tf-registry-user{padding:12px 14px;border:1px solid #dce6f0;background:#f8fbfe;border-radius:12px;display:grid;gap:5px;min-width:0}.tf-registry-user b{font-size:13px;overflow-wrap:anywhere}.tf-registry-user small{font-size:11px;color:#60748d;overflow-wrap:anywhere}.tf-registry-user code{font-size:10px;overflow-wrap:anywhere;color:#49637d}.tf-registry-footer{display:flex;align-items:center;justify-content:center;gap:12px;padding:12px}.tf-registry-note{display:block;color:#6f8299;line-height:1.55;padding:4px 18px 16px}.tf-registry-status{padding:6px 16px;min-height:24px;color:#425c79;font-size:12px}";
 root.prepend(css);
 async function load(p=0){
  if(busy||!root.isConnected)return;
  busy=true;refresh.disabled=prev.disabled=next.disabled=true;
  if(controller)controller.abort();
  controller=new AbortController();
  const stop=setTimeout(()=>controller.abort(),14000);
  status.textContent="Verificando sesión y cargando cuentas…";
  try{
   const token=await getToken();
   if(!token)throw Error("Se requiere una sesión administrativa autorizada.");
   const response=await fetch(BASE+"?page="+p,{method:"GET",headers:{"Authorization":"Bearer "+token},
    mode:"cors",credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",signal:controller.signal});
   if(!response.ok)throw Error(response.status===403?"Acceso administrativo denegado.":"No se pudo consultar el registro de cuentas.");
   const data=await response.json();
   if(data?.ok!==true||data?.source!=="firebase_verified_account_sync"||
    !Number.isSafeInteger(data.totalSynced)||!Array.isArray(data.users))
    throw Error("Respuesta de registro no verificada.");
   if(!root.isConnected)return;
   page=p;count.textContent=new Intl.NumberFormat("es-GT").format(data.totalSynced);
   list.replaceChildren();
   for(const user of data.users){
    if(!user||typeof user.uid!=="string")continue;
    const item=el("article","tf-registry-user");
    const historical=!user.last_seen_at;
    item.append(el("b","",user.display_name||(historical?"Cuenta histórica de Firebase":"Cuenta TaskFlow")),
     el("small","",user.email||"Correo no disponible"),
     el("code","","ID: "+user.uid),
     el("small","",historical?
      "Importada de Firebase: "+date(user.first_synced_at)+" · Sin inicio de sesión posterior confirmado.":
      "Primera sincronización: "+date(user.first_synced_at)+" · Última conexión confirmada: "+date(user.last_seen_at)));
    list.append(item);
   }
   if(!list.children.length)list.append(el("p","tf-registry-status","No hay cuentas sincronizadas en esta página."));
   position.textContent="Página "+(page+1);
   prev.disabled=page===0;
   next.disabled=!data.hasMore;
   status.textContent="Registro actualizado. Solo administradores autorizados pueden acceder.";
  }catch(err){
   if(root.isConnected){list.replaceChildren();count.textContent="—";status.textContent=String(err?.message||"Servicio no disponible");}
  }finally{
   clearTimeout(stop);busy=false;refresh.disabled=false;
  }
 }
 refresh.addEventListener("click",()=>void load(page));
 prev.addEventListener("click",()=>{if(page>0)void load(page-1)});
 next.addEventListener("click",()=>void load(page+1));
 void load(0);
}
