// Registro central privado, separado por aplicación. El servidor verifica permisos.
const BASE="https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-admin-users/admin/ads-users";
const fmt=new Intl.DateTimeFormat("es-GT",{dateStyle:"medium",timeStyle:"short"});
function el(tag,cls,text){
 const n=document.createElement(tag);
 if(cls)n.className=cls;
 if(text!==undefined)n.textContent=String(text);
 return n;
}
function when(value){try{return value?fmt.format(new Date(value)):"—"}catch{return "—"}}
function mountADS(root,getToken,stillCurrent){
 root.replaceChildren();
 const heading=el("div","tf-central-users-head");
 const number=el("strong","tf-central-users-number","—");
 const refresh=el("button","tf-ads-admin-refresh","Actualizar");refresh.type="button";
 heading.append(el("h3","","Usuarios con una cuenta en TaskFlow ADS"),number,refresh);
 const status=el("p","tf-central-users-status","Consultando cuentas comerciales verificadas…");
 status.setAttribute("role","status");status.setAttribute("aria-live","polite");
 const list=el("div","tf-central-users-list");
 const nav=el("div","tf-central-users-pagination");
 const prev=el("button","tf-ads-admin-refresh","Anterior");
 const next=el("button","tf-ads-admin-refresh","Siguiente");
 prev.type=next.type="button";
 const pageText=el("span","","Página 1");
 nav.append(prev,pageText,next);
 root.append(heading,status,list,nav,el("small","tf-central-users-note",
  "Se muestran perfiles comerciales confirmados de TaskFlow ADS. Las cuentas antiguas que todavía no hayan vuelto a entrar podrán incorporarse cuando inicien sesión; estas cuentas no se mezclan con el registro de TaskFlow."));
 let page=0,busy=false,controller=null;
 async function load(p=0){
  if(busy||!stillCurrent()||!root.isConnected)return;
  busy=true;refresh.disabled=prev.disabled=next.disabled=true;
  controller?.abort();controller=new AbortController();
  const ctrl=controller,stop=setTimeout(()=>ctrl.abort(),14000);
  status.textContent="Verificando autorización central…";
  try{
   const token=await getToken();
   if(!token||!stillCurrent())throw Error("No se confirmó el acceso a la cuenta central.");
   const response=await fetch(BASE+"?page="+p,{
    method:"GET",mode:"cors",credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",
    signal:ctrl.signal,headers:{"Authorization":"Bearer "+token}
   });
   if(!response.ok)throw Error(response.status===403?"Acceso exclusivo de la cuenta central.":"No se pudo consultar el registro comercial.");
   const data=await response.json();
   if(!stillCurrent()||!root.isConnected||data?.ok!==true||
    data.source!=="verified_taskflow_ads_business_accounts"||
    !Number.isSafeInteger(data.totalSynced)||!Array.isArray(data.users))
    throw Error("Listado de cuentas no confirmado.");
   page=p;number.textContent=new Intl.NumberFormat("es-GT").format(data.totalSynced);
   list.replaceChildren();
   for(const user of data.users){
    if(typeof user?.uid!=="string")continue;
    const item=el("article","tf-central-users-item");
    item.append(el("b","",user.business_name||user.display_name||"Cuenta TaskFlow ADS"),
     el("small","",user.email||"Correo no disponible"),
     el("code","","ID: "+user.uid),
     el("small","",user.last_seen_at?
      "Última conexión confirmada: "+when(user.last_seen_at):
      "Cuenta comercial histórica; sin inicio de sesión posterior confirmado."));
    list.append(item);
   }
   if(!list.children.length)list.append(el("p","tf-central-users-status","No hay cuentas comerciales en esta página."));
   pageText.textContent="Página "+(page+1);
   prev.disabled=page===0;next.disabled=!data.hasMore;
   status.textContent="Registro comercial actualizado.";
  }catch(err){
   if(stillCurrent()&&root.isConnected){number.textContent="—";list.replaceChildren();status.textContent=String(err?.message||"No disponible")}
  }finally{clearTimeout(stop);busy=false;refresh.disabled=false}
 }
 refresh.addEventListener("click",()=>void load(page));
 prev.addEventListener("click",()=>{if(page>0)void load(page-1)});
 next.addEventListener("click",()=>void load(page+1));
 void load(0);
}
export function mount(root,getToken,stillCurrent){
 if(!root||typeof getToken!=="function"||typeof stillCurrent!=="function")return;
 root.replaceChildren();
 const style=el("style");
 style.textContent=[
 ".tf-central-users{display:grid;gap:14px;min-width:0}",
 ".tf-central-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}",
 ".tf-central-tab{border:1px solid rgba(39,126,180,.27);border-radius:13px;padding:15px 12px;font:inherit;font-weight:700;line-height:1.45;text-align:center;cursor:pointer;background:#f1f7fd;color:#1e4969;min-height:66px;white-space:normal}",
 ".tf-central-tab[aria-selected=true]{color:white;background:linear-gradient(115deg,#063763,#0076a8);border-color:#08a8d5}",
 ".tf-central-list{min-width:0;display:grid;gap:10px}",
 ".tf-central-users-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:space-between}",
 ".tf-central-users-number{font-size:29px;color:#123b61}",
 ".tf-central-users-status{padding:12px;color:#486887;font-size:13px}",
 ".tf-central-users-list{display:grid;gap:10px}",
 ".tf-central-users-item{padding:14px;background:#f7fbfe;border:1px solid #d8e6f3;border-radius:12px;display:grid;gap:5px;min-width:0}",
 ".tf-central-users-item b{font-size:14px;color:#153d5f;overflow-wrap:anywhere}",
 ".tf-central-users-item small{font-size:12px;color:#58728b;overflow-wrap:anywhere}",
 ".tf-central-users-item code{font-size:11px;color:#326585;overflow-wrap:anywhere}",
 ".tf-central-users-pagination{display:flex;align-items:center;justify-content:center;gap:12px;padding:9px}",
 ".tf-central-users-note{color:#70839a;line-height:1.55;display:block}",
 "@media(max-width:540px){.tf-central-tabs{grid-template-columns:1fr}}"
 ].join("\n");
 const wrapper=el("section","tf-central-users"),tabs=el("div","tf-central-tabs");
 tabs.setAttribute("role","tablist");
 const tf=el("button","tf-central-tab","Usuarios con una cuenta en TaskFlow");
 const ads=el("button","tf-central-tab","Usuarios con una cuenta en TaskFlow ADS");
 tf.type=ads.type="button";tf.setAttribute("role","tab");ads.setAttribute("role","tab");
 tf.id="tfCentralUsersTabTaskFlow";ads.id="tfCentralUsersTabADS";
 const panel=el("section","tf-central-list");
 panel.id="tfCentralUsersContent";panel.setAttribute("role","tabpanel");
 tabs.append(tf,ads);wrapper.append(tabs,panel);root.append(style,wrapper);
 let selected=0;
 async function show(which){
  if(!stillCurrent())return;
  selected=which;
  for(const [tab,n] of [[tf,0],[ads,1]]){tab.setAttribute("aria-selected",String(n===which));tab.tabIndex=n===which?0:-1}
  panel.setAttribute("aria-labelledby",which===0?tf.id:ads.id);
  panel.replaceChildren(el("p","tf-central-users-status","Cargando registro privado…"));
  if(which===1){mountADS(panel,getToken,()=>stillCurrent()&&selected===1);return}
  try{
   const mod=await import("./taskflow-ads-admin-users-v1.js?registry=20261209-historical-v2");
   if(!stillCurrent()||selected!==0||!panel.isConnected)return;
   mod.mount(panel,async()=>stillCurrent()&&selected===0?getToken():null);
  }catch(_){if(stillCurrent()&&selected===0)panel.replaceChildren(el("p","tf-central-users-status","No fue posible cargar las cuentas de TaskFlow."))}
 }
 tf.addEventListener("click",()=>void show(0));
 ads.addEventListener("click",()=>void show(1));
 void show(0);
}
