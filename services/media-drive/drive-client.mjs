// Server-only adapter. Never include this module in the static GitHub Pages bundle.
const API='https://www.googleapis.com/drive/v3/files';
const UPLOAD='https://www.googleapis.com/upload/drive/v3/files';
const TOKEN='https://oauth2.googleapis.com/token';
const MIME=new Set(['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm']);
const MAX=500*1024*1024, UNIT=256*1024;
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(v);
const validRange=v=>typeof v==='string'&&/^bytes=(?:[0-9]+-[0-9]*|-[0-9]+)$/.test(v)&&v.length<=60;
function fail(code){throw new Error(code)}
function checkCoordinates(c){if(!c||![c.uid,c.campaignId,c.adId].every(validId))fail('INVALID_COORDINATES')}
function checkAsset(a){if(!a||!MIME.has(a.mime)||!Number.isSafeInteger(a.size)||a.size<1||a.size>MAX)fail('INVALID_ASSET')}
function safeSession(value){let u;try{u=new URL(value)}catch{fail('INVALID_SESSION')};if(u.protocol!=='https:'||u.hostname!=='www.googleapis.com'||u.port||u.username||u.password||u.pathname!=='/upload/drive/v3/files'||!u.searchParams.get('upload_id'))fail('INVALID_SESSION');return u.href}
const props=c=>({tfOwner:c.uid,tfCampaign:c.campaignId,tfCreative:c.adId});
export function createDriveStorage({clientId,clientSecret,refreshToken,folderId,loadRefreshToken,request=fetch,now=Date.now}){
 if(!clientId||!clientSecret||!refreshToken||!validId(folderId))fail('DRIVE_NOT_CONFIGURED');
 let access='',expires=0,pending=null,resolvedFolderId=null;
 async function call(url,options={},ms=20000){
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),ms);
  try{return await request(url,{...options,redirect:options.redirect||'error',signal:ctrl.signal})}finally{clearTimeout(timer)}
 }
 async function token(){
  if(access&&now()<expires)return access;
  if(pending)return pending;
  pending=(async()=>{
   // Resolve the owner's grant only at token refresh, never once per upload chunk.
   const current=loadRefreshToken?await loadRefreshToken():refreshToken;
   if(!current)fail('DRIVE_NOT_CONFIGURED');
   const r=await call(TOKEN,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:current,grant_type:'refresh_token'})});
   if(!r.ok){
    const reason=await r.json().catch(()=>null);
    if(['invalid_grant','invalid_client','unauthorized_client'].includes(reason?.error))fail('DRIVE_RECONNECT');
    fail('DRIVE_AUTH_FAILED');
   }
   const x=await r.json();
   if(typeof x.access_token!=='string'||!x.access_token||!Number.isFinite(Number(x.expires_in)))fail('DRIVE_AUTH_FAILED');
   access=x.access_token;expires=now()+Math.max(0,Number(x.expires_in)-60)*1000;return access;
  })();
  try{return await pending}finally{pending=null}
 }
 async function authorized(url,options={},ms){
  const a=await token();
  const headers=new Headers(options.headers);
  headers.set('Authorization','Bearer '+a);
  let r=await call(url,{...options,headers},ms);
  if(r.status===401){access='';expires=0;headers.set('Authorization','Bearer '+await token());r=await call(url,{...options,headers},ms)}
  return r;
 }
 async function metadata(id){
  if(!validId(id))fail('INVALID_FILE');
  const r=await authorized(API+'/'+encodeURIComponent(id)+'?fields=id,name,mimeType,size,parents,appProperties,trashed,md5Checksum,sha256Checksum');
  if(!r.ok)fail('DRIVE_METADATA_FAILED');return r.json();
 }
 async function verifyFolder(){
  if(resolvedFolderId){await token();return true}
  const fields='id,mimeType,trashed,capabilities(canAddChildren)';
  const getFolder=id=>authorized(API+'/'+encodeURIComponent(id)+'?fields='+fields);
  let id=folderId,r=await getFolder(id);
  // The configured legacy folder can be invisible to a different OAuth client
  // under drive.file. Recover only the unique folder tagged by this app.
  if(r.status===404){
   const q=new URLSearchParams({q:"trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='taskflowPurpose' and value='adsMediaV1212' }",fields:'files(id),nextPageToken',spaces:'drive',pageSize:'10'});
   const listed=await authorized(API+'?'+q);
   if(!listed.ok)fail('DRIVE_FOLDER_NOT_AUTHORIZED');
   const x=await listed.json();
   if(x.nextPageToken||x.files?.length!==1||!validId(x.files[0].id))fail('DRIVE_FOLDER_NOT_AUTHORIZED');
   id=x.files[0].id;r=await getFolder(id);
  }
  if(!r.ok)fail('DRIVE_FOLDER_NOT_AUTHORIZED');
  const m=await r.json();
  if(m.id!==id||m.trashed||m.mimeType!=='application/vnd.google-apps.folder'||m.capabilities?.canAddChildren!==true)fail('DRIVE_FOLDER_NOT_AUTHORIZED');
  resolvedFolderId=id;return true;
 }
 async function begin(c,a){
  checkCoordinates(c);checkAsset(a);await verifyFolder();
  const ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/webm':'webm'}[a.mime];
  const r=await authorized(UPLOAD+'?uploadType=resumable&fields=id,mimeType,size,parents,appProperties,trashed,md5Checksum',{method:'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Type':a.mime,'X-Upload-Content-Length':String(a.size)},body:JSON.stringify({name:c.campaignId+'-'+c.adId+'.'+ext,mimeType:a.mime,parents:[resolvedFolderId],appProperties:{...props(c),...(validId(c.uploadId)?{tfUpload:c.uploadId}:{})}})});
  if(!r.ok)fail('DRIVE_UPLOAD_INIT_FAILED');
  return {session:safeSession(r.headers.get('Location')),size:a.size,mime:a.mime};
 }
 function progress(r,total){
  if(r.status===308){
   const raw=r.headers.get('Range'),m=raw&&/^bytes=0-([0-9]+)$/.exec(raw);
   const offset=m?Number(m[1])+1:0;
   if(raw&&!m||!Number.isSafeInteger(offset)||offset<0||offset>total)fail('DRIVE_INVALID_PROGRESS');
   return {complete:false,offset};
  }
  if(r.status===200||r.status===201)return r.json().then(x=>{if(!validId(x.id))fail('DRIVE_INVALID_RESULT');return {complete:true,id:x.id,offset:total}});
  if(r.status===404||r.status===410)fail('DRIVE_SESSION_EXPIRED');
  fail('DRIVE_UPLOAD_REJECTED');
 }
 // Reconcile a final PUT whose response was lost before opening a new session.
 async function completed(c,a){
  checkCoordinates(c);checkAsset(a);
  if(!validId(c.uploadId))fail('INVALID_COORDINATES');
  await verifyFolder();
  const q=new URLSearchParams({q:"trashed = false and '"+resolvedFolderId+"' in parents and appProperties has { key='tfUpload' and value='"+c.uploadId+"' }",fields:'files(id,appProperties),nextPageToken',spaces:'drive',pageSize:'2'});
  const r=await authorized(API+'?'+q);
  if(!r.ok)fail('DRIVE_METADATA_FAILED');
  const x=await r.json();
  if(x.nextPageToken||!Array.isArray(x.files)||x.files.length>1)fail('DRIVE_INVALID_RESULT');
  if(!x.files.length)return null;
  const file=x.files[0];
  if(!validId(file.id)||file.appProperties?.tfUpload!==c.uploadId)fail('DRIVE_INVALID_RESULT');
  return file.id; // persistProgress always verifies the private file against c and a.
 }
 async function status(session,total){
  if(!Number.isSafeInteger(total)||total<1||total>MAX)fail('INVALID_ASSET');
  const r=await call(safeSession(session),{method:'PUT',redirect:'manual',headers:{'Content-Length':'0','Content-Range':'bytes */'+total},body:new Uint8Array()},30000);
  return progress(r,total);
 }
 async function chunk(session,bytes,start,total){
  if(!(bytes instanceof Uint8Array)||!Number.isSafeInteger(start)||!Number.isSafeInteger(total)||start<0||total<1||total>MAX||bytes.length<1||bytes.length>8*1024*1024||start+bytes.length>total||(start+bytes.length<total&&bytes.length%UNIT!==0)||start%UNIT!==0)fail('INVALID_CHUNK');
  const r=await call(safeSession(session),{method:'PUT',redirect:'manual',headers:{'Content-Length':String(bytes.length),'Content-Range':'bytes '+start+'-'+(start+bytes.length-1)+'/'+total},body:bytes},90000);
  return progress(r,total);
 }
 async function verify(id,c,a){
  checkCoordinates(c);checkAsset(a);await verifyFolder();const m=await metadata(id);
  if(m.id!==id||m.trashed||!m.parents?.includes(resolvedFolderId)||m.mimeType!==a.mime||Number(m.size)!==a.size||Object.entries(props(c)).some(([k,v])=>m.appProperties?.[k]!==v))fail('DRIVE_ASSET_MISMATCH');
  return {id,mime:m.mimeType,size:Number(m.size),md5:m.md5Checksum||null,...(/^[a-f0-9]{64}$/i.test(m.sha256Checksum||'')?{sha256:m.sha256Checksum.toLowerCase()}:{})};
 }
 // Caller must authorize owner preview or approved campaign before calling read.
 // Do not expose this method as an arbitrary file-id proxy.
 async function read(id,c,a,range){
  await verify(id,c,a);
  if(range&&!validRange(range))fail('INVALID_RANGE');
  const r=await authorized(API+'/'+encodeURIComponent(id)+'?alt=media',{headers:range?{Range:range}:{}},30000);
  if(range?r.status!==206&&r.status!==416:r.status!==200)fail('DRIVE_READ_FAILED');
  const h=new Headers({'Content-Type':a.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes'});
  for(const k of ['Content-Range','Content-Length','ETag'])if(r.headers.has(k))h.set(k,r.headers.get(k));
  return new Response(r.body,{status:r.status,headers:h});
 }
 return Object.freeze({verifyFolder,begin,status,chunk,verify,read,completed});
}
