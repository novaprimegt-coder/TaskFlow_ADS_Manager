// TaskFlow ADS private delivery control. Proprietary ranking logic remains server-side.
import { createClient } from "npm:@supabase/supabase-js@2.57.0";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@6.1.0";
const ORIGIN="https://novaprimegt-coder.github.io";
const PID="taskflow-b0ece";
const JWKS=createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const FIREBASE="https://firestore.googleapis.com/v1/projects/"+PID+"/databases/(default)/documents/";
const VALID=/^[A-Za-z0-9_-]{3,128}$/;
const placements=new Set(["banner","entry","interaction"]);
// La marca de origen distingue elecciones publicitarias de registros históricos.
const DECLARED_AREA_MARKER="__taskflow_declared_ad_area__";
const INTERESTS=["technology","education","sports","food","entertainment","shopping","travel","home","business","culture"];
function interests(values){
 return Array.isArray(values)?INTERESTS.filter(topic=>values.includes(topic)):[];
}
function interestsForPersonalization(target,selected,verifiedConsentedAge){
 // Campaña segmentada por afinidad: solamente usuarios adultos que
 // consintieron el perfilado y cuentan con una afinidad CONFIRMADA.
 // Para descubrir intereses, utilizar anuncios generales, no adjudicar
 // impresiones segmentadas a personas sin historial coincidente.
 if(target==null||(Array.isArray(target)&&target.length===0))return true;
 if(!Array.isArray(target))return false;
 const topics=interests(target);
 if(!topics.length||topics.length!==target.length)return false;
 if(!Number.isInteger(verifiedConsentedAge)||verifiedConsentedAge<18)return false;
 return selected.length>0&&topics.some(topic=>selected.includes(topic));
}
function declaredArea(value){
 if(value==null)return {country:"",region:"",city:"",neighborhood:""};
 const cc=String(value.country||"").trim().toUpperCase();
 const areaName=(v)=>String(v||"").trim().replace(/\s+/g," ");
 const region=areaName(value.region),city=areaName(value.city);
 const valid=/^[\p{L}\p{M} .'’()-]{0,100}$/u;
 if(!/^[A-Z]{2}$/.test(cc)||cc==="ZZ"||!valid.test(region)||!valid.test(city)||city&&!region)throw Error("BAD_INPUT");
 return {country:cc,region,city,neighborhood:""};
}
const dateGT=new Intl.DateTimeFormat("en-US",{timeZone:"America/Guatemala",year:"numeric",month:"2-digit",day:"2-digit"});
const today=(at=new Date())=>{const parts=dateGT.formatToParts(at);
 const read=t=>parts.find(x=>x.type===t)?.value||"00";
 return read("year")+"-"+read("month")+"-"+read("day");
};
const decode=v=>{
 if(!v||typeof v!=="object")return null;
 if("stringValue"in v)return v.stringValue;
 if("doubleValue"in v)return Number(v.doubleValue);
 if("integerValue"in v)return Number(v.integerValue);
 if("booleanValue"in v)return v.booleanValue;
 if("timestampValue"in v)return v.timestampValue;
 if(v.arrayValue)return(v.arrayValue.values||[]).map(decode);
 if(v.mapValue)return Object.fromEntries(Object.entries(v.mapValue.fields||{}).map(([k,v])=>[k,decode(v)]));
 return null;
};
const docData=x=>Object.fromEntries(Object.entries(x?.fields||{}).map(([k,v])=>[k,decode(v)]));
function client(){
 const url=Deno.env.get("SUPABASE_URL")||"";
 let key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 if(!key)try{const v=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}");key=v.service_role||v.default||""}catch{}
 if(!url||!key)throw Error("STORE_NOT_READY");
 return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
}
function response(req,status,body){
 const headers=new Headers({"Content-Type":"application/json","Cache-Control":"no-store, private","X-Content-Type-Options":"nosniff","Vary":"Origin"});
 if(req.headers.get("origin")===ORIGIN)headers.set("Access-Control-Allow-Origin",ORIGIN);
 return new Response(JSON.stringify(body),{status,headers});
}
async function body(req){
 const raw=await req.text();
 if(raw.length>3000)throw Error("BAD_INPUT");
 try{return JSON.parse(raw)}catch{throw Error("BAD_INPUT")}
}
async function identity(req){
 const m=(req.headers.get("authorization")||"").match(/^Bearer ([^\s]+)$/);
 if(!m)throw Error("NO_SESSION");
 let payload;
 try{
  ({payload}=await jwtVerify(m[1],JWKS,{
   algorithms:["RS256"],audience:PID,issuer:"https://securetoken.google.com/"+PID
  }));
 }catch(_){throw Error("NO_SESSION")}
 if(!VALID.test(String(payload.sub||"")))throw Error("NO_SESSION");
 return {uid:payload.sub,token:m[1],admin:payload.taskflowAdsAdmin===true};
}
async function firestore(path,token=null,timeout=11000){
 const ctrl=new AbortController(),stop=setTimeout(()=>ctrl.abort(),timeout);
 try{
  const r=await fetch(FIREBASE+path,{headers:token?{"Authorization":"Bearer "+token}:{},cache:"no-store",signal:ctrl.signal});
  if(r.status===404)return null;
  if(!r.ok)throw Error("FIRESTORE_ACCESS_"+r.status);
  return docData(await r.json());
 }finally{clearTimeout(stop)}
}
function normalize(v){return String(v||"").trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()}
function country(v){const x=normalize(v);return x==="guatemala"?"gt":x}
function adPlacement(c,a){const p=a?.placement??c?.placement;return placements.has(p)?p:null}
function creativePlacementMap(c){
 const out=Object.create(null);
 if(!Array.isArray(c?.ads)||c.ads.length>12)return out;
 for(const a of c.ads){const id=String(a?.id||""),p=adPlacement(c,a);if(!VALID.test(id)||!p||Object.hasOwn(out,id))return Object.create(null);out[id]=p}
 return out;
}
function matchingCreativePlacements(owner,pub){
 const own=creativePlacementMap(owner),published=creativePlacementMap(pub),keys=Object.keys(own);
 if(!keys.length||keys.length!==Object.keys(published).length||keys.some(id=>own[id]!==published[id]))return null;
 return own;
}
function eligibleOnPublic(pub,id,placement){
 return !!pub&&pub.campaignId===id&&pub.status==="active"&&pub.approvalStatus==="approved"&&Object.values(creativePlacementMap(pub)).includes(placement);
}
// Fecha validada únicamente en el servicio privado; no publica importes ni reglas.
function validBudgetDate(value){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||"")))return false;
 const stamp=Date.parse(value+"T00:00:00Z");
 return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value;
}
function budgetImpressionQuote(budget,kind,start,end){
 const cents=Math.round(Number(budget)*100),limit=10000000;
 if(!Number.isFinite(Number(budget))||!Number.isSafeInteger(cents)||cents<100||cents>1000000000||Math.abs(Number(budget)*100-cents)>0.000001||!['daily','total'].includes(kind))return {valid:false,unit:0,target:0,capped:false};
 const validDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
 const days=validDate(start)&&validDate(end)&&end>=start?Math.round((Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z'))/86400000)+1:0;
 const raw=Math.floor(cents/5),total=kind==='total'?raw:days?raw*days:0;
 return {valid:true,unit:Math.min(limit,raw),target:Math.min(limit,total),capped:raw>limit||total>limit};
}
// La ubicación objetivo y el dispositivo del espectador no fijan la moneda.
function budgetCurrency(countryCode){
 const code=normalize(countryCode);
 if(code==="gt"||code==="guatemala")return "GTQ";
 if(code==="mx"||code==="mexico")return "MXN";
 return "USD";
}
// Solo una cuenta comercial anterior sin país puede completar el dato.
const registrationCountries=new Set('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' '));
async function accountCountry(db,uid,token,missingCountry=""){
 const {data:account,error}=await db.from("taskflow_ads_advertiser_enrollment")
  .select("registration_country").eq("owner_uid",uid).maybeSingle();
 if(error)throw Error("ACCOUNT_UNAVAILABLE");
 if(account?.registration_country)return account.registration_country;
 const profile=await firestore("users/"+encodeURIComponent(uid)+"/adsManager/business",token);
 if(profile?.ownerUid&&profile.ownerUid!==uid)throw Error("NO_ACCESS");
 if(!profile?.businessName?.trim()||profile.accountStatus==='suspended')throw Error("NO_ACCESS");
 let raw=String(profile.country||"").trim().toUpperCase();
 if(!raw||raw==="ZZ"){
  if(!registrationCountries.has(missingCountry))throw Error("COUNTRY_REQUIRED");
  raw=missingCountry;
 }
 const countryCode=/^[A-Z]{2}$/.test(raw)?raw:budgetCurrency(raw)==="MXN"?"MX":budgetCurrency(raw)==="GTQ"?"GT":"ZZ";
 if(!account){
  const enrolled=await db.rpc("taskflow_ads_enroll_advertiser",{p_owner_uid:uid});
  if(enrolled.error||!enrolled.data)throw Error("ACCOUNT_UNAVAILABLE");
 }
 const result=await db.rpc("taskflow_ads_account_country",{p_uid:uid,p_country:countryCode});
 if(result.error||!result.data)throw Error("ACCOUNT_UNAVAILABLE");
 return result.data;
}
// Una cotización de referencia por día. La petición externa no contiene
// identidad ni información de las campañas. Redondear una sola vez en SQL.
async function creditQuote(db){
 const {data:last}=await db.from("taskflow_ads_promo_accounts")
  .select("gtq_per_usd,mxn_per_usd,quoted_at").not("quoted_at","is",null)
  .order("quoted_at",{ascending:false}).limit(1).maybeSingle();
 const validLast=last&&[last.gtq_per_usd,last.mxn_per_usd].every(n=>Number.isFinite(n)&&n>=1&&n<=100);
 const age=validLast?Date.now()-Date.parse(last.quoted_at):NaN;
 if(age>=0&&age<86400000)return last;
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4500);
 try{
  const response=await fetch("https://open.er-api.com/v6/latest/USD",{signal:controller.signal,redirect:"error"});
  if(!response.ok)throw Error("QUOTE_UNAVAILABLE");
  const q=await response.json(),at=Number(q.time_last_update_unix)*1000;
  if(q.result!=="success"||q.base_code!=="USD"||!Number.isFinite(at)||at>Date.now()+300000||at<Date.now()-259200000||
    ![q.rates?.GTQ,q.rates?.MXN].every(n=>Number.isFinite(n)&&n>=1&&n<=100))throw Error("QUOTE_UNAVAILABLE");
  return {gtq_per_usd:q.rates.GTQ,mxn_per_usd:q.rates.MXN,quoted_at:new Date(at).toISOString()};
 }catch(e){
  if(age>=0&&age<259200000)return last;
  throw Error("QUOTE_UNAVAILABLE");
 }finally{clearTimeout(timer)}
}
async function accountCredit(db,uid,token,missingCountry=""){
 const fields="currency,initial_minor,balance_minor,quoted_at";
 const {data:existing,error}=await db.from("taskflow_ads_promo_accounts").select(fields).eq("owner_uid",uid).maybeSingle();
 if(error)throw Error("ACCOUNT_UNAVAILABLE");
 let row=existing;
 if(!row){
  const code=await accountCountry(db,uid,token,missingCountry);
  const quote=budgetCurrency(code)==="GTQ"?null:await creditQuote(db);
  const grant=await db.rpc("taskflow_ads_welcome_credit",{p_uid:uid,p_gtq:quote?.gtq_per_usd??null,
   p_mxn:quote?.mxn_per_usd??null,p_quote:quote?.quoted_at??null});
  if(grant.error||!grant.data)throw Error("ACCOUNT_UNAVAILABLE");
  row=Array.isArray(grant.data)?grant.data[0]:grant.data;
 }
 return {currency:row.currency,initialMinor:row.initial_minor,balanceMinor:row.balance_minor,
  quotedAt:row.quoted_at,priceMinor:5};
}
// Solo se agrupan archivos cuyo contenido fue confirmado por el almacenamiento.
async function verifiedHashes(db,ownerUid,ads,previous){
 const hashes=Object.create(null);
 const ids=new Map();
 for(const ad of Array.isArray(ads)?ads:[]){
  const archive=ad.mediaMeta?.driveArchiveId;
  if(/^[0-9a-f-]{36}$/i.test(archive))ids.set(archive,[...(ids.get(archive)||[]),ad.id]);
  else if(previous?.[ad.id])hashes[ad.id]=previous[ad.id];
 }
 if(ids.size&&ids.size<=12){
  const {data,error}=await db.from("taskflow_ads_drive_uploads").select("id,content_sha256")
   .eq("owner_uid",ownerUid).eq("state","stored").in("id",[...ids.keys()]);
  if(error)throw Error("SYNC_FAILED");
  for(const row of data||[]){
   if(!/^[a-f0-9]{64}$/.test(row.content_sha256))continue;
   for(const adId of ids.get(row.id)||[])hashes[adId]=row.content_sha256;
  }
 }
 return hashes;
}
function internalTarget(value){
 const match=String(value||"").match(/^https:\/\/novaprimegt-coder\.github\.io\/TaskFlow_Sistem\/#oferta=([a-f0-9-]{36})\.(\d{1,9})\.(curso|rutina|grupo|reto|coleccion)$/);
 if(!match)return null;
 return {item_id:match[1],edition:Number(match[2]),category:match[3]==="coleccion"?"colección":match[3]};
}
async function permitTarget(db,actor,owner_id,target,more={}){
 try{
  const {data,error}=await db.rpc("tf_gt_target",{actor,owner_id,...target,...more});
  return !error&&data===true;
 }catch(_){return false}
}
async function sync(req,db){
 const user=await identity(req),x=await body(req),id=String(x?.campaignId||"");
 if(!VALID.test(id))throw Error("BAD_INPUT");
 const ownerUid=String(x?.ownerUid||user.uid);
 if(!VALID.test(ownerUid)||ownerUid!==user.uid&&!user.admin)throw Error("NO_ACCESS");
 const owner=await firestore("users/"+encodeURIComponent(ownerUid)+"/adsCampaigns/"+encodeURIComponent(id),user.token);
 const ref=db.from("taskflow_ads_delivery_campaigns");
 if(!owner){
  // Keep verified delivery records when the owner removes a campaign.
  const {error}=await ref.update({is_eligible:false,goal_suspended:true,synced_at:new Date().toISOString()})
   .eq("campaign_id",id).eq("owner_uid",ownerUid);
  if(error)throw Error("SYNC_FAILED");
  return {ok:true,eligible:false};
 }
 if(owner.ownerUid&&owner.ownerUid!==ownerUid)throw Error("NO_ACCESS");
 const amount=Number(owner.budget);
 const amountCents=Math.round(amount*100);
 const kind=owner.budgetType==="total"?"total":"daily";
 const strategy=["balanced","reach","steady"].includes(owner.deliveryStrategy)?owner.deliveryStrategy:"balanced";
 const cap=[1,2,3].includes(Number(owner.frequencyCap))?Number(owner.frequencyCap):3;
 const distribution=owner.budgetDistribution==="equal"?"equal":"system";
 const placement=String(owner.placement||"");
 if(!placements.has(placement)||!Number.isSafeInteger(amountCents)||amountCents<100||amountCents>1000000000)throw Error("BAD_CAMPAIGN");
 const publicly=await firestore("adsPublicCampaigns/"+encodeURIComponent(id));
 const ownIds=new Set(Object.keys(creativePlacementMap(owner)));
 const creativeMap=matchingCreativePlacements(owner,publicly);
 const creatives=creativeMap?Object.keys(creativeMap):[];
 const deliveryPlacements=[...new Set(Object.values(creativeMap||{}))];
 const abTest=owner.abTest===true&&creatives.length>deliveryPlacements.length;
 const interestTopics=interests(owner.interestTopics);
 const topicsMatch=JSON.stringify(interestTopics)===JSON.stringify(interests(publicly?.interestTopics));
 const requested=Number(owner.requestedImpressions);
 const requestedImpressions=owner.impressionPricingVersion===1?budgetImpressionQuote(owner.budget,kind,owner.start,owner.end).target:(Number.isSafeInteger(requested)&&requested>=0&&requested<=10000000?requested:0);
 const d=String(owner.start||""),e=String(owner.end||"");
 const start=validBudgetDate(d)?d:null,end=validBudgetDate(e)?e:null;
 const scheduled=(!d||!!start)&&(!e||!!end)&&(!start||!end||end>=start)&&(kind!=="total"||!!(start&&end));
 const fingerprintData=[placement,country(owner.country),normalize(owner.region),normalize(owner.city),normalize(owner.neighborhood),Number(owner.ageMin)||18,Number(owner.ageMax)||65,
  start,end,Number(owner.radius)||0,kind,amountCents,strategy,cap,distribution,creatives.slice().sort(),owner.objective||"awareness"];
 if(interestTopics.length)fingerprintData.push(interestTopics);
 if(deliveryPlacements.length>1||deliveryPlacements.some(p=>p!==placement))fingerprintData.push(Object.entries(creativeMap).sort(([a],[b])=>a.localeCompare(b)));
 const configDigest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(fingerprintData)));
 const configHash=[...new Uint8Array(configDigest)].map(x=>x.toString(16).padStart(2,"0")).join("");
 const {data:old,error:oldError}=await ref.select("owner_uid,impression_goal,goal_config_hash,goal_suspended,creative_hashes")
  .eq("campaign_id",id).maybeSingle();
 if(oldError)throw Error("SYNC_FAILED");
 if(old&&old.owner_uid!==ownerUid)throw Error("NO_ACCESS");
 const suspended=!!(old?.goal_suspended||(Number(old?.impression_goal)>0&&old?.goal_config_hash!==configHash));
 const radiusSupported=Number(owner.radius||0)===0;
  let validTargets=true;
 for(const ad of (Array.isArray(owner.ads)?owner.ads:[])){
  const target=internalTarget(ad.destination);
  const shown=publicly?.ads?.find?.(a=>a.id===ad.id);
  if(!target&&!internalTarget(shown?.destination))continue;
  if(!target||country(owner.country)!=="gt"||country(publicly?.country)!=="gt"||shown?.destination!==ad.destination||
     ad.target?.id!==target.item_id||ad.target?.version!==target.edition||ad.target?.kind!==target.category||
     !await permitTarget(db,ownerUid,ownerUid,target)){validTargets=false;break}
 }
 const active=validTargets&&owner.status==="active" &&owner.approvalStatus==="approved"&&!!creativeMap&&deliveryPlacements.includes(placement)&&eligibleOnPublic(publicly,id,placement)&&scheduled&&!suspended&&radiusSupported&&topicsMatch;
 const record={
  campaign_id:id,owner_uid:ownerUid,creative_hashes:await verifiedHashes(db,ownerUid,owner.ads,old?.creative_hashes),budget_cents:amountCents,budget_type:kind,delivery_strategy:strategy,frequency_cap:cap,budget_distribution:distribution,ab_test:abTest,creative_ids:creatives,placement,delivery_placements:deliveryPlacements,creative_placements:creativeMap||{},requested_impressions:requestedImpressions,config_hash:configHash,goal_suspended:suspended,
  country:String(owner.country||"").slice(0,10),region:String(owner.region||"").slice(0,110),city:String(owner.city||"").slice(0,110),neighborhood:String(owner.neighborhood||"").slice(0,100),
  age_min:Math.min(120,Math.max(0,Number(owner.ageMin)||18)),age_max:Math.min(120,Math.max(0,Number(owner.ageMax)||65)),
  start_date:start,end_date:end,
  objective:String(owner.objective||"awareness").slice(0,30),is_eligible:active,synced_at:new Date().toISOString()
 };
 // Los datos de elegibilidad comercial se fijan exclusivamente en servidor.
 // La inscripción no depende de la fecha editable del perfil Firestore.
 await accountCredit(db,ownerUid,user.token);
 // Un código permanente por creativo, único en todo TaskFlow ADS.
 const {data:codes,error:codesError}=await db.rpc("taskflow_ads_assign_creative_codes",{
  p_campaign_id:id,p_creative_ids:[...ownIds].slice(0,12)
 });
 if(codesError)throw Error("SYNC_FAILED");
 // Cerrar la entrega antes de recalcular la autorización, sin exposición temporal.
 const {error}=await ref.upsert({...record,is_eligible:false},{onConflict:"campaign_id"});
 if(error)throw Error("SYNC_FAILED");
 const {data:billing,error:billingError}=await db.rpc("taskflow_ads_bill_campaign",{
  p_campaign_id:id,p_owner_uid:ownerUid,p_account_created_at:null,
  p_owner_enabled:active,p_is_approved:owner.approvalStatus==="approved"
 });
 if(billingError||!Array.isArray(billing)||billing.length!==1)throw Error("SYNC_FAILED");
 const decision=billing[0];
 return {ok:true,eligible:decision.eligible===true,billingState:decision.billing_state,
  trialExpiresAt:decision.trial_expires_at,adCodes:codes||[]};
}
// Recuperación de anuncios desde el propietario autenticado.
// Lee solamente la colección personal autorizada por Firebase; jamás importa
// documentos de terceros, presupuestos sin validar o campañas no aprobadas.
async function syncOwnerCampaigns(req,db){
 const user=await identity(req);
 const startedAt=new Date().toISOString();
 const base=FIREBASE+"users/"+encodeURIComponent(user.uid)+"/adsCampaigns";
 const list=[],seen=new Set();
 let pageToken="",complete=false;
 const visited=new Set();
 while(!visited.has(pageToken)){
  visited.add(pageToken);
  const url=new URL(base);url.searchParams.set("pageSize","75");
  if(pageToken)url.searchParams.set("pageToken",pageToken);
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),11000);
  let data;
  try{
   const r=await fetch(url.href,{headers:{"Authorization":"Bearer "+user.token},cache:"no-store",signal:controller.signal});
   if(!r.ok)throw Error("CAMPAIGNS_UNAVAILABLE");
   data=await r.json();
  }finally{clearTimeout(timer)}
  for(const doc of Array.isArray(data.documents)?data.documents:[]){
   const id=String(doc.name||"").split("/").pop();
   if(VALID.test(id)&&!seen.has(id)){seen.add(id);list.push(id)}
  }
  pageToken=String(data.nextPageToken||"");
  if(!pageToken){complete=true;break}
 }
 let synchronized=0,eligible=0,failed=0;
 // Bounded concurrency to respect Firebase read quotas and prevent bursts.
 for(let i=0;i<list.length;i+=3){
  const outcomes=await Promise.all(list.slice(i,i+3).map(async campaignId=>{
   const internal=new Request(req.url,{method:"POST",headers:{"Authorization":"Bearer "+user.token,"Content-Type":"application/json"},body:JSON.stringify({campaignId})});
   try{const result=await sync(internal,db);return {ok:result.ok===true,eligible:result.eligible===true}}
   catch(error){console.warn("ADS owner sync",error?.message||"SYNC_FAILED");return {ok:false,eligible:false}}
  }));
  synchronized+=outcomes.filter(v=>v.ok).length;
  eligible+=outcomes.filter(v=>v.eligible).length;
  failed+=outcomes.filter(v=>!v.ok).length;
 }
 // Retirar de la entrega privada las campañas eliminadas por su propietario.
 // No deshabilitar registros en caso de paginación incompleta.
 if(complete&&failed===0){
  const known=await ownerCampaignRows(db,user.uid,"campaign_id");
  const missing=known.map(x=>x.campaign_id).filter(id=>!seen.has(id));
  for(let i=0;i<missing.length;i+=40){
   const {error:writeError}=await db.from("taskflow_ads_delivery_campaigns")
    .update({is_eligible:false,goal_suspended:true,synced_at:new Date().toISOString()})
    .eq("owner_uid",user.uid).lt("synced_at",startedAt).in("campaign_id",missing.slice(i,i+40));
   if(writeError)throw Error("SYNC_FAILED");
  }
 }
 return {ok:failed===0&&complete,checked:list.length,synchronized,eligible,failed,complete};
}

// Solo administradores con claim firmado pueden revisar campañas de anunciantes.
async function reconcileAdminDelivery(req,db){
 const user=await identity(req);
 if(!user.admin)throw Error("NO_ACCESS");
 const input=await body(req);
 const after=String(input?.after||"");
 if(after&&!/^users\/[A-Za-z0-9_-]{3,128}\/adsCampaigns\/[A-Za-z0-9_-]{3,128}$/.test(after))throw Error("BAD_INPUT");
 // Avanzar por nombre de documento aunque se aprueben campañas entre páginas.
 const pageSize=24;
 const structuredQuery={
  from:[{collectionId:"adsCampaigns",allDescendants:true}],
  select:{fields:[{fieldPath:"status"},{fieldPath:"approvalStatus"}]},
  orderBy:[{field:{fieldPath:"__name__"},direction:"ASCENDING"}],
  ...(after?{startAt:{values:[{referenceValue:FIREBASE.slice(FIREBASE.indexOf("projects/"))+after}],before:false}}:{}),
  limit:pageSize+1
 };
 const url=FIREBASE.slice(0,-1)+":runQuery";
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),17000);
 let records;
 try{
  const r=await fetch(url,{method:"POST",cache:"no-store",signal:controller.signal,
   headers:{"Authorization":"Bearer "+user.token,"Content-Type":"application/json"},
   body:JSON.stringify({structuredQuery})});
  if(!r.ok)throw Error("CAMPAIGNS_UNAVAILABLE_"+r.status);
  records=await r.json();
 }finally{clearTimeout(timer)}
 if(!Array.isArray(records))throw Error("CAMPAIGNS_UNAVAILABLE");
 const docs=records.filter(x=>x.document);
 const next=docs.length>pageSize?String(docs[pageSize-1].document.name).split("/documents/").pop():"";
 let examined=0,approved=0,synced=0,pending=0,failed=0,eligible=0;
 const owners=[];
 for(const entry of docs.slice(0,pageSize)){
  const path=String(entry?.document?.name||"");
  const match=path.match(/\/documents\/users\/([A-Za-z0-9_-]{3,128})\/adsCampaigns\/([A-Za-z0-9_-]{3,128})$/);
  if(!match)continue;
  const data=docData(entry.document);
  examined++;
  if(data.status!=="active"||data.approvalStatus!=="approved"){pending++;continue}
  approved++;owners.push({ownerUid:match[1],campaignId:match[2]});
 }
 for(let i=0;i<owners.length;i+=3){
  const outcomes=await Promise.all(owners.slice(i,i+3).map(async item=>{
   try{
    const internal=new Request(req.url,{method:"POST",headers:{"Authorization":"Bearer "+user.token,"Content-Type":"application/json"},body:JSON.stringify(item)});
    const result=await sync(internal,db);
    return result.ok?result:null;
   }catch(error){console.warn("ADS admin sync failed",error?.message||"SYNC_FAILED");return false}
  }));
  synced+=outcomes.filter(Boolean).length;failed+=outcomes.filter(v=>!v).length;
  eligible+=outcomes.filter(v=>v&&v.eligible===true).length;
 }
 return {ok:failed===0,examined,approved,synchronized:synced,eligible,pending,failed,next,truncated:!!next};
}

function comparableArea(value,kind){
 const normalized=normalize(value);
 if(kind==="region")return normalized.replace(/^(?:departamento\s+de(?:l)?|departamento|depto\.?|provincia\s+de|provincia|estado\s+de|estado|region\s+de|region)\s+/,"").trim();
 if(kind==="city")return normalized.replace(/^(?:municipio\s+de|municipio|ciudad\s+de|ciudad)\s+/,"").trim();
 return normalized;
}
function eligibleCandidate(c,context,day){
 if(!c.is_eligible||c.start_date&&c.start_date>day||c.end_date&&c.end_date<day)return false;
 if(country(c.country)&&country(c.country)!=="all"&&country(c.country)!==country(context.country))return false;
 if(c.region&&comparableArea(c.region,"region")!==comparableArea(context.region,"region"))return false;
 if(c.city&&comparableArea(c.city,"city")!==comparableArea(context.city,"city"))return false;
 if(c.neighborhood&&normalize(c.neighborhood)!==normalize(context.neighborhood))return false;
 // The bridge cannot verify the user's age. Do not advertise age verification.
 if(!Number.isFinite(context.age)){
   // No servir segmentaciones de edad reducidas sin un dato de edad verificable.
   return Number(c.age_min)<=18&&Number(c.age_max)>=65;
  }
 return context.age>=Number(c.age_min)&&context.age<=Number(c.age_max);
}
function dailyEquivalent(c){
 const budget=Math.max(1,Number(c.budget_cents)/100);
 if(c.budget_type==="daily")return budget;
 if(!c.start_date||!c.end_date)return null;
 const s=Date.parse(c.start_date+"T00:00:00Z"),e=Date.parse(c.end_date+"T00:00:00Z");
 if(!Number.isFinite(s)||!Number.isFinite(e)||e<s)return null;
 const days=Math.max(1,Math.round((e-s)/86400000)+1);
 return budget/days;
}
function sample(pool,counts,signals={}){
 const best=[];
 for(const item of pool){
  const k=item.campaign_id,shown=counts[k]||0;
  const amount=dailyEquivalent(item)||1;
  // Strategy weights modify selection opportunities only, never financial charges.
  const mode=item.delivery_strategy==="reach"?"reach":item.delivery_strategy==="steady"?"steady":"balanced";
  const exponent=mode==="reach"?.65:mode==="steady"?.45:.5;
  const repeatPenalty=mode==="reach"?.45:mode==="steady"?2:1;
  const scale=Math.pow(amount,exponent);
  const outstanding=Math.max(0,(Number(item.impression_goal)||0)-(Number(item.goal_delivered)||0));
  const daysLeft=item.end_date?Math.max(1,Math.round((Date.parse(item.end_date+"T00:00:00Z")-Date.parse(today()+"T00:00:00Z"))/86400000)+1):1;
  // Capped priority assists an authorized, outstanding goal without bypassing eligibility or frequency rules.
  const deliveryPace=outstanding>0?1+Math.min(3,Math.log1p(outstanding/daysLeft)/Math.log(15)):1;
  const measured=signals[k]||{impressions:0,clicks:0,conversions:0};
  // Objective-specific learning uses verified activity and a neutral cold-start prior.
  const clickRate=(Number(measured.clicks)+2)/(Number(measured.impressions)+100);
  const outcomeRate=(Number(measured.conversions)+.2)/(Number(measured.clicks)+50);
  const objective=String(item.objective||"awareness");
  const connected=measured.trackingConfigured===true;
  // No comercial optimization claim without measured and authenticated outcomes.
  const ratio=objective==="engagement"&&Number(measured.impressions)>=30?clickRate/.02:
   objective==="traffic"&&connected&&Number(measured.clicks)>=20?outcomeRate/.004:
   ["sales","leads","app"].includes(objective)&&connected&&Number(measured.clicks)>=20?outcomeRate/.004:1;
  const performance=Math.max(.75,Math.min(1.8,Math.sqrt(Math.max(.1,ratio))));
  const progress=budgetProgress(item,today());
  const remaining=progress.limit?Math.max(.05,1-progress.delivered/progress.limit):1;
  const share=scale*deliveryPace*performance*remaining/(1+shown*repeatPenalty);
  // No advertiser receives a hard guarantee: exposure opportunities are finite.
  const random=-Math.log(Math.max(1e-12,crypto.getRandomValues(new Uint32Array(1))[0]/4294967296));
  const score=random/Math.max(.01,share);
  best.push({item,score});
 }
 return best.sort((a,b)=>a.score-b.score).map(x=>x.item);
}

async function presenceKey(uid){
 const secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 if(secret.length<24)throw Error("STORE_NOT_READY");
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("taskflow-presence-v1|"+secret+"|"+uid));
 return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function saveDeclaredArea(req,db){
 const user=await identity(req),input=await body(req);
 if(input?.consent!==true||!input.area)throw Error("BAD_INPUT");
 const area=declaredArea(input.area);
 const {data:ok,error}=await db.rpc("taskflow_ads_audience_presence_record",{
  p_hash:await presenceKey(user.uid),p_country:area.country,p_region:area.region,p_city:area.city,p_neighborhood:DECLARED_AREA_MARKER
 });
 if(error||ok!==true)throw Error("PRESENCE_FAILED");
 return {ok:true};
}
async function presenceWithdraw(req,db){
 const user=await identity(req);
 const {error}=await db.rpc("taskflow_ads_audience_presence_withdraw",{p_hash:await presenceKey(user.uid)});
 if(error)throw Error("PRESENCE_FAILED");
 return {ok:true};
}
async function declaredAreaInventory(db){
 const since=new Date(Date.now()-30*86400000).toISOString();
 const groups=new Map();
 const count=(level,country,region="",city="")=>{
  const key=JSON.stringify([level,country,region,city]);
  const group=groups.get(key);
  if(group)group.count++;
  else groups.set(key,{level,country,region,city,neighborhood:"",count:1});
 };
 const pageSize=1000;
 for(let start=0;start<10000;start+=pageSize){
  const {data,error}=await db.from("taskflow_ads_audience_presence").select("country,region,city")
   .eq("neighborhood",DECLARED_AREA_MARKER).gte("last_seen",since).order("user_hash").range(start,start+pageSize-1);
  if(error)throw Error("GEO_UNAVAILABLE");
  for(const area of data||[]){
   count("country",area.country);
   if(area.region)count("region",area.country,area.region);
   if(area.region&&area.city)count("city",area.country,area.region,area.city);
  }
  if(!data||data.length<pageSize)break;
 }
 return [...groups.values()].filter(g=>g.count>=(g.level==="city"?5:1))
  .map(({count,...area})=>area);
}
async function availableGeoInventory(req,db){
 await identity(req);
 const areas=await declaredAreaInventory(db);
 return {source:"consented-active-taskflow-users",basis:"declared-ad-areas",activeWithinDays:30,
  thresholds:{country:1,region:1,city:5},areas};
}
function campaignGeoAvailable(c,geos){
 const countryCode=String(c.country||"").trim().toUpperCase();
 const region=normalize(c.region),city=normalize(c.city),neighborhood=normalize(c.neighborhood);
 const allCountries=countryCode==="ALL"||!countryCode;
 return geos.some(a=>{
  if(!allCountries&&a.country!==countryCode)return false;
  if(neighborhood)return a.level==="neighborhood"&&normalize(a.neighborhood)===neighborhood&&normalize(a.region)===region&&normalize(a.city)===city;
  if(city)return a.level==="city"&&normalize(a.city)===city&&normalize(a.region)===region;
  if(region)return a.level==="region"&&normalize(a.region)===region;
  return a.level==="country";
 });
}

// Seleccionar solo áreas expresamente declaradas por un adulto con permiso vigente.
// Nunca inferir residencia mediante un encabezado IP sin consentimiento geográfico.
async function consentedArea(db,uid,age){
 const none={country:"",region:"",city:"",neighborhood:""};
 if(!Number.isInteger(age)||age<18)return none;
 const {data:choice,error:optinError}=await db.from("taskflow_ads_audience_optins")
  .select("area_consent,residence_country,residence_region")
  .eq("uid",uid).maybeSingle();
 if(optinError)throw Error("GEO_UNAVAILABLE");
 if(choice){
  if(choice.area_consent!==true)return none;
  const c=String(choice.residence_country||"").trim().toUpperCase();
  if(!/^[A-Z]{2}$/.test(c))return none;
  const region=String(choice.residence_region||"").trim();
  return {country:c,region,city:"",neighborhood:""};
 }
 // Compatibilidad con la declaración de residencia de TaskFlow.
 const key=await presenceKey(uid);
 const {data:area,error:areaError}=await db.from("taskflow_ads_audience_presence")
  .select("country,region,city,last_seen").eq("user_hash",key)
  .eq("neighborhood",DECLARED_AREA_MARKER).maybeSingle();
 if(areaError)throw Error("GEO_UNAVAILABLE");
 if(!area||Date.parse(area.last_seen)<Date.now()-30*86400000)return none;
 const c=String(area.country||"").toUpperCase();
 if(!/^[A-Z]{2}$/.test(c))return none;
 return {country:c,region:String(area.region||""),city:String(area.city||""),neighborhood:""};
}
// Rotación funcional: las pistas del dispositivo solo ordenan alternativas ya autorizadas.
const rotationKey=(campaign,creative)=>VALID.test(String(campaign||""))&&VALID.test(String(creative||""))?String(campaign)+"|"+String(creative):"";
function rotationRanks(hints,recent,placement){
 const keys=[],seen=new Set();
 const add=key=>{if(key&&!seen.has(key)){seen.add(key);keys.push(key)}};
 if(Array.isArray(hints))for(const key of hints.slice(0,64)){
  if(typeof key==="string"&&/^[A-Za-z0-9_-]{3,128}\|[A-Za-z0-9_-]{3,128}$/.test(key))add(key);
 }
 for(const row of (recent||[]).filter(r=>r.placement===placement).sort((x,y)=>Date.parse(y.impression_at)-Date.parse(x.impression_at)))add(rotationKey(row.campaign_id,row.creative_id));
 return new Map(keys.map((key,index)=>[key,index]));
}
const rotationRank=(ranks,campaign,creative)=>ranks.get(rotationKey(campaign,creative))??Infinity;
const compareRotation=(a,b)=>a===b?0:a>b?-1:1;
function campaignRotationRank(c,placement,ranks){
 return Math.max(-1,...(Array.isArray(c.creative_ids)?c.creative_ids:[]).filter(id=>(c.creative_placements?.[id]??c.placement)===placement).map(id=>rotationRank(ranks,c.campaign_id,id)));
}
function rotateCreatives(usable,preferred,seed,campaign,ranks){
 const variants=preferred.length?preferred:usable;
 const offset=seed%variants.length;
 const preferredIds=new Set(variants.map(a=>a.id));
 const ordered=[...variants.slice(offset),...variants.slice(0,offset),...usable.filter(a=>!preferredIds.has(a.id))];
 return ordered.sort((a,b)=>compareRotation(rotationRank(ranks,campaign,a.id),rotationRank(ranks,campaign,b.id)));
}
// El historial ordena alternativas. Solo la vista inmediata y los espacios
// ocupados se excluyen. La frecuencia diaria se controla por separado.
function rotationExclusions(hints,recent,placement,slot){
 const blocked=new Set();
 if(Array.isArray(hints))for(const key of hints.slice(0,12)){
  if(typeof key==="string"&&/^[A-Za-z0-9_-]{3,128}\|[A-Za-z0-9_-]{3,128}$/.test(key))blocked.add(key);
 }
 const ordered=(recent||[]).filter(r=>r.placement===placement&&Date.parse(r.impression_at)>Date.now()-60000).sort((a,b)=>Date.parse(b.impression_at)-Date.parse(a.impression_at));
 for(const row of [ordered[0],ordered.find(r=>r.slot===slot)]){
  if(row){const key=rotationKey(row.campaign_id,row.creative_id);if(key)blocked.add(key);}
 }
 return blocked;
}
// El orden ponderado de campañas se conserva tras la primera vuelta.
// Separar el último archivo aunque vuelva a publicarse con otro código.
function assetKey(c,id){
 const hash=c.creative_hashes?.[id];
 return /^[a-f0-9]{64}$/.test(hash||"")?hash:rotationKey(c.campaign_id,id);
}
function orderedRotationCandidates(pool,placement,ranks,blocked,counts={},paired="",day=today()){
 // Only rank the authorized pool. The hint for a simultaneous placement cannot
 // grant access, consume an impression, or remove the last valid alternative.
 const seen=new Set([...ranks.keys()].map(key=>key.split("|")[0]));
 const previous=new Set(pool.filter(c=>Number(counts[c.campaign_id])>0).map(c=>c.campaign_id));
 const recentFiles=new Set();
 for(const c of pool)for(const id of c.creative_ids||[]){
  if(ranks.has(rotationKey(c.campaign_id,id)))recentFiles.add(assetKey(c,id));
 }
 const last=new Set();
 for(const c of pool)for(const id of c.creative_ids||[]){
  if(rotationRank(ranks,c.campaign_id,id)===0||blocked.has(rotationKey(c.campaign_id,id)))last.add(assetKey(c,id));
 }

 return pool.flatMap(campaign=>(Array.isArray(campaign.creative_ids)?campaign.creative_ids:[])
  .filter(id=>(campaign.creative_placements?.[id]??campaign.placement)===placement&&rotationKey(campaign.campaign_id,id)&&!blocked.has(rotationKey(campaign.campaign_id,id)))
  .map(id=>({campaign,id,rank:rotationRank(ranks,campaign.campaign_id,id)})))
  .map(x=>{
   const c=x.campaign, key=c.campaign_id, file=assetKey(c,x.id);
   const fileRank=last.has(file)?2:recentFiles.has(file)?1:0;
   const viewed=previous.has(key)||seen.has(key);
   const visitedToday=c.counted_day===day&&Number(c.counted_daily)>0;
   // Break ties in the order already sampled by budget, strategy and quality.
   // Give an unserved eligible campaign a first opportunity before repeats.
   const rank=[fileRank,Number(key===paired),Number(viewed),Number(visitedToday),
     Number(x.rank!==Infinity),Number(x.rank===0)];
   return {...x,priority:rank.reduce((n,bit)=>n*2+bit,0)};
  })
  .sort((a,b)=>a.priority-b.priority||(a.campaign===b.campaign?compareRotation(a.rank,b.rank):0));
}
// Enviar solo los tamaños de las copias Full HD vinculadas al archivo público.
// El servicio de video vuelve a validar la autorización al solicitar los bytes.
function renditionBytes(r,ad,maxBytes){
 if(!r||r.original_src!==ad.src||r.width!==1080||r.height!==1920||
    !Number.isFinite(Number(r.duration))||Math.abs(Number(r.duration)-Number(ad.duration))>.25||
    !Number.isSafeInteger(r.byte_size)||r.byte_size<=0||r.byte_size>maxBytes)return 0;
 return r.byte_size;
}
async function playbackProfiles(db,campaignId,ad){
 if(ad.type!=="video"||!ad.src||!Number.isFinite(Number(ad.duration)))return undefined;
 const lookup=async(table,maxBytes)=>{
  const {data:r,error}=await db.from(table).select("original_src,width,height,duration,byte_size")
   .eq("campaign_id",campaignId).eq("creative_id",ad.id).maybeSingle();
  if(error)throw Error("PROFILE_READ_FAILED");
  return renditionBytes(r,ad,maxBytes);
 };
 try{
  const [hq,light,compact]=await Promise.all([
   lookup("taskflow_ads_video_renditions_hq_v1216",12*1024*1024),
   lookup("taskflow_ads_video_renditions_v1",8*1024*1024),
   lookup("taskflow_ads_video_renditions_low_v1",8*1024*1024).catch(()=>0)
  ]);
  return {hq,light,...(compact&&(!light||compact<light)?{compact}:{}),sourceHash:await digestHex(ad.src)};
 }catch(_){return undefined}
}
// El almacén anterior puede rechazar un archivo aunque siga publicado en
// Firestore. Consultar únicamente este origen y nunca seguir redirecciones.
const legacyStore="https://kt6bgw5amx9a1vij.public.blob.vercel-storage.com/ads/media/";
const mediaHealth=new Map();
async function legacyMediaBlocked(src){
 if(typeof src!=="string"||!src.startsWith(legacyStore)||src.length>2048)return false;
 const cached=mediaHealth.get(src);
 if(cached?.until>Date.now())return cached.blocked;
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),1200);
 try{
  const url=new URL(src);
  if(!url.href.startsWith(legacyStore))return false;
  const r=await fetch(url.href,{method:"HEAD",redirect:"error",credentials:"omit",signal:controller.signal});
  const blocked=[403,404,410].includes(r.status);
  if(blocked||r.ok){
   if(mediaHealth.size>=256)mediaHealth.delete(mediaHealth.keys().next().value);
   mediaHealth.set(src,{blocked,until:Date.now()+60000});
  }
  return blocked;
 }catch(_){return false}finally{clearTimeout(timer)}
}
function budgetProgress(c,day){
 const limit=Math.min(10000000,Math.floor(Number(c.budget_cents)/5));
 const delivered=Number(c.budget_type==="daily"?(c.counted_day===day?c.counted_daily:0):c.counted_total)||0;
 return {limit,delivered};
}
function deliveryOpen(c,day){
 const {limit,delivered}=budgetProgress(c,day);
 if(delivered>=limit)return false;
 if(!c.is_eligible||c.goal_suspended||(Number(c.impression_goal)>0&&Number(c.goal_delivered)>=Number(c.impression_goal)))return false;
 if((c.start_date&&c.start_date>day)||(c.end_date&&c.end_date<day)||dailyEquivalent(c)===null)return false;
 if(c.billing_state==="trial")return Date.parse(c.billing_trial_expires_at)>Date.now();
 if(c.billing_state==="paid"){
  const checked=Date.parse(c.billing_last_checked_at);
  return Number.isFinite(checked)&&today(new Date(checked))===day;
 }
 return c.billing_state==="promotional"||c.billing_state==="legacy"||c.billing_state==="complimentary";
}
// Recuperación si el dispositivo no recibe el listado público. Solo la pieza
// ya seleccionada, con los mismos filtros y el mismo token de confirmación.
function publicPiece(pub,creative){
 const {campaignId,objective,status,approvalStatus,start,end,country,region,city,ageMin,ageMax,interestTopics}=pub;
 const {id,src,placement=pub.placement,destination,type,width,height,duration,sound}=creative;
 return {campaignId,objective,status,approvalStatus,start,end,country,region,city,ageMin,ageMax,
  interestTopics:interests(interestTopics),ads:[{id,src,placement,destination,type,width,height,duration,sound}]};
}
// Inventario de cortesía para la portada y las interacciones del plan gratuito.
// Sin sesión de medición, reservas, confirmaciones, segmentación ni conversiones.
// Una campaña pagada o con objetivos de impresiones solo usa choose + confirm.
function generalCampaign(c,day){
 return ["promotional","complimentary"].includes(c.billing_state)&&!Number(c.impression_goal)&&
  Number(c.budget_cents)>0&&deliveryOpen(c,day)&&country(c.country)==="all"&&
  !c.region&&!c.city&&!c.neighborhood&&Number(c.age_min)===18&&Number(c.age_max)===65&&
  eligibleCandidate(c,{},day)&&VALID.test(c.campaign_id);
}
function generalCreative(c,pub,a,day){
 const slot=adPlacement(pub,a);
 return ["entry","interaction"].includes(slot)&&eligibleOnPublic(pub,c.campaign_id,slot)&&
  country(pub.country)==="all"&&!pub.region&&!pub.city&&!pub.neighborhood&&Number(pub.radius||0)===0&&
  Number(pub.ageMin)===18&&Number(pub.ageMax)===65&&
  (!pub.start||pub.start<=day)&&(!pub.end||pub.end>=day)&&
  interestsForPersonalization(pub.interestTopics,[],null)&&
  Array.isArray(c.creative_ids)&&c.creative_ids.includes(a.id)&&(c.creative_placements?.[a.id]??c.placement)===slot&&
  /^https:\/\//.test(a.src)&&!internalTarget(a.destination)&&
  (!a.destination||/^https:\/\//.test(a.destination))&&["video","image","gif"].includes(a.type);
}
async function generalInventory(req,db){
 const x=await body(req);
 if(!x||typeof x!=="object"||Array.isArray(x)||Object.keys(x).some(k=>k!=="business"))throw Error("BAD_INPUT");
 const day=today(),empty={day,items:[]};
 if(req.headers.has("authorization")||x.business===true){
  const user=await identity(req);
  const [access,profile]=await Promise.all([
   db.from("taskflow_paypal_entitlements").select("state,paid_until").eq("uid",user.uid).maybeSingle(),
   db.from("taskflow_ads_user_profiles").select("declared_age").eq("uid",user.uid).maybeSingle()
  ]);
  if(access.error||profile.error)throw Error("PROFILE_UNAVAILABLE");
  if((access.data?.state==="active"&&Date.parse(access.data.paid_until)>Date.now())||
    (profile.data&&!(Number(profile.data.declared_age)>=18)))return empty;
 }
 const {data:rows,error}=await db.from("taskflow_ads_delivery_campaigns")
  .select("campaign_id,placement,creative_ids,creative_placements,country,region,city,neighborhood,age_min,age_max,start_date,end_date,counted_day,counted_daily,counted_total,budget_cents,budget_type,frequency_cap,is_eligible,impression_goal,goal_suspended,billing_state")
  .eq("is_eligible",true).in("billing_state",["promotional","complimentary"]).in("country",["ALL","all"])
  .eq("age_min",18).eq("age_max",65).order("campaign_id").limit(500);
 if(error||!Array.isArray(rows))throw Error("SELECT_FAILED");
 const pool=rows.filter(c=>generalCampaign(c,day));
 if(!pool.length)return empty;
 // Acotar las lecturas externas y rotar también las campañas nuevas.
 for(let i=pool.length-1;i>0;i--){
  const n=Math.floor(Math.random()*(i+1));[pool[i],pool[n]]=[pool[n],pool[i]];
 }
 const subset=pool.slice(0,6),ids=subset.map(c=>c.campaign_id);
 const [docs,codes,profiles]=await Promise.all([
  Promise.all(subset.map(c=>firestore("adsPublicCampaigns/"+encodeURIComponent(c.campaign_id),null,2600).catch(()=>null))),
  db.from("taskflow_ads_creative_codes").select("campaign_id,creative_id,ad_code").in("campaign_id",ids),
  Promise.all(["taskflow_ads_video_renditions_hq_v1216","taskflow_ads_video_renditions_v1","taskflow_ads_video_renditions_low_v1"].map(table=>
    db.from(table).select("campaign_id,creative_id,original_src,width,height,duration,byte_size").in("campaign_id",ids)))
 ]);
 if(codes.error||!codes.data||docs.every(doc=>!doc))throw Error("SELECT_FAILED");
 const items=[];
 for(const [i,c] of subset.entries()){
  const pub=docs[i];
  if(!Array.isArray(pub?.ads)||pub.ads.length>12)continue;
  for(const a of pub.ads){
   if(!a||!generalCreative(c,pub,a,day))continue;
   const match=r=>r.campaign_id===c.campaign_id&&r.creative_id===a.id;
   const adCode=String(codes.data.find(match)?.ad_code||"");
   if(!/^[0-9]{6}$/.test(adCode))continue;
   let variants;
   if(a.type==="video"){
    const [hq,light,compact]=profiles.map((result,index)=>renditionBytes(result.data?.find(match),a,(index?8:12)*1024*1024));
    if(!light&&!hq&&await legacyMediaBlocked(a.src))continue;
    variants={hq,light,...(compact&&(!light||compact<light)?{compact}:{}),sourceHash:await digestHex(a.src)};
   }
   items.push({piece:publicPiece(pub,a),adCode,profiles:variants,cap:[1,2,3].includes(c.frequency_cap)?c.frequency_cap:1});
  }
 }
 return {day,items};
}

async function choose(req,db){
 const x=await body(req);
 const placement=String(x.placement||""),slot=String(x.slot||"");
 const rawSession=String(x.sessionId||"");
 if(!placements.has(placement)||! /^[A-Za-z0-9_-]{2,50}$/.test(slot)||! /^[a-fA-F0-9-]{24,80}$/.test(rawSession))throw Error("BAD_INPUT");
 let viewer;
 try{viewer=await identity(req)}catch(_){return {campaignId:null}}
 const personal=await privatePersonalization(db,viewer.uid);
 if(personal.under18)return {campaignId:null};
 // Perfilado exclusivamente con consentimiento adulto. Edad e intereses provienen
 // del perfil privado y de clics confirmados; ubicación de red sin GPS.
 const context={...await consentedArea(db,viewer.uid,personal.age),age:personal.age};
 const selectedInterests=interests(personal.interests);
 // Edad declarada de forma voluntaria, no comprobada documentalmente. Nunca aceptar
 // valores de edad enviados por el navegador en la solicitud de anuncios.
 const d=today(),hashArray=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(rawSession+"|"+d));
 const hash=[...new Uint8Array(hashArray)].map(x=>x.toString(16).padStart(2,"0")).join("");
 // Filtrar el país en la base privada antes del límite, para que las campañas
 // internacionales no queden desplazadas por campañas de otras geografías.
 const geoCountry=/^[A-Z]{2}$/.test(String(context.country||"").toUpperCase())?String(context.country).toUpperCase():"";
 const geoFilter=["ALL","all",""];
 if(geoCountry){geoFilter.push(geoCountry,geoCountry.toLowerCase());if(geoCountry==="GT")geoFilter.push("Guatemala","guatemala")}
 // Paginación estable para que todos los anunciantes participen en la rotación.
 const rows=[];
 let cursor="";
 for(;;){
  let query=db.from("taskflow_ads_delivery_campaigns")
  .select("campaign_id,owner_uid,placement,delivery_placements,creative_placements,country,region,city,neighborhood,age_min,age_max,start_date,end_date,counted_day,counted_daily,counted_total,budget_cents,budget_type,delivery_strategy,frequency_cap,budget_distribution,ab_test,creative_ids,creative_hashes,is_eligible,objective,impression_goal,goal_delivered,goal_suspended,billing_state,billing_trial_expires_at,billing_last_checked_at")
  .eq("is_eligible",true).or("placement.eq."+placement+",delivery_placements.cs.{"+placement+"}").in("country",geoFilter).order("campaign_id").limit(100);
  if(cursor)query=query.gt("campaign_id",cursor);
  const {data:page,error}=await query;
  if(error||!Array.isArray(page))throw Error("SELECT_FAILED");
  rows.push(...page);
  if(page.length<100)break;
  const next=page.at(-1).campaign_id;
  if(!next||cursor===next)throw Error("SELECT_FAILED");
  cursor=next;
 }
 // La zona procede únicamente de la declaración consentida del usuario.
 let pool=rows.filter(c=>deliveryOpen(c,d)&&eligibleCandidate(c,context,d));
 if(!pool.length)return {campaignId:null};
 const recent=[],counts=Object.create(null),quality=Object.create(null);
 // Las listas IN se envían en la URL. Mantenerlas acotadas incluso con IDs largos.
 for(let i=0;i<pool.length;i+=40){
  const ids=pool.slice(i,i+40).map(c=>c.campaign_id);
  const [history,signals,keys]=await Promise.all([
   db.from("taskflow_ads_delivery_selections")
    .select("campaign_id,creative_id,placement,slot,impression_at").eq("session_hash",hash).eq("day",d).not("impression_at","is",null).in("campaign_id",ids).limit(500),
   db.rpc("taskflow_ads_recent_quality",{p_ids:ids,p_since:new Date(Date.now()-14*86400000).toISOString()}),
   db.from("taskflow_ads_conversion_keys").select("campaign_id").in("campaign_id",ids)
  ]);
  if(history.error||signals.error||keys.error)throw Error("SELECT_FAILED");
  recent.push(...(history.data||[]));
  const connected=new Set((keys.data||[]).map(x=>x.campaign_id));
  for(const x of signals.data||[])quality[x.campaign_id]={...x,trackingConfigured:connected.has(x.campaign_id)};
 }
 for(const c of recent)counts[c.campaign_id]=(counts[c.campaign_id]||0)+1;
 pool=pool.filter(c=>(counts[c.campaign_id]||0)<([1,2,3].includes(Number(c.frequency_cap))?Number(c.frequency_cap):3));
 if(!pool.length)return {campaignId:null};
 const ranks=rotationRanks(x.recentCreativeKeys,recent,placement);
 const blocked=rotationExclusions(x.excludedCreativeKeys,recent,placement,slot);
 const paired=typeof x.pairedCampaign==="string"&&VALID.test(x.pairedCampaign)?x.pairedCampaign:"";
 const ordered=orderedRotationCandidates(sample(pool,counts,quality),placement,ranks,blocked,counts,paired,d);
 // Validar cada creativo real en orden global. Un creativo inexistente de una campaña
 // nunca otorga prioridad a otro creativo que ya fue visto.
 const verified=new Map(),documents=new Map();
 const deadline=Date.now()+5200;
 for(const candidate of ordered){
  const campaign=candidate.campaign;
  if(!verified.has(campaign.campaign_id)){
   if(Date.now()>=deadline)break;
   let pub;
   try{pub=await firestore("adsPublicCampaigns/"+encodeURIComponent(campaign.campaign_id),null,Math.min(2500,Math.max(100,deadline-Date.now())))}
   catch{verified.set(campaign.campaign_id,[]);continue}
   let usable=[];
   if(eligibleOnPublic(pub,campaign.campaign_id,placement)&&Number(pub.radius||0)===0&&!pub.neighborhood&&interestsForPersonalization(pub.interestTopics,selectedInterests,personal.age)&&eligibleCandidate({...campaign,...{
    country:pub.country||"",region:pub.region||"",city:pub.city||"",neighborhood:pub.neighborhood||"",
    age_min:Number(pub.ageMin)||18,age_max:Number(pub.ageMax)||65,
    start_date:pub.start||null,end_date:pub.end||null,is_eligible:true
   }},context,d)){
    const owned=new Set(Array.isArray(campaign.creative_ids)?campaign.creative_ids:[]);
    usable=(Array.isArray(pub.ads)?pub.ads:[]).filter(a=>VALID.test(String(a?.id||""))&&owned.has(String(a.id))&&adPlacement(pub,a)===placement&&(campaign.creative_placements?.[a.id]??campaign.placement)===placement);
   }
   if(usable.length)documents.set(campaign.campaign_id,pub);
   verified.set(campaign.campaign_id,usable);
  }
  const creative=verified.get(campaign.campaign_id).find(a=>String(a.id)===candidate.id);
  if(!creative)continue;
  const target=internalTarget(creative.destination);
  if(target&&(geoCountry!=="GT"||country(campaign.country)!=="gt"||!await permitTarget(db,viewer.uid,campaign.owner_uid,target)))continue;
  const legacy=typeof creative.src==="string"&&creative.src.startsWith(legacyStore);
  const profiles=(legacy||x.fullHD===true)?await playbackProfiles(db,campaign.campaign_id,creative):undefined;
  if(legacy&&!profiles?.hq&&!profiles?.light&&await legacyMediaBlocked(creative.src))continue;
  const {data:registered,error:codeError}=await db.from("taskflow_ads_creative_codes").select("ad_code")
   .eq("campaign_id",campaign.campaign_id).eq("creative_id",String(creative.id)).maybeSingle();
  if(codeError)throw Error("SELECT_FAILED");
  if(!/^[0-9]{6}$/.test(String(registered?.ad_code||"")))continue;
  const audienceCountry=/^[A-Z]{2}$/.test(String(context.country||"").toUpperCase())?String(context.country).toUpperCase():"";
  const {data:token,error:failed}=await db.rpc("taskflow_ads_register_international_selection",
   {p_hash:hash,p_campaign_id:campaign.campaign_id,p_placement:placement,p_slot:slot,p_creative_id:String(creative.id),p_audience_country:audienceCountry});
  if(failed)throw Error("SELECT_FAILED");
  if(typeof token==="string"&&/^[a-f0-9-]{36}$/i.test(token)){
   if(target&&!await permitTarget(db,viewer.uid,campaign.owner_uid,target,{selection:token,ad_id:campaign.campaign_id,piece:String(creative.id)}))continue;
   return {campaignId:campaign.campaign_id,adId:String(creative.id),
    ...(x.resolveCreative===true?{piece:publicPiece(documents.get(campaign.campaign_id),creative)}:{}),
    adCode:String(registered.ad_code),selectionToken:token,profiles:x.fullHD===true?profiles:undefined};
  }
 }
 return {campaignId:null};
}

async function confirmDelivery(req,db){
 const x=await body(req);
 const token=String(x?.selectionToken||""),id=String(x?.campaignId||""),
  creative=String(x?.adId||""),slot=String(x?.slot||""),session=String(x?.sessionId||"");
 const type=String(x?.event||"");
 if(!/^[a-f0-9-]{36}$/i.test(token)||!VALID.test(id)||!VALID.test(creative)
  ||!/^[A-Za-z0-9_-]{2,50}$/.test(slot)||!/^[a-fA-F0-9-]{24,80}$/.test(session)
  ||!["impression","click"].includes(type))throw Error("BAD_INPUT");
 const {data:row,error}=await db.from("taskflow_ads_delivery_selections")
  .select("session_hash,campaign_id,creative_id,slot,day,selected_at,impression_at,click_at")
  .eq("selection_token",token).maybeSingle();
 if(error)throw Error("CONFIRM_FAILED");
 if(!row||row.campaign_id!==id||row.creative_id!==creative||row.slot!==slot)return {ok:false};
 const signed=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(session+"|"+row.day));
 const hash=[...new Uint8Array(signed)].map(b=>b.toString(16).padStart(2,"0")).join("");
 if(hash!==row.session_hash)return {ok:false};
 if(type==="impression"&&!row.impression_at){
  const pub=await firestore("adsPublicCampaigns/"+encodeURIComponent(id));
  if(!pub||pub.status!=="active"||pub.approvalStatus!=="approved"
    ||!Array.isArray(pub.ads)||!pub.ads.some(a=>a.id===creative))return {ok:false};
 }
 // Single atomic database transaction performs deduplication, quota and click-order enforcement.
 const {data:status,error:writeError}=await db.rpc("taskflow_ads_confirm_creative_selection",
  {p_token:token,p_hash:hash,p_campaign_id:id,p_creative_id:creative,p_slot:slot,p_event:type});
 if(writeError)throw Error("CONFIRM_FAILED");
 if(status==="recorded"&&type==="click"){
  // El evento fue confirmado en SQL antes de aprender. Evitar duplicados y
  // no crear perfiles para sesiones sin cuenta, menores o personas sin consentimiento.
  try{
   const viewer=await identity(req);
   const pub=await firestore("adsPublicCampaigns/"+encodeURIComponent(id));
   const categories=interests(pub?.interestTopics);
   if(categories.length){
    const {error:learnError}=await db.rpc("taskflow_ads_track_verified_interest",{
     p_uid:viewer.uid,p_topics:categories
    });
    if(learnError)console.warn("Interest update was not committed");
   }
  }catch(_){/* Los clics siguen siendo válidos aunque no exista perfil personalizable. */}
 }
 if(status==="recorded"||status==="duplicate")return {ok:true,duplicate:status==="duplicate"};
 return {ok:false,reason:status==="quota_reached"?"LIMIT_REACHED":"NOT_CONFIRMED"};
}

// Metrics backed only by confirmed selection records. Prior unverified logs remain separate.
async function verifiedMetrics(req,db){
 const user=await identity(req),query=new URL(req.url).searchParams;
 const ids=[...new Set(String(query.get("campaignIds")||"").split(",").filter(Boolean))];
 if(!ids.length||ids.length>12||ids.some(id=>!VALID.test(id)))throw Error("BAD_INPUT");
 const campaigns=Object.create(null),authorized=[];
 for(const id of ids){
  if(user.admin){authorized.push(id);continue}
  const own=await firestore("users/"+encodeURIComponent(user.uid)+"/adsCampaigns/"+encodeURIComponent(id),user.token);
  if(!own||(own.ownerUid&&own.ownerUid!==user.uid)){campaigns[id]={error:"Sin acceso"};continue}
  // Firestore IDs are scoped to users, whereas the verified ledger uses global campaign IDs.
  // Never authorize private ledger data from a client-created document alone.
  const {data:distribution,error:ownershipError}=await db.from("taskflow_ads_delivery_campaigns")
   .select("owner_uid").eq("campaign_id",id).maybeSingle();
  if(ownershipError)throw Error("METRICS_FAILED");
  if(distribution&&distribution.owner_uid!==user.uid){campaigns[id]={error:"Sin acceso"};continue}
  if(!distribution){
   campaigns[id]={dailyReach:null,impressions:0,clicks:0,ctr:0,byAd:{},byDay:{},byPlacement:{},partial:false,
    requestedImpressions:0,authorizedGoal:0,deliveredSinceAuthorization:0,outstandingImpressions:null,
    goalStatus:"not_synced",goalApprovedAt:null,scheduledEnd:null,deliveryCreditCents:0,
    zeroImpressionDaysCredited:0,authorizedGoalCreditCents:0,distributionSynchronized:false,
    trackingConfigured:false,goalEvents:{visits:0,leads:0,purchases:0,installs:0,revenueGtqMinor:0}};
   continue;
  }
  authorized.push(id);
 }
 if(!authorized.length)return {periodDays:30,campaigns,source:"verified-selections",exact:true};
 // SQL computes exact counts without a page cap; source is confirmed ledger, never selections alone.
 const {data:rows,error}=await db.rpc("taskflow_ads_metrics_exact",
  {p_ids:authorized,p_since:new Date(Date.now()-30*86400000).toISOString()});
 if(error)throw Error("METRICS_FAILED");
 const {data:targets,error:targetError}=await db.from("taskflow_ads_delivery_campaigns")
  .select("campaign_id,owner_uid,requested_impressions,impression_goal,goal_delivered,goal_approved_at,goal_suspended,is_eligible,end_date")
  .in("campaign_id",authorized);
 if(targetError)throw Error("METRICS_FAILED");
 // Agregar en SQL: evita que el límite de filas del Data API oculte créditos.
 const [creditResult,formatResult]=await Promise.all([db.rpc("taskflow_ads_delivery_credit_metrics",{p_ids:authorized}),db.rpc("taskflow_ads_metrics_by_placement",{p_ids:authorized,p_since:new Date(Date.now()-30*86400000).toISOString()})]);
 if(formatResult.error)throw Error("METRICS_FAILED");
 const formatMetrics=Object.fromEntries((formatResult.data||[]).map(row=>[row.campaign_id,row.by_placement]));
 if(creditResult.error)throw Error("METRICS_FAILED");
 const credits=Object.fromEntries((creditResult.data||[]).map(row=>[
  row.campaign_id,{totalCents:Number(row.total_cents)||0,
   zeroDays:Number(row.zero_days)||0,
   goalShortfallCents:Number(row.goal_shortfall_cents)||0}
 ]));
 const [goals,keys,reach]=await Promise.all([
  db.rpc("taskflow_ads_goal_metrics",{p_ids:authorized,p_since:new Date(Date.now()-30*86400000).toISOString()}),
  db.from("taskflow_ads_conversion_keys").select("campaign_id").in("campaign_id",authorized),
  db.rpc("taskflow_ads_daily_session_reach",{p_ids:authorized})
 ]);
 if(goals.error||keys.error)throw Error("METRICS_FAILED");
 const perGoal=Object.fromEntries((goals.data||[]).map(x=>[x.campaign_id,x]));
 const configured=new Set((keys.data||[]).map(x=>x.campaign_id));
 const quota=Object.fromEntries((targets||[]).map(x=>[x.campaign_id,x]));
 for(const id of authorized){
  const row=(rows||[]).find(x=>x.campaign_id===id);
  if(!row)throw Error("METRICS_FAILED");
  const current=reach?.error?null:reach?.data?.find(v=>v.campaign_id===id);
  const sessions=Number(current?.sessions),dayViews=Number(current?.impressions);
  const dailyReach=current?.reach_day===today()&&Number.isSafeInteger(sessions)&&sessions>=0&&
   Number.isSafeInteger(dayViews)&&sessions<=dayViews?{day:current.reach_day,sessions,impressions:dayViews}:null;
  const t=quota[id],imps=Number(row.impressions)||0,clicks=Number(row.clicks)||0;
  const requested=Math.max(0,Number(t?.requested_impressions)||0);
  const goal=Math.max(0,Number(t?.impression_goal)||0),delivered=Math.max(0,Number(t?.goal_delivered)||0);
  const overdue=goal>0&&delivered<goal&&t?.end_date&&t.end_date<today();
  const status=!t?"not_synced":overdue?"overdue":t.goal_suspended?"suspended":goal>0?(delivered>=goal?"completed":"authorized"):requested>0?"requested":"no_goal";
  campaigns[id]={
   dailyReach,impressions:imps,clicks,ctr:imps?Math.round(clicks*10000/imps)/100:0,
   byAd:row.by_ad||{},byDay:row.by_day||{},byPlacement:formatMetrics[id]||{},partial:false,
   requestedImpressions:requested,authorizedGoal:goal,deliveredSinceAuthorization:delivered,
   outstandingImpressions:goal>0?Math.max(0,goal-delivered):null,
   goalStatus:status,goalApprovedAt:t?.goal_approved_at||null,scheduledEnd:t?.end_date||null,
   deliveryCreditCents:credits[id]?.totalCents||0,
   zeroImpressionDaysCredited:credits[id]?.zeroDays||0,
   authorizedGoalCreditCents:credits[id]?.goalShortfallCents||0,
   distributionSynchronized:!!t,
   trackingConfigured:configured.has(id),
   goalEvents:{visits:Number(perGoal[id]?.visits)||0,leads:Number(perGoal[id]?.leads)||0,
    purchases:Number(perGoal[id]?.purchases)||0,installs:Number(perGoal[id]?.installs)||0,
    revenueGtqMinor:Number(perGoal[id]?.revenue_gtq_minor)||0}
  };
 }
 return {periodDays:30,campaigns,source:"verified-selections",exact:true};
}


// Broad historical inventory cannot prove delivery for narrow or interest-targeted audiences.
function hasUnprovenGoalTargeting(c){
 return (Number(c.radius)||0)!==0||(Number(c.ageMin)||18)!==18||(Number(c.ageMax)||65)!==65||
  !!String(c.region||'').trim()||!!String(c.city||'').trim()||!!String(c.neighborhood||'').trim()||
  (c.interestTopics!=null&&(!Array.isArray(c.interestTopics)||c.interestTopics.length>0));
}
// Capacity authorization is restricted to verified ADS administrators.
// Authorization enables a capped delivery target, not a fabricated past result.
async function authorizeImpressions(req,db){
 const admin=await identity(req);
 if(!admin.admin)throw Error("NO_ACCESS");
 const x=await body(req),id=String(x?.campaignId||""),uid=String(x?.ownerUid||"");
 if(!VALID.test(id)||!VALID.test(uid))throw Error("BAD_INPUT");
 const owner=await firestore("users/"+encodeURIComponent(uid)+"/adsCampaigns/"+encodeURIComponent(id),admin.token);
 if(!owner||owner.ownerUid!==uid)return {ok:false,reason:"CAMPAIGN_NOT_FOUND"};
 if(owner.status!=="active"||owner.approvalStatus!=="approved")
  return {ok:false,reason:"CAMPAIGN_NOT_APPROVED"};
 // The application cannot verify precise age or distance. Never authorize
 // contracted targets against unsupported radius/age assertions.
 if(new Set(Object.values(creativePlacementMap(owner))).size!==1)return {ok:false,reason:"CAPACITY_UNPROVEN"};
 if(hasUnprovenGoalTargeting(owner))
  return {ok:false,reason:"AUDIENCE_NOT_PROVEN"};
 const pub=await firestore("adsPublicCampaigns/"+encodeURIComponent(id));
 if(!eligibleOnPublic(pub,id,String(owner.placement||"")))
  return {ok:false,reason:"CAMPAIGN_NOT_PUBLISHED"};
  if(!matchingCreativePlacements(owner,pub)||new Set(Object.values(creativePlacementMap(pub))).size!==1)return {ok:false,reason:"CAPACITY_UNPROVEN"};
  if(hasUnprovenGoalTargeting(pub))return {ok:false,reason:"AUDIENCE_NOT_PROVEN"};
 // The SQL procedure serializes approvals competing for the same placement,
 // requires seven days of confirmed events, and rejects unsupported targeting.
 const {data:status,error}=await db.rpc("taskflow_ads_authorize_impression_goal",
  {p_campaign_id:id,p_owner_uid:uid});
 if(error)throw Error("GOAL_FAILED");
 return {ok:status==="AUTHORIZED"||status==="ALREADY_AUTHORIZED",
  reason:typeof status==="string"?status:"GOAL_FAILED"};
}


async function digestHex(value){
 const raw=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
 return [...new Uint8Array(raw)].map(n=>n.toString(16).padStart(2,"0")).join("");
}
async function conversionSetup(req,db){
 const user=await identity(req),x=await body(req),id=String(x?.campaignId||"");
 const action=String(x?.action||"create");
 if(!VALID.test(id)||!["create","rotate"].includes(action))throw Error("BAD_INPUT");
 const owner=await firestore("users/"+encodeURIComponent(user.uid)+"/adsCampaigns/"+encodeURIComponent(id),user.token);
 if(!owner||owner.ownerUid!==user.uid)throw Error("NO_ACCESS");
 if(!["traffic","sales","leads","app"].includes(String(owner.objective||"")))
  return {ok:false,reason:"OBJECTIVE_NOT_SUPPORTED"};
 const {data:distribution,error:syncError}=await db.from("taskflow_ads_delivery_campaigns")
  .select("campaign_id").eq("campaign_id",id).eq("owner_uid",user.uid).maybeSingle();
 if(syncError)throw Error("STORE_NOT_READY");
 if(!distribution)return {ok:false,reason:"SYNCHRONIZATION_REQUIRED"};
 const {data:present,error}=await db.from("taskflow_ads_conversion_keys").select("campaign_id").eq("campaign_id",id).maybeSingle();
 if(error)throw Error("STORE_NOT_READY");
 if(present&&action==="create")return {ok:true,configured:true,created:false};
 const secret="tfads_v1_"+[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join("");
 const {error:write}=await db.from("taskflow_ads_conversion_keys").upsert({
  campaign_id:id,owner_uid:user.uid,secret_hash:await digestHex(secret),rotated_at:new Date().toISOString()
 },{onConflict:"campaign_id"});
 if(write)throw Error("STORE_NOT_READY");
 return {ok:true,configured:true,created:true,apiKey:secret};
}
async function conversionRecord(req,db){
 const bearer=(req.headers.get("authorization")||"").match(/^Bearer (tfads_v1_[a-f0-9]{64})$/);
 if(!bearer)throw Error("NO_ACCESS");
 const x=await body(req),id=String(x?.campaignId||""),token=String(x?.clickId||"");
 const event=String(x?.event||""),externalId=String(x?.externalId||"").trim();
 const currency=String(x?.currency||"GTQ").toUpperCase(),amount=Number(x?.valueMinor??0);
 if(!VALID.test(id)||!/^[a-f0-9-]{36}$/i.test(token)||!["visit","lead","purchase","install"].includes(event)
 ||externalId.length<4||externalId.length>128||!Number.isSafeInteger(amount)||amount<0||amount>1000000000000
 ||!/^[A-Z]{3}$/.test(currency))throw Error("BAD_INPUT");
 const {data:stored,error}=await db.from("taskflow_ads_conversion_keys").select("secret_hash").eq("campaign_id",id).maybeSingle();
 if(error)throw Error("STORE_NOT_READY");
 if(!stored)return {ok:false};
 const check=await digestHex(bearer[1]),reference=String(stored.secret_hash||"");
 let diff=0;for(let i=0;i<64;i++)diff|=check.charCodeAt(i)^reference.charCodeAt(i);
 if(diff!==0||reference.length!==64)return {ok:false};
 // Merchant references are hashed before storage; no email, phone or customer ID is stored.
 const referenceHash=await digestHex(id+"|"+event+"|"+externalId);
 const {data:status,error:saveError}=await db.rpc("taskflow_ads_record_goal_event",{
  p_campaign_id:id,p_token:token,p_event:event,p_external_hash:referenceHash,p_value_minor:amount,p_currency:currency
 });
 if(saveError)throw Error("RECORD_FAILED");
 return {ok:status==="RECORDED"||status==="DUPLICATE",
  duplicate:status==="DUPLICATE",reason:status==="RECORDED"||status==="DUPLICATE"?undefined:"NOT_ATTRIBUTED"};
}


// Identificador para reportes, visible solo al propietario o administrador acreditado.
async function readCreativeCodes(req,db){
 const user=await identity(req),x=await body(req),id=String(x?.campaignId||"");
 if(!VALID.test(id))throw Error("BAD_INPUT");
 const ownerUid=user.admin&&VALID.test(String(x?.ownerUid||""))?String(x.ownerUid):user.uid;
 const owned=await firestore("users/"+encodeURIComponent(ownerUid)+"/adsCampaigns/"+encodeURIComponent(id),user.token);
 if(!owned||(owned.ownerUid&&owned.ownerUid!==ownerUid))throw Error("NO_ACCESS");
 const {data:distribution,error:ownershipError}=await db.from("taskflow_ads_delivery_campaigns")
  .select("owner_uid").eq("campaign_id",id).maybeSingle();
 if(ownershipError)throw Error("SELECT_FAILED");
 if(!distribution)return {campaignId:id,ads:[]};
 if(distribution.owner_uid!==ownerUid)throw Error("NO_ACCESS");
 const {data,error}=await db.from("taskflow_ads_creative_codes")
  .select("creative_id,ad_code").eq("campaign_id",id).limit(12);
 if(error)throw Error("SELECT_FAILED");
 return {campaignId:id,ads:data||[]};
}

// Only a global, non-identifying availability signal; never expose profile counts or rows.
async function interestInventoryState(db){
 try{
  const now=Date.now(),profiles="taskflow_ads_user_profiles";
  const {count,error}=await db.from("taskflow_ads_interest_scores")
   .select("topic,taskflow_ads_user_profiles!inner(uid)",{count:"exact",head:true})
   .in("topic",INTERESTS).gte("updated_at",new Date(now-90*86400000).toISOString())
   .eq(profiles+".profiling_consent",true).gte(profiles+".declared_age",18)
   .gte(profiles+".age_declared_at",new Date(now-365*86400000).toISOString());
  if(error||!Number.isSafeInteger(count)||count<0)return "unknown";
  return count===0?"empty":"possible";
 }catch(_){return "unknown"}
}
async function ownerCampaignRows(db,uid,fields){
 const rows=[];
 let cursor="";
 for(;;){
  let q=db.from("taskflow_ads_delivery_campaigns").select(fields)
   .eq("owner_uid",uid).order("campaign_id").limit(100);
  if(cursor)q=q.gt("campaign_id",cursor);
  const {data:page,error}=await q;
  if(error||!Array.isArray(page))throw Error("SELECT_FAILED");
  rows.push(...page);
  if(page.length<100)return rows;
  const next=page.at(-1).campaign_id;
  if(!next||next===cursor)throw Error("SELECT_FAILED");
  cursor=next;
 }
}
// Consultar el regalo independientemente de informes, campañas y códigos.
// El titular procede únicamente de Firebase. El cliente no elige importes ni divisas.
async function creditOnly(req,db){
 const user=await identity(req);
 const input=await body(req);
 const cc=typeof input?.country==="string"?input.country.trim().toUpperCase():"";
 const credit=await accountCredit(db,user.uid,user.token,cc);
 return {credit,budgetCurrency:credit.currency};
}
async function accountAdvertiserStatus(req,db){
 const user=await identity(req);
 const credit=await accountCredit(db,user.uid,user.token);
 const rows=await ownerCampaignRows(db,user.uid,
  "campaign_id,billing_state,billing_trial_expires_at,is_eligible,billing_last_checked_at,goal_suspended,impression_goal,goal_delivered,start_date,end_date,budget_type,budget_cents,counted_day,counted_daily,counted_total");
 const day=today();
 const campaigns=rows.map(c=>({campaign_id:c.campaign_id,billing_state:c.billing_state,
  billing_trial_expires_at:c.billing_trial_expires_at,is_eligible:deliveryOpen(c,day)}));
 const codes=[];
 for(let i=0;i<campaigns.length;i+=40){
  const ids=campaigns.slice(i,i+40).map(c=>c.campaign_id);
  let cursor="";
  for(;;){
   let q=db.from("taskflow_ads_creative_codes").select("campaign_id,creative_id,ad_code")
    .in("campaign_id",ids).order("ad_code").limit(500);
   if(cursor)q=q.gt("ad_code",cursor);
   const {data:page,error}=await q;
   if(error||!Array.isArray(page))throw Error("SELECT_FAILED");
   codes.push(...page);
   if(page.length<500)break;
   const next=page.at(-1).ad_code;
   if(!next||next===cursor)throw Error("SELECT_FAILED");
   cursor=next;
  }
 }
 const {data:grant,error:grantError}=await db.from("taskflow_ads_trial_grants")
  .select("campaign_id,created_at,expires_at").eq("owner_uid",user.uid).maybeSingle();
 if(grantError)throw Error("SELECT_FAILED");
 return {complete:true,campaigns,adCodes:codes,budgetCurrency:credit.currency,credit,trial:grant||null,interestInventory:await interestInventoryState(db)};
}


/* Perfil privado: edad declarada y personalización voluntaria.
   Se conserva un resumen por categoría, no un historial de páginas o anuncios. */
async function adProfile(req,db){
 const user=await identity(req);
 const {data:profile,error}=await db.from("taskflow_ads_user_profiles")
  .select("declared_age,age_declared_at,profiling_consent").eq("uid",user.uid).maybeSingle();
 if(error)throw Error("PROFILE_UNAVAILABLE");
 let categories=[];
 const active=profile?.profiling_consent===true && Number(profile?.declared_age)>=18 &&
   Date.parse(String(profile?.age_declared_at||""))>Date.now()-365*86400000;
 if(active){
  const {data:rows,error:topicsError}=await db.from("taskflow_ads_interest_scores")
   .select("topic,score,updated_at").eq("uid",user.uid)
   .gte("updated_at",new Date(Date.now()-90*86400000).toISOString())
   .order("score",{ascending:false}).limit(10);
  if(topicsError)throw Error("PROFILE_UNAVAILABLE");
  categories=(rows||[]).map(r=>({topic:r.topic,score:r.score}));
 }
 return {age:profile?.declared_age??null,ageDeclaredAt:profile?.age_declared_at||null,
  personalizationConsent:active,consentSaved:profile?.profiling_consent===true,
  ageNeedsReview:!!profile?.age_declared_at&&!active&&Number(profile.declared_age)>=18,
  interests:categories};
}
async function setAdProfile(req,db){
 const user=await identity(req),values=await body(req);
 const age=Number(values?.age);
 if(!Number.isInteger(age)||age<13||age>120||typeof values?.personalizationConsent!=="boolean")
  throw Error("BAD_INPUT");
 const consent=age>=18&&values.personalizationConsent===true;
 const {error}=await db.from("taskflow_ads_user_profiles").upsert({
  uid:user.uid,declared_age:age,age_declared_at:new Date().toISOString(),
  profiling_consent:consent,updated_at:new Date().toISOString()
 },{onConflict:"uid"});
 if(error)throw Error("PROFILE_UNAVAILABLE");
 if(!consent){
  const {error:clearError}=await db.from("taskflow_ads_interest_scores")
   .delete().eq("uid",user.uid);
  if(clearError)throw Error("PROFILE_UNAVAILABLE");
 }
 return {ok:true,age,personalizationConsent:consent,ageSource:"user_declared_unverified"};
}
async function clearLearnedInterests(req,db){
 const user=await identity(req);
 const {error}=await db.from("taskflow_ads_interest_scores").delete().eq("uid",user.uid);
 if(error)throw Error("PROFILE_UNAVAILABLE");
 return {ok:true};
}
async function privatePersonalization(db,uid){
 const {data:profile,error}=await db.from("taskflow_ads_user_profiles")
 .select("declared_age,age_declared_at,profiling_consent").eq("uid",uid).maybeSingle();
 if(error)throw Error("PROFILE_UNAVAILABLE");
 if(!profile)return {age:null,under18:false,interests:[]};
 const years=Number(profile.declared_age);
 if(Number.isInteger(years)&&years<18)return {age:null,under18:true,interests:[]};
 const consent=profile.profiling_consent===true &&
  Number.isInteger(years)&&years>=18&&Date.parse(profile.age_declared_at)>Date.now()-365*86400000;
 if(!consent)return {age:null,under18:false,interests:[]};
 const {data:rows,error:topicsError}=await db.from("taskflow_ads_interest_scores")
  .select("topic,score").eq("uid",uid)
  .gte("updated_at",new Date(Date.now()-90*86400000).toISOString())
  .order("score",{ascending:false}).limit(3);
 if(topicsError)throw Error("PROFILE_UNAVAILABLE");
 return {age:years,under18:false,interests:interests((rows||[]).map(v=>v.topic))};
}

async function findAdByReportCode(req,db){
 const user=await identity(req);
 if(!user.admin)throw Error("NO_ACCESS");
 const code=String(new URL(req.url).searchParams.get("code")||"");
 if(!/^[0-9]{6}$/.test(code))throw Error("BAD_INPUT");
 const {data,error}=await db.from("taskflow_ads_creative_codes")
   .select("campaign_id,creative_id,assigned_at").eq("ad_code",code).maybeSingle();
 if(error)throw Error("SELECT_FAILED");
 const campaignId=data?.campaign_id||null;
 let ownerUid=null;
 if(campaignId){
  const {data:entry,error:ownerError}=await db.from("taskflow_ads_delivery_campaigns")
   .select("owner_uid").eq("campaign_id",campaignId).maybeSingle();
  if(ownerError)throw Error("SELECT_FAILED");
  ownerUid=entry?.owner_uid||null;
 }
 return {code,found:!!data,campaignId,ownerUid,
  adId:data?.creative_id||null,assignedAt:data?.assigned_at||null};
}

Deno.serve(async req=>{ const origin=req.headers.get("origin");
 if(origin&&origin!==ORIGIN)return response(req,403,{error:"NOT_ALLOWED"});
 if(req.method==="OPTIONS"){
  const headers=new Headers({"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Methods":"GET,POST,OPTIONS","Access-Control-Allow-Headers":"Authorization,Content-Type","Cache-Control":"no-store"});
  return new Response(null,{status:204,headers});
 }
 const path=new URL(req.url).pathname;
 if(path.endsWith("/geo/presence"))return response(req,410,{error:"LOCATION_IS_LOCAL"});
 if(req.method!=="POST"&&!(req.method==="GET"&&(path.endsWith("/metrics")||path.endsWith("/geo/available")||path.endsWith("/admin/report-code"))))return response(req,405,{error:"METHOD_NOT_ALLOWED"});
 try{
  const db=client();
  if(req.method==="GET"&&path.endsWith("/metrics"))return response(req,200,await verifiedMetrics(req,db));
  if(req.method==="GET"&&path.endsWith("/geo/available"))return response(req,200,await availableGeoInventory(req,db));
  if(req.method==="GET"&&path.endsWith("/admin/report-code"))return response(req,200,await findAdByReportCode(req,db));
  if(path.endsWith("/codes"))return response(req,200,await readCreativeCodes(req,db));
  if(path.endsWith("/account/credit"))return response(req,200,await creditOnly(req,db));
  if(path.endsWith("/account/status"))return response(req,200,await accountAdvertiserStatus(req,db));
  if(path.endsWith("/profile/get"))return response(req,200,await adProfile(req,db));
  if(path.endsWith("/profile/set"))return response(req,200,await setAdProfile(req,db));
  if(path.endsWith("/profile/clear-interests"))return response(req,200,await clearLearnedInterests(req,db));
  if(path.endsWith("/audience/area"))return response(req,200,await saveDeclaredArea(req,db));
  if(path.endsWith("/geo/withdraw"))return response(req,200,await presenceWithdraw(req,db));
  if(path.endsWith("/sync/owned"))return response(req,200,await syncOwnerCampaigns(req,db));
  if(path.endsWith("/sync/admin"))return response(req,200,await reconcileAdminDelivery(req,db));
  if(path.endsWith("/sync"))return response(req,200,await sync(req,db));
  if(path.endsWith("/general/v1"))return response(req,200,await generalInventory(req,db));
  if(path.endsWith("/choose")||path.endsWith("/choose/v161"))return response(req,200,await choose(req,db));
  if(path.endsWith("/confirm"))return response(req,200,await confirmDelivery(req,db));
  if(path.endsWith("/goal/authorize"))return response(req,200,await authorizeImpressions(req,db));
  if(path.endsWith("/conversion/setup"))return response(req,200,await conversionSetup(req,db));
  if(path.endsWith("/conversion/record"))return response(req,200,await conversionRecord(req,db));
  return response(req,404,{error:"NOT_FOUND"});
 }catch(e){
  if(e?.message==="COUNTRY_REQUIRED")return response(req,409,{error:"COUNTRY_REQUIRED"});
  // Do not disclose campaign budgets, rules, internals, error strings or payment data.
  console.warn("ADS private delivery:",e?.message||"unknown");
  return response(req,e?.message==="BAD_INPUT"?400:e?.message==="NO_SESSION"?401:e?.message==="NO_ACCESS"?403:503,{error:"REQUEST_UNAVAILABLE"});
 }
});
