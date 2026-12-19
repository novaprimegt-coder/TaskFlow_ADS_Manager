import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@6.1.0';
import postgres from 'npm:postgres@3.4.7';
import { createDriveStorage } from './drive-client.mjs';
import { driveVault, reconnect, renewedToken } from './drive-renewal.mjs';
const ORIGIN='https://novaprimegt-coder.github.io', PID='taskflow-b0ece';
const JWKS=createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
const TABLE='taskflow_ads_drive_uploads', ID=/^[A-Za-z0-9_-]{3,128}$/, UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX=500*1024*1024, CHUNK=8*1024*1024;
const types=new Set(['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm']);
let drive;
let vault;
function driveConfig(){
 return {clientId:Deno.env.get('DRIVE_CLIENT_ID'),clientSecret:Deno.env.get('DRIVE_CLIENT_SECRET'),refreshToken:Deno.env.get('DRIVE_REFRESH_TOKEN'),folderId:Deno.env.get('DRIVE_FOLDER_ID')};
}
function credentials(){
 const url=Deno.env.get('SUPABASE_DB_URL');
 if(!url)throw Error('STORE_NOT_READY');
 return vault??=driveVault(postgres(url,{max:1,prepare:false,ssl:'verify-full',idle_timeout:15,connect_timeout:6}));
}
function storage(){
 const config=driveConfig();
 return drive??=createDriveStorage({...config,loadRefreshToken:()=>renewedToken(config,credentials())});
}
function dbClient(){
 let k=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
 if(!k)try{const x=JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}');k=x.service_role||x.default||''}catch{}
 if(!k)throw Error('STORE_NOT_READY');
 return createClient(Deno.env.get('SUPABASE_URL'),k,{auth:{persistSession:false,autoRefreshToken:false}});
}
function headers(){return {'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization,content-type,x-upload-id,x-upload-offset,x-upload-grant','Access-Control-Max-Age':'600','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'}}
function reply(status,data){return new Response(JSON.stringify(data),{status,headers:{...headers(),'Content-Type':'application/json'}})}
function check(condition,code){if(!condition)throw Error(code)}
async function authenticate(req){
 const token=(req.headers.get('authorization')||'').match(/^Bearer ([^\s]+)$/)?.[1];
 check(token,'NO_SESSION');
 let p;try{p=(await jwtVerify(token,JWKS,{algorithms:['RS256'],audience:PID,issuer:'https://securetoken.google.com/'+PID})).payload}catch{throw Error('NO_SESSION')}
 check(ID.test(String(p.sub||''))&&p.firebase?.sign_in_provider!=='anonymous','NO_SESSION');
 return {p,token};
}
async function identity({p,token},db){
 // Check commercial profile from the same Firebase project; don't trust browser uid.
 const f=await fetch('https://firestore.googleapis.com/v1/projects/'+PID+'/databases/(default)/documents/users/'+encodeURIComponent(p.sub)+'/adsManager/business',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000),cache:'no-store'});
 if(f.ok){const x=(await f.json()).fields||{};check(x.accountStatus?.stringValue!=='suspended'&&x.ownerUid?.stringValue===p.sub,'FORBIDDEN')}
 else if(f.status===404){const {data,error}=await db.from('taskflow_ads_advertiser_enrollment').select('owner_uid').eq('owner_uid',p.sub).maybeSingle();check(!error&&data,'FORBIDDEN')}
 else throw Error('FORBIDDEN');
 return p.sub;
}
async function bounded(req,limit){
 const declared=req.headers.get('content-length');
 if(declared!==null)check(/^\d+$/.test(declared)&&Number(declared)<=limit,'BAD_INPUT');
 const reader=req.body?.getReader();check(reader,'BAD_INPUT');const parts=[];let n=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;check(n<=limit,'BAD_INPUT');parts.push(value)}}finally{try{await reader.cancel()}catch{}}
 const bytes=new Uint8Array(n);let pos=0;for(const part of parts){bytes.set(part,pos);pos+=part.length}return bytes;
}
function signature(bytes,mime){
 const s=(i,n)=>String.fromCharCode(...bytes.subarray(i,i+n));
 if(mime==='image/jpeg')return bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 if(mime==='image/png')return bytes[0]===137&&s(1,3)==='PNG'&&bytes[4]===13&&bytes[5]===10&&bytes[6]===26&&bytes[7]===10;
 if(mime==='image/gif')return ['GIF87a','GIF89a'].includes(s(0,6));
 if(mime==='image/webp')return s(0,4)==='RIFF'&&s(8,4)==='WEBP';
 if(mime==='video/mp4')return s(4,4)==='ftyp';
 if(mime==='video/webm')return bytes[0]===26&&bytes[1]===69&&bytes[2]===223&&bytes[3]===163;
 return false;
}
const coordinates=r=>({uid:r.owner_uid,campaignId:r.campaign_id,adId:r.creative_id,uploadId:r.id});
const asset=r=>({mime:r.mime,size:Number(r.byte_size)});
const snapshot=r=>({ok:true,uploadId:r.id,offset:Number(r.bytes_confirmed),...(r.state==='uploading'&&!Number(r.bytes_confirmed)?{atStart:true}:{}),complete:r.state==='stored',...(r.state==='stored'?{archiveId:r.id}:{} )});
async function row(db,id,uid){const {data,error}=await db.from(TABLE).select('*').eq('id',id).eq('owner_uid',uid).maybeSingle();check(!error,'STORE_NOT_READY');check(data,'NOT_FOUND');return data}
async function patch(db,id,uid,lease,values){
 const {data,error}=await db.from(TABLE).update({...values,updated_at:new Date().toISOString()}).eq('id',id).eq('owner_uid',uid).eq('lease_id',lease).select('*').maybeSingle();
 check(!error&&data,'STORE_NOT_READY');return data;
}
async function withLease(db,r,fn){
 const lease=crypto.randomUUID(),now=new Date().toISOString();
 const {data,error}=await db.from(TABLE).update({lease_id:lease,lease_until:new Date(Date.now()+120000).toISOString()}).eq('id',r.id).eq('owner_uid',r.owner_uid).or('lease_until.is.null,lease_until.lt.'+now).select('*').maybeSingle();
 check(!error,'STORE_NOT_READY');check(data,'BUSY');
 try{return await fn(data,lease)}finally{await db.from(TABLE).update({lease_id:null,lease_until:null}).eq('id',r.id).eq('owner_uid',r.owner_uid).eq('lease_id',lease)}
}
async function persistProgress(db,r,lease,result){
 const offset=Number(result.offset);check(Number.isSafeInteger(offset)&&offset>=Number(r.bytes_confirmed)&&offset<=Number(r.byte_size),'DRIVE_PROGRESS_INVALID');
 if(result.complete){const v=await storage().verify(result.id,coordinates(r),asset(r));return patch(db,r.id,r.owner_uid,lease,{state:'stored',bytes_confirmed:v.size,drive_file_id:v.id,content_sha256:v.sha256||null,session_uri:null})}
 return patch(db,r.id,r.owner_uid,lease,{bytes_confirmed:offset});
}
// Only an explicit expired-session status can replace a Drive session. Reuse the
// same reservation for the same owner and generation, and serialize the restart.
async function remoteProgress(db,r,lease,chunk=null){
 const total=Number(r.byte_size);
 try{
  const remote=await storage().status(r.session_uri,total);
  const result=chunk&&!remote.complete&&remote.offset===chunk.offset?
     await storage().chunk(r.session_uri,chunk.bytes,chunk.offset,total):remote;
  return persistProgress(db,r,lease,result);
 }catch(e){
  if(e?.message!=='DRIVE_SESSION_EXPIRED')throw e;
  const existing=await storage().completed(coordinates(r),asset(r));
  if(existing)return persistProgress(db,r,lease,{complete:true,id:existing,offset:total});
  const next=await storage().begin(coordinates(r),asset(r));
  return patch(db,r.id,r.owner_uid,lease,{bytes_confirmed:0,session_uri:next.session});
 }
}
// Stream the verified original. A preview is a short-lived capability, never a
// public campaign URL. Check approval and delivery again for each unsigned read.
const ROOT='https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-ads-media-drive-v1212';
const DOCUMENTS='https://firestore.googleapis.com/v1/projects/'+PID+'/databases/(default)/documents/';
const encoder=new TextEncoder();
const mediaId=value=>typeof value==='string'&&ID.test(value);
const playUrl=(cid,aid,id)=>ROOT+'/play/'+cid+'/'+aid+'/'+id;
const ready=r=>r?.state==='stored'&&!!r.drive_file_id&&Number(r.bytes_confirmed)===Number(r.byte_size)&&types.has(r.mime);
async function previewKey(){
 const secret=Deno.env.get('DRIVE_CLIENT_SECRET');
 check(secret,'STORE_NOT_READY');
 const key=await crypto.subtle.digest('SHA-256',encoder.encode('taskflow-ads-private-preview-v1|'+secret));
 return crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
// Narrow grant for a single already authorized upload, never Drive or Firebase credentials.
// Domain separation prevents use in preview, start, recovery, or another upload.
async function grantUpload(r){
 const until=Date.now()+2*60*60*1000;
 const data=encoder.encode(['upload-v2',r.owner_uid,r.id,r.byte_size,until].join('|'));
 const mac=await crypto.subtle.sign('HMAC',await previewKey(),data);
 const sig=Array.from(new Uint8Array(mac),n=>n.toString(16).padStart(2,'0')).join('');
 return {until,grant:[r.owner_uid,until,sig].join('.')};
}
async function grantedOwner(req,db,action){
 const g=req.headers.get('x-upload-grant'),id=req.headers.get('x-upload-id');
 check((action==='part'||action==='status')&&UUID.test(id),'NO_SESSION');
 const [uid,until,sig,extra]=g.split('.');
 check(!extra&&ID.test(uid)&&/^\d{13}$/.test(until)&&Number(until)>Date.now()&&/^[a-f0-9]{64}$/.test(sig),'NO_SESSION');
 const r=await row(db,id,uid);
 const bytes=Uint8Array.from(sig.match(/../g),s=>parseInt(s,16));
 const bound=encoder.encode(['upload-v2',uid,id,r.byte_size,until].join('|'));
 check(await crypto.subtle.verify('HMAC',await previewKey(),bytes,bound),'NO_SESSION');
 return uid;
}
async function uploadReply(r,a){
 return reply(200,{...snapshot(r),...(a.background===true&&r.state==='uploading'?await grantUpload(r):{})});
}
async function signPreview(src){
 const expiry=Date.now()+5*60*1000;
 const mac=await crypto.subtle.sign('HMAC',await previewKey(),encoder.encode(src+'|'+expiry));
 const sig=Array.from(new Uint8Array(mac),n=>n.toString(16).padStart(2,'0')).join('');
 return src+'?exp='+expiry+'&sig='+sig;
}
async function signed(url,src){
 const expiry=url.searchParams.get('exp'),sig=url.searchParams.get('sig');
 if(!/^\d{13}$/.test(expiry||'')||Number(expiry)<=Date.now()||!/^[a-f0-9]{64}$/.test(sig||''))return false;
 const bytes=Uint8Array.from(sig.match(/../g),s=>parseInt(s,16));
 return crypto.subtle.verify('HMAC',await previewKey(),bytes,encoder.encode(src+'|'+expiry));
}
async function campaignAd(path,aid,src,token=''){
 const response=await fetch(DOCUMENTS+path,{cache:'no-store',signal:AbortSignal.timeout(8000),headers:token?{Authorization:'Bearer '+token}:{}});
 check(response.ok,'NOT_FOUND');
 const c=(await response.json()).fields||{};
 const ad=c.ads?.arrayValue?.values?.map(v=>v.mapValue?.fields).find(a=>a?.id?.stringValue===aid&&a.src?.stringValue===src);
 check(ad,'NOT_FOUND');
 return {c,ad};
}
async function stored(db,id){
 const {data:r,error}=await db.from(TABLE).select('id,owner_uid,campaign_id,creative_id,state,byte_size,bytes_confirmed,placement,mime,drive_file_id').eq('id',id).maybeSingle();
 check(!error&&ready(r),'NOT_FOUND');
 return r;
}
async function preview(req,db,auth){
 const {campaignId:cid,adId:aid,archiveId:id}=JSON.parse(new TextDecoder().decode(await bounded(req,4096)));
 check(mediaId(cid)&&mediaId(aid)&&UUID.test(id),'BAD_INPUT');
 const r=await stored(db,id),src=playUrl(cid,aid,id);
 if(r.owner_uid===auth.p.sub)await identity(auth,db);
 else{
  check(auth.p.taskflowAdsAdmin===true,'NOT_FOUND');
  const {c}=await campaignAd('users/'+encodeURIComponent(r.owner_uid)+'/adsCampaigns/'+cid,aid,src,auth.token);
  check(c.ownerUid?.stringValue===r.owner_uid,'NOT_FOUND');
 }
 // Metadata and the actual bytes are checked by storage.read on the signed GET.
 return reply(200,{ok:true,src,previewUrl:await signPreview(src),...asset(r)});
}
async function recover(req,db,uid){
 const a=JSON.parse(new TextDecoder().decode(await bounded(req,4096)));
 check(mediaId(a.campaignId)&&mediaId(a.adId)&&types.has(a.mime)&&Number.isSafeInteger(a.size)&&a.size>0&&a.size<=MAX&&['entry','interaction','banner'].includes(a.placement),'BAD_INPUT');
 // A fresh form has new IDs after a WebView was closed. Look up previous
 // candidates only in this authenticated account and this placement. The
 // client must additionally match the entire SHA-256 before reusing a copy.
 const candidates=()=>db.from(TABLE).select('id,owner_uid,campaign_id,creative_id,state,byte_size,bytes_confirmed,mime,drive_file_id')
  .eq('owner_uid',uid).eq('placement',a.placement).eq('state','stored').eq('mime',a.mime).eq('byte_size',a.size);
 const recent=q=>q.order('created_at',{ascending:false}).limit(3);
 let {data,error}=await recent(candidates().eq('campaign_id',a.campaignId).eq('creative_id',a.adId));
 check(!error,'STORE_NOT_READY');
 if(!data?.length&&a.matchPrevious===true){
  const previous=await recent(candidates());
  check(!previous.error,'STORE_NOT_READY');
  data=previous.data;
 }
 const matches=[];
 for(const r of data||[]){
  if(!ready(r))continue;
  try{
   const v=await storage().verify(r.drive_file_id,coordinates(r),asset(r));
   if(v.sha256)matches.push({archiveId:r.id,sha256:v.sha256});
  }catch{ /* New upload remains possible if an older copy was removed. */ }
 }
 return reply(200,{ok:true,matches});
}
const localDay=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Guatemala',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
async function approved(db,r,cid,aid,src){
 const {data:d,error}=await db.from('taskflow_ads_delivery_campaigns')
  .select('owner_uid,is_eligible,creative_ids,placement,creative_placements,billing_state,billing_trial_expires_at,billing_last_checked_at,goal_suspended,impression_goal,goal_delivered,start_date,end_date')
  .eq('campaign_id',cid).eq('owner_uid',r.owner_uid).maybeSingle();
 check(!error&&d?.is_eligible&&d.owner_uid===r.owner_uid&&d.creative_ids?.includes(aid)&&!d.goal_suspended,'NOT_FOUND');
 const today=localDay(new Date());
 check((!d.start_date||d.start_date<=today)&&(!d.end_date||d.end_date>=today)&&(!d.impression_goal||Number(d.goal_delivered)<Number(d.impression_goal)),'NOT_FOUND');
 if(d.billing_state==='trial')check(Date.parse(d.billing_trial_expires_at)>Date.now(),'NOT_FOUND');
 if(d.billing_state==='paid')check(d.billing_last_checked_at&&localDay(new Date(d.billing_last_checked_at))===today,'NOT_FOUND');
 const {c,ad}=await campaignAd('adsPublicCampaigns/'+cid,aid,src);
 check(c.campaignId?.stringValue===cid&&c.status?.stringValue==='active'&&c.approvalStatus?.stringValue==='approved','NOT_FOUND');
 const placement=ad.placement?.stringValue||c.placement?.stringValue;
 check(placement===(d.creative_placements?.[aid]??d.placement),'NOT_FOUND');
 const type=r.mime.startsWith('video/')?'video':r.mime==='image/gif'?'gif':'image';
 check(ad.type?.stringValue===type&&!(type==='video'&&placement==='banner'),'NOT_FOUND');
}
async function play(req,db,url){
 const [action,cid,aid,id]=url.pathname.split('/').slice(-4);
 check(action==='play'&&mediaId(cid)&&mediaId(aid)&&UUID.test(id),'NOT_FOUND');
 const src=playUrl(cid,aid,id),range=req.headers.get('range');
 if(range!==null&&(!range||range.length>60||!/^bytes=(?:\d+-\d*|-\d+)$/.test(range)))return reply(416,{ok:false,code:'RANGE'});
 const r=await stored(db,id);
 if(!await signed(url,src))await approved(db,r,cid,aid,src);
 const cors={'Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'Content-Range, Content-Length, Accept-Ranges, ETag'};
 if(req.method==='HEAD'){
  await storage().verify(r.drive_file_id,coordinates(r),asset(r));
  return new Response(null,{headers:{...headers(),...cors,'Content-Type':r.mime,'Content-Length':String(r.byte_size),'Accept-Ranges':'bytes'}});
 }
 const response=await storage().read(r.drive_file_id,coordinates(r),asset(r),range);
 for(const [k,v] of Object.entries(cors))response.headers.set(k,v);
 return response;
}
Deno.serve(async req=>{
 const url=new URL(req.url);
 if(req.method==='GET' && /\/(reconnect|google-return)$/.test(url.pathname) && !url.pathname.includes('/play/')){
  try{return await reconnect(req,ROOT,driveConfig(),credentials())}
  catch{return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}})}
 }
 if(url.pathname.includes('/play/')){
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{...headers(),'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, HEAD, OPTIONS','Access-Control-Allow-Headers':'Range'}});
  if(req.method!=='GET'&&req.method!=='HEAD')return reply(405,{ok:false,code:'METHOD'});
  try{return await play(req,dbClient(),url)}
  catch(e){
   if(e instanceof Error&&e.message==='NOT_FOUND')return reply(404,{ok:false,code:'NOT_FOUND'});
   return reply(503,{ok:false,code:'ARCHIVE_UNAVAILABLE'});
  }
 }
 if(req.headers.get('origin')!==ORIGIN)return reply(403,{ok:false,code:'ORIGIN'});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:headers()});
 if(req.method!=='POST')return reply(405,{ok:false,code:'METHOD'});
 try{
 const db=dbClient(),action=url.pathname.split('/').at(-1);
 const auth=req.headers.has('x-upload-grant')?null:await authenticate(req);
 if(auth&&action==='preview')return await preview(req,db,auth);
 const uid=auth?await identity(auth,db):await grantedOwner(req,db,action);
 if(action==='recover')return await recover(req,db,uid);
 if(action==='start'){
  const a=JSON.parse(new TextDecoder().decode(await bounded(req,4096)));
  check(UUID.test(a.id)&&mediaId(a.campaignId)&&mediaId(a.adId)&&types.has(a.mime)&&Number.isSafeInteger(a.size)&&a.size>0&&a.size<=MAX&&['banner','entry','interaction'].includes(a.placement)&&!(a.placement==='banner'&&a.mime.startsWith('video/')),'BAD_INPUT');
  // Do not consume another reservation when the application lost its grant.
  await storage().verifyFolder();
  const {data,error}=await db.rpc('taskflow_ads_drive_reserve_v1212',{p_id:a.id,p_uid:uid,p_campaign:a.campaignId,p_creative:a.adId,p_mime:a.mime,p_size:a.size,p_placement:a.placement});
  check(!error,'STORE_NOT_READY');check(data,'UPLOAD_LIMIT');
  const r=await row(db,a.id,uid);if(r.state!=='reserved')return await uploadReply(r,a);
  const next=await withLease(db,r,async(r,lease)=>{if(r.state!=='reserved')return r;const x=await storage().begin(coordinates(r),asset(r));return patch(db,r.id,uid,lease,{session_uri:x.session,state:'uploading'})});
  return await uploadReply(next,a);
 }
 const id=req.headers.get('x-upload-id')||'';check(UUID.test(id),'BAD_INPUT');
 const r=await row(db,id,uid);if(r.state==='stored')return reply(200,snapshot(r));
 check(r.state==='uploading'&&r.session_uri,'NOT_READY');
 if(action==='status'){
  const next=await withLease(db,r,async(r,lease)=>r.state==='stored'?r:remoteProgress(db,r,lease));
  return reply(200,snapshot(next));
 }
 check(action==='part','BAD_INPUT');
 const s=req.headers.get('x-upload-offset')||'';check(/^\d+$/.test(s),'BAD_INPUT');
 const offset=Number(s),bytes=await bounded(req,CHUNK);
 const next=await withLease(db,r,async(r,lease)=>{
  if(r.state==='stored'||offset!==Number(r.bytes_confirmed))return r;
  check(bytes.length>0&&offset+bytes.length<=Number(r.byte_size)&&(offset+bytes.length===Number(r.byte_size)||bytes.length%(256*1024)===0),'BAD_INPUT');
  if(offset===0)check(signature(bytes,r.mime),'INVALID_MEDIA');
  // Check remote offset before writing; a previous response may have been lost.
  return remoteProgress(db,r,lease,{offset,bytes});
 });
 return reply(200,snapshot(next));
 }catch(e){
 const code=e instanceof Error?e.message:'UNKNOWN';
 const safe=/^(?:DRIVE_[A-Z_]+|INVALID_[A-Z_]+|STORE_NOT_READY|ARCHIVE_UNAVAILABLE|BAD_INPUT|NO_SESSION|FORBIDDEN|NOT_FOUND|UPLOAD_LIMIT|BUSY|NOT_READY)$/.test(code)?code:'TRANSPORT_ERROR';
 console.warn('TaskFlow ADS archive failure:',safe);
 if(code==='DRIVE_RECONNECT')return reply(503,{ok:false,code:'DRIVE_RECONNECT'});
 const statuses={NO_SESSION:401,FORBIDDEN:403,NOT_FOUND:404,BAD_INPUT:400,INVALID_MEDIA:415,UPLOAD_LIMIT:429,BUSY:409,NOT_READY:409};
 return reply(statuses[code]||503,{ok:false,code:statuses[code]?code:'ARCHIVE_UNAVAILABLE'});
 }
});
