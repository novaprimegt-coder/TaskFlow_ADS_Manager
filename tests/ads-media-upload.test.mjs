import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext, Script } from "node:vm";
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const rules = readFileSync(new URL("../storage.ads.rules.example", import.meta.url), "utf8");
test("todos los espacios tienen un proveedor alternativo", () => {
 assert.match(html,/const providers=\[.firebase.,.blob.\];/);
 assert.match(html,/const attemptBlob=async\(\)=>/); assert.match(html,/const attemptFirebase=async\(\)=>/);
 assert.match(html,/for\(let i=0;i<providers\.length;i\+\+\)/);
});
test("se admiten los formatos de imagen, GIF y video", () => {
 for(const mime of ["image/jpeg","image/png","image/webp","image/gif","video/mp4","video/webm"]) {
  assert.ok(html.includes(mime),"Falta "+mime);
  assert.ok(rules.includes(mime.split("/")[1]),"Storage no contempla "+mime);
 }
 assert.match(html,/MEDIA_MAX_BYTES=500\*1024\*1024/);
});
test("se validan dimensiones, duración y archivo almacenado", () => {
 assert.match(html,/creativeSizeAllowed\(info\.width,info\.height,spec\)/);
 assert.match(html,/info\.duration<9\.95\|\|info\.duration>180\.05/);
 assert.match(html,/getDownloadURL\(\)/);
 assert.match(html,/No se pudo comprobar el archivo guardado/);
 assert.match(html,/ad\.storagePath=uploaded\.storagePath/);
});

test("un cambio de formato no borra archivos y se solicita permiso para sustituir o quitar",()=>{
 assert.doesNotMatch(html,/adDrafts\.forEach\(a=>\{a\.mediaMeta=null/);
 assert.match(html,/function creativeFitsPlacement/);
 assert.match(html,/confirm\('¿Sustituir el creativo/);
 assert.match(html,/confirm\('¿Quitar este anuncio/);
 assert.doesNotMatch(html,/stale\.map\(old=>withDeadline\(deleteCreative/);
 assert.doesNotMatch(html,/normalizeCampaign\(c\)\.ads\.map\(a=>deleteCreative/);
});
test("persistencia y recuperación: copia local, ID estable, borrador remoto sin publicación",()=>{
 assert.match(html,/function mediaEditorCampaignId\(\)/);
 assert.match(html,/storeDraftMedia\(id,\[\{id:ad\.id,_blob:file\}\]\)/);
 assert.match(html,/await confirmCreativeForLaunch\(id,a,a\.placement,objective\)/);
 assert.doesNotMatch(html,/if\(remoteSaved&&!pending\)void clearDraftMedia\(id\)/);
 assert.match(html,/!a\.pendingMediaLocal&&creativeFitsPlacement/);
 assert.match(html,/await restoreDraftMedia\(c\.id,ads\)/);
 assert.match(html,/await confirmCreativeForLaunch\(c\.id,a,a\.placement\|\|c\.placement,c\.objective\)/);
 assert.match(html,/function requestCloseMediaEditor/);
 assert.match(html,/El creativo anterior se conserva/);
});
test("se verifica tamaño y metadatos remotos antes de confirmar",()=>{
 assert.match(html,/result\.ref\.getMetadata\(\)/);
 assert.match(html,/Number\(storedMeta\.size\)!==ad\._blob\.size/);
 assert.match(html,/await probeCreativeMedia\(candidate\.src/);
 assert.match(html,/uploaded=candidate;combinedProgress\('delivery',100\);break/);
 assert.match(html,/tfLoadRetries/);
});

test("JavaScript inline conserva sintaxis válida",()=>{
 for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
  if(/\bsrc\s*=|type\s*=\s*["'](?:module|application\/json|application\/ld\+json)["']/i.test(m[1])||!m[2].trim())continue;
  new Script(m[2]);
 }
});
function functionSource(start,next){
 const a=html.indexOf(start),b=html.indexOf(next,a);
 assert.ok(a>=0&&b>a);
 return html.slice(a,b);
}
test("selección inválida o cancelada conserva creativo; selección válida conserva copia",async()=>{
 const old={id:"ad_1",mediaMeta:{name:"old.gif"},src:"https://example.test/old.gif",_blob:null};
 const file={name:"new.gif",type:"image/gif",size:1024},input={value:"selected",disabled:false};
 let permission=false,valid=false,backups=0,preview=0;
 const ctx={mediaSelectionBusy:false,mediaSaveBusy:false,mediaUnsaved:false,pendingMedia:null,existingMediaMeta:old.mediaMeta,currentUser:{id:"u1"},currentAdDraft:()=>old,mediaEditorCampaignId:()=>"c1",selectedPlacement:()=>"banner",mediaEditorBusy:()=>false,$:()=>input,window:{TaskFlowADSDialogs:{confirm:async()=>permission}},setMediaEditorLock(){},setMediaStatus(){},inspectMedia:async()=>{if(!valid)throw Error("invalid");return {name:"new.gif",kind:"image"}},storeDraftMedia:async()=>{backups++;return true},withDeadline:p=>p,showPreviewBlob:()=>preview++,updateSoundVisibility(){},renderAdDraftList(){},review(){},now:()=>"today",console:{warn(){}}};
 runInNewContext(functionSource("async function handleCreativeFile(file){","function showPreviewBlob"),ctx);
 await ctx.handleCreativeFile(file);assert.equal(old.mediaMeta.name,"old.gif");assert.equal(backups,0);
 permission=true;await ctx.handleCreativeFile(file);assert.equal(old.mediaMeta.name,"old.gif");assert.equal(old.src,"https://example.test/old.gif");assert.equal(preview,0);
 valid=true;await ctx.handleCreativeFile(file);assert.equal(old.mediaMeta.name,"new.gif");assert.equal(old._blob,file);assert.equal(old.pendingMediaLocal,true);assert.equal(backups,1);assert.equal(preview,1);assert.equal(ctx.mediaUnsaved,true);
});
test("archivo pendiente no puede publicarse utilizando el enlace anterior",()=>{
 const spec={accept:"image/gif,video/mp4",width:1080,height:1920,hdWidth:2160,hdHeight:3840};
 const context={placementSpecs:{entry:spec},creativeSizeAllowed:(w,h,s)=>w===s.width&&h===s.height,normalizeCampaign:c=>c,validateGoalDestination:()=>null};
 runInNewContext(functionSource("function creativeFitsPlacement(","async function handleCreativeFile")+functionSource("function campaignReady(c){","const campaignBusy"),context);
 const ad={mediaMeta:{kind:"image",mime:"image/gif",width:1080,height:1920},src:"https://example.test/old.gif",destination:"https://example.test"};
 assert.equal(context.campaignReady({placement:"entry",ads:[ad]}),true);
 assert.equal(context.campaignReady({placement:"entry",ads:[{...ad,pendingMediaLocal:true}]}),false);
 assert.equal(context.campaignReady({placement:"entry",ads:[{...ad,mediaMeta:{...ad.mediaMeta,width:1200}}]}),false);
});

test("avatar privado optimizado: no depende de Storage ni altera la foto de TaskFlow",()=>{
 assert.match(html,/const ADS_PROFILE_PHOTO_MAX=20\*1024\*1024/);
 assert.match(html,/const ADS_PROFILE_DATA_LIMIT=180000/);
 assert.match(html,/async function optimizeProfilePhoto/);
 assert.match(html,/await saveCommercialPhoto\(owner,data\)/);
 assert.match(html,/await saveCommercialPhoto\(cred\.user\.uid,preparedProfilePhoto/);
 assert.doesNotMatch(html,/updateProfile\(\{photoURL:/);
 assert.match(html,/verified\?\.profilePhotoData!==data/);
 assert.match(html,/currentDocument\.exists/);
 assert.match(html,/profilePhotoData:safeProfilePhotoData\(business\?\.profilePhotoData\)/);
});
test("avatar solo admite JPEG optimizado, no HTML ni URLs arbitrarias",()=>{
 const ctx={ADS_PROFILE_DATA_LIMIT:180000};
 runInNewContext(functionSource("function safeProfilePhotoData(","async function optimizeProfilePhoto"),ctx);
 assert.equal(ctx.safeProfilePhotoData("data:image/jpeg;base64,YQ=="),"data:image/jpeg;base64,YQ==");
 for(const data of ["data:image/svg+xml;base64,YQ==","javascript:alert(1)","https://example.test/a","data:image/jpeg;base64,"+"A".repeat(180000)])assert.equal(ctx.safeProfilePhotoData(data),"");
});
test("guardar foto no cambia avatar anterior si la confirmación falla",async()=>{
 const currentUser={id:"u1",profilePhotoData:"old"},button={disabled:false,title:"",setAttribute(){},removeAttribute(){}},input={value:"file"};
 let fail=true,renders=0;
 const ctx={profilePhotoBusy:false,currentUser,fbAuth:{currentUser:{uid:"u1"}},$:id=>id==="sidebarPhotoButton"?button:input,optimizeProfilePhoto:async()=>"new",saveCommercialPhoto:async()=>{if(fail)throw Error("failed")},renderBusinessAvatar:()=>renders++,toast(){}};
 runInNewContext(functionSource("async function updateSidebarProfilePhoto(","function setAuthMode"),ctx);
 await ctx.updateSidebarProfilePhoto({});assert.equal(currentUser.profilePhotoData,"old");assert.equal(renders,0);assert.equal(button.disabled,false);
 fail=false;await ctx.updateSidebarProfilePhoto({});assert.equal(currentUser.profilePhotoData,"new");assert.equal(renders,1);assert.equal(button.disabled,false);
});

test("una campaña combina formatos con validación independiente y conserva los anuncios de formato único",()=>{
 const spec={banner:{accept:"image/gif,image/png",width:1200,height:180,hdWidth:2400,hdHeight:360},entry:{accept:"image/png,video/mp4",width:1080,height:1920,hdWidth:2160,hdHeight:3840},interaction:{accept:"image/png,video/mp4",width:1080,height:1920,hdWidth:2160,hdHeight:3840}};
 const context={placementSpecs:spec,creativeSizeAllowed:(w,h,s)=>(w===s.width&&h===s.height)||(w===s.hdWidth&&h===s.hdHeight),normalizeCampaign:c=>c,validateGoalDestination:()=>null};
 runInNewContext(functionSource("function creativeFitsPlacement(","async function handleCreativeFile")+functionSource("function campaignReady(c){","const campaignBusy"),context);
 const banner={placement:"banner",mediaMeta:{kind:"image",mime:"image/gif",width:1200,height:180},src:"https://example.test/banner.gif"};
 const entry={placement:"entry",mediaMeta:{kind:"video",mime:"video/mp4",width:1080,height:1920,duration:30},src:"https://example.test/entry.mp4"};
 const interaction={placement:"interaction",mediaMeta:{kind:"image",mime:"image/png",width:2160,height:3840},src:"https://example.test/interaction.png"};
 assert.equal(context.campaignReady({placement:"banner",ads:[banner,entry,interaction]}),true);
 assert.equal(context.campaignReady({placement:"banner",ads:[banner,banner]}),true);
 assert.equal(context.campaignReady({placement:"entry",ads:[{...entry,placement:undefined}]}),true);
 assert.equal(context.campaignReady({placement:"banner",ads:[banner,{...entry,placement:"banner"}]}),false);
 assert.equal(context.campaignReady({placement:"banner",ads:[banner,{...interaction,pendingMediaLocal:true}]}),false);
});

test("Lanzar ADS activa sin un segundo clic y conserva las validaciones",()=>{
 assert.match(html,/step===4\?'Lanzar ADS':'Continuar'/);
 const source=functionSource("async function saveCampaign(){","async function saveDraft()");
 assert.match(source,/status:'active',approvalStatus/);
 assert.match(source,/approvalStatus='pending'/);
 assert.ok(source.indexOf("await confirmCreativeForLaunch")<source.indexOf("await syncCampaignDoc(c)"));
 assert.match(source,/await adminReviewCampaign\(c.ownerUid,c.id,true,null,true\)/);
 assert.match(source,/if\(isAdsAdmin&&autoApprovalEligible\(c\)\)/);
 assert.match(source,/if\(!campaignReady\(c\)\)throw/);
 assert.match(source,/const message='No se pudieron confirmar los cambios/);
 assert.match(html,/mediaMeta:a.mediaMeta,pendingMediaLocal:false/);
 assert.doesNotMatch(html,/Uno de los archivos todavía no está disponible/);
});
test("reintento remoto y recuperación local sin publicar archivo anterior",async()=>{
 const spec={accept:"image/gif,video/mp4",width:1080,height:1920};
 let calls=0,uploaded=0;
 const ctx={window:{TaskFlowAdsDriveMedia:{preferred:async(cid,a)=>a.src}},fbAuth:{},Blob,placementSpecs:{entry:spec},validateGoalDestination:(_,dest)=>dest==="invalid"?"Destino inválido.":"",creativeFitsPlacement:(m,p)=>m?.width===1080&&p==="entry",creativeSizeAllowed:(w,h)=>w===1080&&h===1920,probeCreativeMedia:async()=>{if(++calls===1)throw Error("timeout");return {width:1080,height:1920}},uploadCreative:async(id,a)=>{uploaded++;a.pendingMediaLocal=false;a.src="https://example.test/new.gif";a._blob=null}};
 runInNewContext(functionSource("async function confirmCreativeForLaunch(","async function prepareCreativeForActivation("),ctx);
 const ad={name:"Prueba",destination:"https://example.test/contacto",mediaMeta:{kind:"image",mime:"image/gif",width:1080,height:1920},src:"https://example.test/old.gif"};
 assert.equal(await ctx.confirmCreativeForLaunch("c",ad,"entry","leads"),true);assert.equal(calls,2);
 await assert.rejects(ctx.confirmCreativeForLaunch("c",{...ad,pendingMediaLocal:true},"entry","leads"),/copia local/);
 await assert.rejects(ctx.confirmCreativeForLaunch("c",{...ad,destination:"invalid"},"entry","leads"),/Destino inválido/);
 await assert.rejects(ctx.confirmCreativeForLaunch("c",{...ad,mediaMeta:{width:1}},"entry","leads"),/formato/);
 const pending={...ad,pendingMediaLocal:true,_blob:new Blob(["gif"],{type:"image/gif"})};
 assert.equal(await ctx.confirmCreativeForLaunch("c",pending,"entry","leads"),true);
 assert.equal(uploaded,1);assert.equal(pending.src,"https://example.test/new.gif");
});
test("el estado y el progreso pertenecen al pie fijo y no se cortan",()=>{
 const footer=html.match(/<footer class="wizard-footer tf-launch-footer">[\s\S]*?<\/footer>/)?.[0]||"";
 assert.ok(footer.indexOf('id="campaignMessage"')<footer.indexOf('id="nextBtn"'));
 assert.match(footer,/id="campaignProgress"/);
 assert.match(html,/\.tf-launch-footer\{[^}]*bottom:0!important/);
});

test("publicación aprobada no equivale a entrega autorizada",async()=>{
 const campaign={id:"cmp1",status:"active",approvalStatus:"approved"};
 let state={eligible:false,state:"rate_unconfigured"},synced=true;
 const ctx={currentUser:{id:"u1"},fbAuth:{currentUser:{uid:"u1"}},syncPrivateDelivery:async()=>synced,readBillingState:()=>state,Date};
 runInNewContext(functionSource("function deliveryLaunchResult(","function publicationState("),ctx);
 let r=await ctx.confirmLaunchDelivery(campaign);assert.equal(r.ready,false);assert.match(r.message,/Pendiente de confirmación/);
 state={eligible:false,state:"insufficient_balance"};r=await ctx.confirmLaunchDelivery(campaign);assert.equal(r.ready,false);assert.match(r.message,/saldo/);
 state={eligible:true,state:"trial",expiresAt:"2000-01-01T00:00:00Z"};assert.equal((await ctx.confirmLaunchDelivery(campaign)).ready,false);
 state={eligible:true,state:"trial",expiresAt:"2099-01-01T00:00:00Z"};assert.equal((await ctx.confirmLaunchDelivery(campaign)).ready,true);
 assert.equal((await ctx.confirmLaunchDelivery({...campaign,approvalStatus:"pending"})).ready,false);
 synced=false;assert.equal((await ctx.confirmLaunchDelivery(campaign)).ready,false);
 assert.match(html,/const result=await confirmLaunchDelivery\(c\)/);
 assert.match(html,/toast\(result\?result.message:'Campaña pausada.'/);
 assert.match(html,/<span>Entrega habilitada<\/span>/);
});

test("todos los objetivos aceptan cualquier destino HTTPS sin limitar dominio ni ruta",()=>{
 const ctx={URL};
 runInNewContext(functionSource("function validateGoalDestination(","function updateObjectiveExperience("),ctx);
 for(const goal of ["awareness","traffic","engagement","leads","sales","app"]){
  for(const url of ["https://example.com/","https://example.com/archivo.pdf","https://wa.me/50212345678","https://t.me/example","https://youtube.com/watch?v=example","https://example.com/app.apk","https://example.com/?q=hola"]){
   assert.equal(ctx.validateGoalDestination(goal,url),"",goal+" "+url);
  }
  for(const url of ["javascript:alert(1)","data:text/html,hello","file:///tmp/a","http://example.com","https://user:pass@example.com","https://localhost",""]){
   assert.notEqual(ctx.validateGoalDestination(goal,url),"",goal+" "+url);
  }
 }
});

test("sin recibo de Drive no se sube ninguna copia secundaria",async()=>{
 const ctx={Promise};runInNewContext(functionSource("async function completeMediaCopies(","async function uploadCreative("),ctx);
 let finishArchive,started=[];
 const pair=ctx.completeMediaCopies(()=>{started.push("archive");return new Promise(r=>finishArchive=r)},async archive=>{started.push(archive.archiveId);return "delivery"});
 await Promise.resolve();assert.deepEqual(started,["archive"]);
 finishArchive({archiveId:'ok'});assert.equal((await pair).uploaded,'delivery');
 await assert.rejects(ctx.completeMediaCopies(async()=>null,()=>started.push('oops')),/Drive/);
 await assert.rejects(ctx.completeMediaCopies(async()=>{throw Error('drive')},()=>started.push('oops')),/drive/);
 assert.deepEqual(started,['archive','ok']);
});
test("minimizar no cancela ni reinicia la carga y mantiene el propietario",()=>{
 const nodes=new Map();const $=id=>{if(!nodes.has(id))nodes.set(id,{hidden:false,textContent:"20 %",addEventListener(){},removeAttribute(){}});return nodes.get(id)};
 const ctx={$,currentUser:{id:"u1"},fbAuth:{currentUser:{uid:"u1"}},mediaSaveBusy:true};
 runInNewContext(functionSource("let backgroundUpload=null;","function mediaEditorBusy()"),ctx);
 const job=ctx.beginBackgroundUpload("cmp","launch");
 assert.equal(ctx.minimizeBackgroundUpload(),true);assert.equal($("campaignModal").hidden,true);assert.equal($("tfBackgroundUpload").hidden,false);
 ctx.backgroundUploadStatus("Cargando publicidad: 45 %");assert.equal($("tfBackgroundProgress").value,45);
 assert.equal(ctx.openBackgroundUpload(),true);assert.equal($("campaignModal").hidden,false);
 ctx.minimizeBackgroundUpload();ctx.finishBackgroundUpload(job,false,"Error");assert.equal($("tfBackgroundTitle").textContent,"Carga pendiente");
 ctx.currentUser={id:"u2"};assert.equal(ctx.openBackgroundUpload(),false);assert.throws(()=>ctx.assertBackgroundOwner(job),/sesión cambió/);
});

test("Un original inaccesible solo admite una copia Full HD comprobada del mismo anuncio",async()=>{
 let valid=true;
 const ad={placement:"entry",type:"video",id:"ad_test",src:"https://example.test/original.mp4",width:2160,height:3840,duration:20};
 const ctx={placementSpecs:{entry:{}},AbortController,setTimeout,clearTimeout,
  creativeSizeAllowed:(w,h)=>w===1080&&h===1920,
  fetch:async url=>Response.json({url:url.replace("/manifest/","/media/"),source:valid?ad.src:"otro",width:1080,height:1920,duration:20,bytes:4000000}),
  probeCreativeMedia:async src=>{if(src===ad.src)throw Error("403");return {width:1080,height:1920,duration:20}}};
 ctx.window={};
 runInNewContext(readFileSync(new URL('../ads-drive-archive-v1212.js',import.meta.url),'utf8'),ctx);
 runInNewContext(functionSource("async function verifyAdPlayback(","const mediaUnavailable"),ctx);
 assert.equal(await ctx.verifyAdPlayback("cmp_test",ad),true);
 valid=false;
 await assert.rejects(ctx.verifyAdPlayback("cmp_test",ad),/verificar el archivo/);
 await assert.rejects(ctx.verifyAdPlayback("cmp_test",{...ad,type:"image"}),/verificar el archivo/);
});

test('la recuperación local no publica, no cambia presupuesto ni reemplaza una campaña del servidor',()=>{
 const job={uid:'owner',id:'cmp_test'},draft={ownerUid:'owner',id:'cmp_test',status:'draft',budget:10000,ads:[{id:'ad_test',pendingMediaLocal:true}]};
 const cache=new Map();
 const ctx={campaigns:[],editingId:null,CAMPAIGN_CACHE_KEY:'cache_',writeJSON:(k,v)=>{cache.set(k,JSON.stringify(v));return true},uploadOwnerMatches:j=>j.uid==='owner'};
 runInNewContext(functionSource('function keepLocalDraft(','async function saveCampaign(){'),ctx);
 assert.equal(ctx.checkpointUpload(job,draft),true);
 const saved=JSON.parse(cache.get('cache_owner'))[0];assert.equal(saved.budget,10000);assert.equal(saved.status,'draft');
 assert.equal(job.localDraft,true);assert.equal(ctx.keepLocalDraft(saved,undefined),true);
 assert.equal(ctx.keepLocalDraft(saved,{status:'active',updatedAt:'2000'}),false);
 assert.equal(ctx.checkpointUpload({...job,uid:'other'},draft),false);
 assert.equal(ctx.checkpointUpload(job,{...draft,status:'active'}),false);
 assert.equal(ctx.checkpointUpload(job,draft),true);assert.equal(ctx.campaigns.length,1);
 ctx.campaigns=[{id:job.id,status:'active'}];assert.equal(ctx.checkpointUpload(job,draft),false);
 ctx.campaigns=[];ctx.writeJSON=()=>false;
 assert.equal(ctx.checkpointUpload(job,draft),false);assert.equal(ctx.campaigns.length,0);
});
test('versión de carga obsoleta solo se actualiza con el formulario inactivo y una vez',async()=>{
 const source=readFileSync(new URL('../ads-drive-archive-v1212.js',import.meta.url),'utf8');
 const build=JSON.parse(readFileSync(new URL('../ads-upload-version.json',import.meta.url),'utf8')).build;
 assert.ok(html.includes('name="tf-ads-media-build" content="'+build+'"'));
 const check=async (blocked,query='',touched=false)=>{
  const actions=[],events={};
  const ctx={window:{addEventListener(){},TaskFlowAdsMediaBusy:()=>blocked},document:{currentScript:{src:'https://example.test/upload.js'},visibilityState:'visible',
   addEventListener:(a,b)=>{events[a]=b},querySelector:q=>q.startsWith('meta')?{content:String(touched?build:build-1)}:null},
   location:{href:'https://example.test/ads/'+query,replace:url=>actions.push(url)},URL,setTimeout,clearTimeout,AbortController,
   fetch:async()=>{if(touched)events.input();return Response.json({build:build+1})}};
  runInNewContext(source,ctx);await new Promise(r=>setImmediate(r));return actions;
 };
 assert.equal((await check(false)).length,1);
 assert.equal((await check(true)).length,0);
 assert.equal((await check(false,'?adsMediaBuild='+(build+1))).length,0);
 assert.equal((await check(false,'',true)).length,0);
});

test('tras reabrir un borrador recuperado se vuelve a guardar una sola campaña sin activarla',async()=>{
 const ad={id:'ad_sample',placement:'interaction',_blob:new Blob(['video']),pendingMediaLocal:true};
 const draft={id:'cmp_sample',ownerUid:'owner',status:'draft',budget:10000,ads:[{...ad,_blob:undefined}]};
 let saved,finished;
 const job={id:draft.id,uid:draft.ownerUid,minimized:true};
 const ctx={editingId:draft.id,adDrafts:[ad],mediaSaveBusy:false,campaigns:[{...draft,uploadRecoveryOnly:true}],
  currentUser:{id:'owner'},CAMPAIGN_CACHE_KEY:'cache_',uploadOwnerMatches:()=>true,mediaEditorBusy:()=>false,
  audienceModeValid:()=>true,commitCurrentAd(){},clean:v=>v,$:()=>({value:'Zapatos'}),refreshBudgetImpressions:()=>({requestedImpressions:100}),
  mediaEditorCampaignId:()=>draft.id,campaignDraftFromForm:()=>draft,beginBackgroundUpload:()=>job,setMediaEditorLock(){},msg(){},
  minimizeBackgroundUpload(){},withDeadline:p=>p,storeDraftMedia:async()=>true,assertBackgroundOwner(){},creativeFitsPlacement:()=>true,
  uploadCreative:async(id,a)=>{a._blob=null;a.pendingMediaLocal=false;a.src='https://example.test/video.mp4';a.mediaMeta={driveArchiveId:'receipt'}},
  syncCampaignDoc:async c=>{saved=c;return true},syncPublicCampaign:async c=>assert.equal(c.status,'draft'),writeJSON:()=>true,
  renderAll(){},closeModal(){},toast(){},finishBackgroundUpload:(j,ok)=>finished=ok,console};
 runInNewContext(functionSource('function checkpointUpload(','async function saveCampaign(){')+functionSource('async function saveDraft(){','async function duplicateCampaign('),ctx);
 await ctx.saveDraft();
 assert.equal(finished,true);assert.equal(ctx.campaigns.length,1);assert.equal(saved.id,draft.id);assert.equal(saved.budget,10000);
 assert.equal(saved.status,'draft');assert.equal(saved.ads[0].pendingMediaLocal,false);assert.equal(saved.ads[0].mediaMeta.driveArchiveId,'receipt');
});

test("Resumen, presupuesto y anuncios habilitados excluyen bloqueos y conservan resultados históricos",()=>{
 const overview=readFileSync(new URL("../ads-overview-v8.js",import.meta.url),"utf8");
 const nodes={},owner="owner_test";
 const sample={status:"active",approvalStatus:"approved",ownerUid:owner,budgetType:"daily",budget:10000,placement:"entry",ads:[{id:"ad_test",name:"Video"}]};
 const rows=[{}, {budget:10000000}, {budget:10100}, {status:"paused"}, {approvalStatus:"pending"}, {start:"2099-01-01"},
  {end:"2001-01-01"},{localPendingSync:true},{conflict:true},{missing:true},{},{},{}]
  .map((x,i)=>({...sample,...x,id:"cmp_"+i,name:"Campaña "+i}));
 const context={currentUser:{id:owner},campaignReady:c=>!c.missing,deliveryConflict:c=>c.conflict,
  mediaUnavailable:new Set([owner+"|cmp_10"]),tfAdsInterestInventory:"possible",interestDeliveryWarning:()=>"",
  readBillingState:id=>({cmp_1:{state:"rate_unconfigured",eligible:false},cmp_2:{state:"insufficient_balance",eligible:false},
   cmp_11:{state:"trial",eligible:true,expiresAt:"2000-01-01"},cmp_12:{eligible:false}}[id]||{state:"legacy",eligible:true}),
  document:{getElementById:id=>nodes[id]??={},querySelectorAll:()=>[]},rows,
  metrics:{campaigns:Object.fromEntries(rows.map(c=>[c.id,{impressions:2,clicks:1,byAd:{ad_test:{impressions:2,clicks:1}}}]))}};
 runInNewContext(functionSource("function campaignDeliveryState(","function locationLabel("),context);
 runInNewContext(overview.slice(0,overview.indexOf("function sync(){cards()"))+`
  api={campaigns:rows,campaignHasDelivery,publicationState};data=metrics;cards();analytics();
  globalThis.activeList=active();globalThis.detail=drawActive();globalThis.history=drawImpressions();
 })();`,context);
 assert.equal(context.activeList.length,1);assert.equal(context.activeList[0].id,"cmp_0");
 assert.equal(nodes.tfSummaryActive.textContent,"1");assert.match(nodes.tfSummaryTotal.textContent,/10,000\.00/);
 assert.equal(nodes.tfSummaryImpressions.textContent,"26");assert.equal(nodes.tfSummaryClicks.textContent,"13");
 assert.match(context.detail,/Actualizando autorización/);assert.match(context.detail,/Archivo inaccesible/);
 assert.match(context.history,/Campaña 3/);assert.match(nodes.tfAdsOverviewAnalytics.innerHTML,/Video · Campaña 3/);
});

test("El alta usa GTQ, MXN o USD según el país de registro y confirma la entrega gratuita",()=>{
 const ctx={};
 runInNewContext(functionSource("function countryCurrency(","function prepareBusinessCountries(")+functionSource("function deliveryLaunchResult(","async function confirmLaunchDelivery("),ctx);
 for(const [cc,code] of [["Guatemala","GTQ"],["GT","GTQ"],["México","MXN"],["MX","MXN"],["US","USD"],["ES","USD"]])assert.equal(ctx.countryCurrency(cc),code);
 const c={status:"active",approvalStatus:"approved"},free={state:"complimentary",eligible:true};
 assert.equal(ctx.deliveryLaunchResult(c,free).ready,true);
 assert.match(ctx.deliveryLaunchResult(c,free).message,/sin cobros/);
 assert.equal(ctx.deliveryLaunchResult(c,null).ready,false);
 assert.equal(ctx.deliveryLaunchResult({...c,approvalStatus:"pending"},free).ready,false);
 assert.equal(ctx.deliveryLaunchResult({...c,status:"paused"},free).ready,false);
});

test('El cliente de emergencia solo carga a demanda y puede reintentar una caída sin duplicar scripts',async()=>{
 assert.doesNotMatch(html,/<script[^>]+src=["']https:\/\/taskflow-ads-media\.vercel\.app/);
 const tags=[];
 const ctx={window:{},setTimeout,clearTimeout,document:{createElement(){return {remove(){}}},head:{appendChild(tag){tags.push(tag)}}}};
 runInNewContext(html.slice(html.indexOf('let emergencyUploadClient='),html.indexOf('const confirmedArchiveCopies=')),ctx);
 assert.equal(tags.length,0);
 const a=ctx.loadEmergencyUploadClient(),b=ctx.loadEmergencyUploadClient();
 assert.equal(tags.length,1);assert.equal(a,b);
 tags[0].onerror();await assert.rejects(a,/no disponible/);
 const next=ctx.loadEmergencyUploadClient();
 ctx.window.TaskFlowAdsFileUpload=()=>{};tags[1].onload();
 await next;await ctx.loadEmergencyUploadClient();assert.equal(tags.length,2);
});

test('Drive pendiente de reconexión conserva el identificador del envío y no repite solicitudes',async()=>{
 const key=crypto.randomUUID();
 const sent=[];
 const ctx={window:{},AbortController,setTimeout,clearTimeout,crypto,fetch:async(url,init)=>{
   assert.ok(url.endsWith('/start'));
   const {id}=JSON.parse(init.body);
   sent.push(id);
   return sent.length===1?Response.json({ok:false,code:'DRIVE_RECONNECT'},{status:503}):Response.json({ok:true,complete:true,offset:6,archiveId:key,uploadId:key});
 }};
 ctx.window.TaskFlowDriveQueue={locate:async()=>({id:key,placement:'entry'}),flag:async()=>{}};
 runInNewContext(readFileSync(new URL('../ads-drive-archive-v1212.js',import.meta.url),'utf8'),ctx);
 const input={user:{uid:'owner',getIdToken:async()=>'test'},campaignId:'cmp_test',adId:'ad_test',file:new Blob(['sample'],{type:'image/png'}),placement:'entry'};
 await assert.rejects(ctx.window.TaskFlowAdsDriveArchive(input),/DRIVE_RECONNECT/);
 assert.deepEqual(sent,[key]);
 assert.equal((await ctx.window.TaskFlowAdsDriveArchive(input)).archiveId,key);
 assert.deepEqual(sent,[key,key]);
});
