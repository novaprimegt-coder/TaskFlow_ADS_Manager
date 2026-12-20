import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Script,runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
const server=readFileSync(new URL("../supabase-edge/index.ts",import.meta.url),"utf8");
const migration=readFileSync(new URL("../credits_v12.sql",import.meta.url),"utf8");
const modules=readFileSync(new URL("../../../ads-manager-modules.js",import.meta.url),"utf8");
const wallet=readFileSync(new URL("../../../ads-paypal-wallet.js",import.meta.url),"utf8");
const interfaceHTML=readFileSync(new URL("../../../index.html",import.meta.url),"utf8");
const viewability=readFileSync(new URL("../viewability_v12.sql",import.meta.url),"utf8");
function implementation(overrides={}){
 const sandbox={
  URL,Response,Request,Headers,AbortController,TextEncoder,TextDecoder,Date,
  console:{warn(){}},crypto:webcrypto,Intl,
  setTimeout,clearTimeout,
  createRemoteJWKSet:()=>({}),jwtVerify:async()=>({payload:{}}),
  createClient:()=>({}),Deno:{env:{get:()=>""},serve(){}},...overrides
 };
 const script=server.replace(/^import[^\n]*\n/gm,"")+
  "\n;globalThis.__qa={generalInventory,generalCampaign,generalCreative,creditOnly,accountCredit,creditQuote,interestsForPersonalization,consentedArea,eligibleCandidate,hasUnprovenGoalTargeting,creativePlacementMap,matchingCreativePlacements,eligibleOnPublic,budgetImpressionQuote,interestInventoryState,sync,choose,budgetCurrency,accountCountry,verifiedHashes,budgetProgress,sample,accountAdvertiserStatus,legacyMediaBlocked,deliveryOpen,playbackProfiles,reconcileAdminDelivery,rotationRanks,rotationRank,campaignRotationRank,rotateCreatives,compareRotation,rotationExclusions,orderedRotationCandidates};";
 new Script(script);
 runInNewContext(script,sandbox);
 return sandbox.__qa;
}
test("El servicio real compila y no añade credenciales al navegador",()=>{
 assert.doesNotMatch(server,/console\.log\([^)]*SERVICE_ROLE|fetch\(\s*['"]https?:\/\/[^'"]*paypal/);
 assert.match(server,/jwtVerify\(m\[1\],JWKS/);
 assert.match(server,/taskflow_ads_confirm_creative_selection/);
});
test("Segmentación de intereses estricta: tres ejes en el mismo servidor",()=>{
 const {interestsForPersonalization:canShow}=implementation();
 assert.equal(canShow(["technology"],[],21),false,"Sin afinidades aprendidas no es la audiencia objetivo");
 assert.equal(canShow(["technology"],["sports"],21),false,"Interés distinto rechazado");
 assert.equal(canShow(["technology"],["technology"],21),true,"Interés confirmado aceptado");
 assert.equal(canShow(["sports"],["sports"],17),false,"Nunca segmentar a menores");
 assert.equal(canShow(["sports"],["sports"],null),false,"Sin consentimiento de perfilado");
 assert.equal(canShow([],[],null),true,"Anuncios generales disponibles sin perfilado");
 assert.equal(canShow(["unknown"],["unknown"],25),true===false,"Categorías desconocidas no son segmentables");
});
test("Región solo con permiso explícito, no inferida de la IP",async()=>{
 const {consentedArea:area}=implementation();
 function db(row){
  return {from(table){
   assert.equal(table,"taskflow_ads_audience_optins");
   return {select(){return this},eq(){return this},maybeSingle:async()=>({data:row,error:null})};
  }};
 }
 const none={country:"",region:"",city:"",neighborhood:""};
 assert.deepEqual({...await area(db({area_consent:false,residence_country:"GT",residence_region:"Huehuetenango"}),"qa",21)},none);
 assert.deepEqual({...await area(db({area_consent:true,residence_country:"GT",residence_region:"Huehuetenango"}),"qa",17)},none);
 assert.deepEqual({...await area(db({area_consent:true,residence_country:"GT",residence_region:"Huehuetenango"}),"qa",21)},
  {country:"GT",region:"Huehuetenango",city:"",neighborhood:""});
 assert.deepEqual({...await area(db({area_consent:true,residence_country:"",residence_region:""}),"qa",22)},none);
});
test("Edad y área son filtros obligatorios y no dependen de preferencias",()=>{
 const {eligibleCandidate:candidate}=implementation();
 const row={is_eligible:true,age_min:25,age_max:40,
  country:"GT",region:"Huehuetenango",city:"",neighborhood:""};
 assert.equal(candidate(row,{country:"GT",region:"Huehuetenango",age:29},"2026-12-09"),true);
 assert.equal(candidate(row,{country:"GT",region:"Huehuetenango",age:19},"2026-12-09"),false);
 assert.equal(candidate(row,{country:"GT",region:"Quetzaltenango",age:29},"2026-12-09"),false);
 assert.equal(candidate(row,{country:"GT",region:"Huehuetenango",age:null},"2026-12-09"),false);
 assert.equal(candidate(row,{country:"",region:"",age:29},"2026-12-09"),false);
});
test("Créditos solamente por cobros reales y trazabilidad privada",()=>{
 for(const x of ["SECURITY INVOKER","ENABLE ROW LEVEL SECURITY",
  "REVOKE ALL ON public.taskflow_ads_delivery_credits FROM PUBLIC,anon,authenticated",
  "taskflow_ads_daily_charges","taskflow_ads_delivery_selections","impression_at IS NOT NULL",
  "goal_approved_at IS NOT NULL","ON CONFLICT(credit_key) DO NOTHING",
  "WHERE uid=v.owner_uid AND currency='USD'",
  "taskflow_ads_payment_ledger","delivery_credit",
  "taskflow_ads_reconcile_delivery_credits"])
  assert.ok(migration.includes(x),"Missing "+x);
 assert.doesNotMatch(migration,/SECURITY DEFINER/);
});
test("El anunciante ve las impresiones y el crédito sin inventar precios",()=>{
 assert.match(modules,/deliveryCreditCents/);
 assert.match(modules,/Créditos ADS/);
 assert.match(modules,/meta de impresiones únicamente es contractual después de autorización privada/);
 assert.match(wallet,/Crédito por publicidad no entregada/);
 assert.match(wallet,/delivery_credit/);
 assert.doesNotMatch(migration,/100 impresiones por 1 d[oó]lar|cpm_fixed|Math\.random/);
});

test("No hay falsos conteos instantáneos: un segundo de exposición en servidor",()=>{
 assert.match(viewability,/selected_at>now\(\)-interval '1 second'/);
 assert.match(viewability,/RETURN 'not_viewable'/);
 assert.match(viewability,/RETURN 'duplicate'/);
 assert.match(viewability,/goal_delivered/);
 assert.match(viewability,/REVOKE ALL ON FUNCTION public\.taskflow_ads_confirm_creative_selection/);
});
test("Una sola pantalla reúne edad, lugar e intereses y elimina radios no disponibles",()=>{
 assert.match(interfaceHTML,/id="ageMin"/);
 assert.match(interfaceHTML,/id="ageMax"/);
 assert.match(interfaceHTML,/id="country"/);
 assert.match(interfaceHTML,/id="region"/);
 assert.match(interfaceHTML,/id="tfAdsInterestChoices"/);
 assert.match(interfaceHTML,/no se atribuye una coincidencia/);
 assert.match(interfaceHTML,/id="tfAdsLegacyRadius" hidden/);
 assert.doesNotMatch(interfaceHTML,/value="10" disabled>10 km · no disponible/);
 assert.match(interfaceHTML,/id="budgetAmount" min="1" step="0\.01" type="number" value="10"/);
 assert.match(interfaceHTML,/10 es el importe inicial sugerido/);
});

test("El presupuesto inicial real coincide con Q10 y las campañas antiguas conservan su importe",()=>{
 assert.match(interfaceHTML,/\$\('budgetAmount'\)\.value=\$\('budgetAmount'\)\.defaultValue/);
 assert.doesNotMatch(interfaceHTML,/\$\('budgetAmount'\)\.value=75/);
 assert.match(interfaceHTML,/\$\('budgetAmount'\)\.value=String\(c\.budget\|\|0\)/);
});
test("Los radios desaparecen para campañas nuevas sin cambiar automáticamente los antiguos",()=>{
 const field={hidden:false,style:{}};
 const select={options:[],value:"",replaceChildren(...options){this.options=options},add(option){this.options.push(option)}};
 const sandbox={$:id=>id==="radius"?select:field,Option:class {constructor(text,value){this.text=text;this.value=value}}};
 const source=interfaceHTML.match(/function setLegacyCampaignRadius\(value\)\{[\s\S]*?\n\}/)[0];
 runInNewContext(source+";setLegacyCampaignRadius(0);",sandbox);
 assert.equal(field.hidden,true);assert.equal(select.value,"0");assert.equal(select.options.length,1);
 runInNewContext("setLegacyCampaignRadius(25);",sandbox);
 assert.equal(field.hidden,false);assert.equal(select.value,"25");assert.equal(select.options.length,2);
 assert.equal(select.options[1].value,"25");
 runInNewContext("setLegacyCampaignRadius(0);",sandbox);
 assert.equal(field.hidden,true);assert.equal(select.options.length,1);
 assert.match(interfaceHTML,/setLegacyCampaignRadius\(c\.radius\)/);
 assert.match(interfaceHTML,/setLegacyCampaignRadius\(0\);setCampaignInterests/);
});
test("No contratar impresiones con inventario de otra audiencia",()=>{
 const {hasUnprovenGoalTargeting:unproven}=implementation();
 const broad={ageMin:18,ageMax:65,radius:0,country:"GT",interestTopics:[]};
 assert.equal(unproven(broad),false);
 for(const change of [{ageMin:25},{ageMax:50},{radius:10},{region:"Huehuetenango"},{city:"Aguacatán"},{neighborhood:"Centro"},{interestTopics:["technology"]},{interestTopics:"technology"}])
  assert.equal(unproven({...broad,...change}),true,JSON.stringify(change));
 assert.match(server,/if\(hasUnprovenGoalTargeting\(owner\)\)/);
 assert.match(server,/if\(hasUnprovenGoalTargeting\(pub\)\)/);
});

test("formatos independientes, campañas históricas y correspondencia privada/pública",()=>{
 const {creativePlacementMap:map,matchingCreativePlacements:match,eligibleOnPublic:eligible}=implementation();
 const legacy={campaignId:"cmp_1",status:"active",approvalStatus:"approved",placement:"banner",ads:[{id:"ad_1"}]};
 assert.equal(map(legacy).ad_1,"banner");
 const mixed={...legacy,ads:[{id:"ad_1",placement:"banner"},{id:"ad_2",placement:"entry"},{id:"ad_3",placement:"interaction"}]};
 for(const p of ["banner","entry","interaction"])assert.equal(eligible(mixed,"cmp_1",p),true);
 assert.equal(eligible(legacy,"cmp_1","entry"),false);
 assert.equal(match(mixed,{...mixed,ads:[{id:"ad_1",placement:"entry"}]}),null);
 assert.equal(match(mixed,mixed).ad_3,"interaction");
 assert.match(interfaceHTML,/id="adPlacement"/);
 assert.match(interfaceHTML,/await uploadCreative\(id,a,a\.placement\)/);
 assert.match(server,/delivery_placements:deliveryPlacements/);
});

test("presupuesto calcula impresiones de forma idéntica en cliente y servidor",()=>{
 const client={window:{}};
 runInNewContext(readFileSync(new URL("../../../ads-impression-quote-v12-5.js",import.meta.url),"utf8"),client);
 const quote=client.window.TaskFlowADSQuote,serverQuote=implementation().budgetImpressionQuote;
 for(const args of [[1,"total","2026-12-10","2026-12-12"],[10,"daily","2026-12-10","2026-12-12"],[10,"daily","2026-12-10",""],[2.37,"total","",""],[10000000,"daily","2026-12-10","2026-12-12"],[0,"total","",""],[1.234,"total","",""]])assert.deepEqual({...quote.quote(...args)},{...serverQuote(...args)});
 assert.equal(quote.quote(1,"total","","").target,20);
 assert.equal(quote.quote(10,"daily","2026-12-10","2026-12-12").target,600);
 assert.equal(quote.quote(10,"daily","2026-12-10","").unit,200);
 assert.equal(quote.quote(10,"daily","2026-12-10","").target,0);
 assert.equal(quote.fields({budget:10,budgetType:"total",start:"",end:"",requestedImpressions:17},10,"total","","").requestedImpressions,17);
 assert.equal(quote.fields({budget:10,budgetType:"total",requestedImpressions:17},20,"total","","").requestedImpressions,400);
 assert.match(server,/owner\.impressionPricingVersion===1\?budgetImpressionQuote/);
 assert.match(interfaceHTML,/id="requestedImpressions" type="hidden"/);
 assert.doesNotMatch(modules,/data-tf-impression-request=/);
});

test("el estado activo distingue aprobación, elegibilidad privada y fechas",()=>{
 const start=interfaceHTML.indexOf("function campaignDeliveryState("),end=interfaceHTML.indexOf("function publicationState(",start);
 const ctx={campaignReady:c=>c.ready!==false,deliveryConflict:()=>'',interestDeliveryWarning:()=>'',Date};
 runInNewContext(interfaceHTML.slice(start,end),ctx);
 const c={status:"active",approvalStatus:"approved",start:"2026-12-10"};
 const trial={state:"trial",eligible:true,expiresAt:"2099-01-01T00:00:00Z"};
 assert.match(ctx.campaignDeliveryState(c,trial,"2026-12-10"),/^Activa · entrega habilitada/);
 assert.match(ctx.campaignDeliveryState(c,{...trial,eligible:false},"2026-12-10"),/bloqueada por el servidor/);
 assert.match(ctx.campaignDeliveryState({...c,approvalStatus:"pending"},trial,"2026-12-10"),/pendiente/);
 assert.match(ctx.campaignDeliveryState({...c,start:"2026-12-11"},trial,"2026-12-10"),/Programada/);
 assert.match(ctx.campaignDeliveryState({...c,end:"2026-12-09"},trial,"2026-12-10"),/Finalizada/);
 assert.match(ctx.campaignDeliveryState(c,null,"2026-12-10"),/confirmando/);
 assert.match(interfaceHTML,/if\(deliveryChanged\)queueMicrotask/);
});

test("el inventario vacío no se presenta como entrega efectiva y nunca elimina los intereses",async()=>{
 const {interestInventoryState:inventory}=implementation();
 function db(count,error=null){
  return {from(table){assert.equal(table,"taskflow_ads_interest_scores");return {
   select(fields,opts){assert.equal(opts.head,true);assert.equal(opts.count,"exact");assert.match(fields,/!inner/);return this},
   in(){return this},gte(){return this},eq(){return this},then(resolve){resolve({count,error})}
  }}};
 }
 assert.equal(await inventory(db(0)),"empty");
 assert.equal(await inventory(db(2)),"possible");
 assert.equal(await inventory(db(null,{})),"unknown");
 const start=interfaceHTML.indexOf("function interestDeliveryWarning("),end=interfaceHTML.indexOf("function refreshInterestAvailability(",start);
 const ctx={campaignReady:()=>true,deliveryConflict:()=>'',Date};
 runInNewContext(interfaceHTML.slice(start,end),ctx);
 const a=interfaceHTML.indexOf("function campaignDeliveryState("),b=interfaceHTML.indexOf("function publicationState(",a);
 runInNewContext(interfaceHTML.slice(a,b),ctx);
 const c={status:"active",approvalStatus:"approved",interestTopics:["technology"]};
 const commercial={eligible:true,state:"trial",expiresAt:"2099-01-01"};
 assert.match(ctx.campaignDeliveryState(c,commercial,"2026-12-10","empty"),/Sin audiencia por intereses disponible/);
 assert.equal(c.interestTopics.length,1);
 assert.match(ctx.campaignDeliveryState({...c,interestTopics:[]},commercial,"2026-12-10","empty"),/entrega habilitada/);
 assert.match(interfaceHTML,/await window\.TaskFlowADSDialogs\.confirm\('Quitar los intereses/);
});
test("motor real: campaña general elegible selecciona el anuncio; cuatro intereses sin consentimiento no lo seleccionan",async()=>{
 const id="cmp_qa",ad="ad_qa",token="a5b682d1-16bc-4949-98ff-2bc3ad1bb171";
 const row={campaign_id:id,placement:"entry",delivery_placements:["entry"],creative_placements:{[ad]:"entry"},country:"ALL",region:"",city:"",neighborhood:"",age_min:18,age_max:65,start_date:"2026-01-01",end_date:null,budget_cents:1000000,budget_type:"daily",delivery_strategy:"balanced",frequency_cap:3,budget_distribution:"system",creative_ids:[ad],is_eligible:true,goal_suspended:false,impression_goal:0,billing_state:"trial",billing_trial_expires_at:"2099-01-01T00:00:00Z"};
 let target=["technology","food","sports","culture"],registered=0;
 const encode=v=>typeof v==="string"?{stringValue:v}:typeof v==="number"?{integerValue:String(v)}:Array.isArray(v)?{arrayValue:{values:v.map(encode)}}:{mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,v])=>[k,encode(v)]))}};
 const {choose}=implementation({jwtVerify:async()=>({payload:{sub:"viewer_test"}}),fetch:async()=>new Response(JSON.stringify({fields:Object.fromEntries(Object.entries({campaignId:id,status:"active",approvalStatus:"approved",placement:"entry",country:"ALL",ageMin:18,ageMax:65,start:"2026-01-01",interestTopics:target,ownerUid:"private",budget:100,ads:[{id:ad,placement:"entry",width:2160,src:"https://qa.invalid/media",internal:"hidden"}]}).map(([k,v])=>[k,encode(v)]))}),{status:200})});
 const db={from(table){
  const result=table==="taskflow_ads_user_profiles"?{data:{declared_age:22,profiling_consent:false},error:null}:table==="taskflow_ads_delivery_campaigns"?{data:[row],error:null}:table==="taskflow_ads_creative_codes"?{data:{ad_code:"123456"},error:null}:{data:[],error:null};
  return {select(){return this},eq(){return this},or(){return this},order(){return this},in(){return this},not(){return this},limit(){return this},maybeSingle:async()=>result,then(resolve){resolve(result)}}
 },async rpc(name){if(name==="taskflow_ads_register_international_selection"){registered++;return {data:token,error:null}}return {data:[],error:null}}};
 const request=()=>new Request("https://example.test/choose",{method:"POST",headers:{Authorization:"Bearer qa"},body:JSON.stringify({placement:"entry",slot:"entry",sessionId:token})});
 assert.equal((await choose(request(),db)).campaignId,null);assert.equal(registered,0);
 target=[];const result=await choose(request(),db);
 assert.equal(result.campaignId,id);assert.equal(result.adId,ad);assert.equal(result.selectionToken,token);assert.equal(registered,1);
 assert.equal(result.piece,undefined);
 const resolved=await choose(new Request("https://example.test/choose",{method:"POST",headers:{Authorization:"Bearer qa"},body:JSON.stringify({placement:"entry",slot:"entry",sessionId:token,resolveCreative:true})}),db);
 assert.equal(resolved.piece.ads.length,1);
 assert.equal(resolved.piece.ads[0].src,"https://qa.invalid/media");
 assert.equal(resolved.piece.ownerUid,undefined);assert.equal(resolved.piece.ads[0].internal,undefined);assert.equal(resolved.piece.budget,undefined);
});

test("Para todos es el modo inicial y no altera intereses históricos al editar",()=>{
 assert.match(interfaceHTML,/id="tfAdsAudienceAll"[^>]*value="all" checked/);
 assert.match(interfaceHTML,/id="tfAdsAudienceSpecific"[^>]*value="interests"/);
 assert.match(interfaceHTML,/id="tfAdsInterestChoices"[^>]* hidden/);
 assert.match(interfaceHTML,/setLegacyCampaignRadius\(0\);setCampaignInterests\(\)/);
 assert.match(interfaceHTML,/editingId=id;mediaDraftId=id;objective=c\.objective\|\|'awareness';setCampaignInterests\(c\.interestTopics\)/);
 assert.match(interfaceHTML,/interestTopics:readCampaignInterests\(\),country:/);
 assert.match(interfaceHTML,/preferred\.country\|\|'ALL'/);
 assert.match(interfaceHTML,/if\(!audienceModeValid\(\)\)/);
 const fields={tfAdsAudienceAll:{checked:true},tfAdsAudienceSpecific:{checked:false},tfAdsInterestChoices:{children:[],replaceChildren(){this.children=[]},append(n){this.children.push(n)}}};
 const context={$:id=>fields[id],qa:()=>fields.tfAdsInterestChoices.children.map(n=>n.children[0]).filter(n=>n.checked),TF_AD_INTERESTS:{technology:"Tecnología",food:"Comida"},TF_AD_DELIVERY_TOPICS:new Set(["technology","food"]),refreshInterestAvailability:()=>{},document:{createElement:()=>({children:[],append(...x){this.children.push(...x)}}),createTextNode:x=>x}};
 const start=interfaceHTML.indexOf("function normalizeInterests("),end=interfaceHTML.indexOf("let tfAdsInterestInventory",start);
 const a=interfaceHTML.indexOf("function setCampaignInterests("),z=interfaceHTML.indexOf("const GEO_INVENTORY_URL",a);
 const u=interfaceHTML.indexOf("function audienceModeValid("),v=interfaceHTML.indexOf("async function selectGeneralAudience(",u);
 runInNewContext(interfaceHTML.slice(start,end)+interfaceHTML.slice(a,z)+interfaceHTML.slice(u,v),context);
 context.setCampaignInterests();assert.equal(fields.tfAdsAudienceAll.checked,true);assert.equal(context.readCampaignInterests().length,0);
 context.setCampaignInterests(["technology","food"]);assert.equal(fields.tfAdsAudienceSpecific.checked,true);assert.equal(context.readCampaignInterests().length,2);
 fields.tfAdsInterestChoices.children.forEach(n=>n.children[0].checked=false);assert.equal(context.audienceModeValid(),false);
 context.setCampaignInterests([]);assert.equal(context.audienceModeValid(),true);
 assert.equal(implementation().interestsForPersonalization([],[],null),true);
 assert.equal(implementation().interestsForPersonalization(["technology"],[],null),false);
});


test("V12.20: rotar creativos reales sin cambiar códigos ni elegibilidad",()=>{
 const {rotationRanks,rotationRank,campaignRotationRank,rotateCreatives,compareRotation}=implementation();
 const a={id:"ad_one",width:2160},b={id:"ad_two",width:1080},c={id:"ad_three",width:2160};
 const ranks=rotationRanks(["cmp_one|ad_one","invalid"],[{campaign_id:"cmp_one",creative_id:"ad_two",placement:"entry",impression_at:"2026-12-10T10:00:00Z"}],"entry");
 assert.equal(rotateCreatives([a,b,c],[a,c],0,"cmp_one",ranks)[0].id,"ad_three");
 assert.equal(rotateCreatives([a,b],[a],0,"cmp_one",ranks)[0].id,"ad_two");
 assert.equal(rotateCreatives([a],[a],0,"cmp_one",ranks)[0].id,"ad_one");
 assert.equal(rotationRank(ranks,"cmp_other","ad_two"),Infinity);
 const pool=[{campaign_id:"cmp_one",creative_ids:["ad_one"],placement:"entry"},{campaign_id:"cmp_two",creative_ids:["ad_two"],placement:"entry"}];
 assert.equal(pool.sort((x,y)=>compareRotation(campaignRotationRank(x,"entry",ranks),campaignRotationRank(y,"entry",ranks)))[0].campaign_id,"cmp_two");
 assert.equal(ranks.has("invalid"),false);
});

test("V12.21: exclusión estricta, sin repetición si se agotan los anuncios",()=>{
 const {rotationRanks,rotationExclusions,orderedRotationCandidates}=implementation();
 const pool=[{campaign_id:"cmp_one",creative_ids:["ad_one","ad_two"],placement:"entry"},{campaign_id:"cmp_two",creative_ids:["ad_three"],placement:"entry"}];
 const recent=[{campaign_id:"cmp_one",creative_id:"ad_one",placement:"entry",slot:"entry",impression_at:"2026-12-10T10:00:00Z"}];
 const ranks=rotationRanks(["cmp_one|ad_two"],recent,"entry");
 const excluded=rotationExclusions(["cmp_one|ad_one"],recent,"entry","entry");
 assert.equal(orderedRotationCandidates(pool,"entry",ranks,excluded).map(x=>x.id).join(","),"ad_three,ad_two");
 assert.equal(orderedRotationCandidates([pool[0]],"entry",ranks,new Set(["cmp_one|ad_one","cmp_one|ad_two"])).length,0);
 assert.equal(rotationExclusions(["bad"],[],"entry","entry").size,0);
});

test("Se priorizan alternativas y se recupera el único anuncio después de un minuto",()=>{
 const {rotationRanks,rotationExclusions,orderedRotationCandidates}=implementation();
 const recent=[{placement:"entry",slot:"entry",campaign_id:"cmp_one",creative_id:"ad_one",impression_at:new Date(Date.now()-62000).toISOString()}];
 const pool=[{campaign_id:"cmp_one",creative_ids:["ad_one","ad_two"],placement:"entry"}];
 const ranks=rotationRanks([],recent,"entry");
 const excluded=rotationExclusions([],recent,"entry","entry");
 assert.equal(excluded.size,0);
 assert.equal(orderedRotationCandidates(pool,"entry",ranks,excluded).map(x=>x.id).join(","),"ad_two,ad_one");
 recent[0].impression_at=new Date().toISOString();
 assert.equal(rotationExclusions([],recent,"entry","entry").has("cmp_one|ad_one"),true);
});

test("Validación privada de copias Full HD sin revelar rutas ni identificadores privados",async()=>{
 const {playbackProfiles}=implementation();
 const ad={id:"ad_test",type:"video",src:"https://example.test/clip.mp4",duration:30};
 const row={original_src:ad.src,width:1080,height:1920,duration:30.1,byte_size:5000000};
 const db={from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:row})})};
 let profiles=await playbackProfiles(db,"cmp_test",ad);
 assert.deepEqual(Object.keys(profiles).sort(),["hq","light","sourceHash"]);
 assert.equal(profiles.hq,5000000);assert.equal(profiles.light,5000000);
 const adaptive={from:table=>({...db.from(),maybeSingle:async()=>({data:{...row,byte_size:table.endsWith("low_v1")?2000000:5000000}})})};
 assert.equal((await playbackProfiles(adaptive,"cmp_test",ad)).compact,2000000);
 for(const change of [{original_src:"otro"},{height:1280},{width:720},{duration:40},{byte_size:0}]){
  const saved={...row};Object.assign(row,change);
  profiles=await playbackProfiles(db,"cmp_test",ad);
  assert.equal(profiles.hq,0);assert.equal(profiles.light,0);Object.assign(row,saved);
 }
});

test("La revisión administrativa continúa por anunciante y campaña sin omitir documentos",async()=>{
 const base="projects/taskflow-b0ece/databases/(default)/documents/users/";
 const docs=Array.from({length:25},(_,i)=>({document:{name:base+"owner"+String(i).padStart(2,"0")+"/adsCampaigns/cmp_test",fields:{status:{stringValue:"draft"}}}}));
 const {reconcileAdminDelivery}=implementation({jwtVerify:async()=>({payload:{sub:"reviewer",taskflowAdsAdmin:true}}),
  fetch:async(_,options)=>{
   const {structuredQuery:q}=JSON.parse(options.body);
   if(q.startAt){assert.equal(q.startAt.before,false);assert.equal(q.startAt.values[0].referenceValue,docs[23].document.name);return Response.json(docs.slice(24))}
   return Response.json(docs);
  }});
 const run=after=>reconcileAdminDelivery(new Request("https://example.test/sync/admin",{method:"POST",headers:{Authorization:"Bearer test"},body:JSON.stringify({after})}),{});
 const first=await run("");
 assert.equal(first.examined,24);assert.ok(first.next);
 const second=await run(first.next);
 assert.equal(second.examined,1);assert.equal(second.next,"");
 await assert.rejects(run("bad cursor"),/BAD_INPUT/);
});

test("Una campaña tras las primeras 180 compite, sin saltar límites, edad ni aprobación",async()=>{
 const target="cmp_201",creative="ad_201",token="a5b682d1-16bc-4949-98ff-2bc3ad1bb171";
 const records=Array.from({length:201},(_,index)=>({campaign_id:"cmp_"+String(index+1).padStart(3,"0"),creative_ids:[creative],
  placement:"entry",is_eligible:true,age_min:18,age_max:index<200?25:65,country:"ALL",budget_type:"daily",budget_cents:100,frequency_cap:1,billing_state:"legacy"}));
 let approval="approved",history=[],registered=0;
 const {choose}=implementation({jwtVerify:async()=>({payload:{sub:"viewer_test"}}),fetch:async url=>{
  assert.ok(url.endsWith("/"+target));
  return Response.json({fields:{campaignId:{stringValue:target},status:{stringValue:"active"},approvalStatus:{stringValue:approval},
   placement:{stringValue:"entry"},ads:{arrayValue:{values:[{mapValue:{fields:{id:{stringValue:creative}}}}]}}}});
 }});
 const db={from(name){
  let after="",limit=1000;
  const result=()=>name==="taskflow_ads_user_profiles"?{declared_age:30,profiling_consent:false}:name==="taskflow_ads_delivery_campaigns"?records.filter(x=>x.campaign_id>after).slice(0,limit):
   name==="taskflow_ads_creative_codes"?{ad_code:"123456"}:name==="taskflow_ads_delivery_selections"?history:[];
  return {select(){return this},eq(){return this},or(){return this},in(){return this},not(){return this},order(){return this},gt(k,v){after=v;return this},limit(n){limit=n;return this},
   maybeSingle:async()=>({data:result()}),then(resolve){resolve({data:result()})}};
 },async rpc(name){if(name==="taskflow_ads_register_international_selection"){registered++;return {data:token}}return {data:[]}}};
 const run=()=>choose(new Request("https://example.test/choose",{method:"POST",headers:{Authorization:"Bearer qa"},body:JSON.stringify({placement:"entry",slot:"entry",sessionId:token})}),db);
 assert.equal((await run()).campaignId,target);
 history=[{campaign_id:target,creative_id:creative,impression_at:new Date(Date.now()-120000).toISOString(),placement:"entry",slot:"entry"}];
 assert.equal((await run()).campaignId,null);
 history=[];approval="pending";
 assert.equal((await run()).campaignId,null);assert.equal(registered,1);
});

test("Registro de dos anunciantes sin cruzar sus permisos ni afirmar entrega sin autorización",async()=>{
 const encode=v=>typeof v==="string"?{stringValue:v}:typeof v==="number"?{integerValue:String(v)}:Array.isArray(v)?{arrayValue:{values:v.map(encode)}}:{mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,v])=>[k,encode(v)]))}};
 let actor="owner_one",authorized=true;
 const saved=[];
 const {sync}=implementation({jwtVerify:async()=>({payload:{sub:actor}}),fetch:async url=>{
  const id=url.split("/").pop(),owned=url.includes("/users/");
  if(owned)assert.ok(url.includes("/users/"+actor+"/"));
  if(url.endsWith('/business'))return Response.json(encode({ownerUid:actor,businessName:'Prueba',country:'GT'}).mapValue);
  const common={campaignId:id,status:"active",approvalStatus:"approved",placement:"entry",country:"ALL",ads:[{id:"ad_entry",placement:"entry"},{id:"ad_touch",placement:"interaction"}]};
  return Response.json(encode(owned?{...common,ownerUid:actor,budget:10000,budgetType:"daily"}:common).mapValue);
 }});
 const db={from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:null}),upsert:async item=>{saved.push(item);return {}}}),
  async rpc(name,args){
   if(name==="taskflow_ads_account_country")return {data:'GT'};
   if(name==="taskflow_ads_welcome_credit")return {data:{currency:'GTQ',initial_minor:500000,balance_minor:500000}};
   if(name==="taskflow_ads_enroll_advertiser")return {data:"2026-12-10"};
   if(name==="taskflow_ads_assign_creative_codes")return {data:[]};
   assert.equal(name,"taskflow_ads_bill_campaign");assert.equal(args.p_owner_uid,actor);
   assert.equal(args.p_owner_enabled,true);
   return {data:[{eligible:authorized,billing_state:authorized?"trial":"rate_unconfigured"}]};
  }};
 const run=(campaignId,ownerUid)=>sync(new Request("https://example.test/sync",{method:"POST",headers:{Authorization:"Bearer test"},body:JSON.stringify({campaignId,ownerUid})}),db);
 assert.equal((await run("cmp_one")).eligible,true);
 actor="owner_two";authorized=false;
 await assert.rejects(run("cmp_one","owner_one"),/NO_ACCESS/);
 const r=await run("cmp_two");
 assert.equal(r.ok,true);assert.equal(r.eligible,false);
 assert.deepEqual(saved.map(v=>v.owner_uid),["owner_one","owner_two"]);
 assert.deepEqual(saved.map(v=>v.budget_cents),[1000000,1000000]);
 for(const r of saved)assert.equal(r.delivery_placements.join(","),"entry,interaction");
});

test("Estado privado completo por propietario con 1,021 campañas y más de mil códigos",async()=>{
 const rows=Array.from({length:1021},(_,i)=>({campaign_id:"cmp_"+String(i).padStart(4,"0"),is_eligible:true,budget_type:"daily",budget_cents:100,billing_state:"legacy"}));
 const codes=rows.flatMap((row,i)=>Array.from({length:i<40?13:1},(_,j)=>({campaign_id:row.campaign_id,creative_id:"ad_"+j,ad_code:String(100000+i*13+j)})));
 let pages=0;
 const db={from(name){
  let after="",size=0,ids,owner;
  return {select(){return this},eq(k,v){if(k==="owner_uid")owner=v;return this},
   in(k,v){ids=v;return this},order(){return this},limit(n){size=n;return this},gt(k,v){after=v;return this},
   maybeSingle:async()=>({data:name==="taskflow_ads_promo_accounts"?{currency:"GTQ",initial_minor:500000,balance_minor:498525}:null}),then(resolve){
    if(name==="taskflow_ads_delivery_campaigns"){
     assert.equal(owner,"owner_test");pages++;
     resolve({data:rows.filter(c=>c.campaign_id>after).slice(0,size)});
    }else{
     assert.equal(name,"taskflow_ads_creative_codes");assert.ok(ids.length<=40);
     resolve({data:codes.filter(c=>ids.includes(c.campaign_id)&&c.ad_code>after).slice(0,size)});
    }
   }};
 }};
 const {accountAdvertiserStatus}=implementation({jwtVerify:async()=>({payload:{sub:"owner_test"}})});
 const result=await accountAdvertiserStatus(new Request("https://example.test/account/status",{headers:{Authorization:"Bearer qa"}}),db);
 assert.equal(result.credit.balanceMinor,498525);assert.equal(result.credit.priceMinor,5);
 assert.equal(pages,11);assert.equal(result.campaigns.length,rows.length);
 assert.equal(result.adCodes.length,codes.length);assert.equal(new Set(result.adCodes.map(c=>c.ad_code)).size,codes.length);
 assert.equal(result.adCodes.at(-1).campaign_id,rows.at(-1).campaign_id);
 assert.ok(result.campaigns.every(c=>c.is_eligible&&!("budget_cents" in c)));
});

test("El estado y la selección coinciden al vencer la prueba, el pago en Guatemala o la meta",()=>{
 const {deliveryOpen}=implementation(),day="2026-12-14";
 const row={is_eligible:true,budget_type:"daily",billing_state:"paid",billing_last_checked_at:"2026-12-15T05:59:59Z"};
 assert.equal(deliveryOpen(row,day),true);
 for(const changes of [{is_eligible:false},{billing_state:"rate_unconfigured"},{billing_state:"trial"},{billing_state:"trial",billing_trial_expires_at:"2000-01-01"},
  {billing_last_checked_at:"2026-12-15T06:00:00Z"},{start_date:"2026-12-15"},{end_date:"2026-12-13"},{goal_suspended:true},{impression_goal:10,goal_delivered:10}])
  assert.equal(deliveryOpen({...row,...changes},day),false,JSON.stringify(changes));
});

test("La comprobación de archivos solo consulta el almacén anterior y distingue cortes temporales",async()=>{
 let calls=0;
 const base="https://kt6bgw5amx9a1vij.public.blob.vercel-storage.com/ads/media/";
 const {legacyMediaBlocked}=implementation({fetch:async(url,opts)=>{
  calls++;assert.equal(opts.method,"HEAD");assert.equal(opts.redirect,"error");assert.equal(opts.credentials,"omit");
  return new Response(null,{status:url.endsWith("gone")?410:503});
 }});
 for(const src of ["https://example.test/ads/media/gone",base+"../../other",base.replace(".com/",".com.example/")+"gone"])
  assert.equal(await legacyMediaBlocked(src),false);
 assert.equal(calls,0);assert.equal(await legacyMediaBlocked(base+"gone"),true);
 assert.equal(await legacyMediaBlocked(base+"gone"),true);assert.equal(calls,1);
 assert.equal(await legacyMediaBlocked(base+"slow"),false);assert.equal(await legacyMediaBlocked(base+"slow"),false);
 assert.equal(calls,3);
});

test("El archivo con 403 cede el turno antes de reservar y un código ausente tampoco cuenta",async()=>{
 const id="cmp_one",token="a5b682d1-16bc-4949-98ff-2bc3ad1bb171";
 const row={campaign_id:id,creative_ids:["ad_bad","ad_ok"],placement:"banner",is_eligible:true,age_min:18,age_max:65,country:"ALL",budget_type:"daily",budget_cents:100,billing_state:"legacy"};
 let probes=0,code="123456";const reserved=[];
 const {choose}=implementation({jwtVerify:async()=>({payload:{sub:"viewer_test"}}),fetch:async(url,opts)=>{
  if(opts.method==="HEAD"){probes++;return new Response(null,{status:403})}
  const ad=(id,src)=>({mapValue:{fields:{id:{stringValue:id},type:{stringValue:"gif"},src:{stringValue:src}}}});
  return Response.json({fields:{campaignId:{stringValue:id},status:{stringValue:"active"},approvalStatus:{stringValue:"approved"},
   placement:{stringValue:"banner"},ads:{arrayValue:{values:[ad("ad_bad","https://kt6bgw5amx9a1vij.public.blob.vercel-storage.com/ads/media/old.gif"),ad("ad_ok","https://example.test/new.gif")]}}}});
 }});
 const db={from(name){
  const result=name==="taskflow_ads_user_profiles"?{declared_age:30,profiling_consent:false}:name==="taskflow_ads_delivery_campaigns"?[row]:
   name==="taskflow_ads_creative_codes"?{ad_code:code}:[];
  return {select(){return this},eq(){return this},or(){return this},in(){return this},not(){return this},order(){return this},limit(){return this},
   maybeSingle:async()=>({data:result}),then(resolve){resolve({data:result})}};
 },async rpc(name,args){if(name==="taskflow_ads_register_international_selection"){reserved.push(args.p_creative_id);return {data:token}}return {data:[]}}};
 const run=()=>choose(new Request("https://example.test/choose",{method:"POST",headers:{Authorization:"Bearer qa"},body:JSON.stringify({placement:"banner",slot:"banner_one",sessionId:token,recentCreativeKeys:["cmp_one|ad_ok"]})}),db);
 assert.equal((await run()).adId,"ad_ok");assert.equal(probes,1);
 code="";assert.equal((await run()).campaignId,null);assert.deepEqual(reserved,["ad_ok"]);
});

test("El país registrado fija la moneda sin consultar la audiencia al cambiar de ubicación",async()=>{
 const {budgetCurrency,accountCountry}=implementation();
 for(const [country,code] of [["GT","GTQ"],["Guatemala","GTQ"],["MX","MXN"],["México","MXN"],["US","USD"],["AR","USD"],["ZZ","USD"]])assert.equal(budgetCurrency(country),code);
 const db={from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:{registration_country:"MX"}})})};
 assert.equal(await accountCountry(db,"test_owner","test"),"MX");
});
test("El presupuesto limita las impresiones gratuitas por día o por campaña completa",()=>{
 const {deliveryOpen,budgetProgress}=implementation(),day="2026-12-14";
 const row={is_eligible:true,billing_state:"complimentary",budget_type:"daily",budget_cents:200,counted_day:day,counted_daily:40,counted_total:45,start_date:"2026-11-15",end_date:"2027-01-01"};
 assert.equal(budgetProgress(row,day).limit,40);
 assert.equal(deliveryOpen(row,day),false);
 assert.equal(deliveryOpen(row,"2026-12-15"),true);
 assert.equal(deliveryOpen({...row,budget_type:"total"},"2026-12-15"),false);
 for(const patch of [{goal_suspended:true},{is_eligible:false},{impression_goal:2,goal_delivered:2},{end_date:"2026-12-14"}])assert.equal(deliveryOpen({...row,...patch},"2026-12-15"),false);
});
test("La rotación distingue dos códigos que comparten el mismo archivo verificado",async()=>{
 const {verifiedHashes,rotationRanks,orderedRotationCandidates}=implementation();
 const id="6db2f786-c355-4730-9438-512fcf1c8888",content_sha256="a".repeat(64);
 const db={from:()=>({select(){return this},eq(){return this},in:async()=>({data:[{id,content_sha256}]})})};
 const hashes=await verifiedHashes(db,"owner",["ad_one","ad_two"].map(idAd=>({id:idAd,mediaMeta:{driveArchiveId:id}})));
 assert.equal(hashes.ad_one,content_sha256);assert.equal(hashes.ad_two,content_sha256);
 const pool=["one","two","three"].map(key=>({campaign_id:"cmp_"+key,creative_ids:["ad_"+key],placement:"entry",creative_hashes:hashes}));
 const ranks=rotationRanks(["cmp_one|ad_one"],[],"entry");
 assert.equal(orderedRotationCandidates(pool,"entry",ranks,new Set()).map(x=>x.id).join(","),"ad_three,ad_two,ad_one");
});

test("El crédito promocional usa el país registrado y no vuelve a concederse al iniciar sesión",async()=>{
 let grants=0,quotes=0;
 const {accountCredit}=implementation({fetch:async url=>{
  assert.equal(url,'https://open.er-api.com/v6/latest/USD');quotes++;
  return Response.json({result:'success',base_code:'USD',time_last_update_unix:Math.floor(Date.now()/1000),rates:{GTQ:8,MXN:20}});
 }});
 for(const [cc,currency,amount] of [['GT','GTQ',500000],['US','USD',62500],['MX','MXN',1250000],['CO','USD',62500]]){
  let saved=null;
  const db={from(table){let filtered=false;return {select(){return this},eq(){filtered=true;return this},not(){return this},order(){return this},limit(){return this},
   maybeSingle:async()=>({data:table==='taskflow_ads_advertiser_enrollment'?{registration_country:cc}:filtered?saved:null})}},
   async rpc(fn,p){assert.equal(fn,'taskflow_ads_welcome_credit');assert.equal(p.p_uid,'owner');
    grants++;assert.equal(p.p_gtq,cc==='GT'?null:8);assert.equal(p.p_mxn,cc==='GT'?null:20);
    saved={currency,initial_minor:amount,balance_minor:amount};return {data:saved}}};
  const grant=await accountCredit(db,'owner','session');
  assert.equal(grant.initialMinor,amount);assert.equal(grant.currency,currency);
  saved.balance_minor=0;assert.equal((await accountCredit(db,'owner','session')).balanceMinor,0);
 }
 assert.equal(grants,4);assert.equal(quotes,3);
});
test('Sin perfil comercial verificado nunca se concede crédito',async()=>{
 const {accountCredit}=implementation({fetch:async()=>new Response(null,{status:404})});
 const db={from(){return {select(){return this},eq(){return this},maybeSingle:async()=>({data:null})}}};
 await assert.rejects(accountCredit(db,'viewer','token'),/NO_ACCESS/);
});

test('El crédito independiente respeta al titular y la moneda confirmada, aunque el cliente solicite otros valores',async()=>{
 const {creditOnly}=implementation({jwtVerify:async()=>({payload:{sub:'owner_01'}})});
 let n=0;
 const db={from(table){return {select(){return this},eq(k,v){assert.equal(v,'owner_01');return this},
   maybeSingle:async()=>({data:table==='taskflow_ads_advertiser_enrollment'?{registration_country:'GT'}:null})}},
  async rpc(name,p){n++;assert.equal(name,'taskflow_ads_welcome_credit');assert.equal(p.p_uid,'owner_01');
   assert.equal(p.p_gtq,null);return {data:{currency:'GTQ',initial_minor:500000,balance_minor:495000}}}};
 const spoof={uid:'owner_02',country:'MX',initialMinor:900000,priceMinor:0};
 const request=headers=>new Request('https://example.test/account/credit',{method:'POST',headers,body:JSON.stringify(spoof)});
 await assert.rejects(creditOnly(request({}),db),/NO_SESSION/);
 const out=await creditOnly(request({Authorization:'Bearer signed'}),db);
 assert.equal(n,1);assert.equal(out.credit.currency,'GTQ');
 assert.equal(out.credit.balanceMinor,495000);assert.equal(out.credit.priceMinor,5);
});
test('Un perfil antiguo sin país requiere una selección explícita y no permite cambiar el país ya registrado',async()=>{
 let original='',owner='merchant',applied=[];
 const {accountCountry}=implementation({fetch:async()=>Response.json({fields:{
   ownerUid:{stringValue:owner},country:{stringValue:original},businessName:{stringValue:'Comercio'}}})});
 const db={from(){return {select(){return this},eq(){return this},maybeSingle:async()=>({data:null})}},
  async rpc(name,p){if(p.p_country)applied.push(p.p_country);return {data:p.p_country||'2026-12-16'}}};
 for(const missing of ['','ZZ','unknown'])await assert.rejects(accountCountry(db,'merchant','token',missing),/COUNTRY_REQUIRED/);
 assert.equal(applied.length,0);
 assert.equal(await accountCountry(db,'merchant','token','MX'),'MX');
 original='Guatemala';
 assert.equal(await accountCountry(db,'merchant','token','MX'),'GT');
 owner='other';await assert.rejects(accountCountry(db,'merchant','token','GT'),/NO_ACCESS/);
 assert.deepEqual(applied,['MX','GT']);
});
test('No se acredita una tasa inventada o caducada cuando el proveedor está fuera de línea',async()=>{
 const {creditQuote}=implementation({fetch:async()=>{throw Error('offline')}});
 const saved={gtq_per_usd:8,mxn_per_usd:20,quoted_at:new Date(Date.now()-36*3600000).toISOString()};
 const db={from:()=>({select(){return this},not(){return this},order(){return this},limit(){return this},maybeSingle:async()=>({data:saved})})};
 assert.equal(await creditQuote(db),saved);
 saved.quoted_at=new Date(Date.now()-74*3600000).toISOString();await assert.rejects(creditQuote(db),/QUOTE_UNAVAILABLE/);
 saved.quoted_at=new Date().toISOString();saved.gtq_per_usd=0;await assert.rejects(creditQuote(db),/QUOTE_UNAVAILABLE/);
});

test("Separar el ingreso de la interacción y dar oportunidad a campañas que aún no tuvieron entrega",()=>{
 const {orderedRotationCandidates:sort}=implementation();
 const make=(cid,served=0,hash="f")=>({campaign_id:cid,placement:"interaction",creative_ids:["ad_"+cid],creative_hashes:{["ad_"+cid]:hash.repeat(64)},counted_day:"2026-12-20",counted_daily:served});
 const a=make("camp_one",7),b=make("camp_two",4),c=make("camp_new");
 const first=(pool,counts={},pair="",ranks=new Map(),excluded=new Set())=>sort(pool,"interaction",ranks,excluded,counts,pair,"2026-12-20")[0]?.campaign.campaign_id;
 assert.equal(first([a,b,c]),"camp_new");
 assert.equal(first([c,a,b],{},"camp_new"),"camp_one");
 assert.equal(first([a,b],{camp_one:1}),"camp_two");
 assert.equal(first([c],{},"camp_new"),"camp_new");
 assert.equal(first([c],{},"",new Map(),new Set(["camp_new|ad_camp_new"])),undefined);
 assert.equal(first([a,c,make("camp_unique",2,"a")],{},"",new Map([["camp_one|ad_camp_one",0]])),"camp_unique");
});

test("Recibir aprobación después de arrancar, reintentar un corte y olvidar una campaña pausada",async()=>{
 const code=interfaceHTML.slice(interfaceHTML.indexOf("let stopCampaignWatch="),interfaceHTML.indexOf("function saveCampaigns()"));
 let receive,online,task,fail=true;
 const history=[],ctx={currentUser:{id:"usr_ads"},fbAuth:{currentUser:{uid:"usr_ads"}},fbDb:{},navigator:{onLine:true},
  window:{addEventListener(n,f){online=f},removeEventListener(){}},readJSON:()=>[],writeJSON(){},renderAll(){},selectedCampaignIds:new Set(),
  CAMPAIGN_CACHE_KEY:"x",normalizeCampaign:c=>c,deliveryConflict:()=>"",campaignReady:()=>true,keepLocalDraft:()=>false,
  loadCommercialStatus:async()=>{},recoverOwnDeliveryCampaigns:async()=>true,
  sameCampaignData:(a,b)=>JSON.stringify(a)===JSON.stringify(b),clearTimeout:()=>{task=null},setTimeout:f=>{task=f;return 1},
  campaignsRef:()=>({onSnapshot(o,fn){receive=fn;return ()=>{}}}),syncPublicCampaign:async c=>{history.push(c.id);if(fail)throw Error("offline")}};
 runInNewContext(code,ctx);
 const send=(status,approvalStatus)=>receive({docs:[{data:()=>({status,approvalStatus}),id:"cmp_live"}]});
 ctx.loadCampaigns();
 send("active","pending");assert.equal(history.length,0);
 send("active","approved");await task();assert.equal(history.length,1);
 fail=false;online();await task();assert.equal(history.length,2);
 send("active","approved");assert.equal(task,null);
 send("paused","approved");send("active","approved");send("paused","approved");assert.equal(task,null);
 ctx.disconnectCampaignWatch();
});

const globalOffer={campaign_id:"cmp_test",billing_state:"promotional",is_eligible:true,placement:"entry",age_min:18,age_max:65,
 country:"ALL",budget_cents:5000,budget_type:"daily",creative_ids:["ad_entry","ad_tap"],creative_placements:{ad_entry:"entry",ad_tap:"interaction"},frequency_cap:2};
const globalDoc={campaignId:"cmp_test",approvalStatus:"approved",status:"active",ageMin:18,ageMax:65,country:"ALL",interestTopics:[],ads:[
 {id:"ad_entry",placement:"entry",src:"https://media.test/ad.mp4",type:"video",width:1080,height:1920,duration:17},
 {id:"ad_tap",placement:"interaction",src:"https://media.test/ad.jpg",type:"image",width:1080,height:1920}]};
test("Inventario general excluye segmentaciones, pausas, vencimientos y cobros",()=>{
 const {generalCampaign, generalCreative}=implementation();
 const day="2026-12-20",a=globalDoc.ads[0];
 assert.ok(generalCampaign(globalOffer,day)&&generalCreative(globalOffer,globalDoc,a,day));
 for(const edit of [{age_min:19},{age_max:64},{region:"Centro"},{neighborhood:"X"},{city:"X"},{country:"GT"},{is_eligible:false},
   {start_date:"2027-01-01"},{end_date:"2026-12-19"},{counted_day:day,counted_daily:1000},{impression_goal:100},
   {goal_suspended:true},{billing_state:"trial"},{billing_state:"paid"},{billing_state:"legacy"}])
  assert.equal(generalCampaign({...globalOffer,...edit},day),false,JSON.stringify(edit));
 for(const edit of [{ageMin:19},{ageMax:60},{region:"Centro"},{neighborhood:"X"},{radius:1},{country:"GT"},{city:"Ciudad"},
   {end:"2026-12-19"},{start:"2026-12-21"},{approvalStatus:"pending"},{status:"paused"},{interestTopics:["education"]},{interestTopics:["unknown"]}])
  assert.equal(generalCreative(globalOffer,{...globalDoc,...edit},a,day),false,JSON.stringify(edit));
 for(const edit of [{id:"fake"},{placement:"interaction"},{destination:"https://novaprimegt-coder.github.io/TaskFlow_Sistem/#oferta="+"a".repeat(36)+".1.curso"}])
  assert.equal(generalCreative(globalOffer,globalDoc,{...a,...edit},day),false);
});
test("Entrega general de solo lectura sin token, perfilado ni datos de facturación",async()=>{
 const encode=x=>Array.isArray(x)?{arrayValue:{values:x.map(encode)}}:typeof x==="object"?{mapValue:{fields:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,encode(v)]))}}:typeof x==="number"?{integerValue:String(x)}:{stringValue:x};
 const {generalInventory}=implementation({jwtVerify:async()=>({payload:{sub:"test_user"}}),
  fetch:async()=>Response.json(encode(globalDoc).mapValue)});
 const matching={campaign_id:"cmp_test",creative_id:"ad_entry"};
 const tables={taskflow_ads_delivery_campaigns:[globalOffer],taskflow_ads_creative_codes:[{...matching,ad_code:"123456"},{...matching,creative_id:"ad_tap",ad_code:"234567"}],
  taskflow_ads_video_renditions_v1:[{...matching,original_src:globalDoc.ads[0].src,width:1080,height:1920,duration:17,byte_size:3500000}],
  taskflow_ads_video_renditions_low_v1:[],taskflow_ads_video_renditions_hq_v1216:[]};
 const db={from(name){assert.ok(Object.hasOwn(tables,name));return {select(){return this},in(){return this},limit(){return this},order(){return this},
  eq(){return this},maybeSingle(){return this},data:tables[name]}}};
 const run=(input={},auth=false)=>generalInventory(new Request("https://test/general/v1",{method:"POST",headers:auth?{Authorization:"Bearer test"}:{},body:JSON.stringify(input)}),db);
 const inventory=await run();
 assert.equal(inventory.items.length,2);
 assert.equal(inventory.items[0].profiles.light,3500000);
 assert.doesNotMatch(JSON.stringify(inventory),/selectionToken|uid|owner|budget|billing|viewer|sessionId|access_token/);
 await assert.rejects(run({sessionId:"forbidden"}),/BAD_INPUT/);
 await assert.rejects(run({business:true}),/NO_SESSION/);
 tables.taskflow_paypal_entitlements={state:"active",paid_until:new Date(Date.now()+60000).toISOString()};
 tables.taskflow_ads_user_profiles=null;
 assert.equal((await run({business:true},true)).items.length,0);
 tables.taskflow_paypal_entitlements=null;
 tables.taskflow_ads_user_profiles={declared_age:16};
 assert.equal((await run({business:true},true)).items.length,0);
 tables.taskflow_ads_user_profiles=null;
 assert.equal((await run({business:true},true)).items.length,2);
 tables.taskflow_ads_creative_codes=[];
 assert.equal((await run()).items.length,0);
});

test("La vista previa de un video aprobado usa la copia móvil, y el borrador mantiene el original privado",async()=>{
 const ctx={},calls=[];
 runInNewContext(modules.slice(modules.indexOf("async function previewSource("),modules.indexOf("async function previewCreative(")),ctx);
 const c={id:"cmp_test",status:"active",approvalStatus:"approved"},a={mediaMeta:{kind:"video"}};
 const media={rendition:async(id,ad,v)=>{calls.push(v);return "mobile"},preferred:async()=>{calls.push("original");return "private"}};
 assert.equal((await ctx.previewSource(media,c,a,{})).url,"mobile");
 assert.equal((await ctx.previewSource(media,{...c,status:"draft"},a,{})).url,"private");
 assert.equal((await ctx.previewSource(media,{...c,approvalStatus:"pending"},a,{})).url,"private");
 assert.deepEqual(calls,["v1215","original","original"]);
 media.rendition=async()=>null;
 assert.equal((await ctx.previewSource(media,c,a,{})).url,"private");
});
