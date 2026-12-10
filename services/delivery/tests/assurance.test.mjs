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
function implementation(){
 const sandbox={
  URL,Response,Request,Headers,AbortController,TextEncoder,TextDecoder,Date,
  console:{warn(){}},crypto:webcrypto,Intl,
  setTimeout,clearTimeout,
  createRemoteJWKSet:()=>({}),jwtVerify:async()=>({payload:{}}),
  createClient:()=>({}),Deno:{env:{get:()=>""},serve(){}}
 };
 const script=server.replace(/^import[^\n]*\n/gm,"")+
  "\n;globalThis.__qa={interestsForPersonalization,consentedArea,eligibleCandidate,hasUnprovenGoalTargeting,creativePlacementMap,matchingCreativePlacements,eligibleOnPublic,budgetImpressionQuote};";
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
 assert.match(interfaceHTML,/valor inicial de Q10 es solo una sugerencia/);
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
 const ctx={campaignReady:c=>c.ready!==false,deliveryConflict:()=>'',Date};
 runInNewContext(interfaceHTML.slice(start,end),ctx);
 const c={status:"active",approvalStatus:"approved",start:"2026-12-10"};
 const trial={state:"trial",eligible:true,expiresAt:"2099-01-01T00:00:00Z"};
 assert.match(ctx.campaignDeliveryState(c,trial,"2026-12-10"),/^Activa · entrega habilitada/);
 assert.match(ctx.campaignDeliveryState(c,{...trial,eligible:false},"2026-12-10"),/no habilitada/);
 assert.match(ctx.campaignDeliveryState({...c,approvalStatus:"pending"},trial,"2026-12-10"),/pendiente/);
 assert.match(ctx.campaignDeliveryState({...c,start:"2026-12-11"},trial,"2026-12-10"),/Programada/);
 assert.match(ctx.campaignDeliveryState({...c,end:"2026-12-09"},trial,"2026-12-10"),/Finalizada/);
 assert.match(ctx.campaignDeliveryState(c,null,"2026-12-10"),/confirmando/);
 assert.match(interfaceHTML,/if\(deliveryChanged\)queueMicrotask/);
});
