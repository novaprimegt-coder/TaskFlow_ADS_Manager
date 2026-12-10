import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@6.1.0';
import { createDriveStorage } from './drive-client.mjs';
const ORIGIN='https://novaprimegt-coder.github.io', PID='taskflow-b0ece';
const JWKS=createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
const TABLE='taskflow_ads_drive_uploads', ID=/^[A-Za-z0-9_-]{3,128}$/, UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX=500*1024*1024, CHUNK=4*1024*1024;
const types=new Set(['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm']);
let drive;
function storage(){
 return drive??=createDriveStorage({clientId:Deno.env.get('DRIVE_CLIENT_ID'),clientSecret:Deno.env.get('DRIVE_CLIENT_SECRET'),refreshToken:Deno.env.get('DRIVE_REFRESH_TOKEN'),folderId:Deno.env.get('DRIVE_FOLDER_ID')});
}
function dbClient(){
 let k=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
 if(!k)try{const x=JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}');k=x.service_role||x.default||''}catch{}
 if(!k)throw Error('STORE_NOT_READY');
 return createClient(Deno.env.get('SUPABASE_URL'),k,{auth:{persistSession:false,autoRefreshToken:false}});
}
function headers(){return {'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization,content-type,x-upload-id,x-upload-offset','Access-Control-Max-Age':'600','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'}}
function reply(status,data){return new Response(JSON.stringify(data),{status,headers:{...headers(),'Content-Type':'application/json'}})}
function check(condition,code){if(!condition)throw Error(code)}
async function identity(req,db){
 const token=(req.headers.get('authorization')||'').match(/^Bearer ([^\s]+)$/)?.[1];
 check(token,'NO_SESSION');
 let p;try{p=(await jwtVerify(token,JWKS,{algorithms:['RS256'],audience:PID,issuer:'https://securetoken.google.com/'+PID})).payload}catch{throw Error('NO_SESSION')}
 check(ID.test(String(p.sub||''))&&p.firebase?.sign_in_provider!=='anonymous','NO_SESSION');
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
const coordinates=r=>({uid:r.owner_uid,campaignId:r.campaign_id,adId:r.creative_id});
const asset=r=>({mime:r.mime,size:Number(r.byte_size)});
const snapshot=r=>({ok:true,uploadId:r.id,offset:Number(r.bytes_confirmed),complete:r.state==='stored',...(r.state==='stored'?{archiveId:r.id}:{} )});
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
 if(result.complete){const v=await storage().verify(result.id,coordinates(r),asset(r));return patch(db,r.id,r.owner_uid,lease,{state:'stored',bytes_confirmed:v.size,drive_file_id:v.id,session_uri:null})}
 return patch(db,r.id,r.owner_uid,lease,{bytes_confirmed:offset});
}
Deno.serve(async req=>{
 if(req.headers.get('origin')!==ORIGIN)return reply(403,{ok:false,code:'ORIGIN'});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:headers()});
 if(req.method!=='POST')return reply(405,{ok:false,code:'METHOD'});
 try{
 const db=dbClient(),uid=await identity(req,db),action=new URL(req.url).pathname.split('/').at(-1);
 if(action==='start'){
  const a=JSON.parse(new TextDecoder().decode(await bounded(req,4096)));
  check(UUID.test(a.id)&&ID.test(a.campaignId)&&ID.test(a.adId)&&types.has(a.mime)&&Number.isSafeInteger(a.size)&&a.size>0&&a.size<=MAX&&['banner','entry','interaction'].includes(a.placement)&&!(a.placement==='banner'&&a.mime.startsWith('video/')),'BAD_INPUT');
  const {data,error}=await db.rpc('taskflow_ads_drive_reserve_v1212',{p_id:a.id,p_uid:uid,p_campaign:a.campaignId,p_creative:a.adId,p_mime:a.mime,p_size:a.size,p_placement:a.placement});
  check(!error,'STORE_NOT_READY');check(data,'UPLOAD_LIMIT');
  const r=await row(db,a.id,uid);if(r.state!=='reserved')return reply(200,snapshot(r));
  const next=await withLease(db,r,async(r,lease)=>{if(r.state!=='reserved')return r;const x=await storage().begin(coordinates(r),asset(r));return patch(db,r.id,uid,lease,{session_uri:x.session,state:'uploading'})});
  return reply(200,snapshot(next));
 }
 const id=req.headers.get('x-upload-id')||'';check(UUID.test(id),'BAD_INPUT');
 const r=await row(db,id,uid);if(r.state==='stored')return reply(200,snapshot(r));
 check(r.state==='uploading'&&r.session_uri,'NOT_READY');
 if(action==='status'){
  const next=await withLease(db,r,async(r,lease)=>r.state==='stored'?r:persistProgress(db,r,lease,await storage().status(r.session_uri,Number(r.byte_size))));
  return reply(200,snapshot(next));
 }
 check(action==='part','BAD_INPUT');
 const s=req.headers.get('x-upload-offset')||'';check(/^\d+$/.test(s),'BAD_INPUT');
 const offset=Number(s),bytes=await bounded(req,CHUNK);
 const next=await withLease(db,r,async(r,lease)=>{
  if(r.state==='stored'||offset!==Number(r.bytes_confirmed))return r;
  check(bytes.length>0&&offset+bytes.length<=Number(r.byte_size)&&(offset+bytes.length===Number(r.byte_size)||bytes.length===CHUNK),'BAD_INPUT');
  if(offset===0)check(signature(bytes,r.mime),'INVALID_MEDIA');
  // Check remote offset before writing; a previous response may have been lost.
  const remote=await storage().status(r.session_uri,Number(r.byte_size));
  if(remote.complete||remote.offset!==offset)return persistProgress(db,r,lease,remote);
  return persistProgress(db,r,lease,await storage().chunk(r.session_uri,bytes,offset,Number(r.byte_size)));
 });
 return reply(200,snapshot(next));
 }catch(e){
 const code=e instanceof Error?e.message:'UNKNOWN';
 const safe=/^(?:DRIVE_[A-Z_]+|INVALID_[A-Z_]+|STORE_NOT_READY|ARCHIVE_UNAVAILABLE|BAD_INPUT|NO_SESSION|FORBIDDEN|NOT_FOUND|UPLOAD_LIMIT|BUSY|NOT_READY)$/.test(code)?code:'TRANSPORT_ERROR';
 console.warn('TaskFlow ADS archive failure:',safe);
 const statuses={NO_SESSION:401,FORBIDDEN:403,NOT_FOUND:404,BAD_INPUT:400,INVALID_MEDIA:415,UPLOAD_LIMIT:429,BUSY:409,NOT_READY:409};
 return reply(statuses[code]||503,{ok:false,code:statuses[code]?code:'ARCHIVE_UNAVAILABLE'});
 }
});
