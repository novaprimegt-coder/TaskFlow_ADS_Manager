import test from 'node:test';
import assert from 'node:assert/strict';
import {createDriveStorage} from './drive-client.mjs';
const folderId='folder_test',id='file_test',c={uid:'owner',campaignId:'campaign',adId:'creative'},a={mime:'video/mp4',size:256*1024+3};
const session='https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fixture';
const json=x=>Response.json(x);
function fixture({badOwner=false,badSession=false}={}){
 let refreshes=0,requests=[];
 const request=async(url,o)=>{
  requests.push({url,method:o.method,headers:new Headers(o.headers)});
  if(url==='https://oauth2.googleapis.com/token'){refreshes++;return json({access_token:'fixture-only',expires_in:3600})}
  if(url.includes('uploadType=resumable')&&o.method==='POST')return new Response(null,{headers:{Location:badSession?'https://evil.invalid/upload':session}});
  if(url===session){const h=new Headers(o.headers).get('Content-Range');if(h.startsWith('bytes */')||h.startsWith('bytes 0-'))return new Response(null,{status:308,headers:{Range:'bytes=0-262143'}});return json({id})}
  if(url.includes('/'+folderId+'?'))return json({id:folderId,mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:true}});
  if(url.endsWith('?alt=media'))return new Response(new Uint8Array([1,2,3]),{status:206,headers:{'Content-Range':'bytes 0-2/'+a.size,'Content-Length':'3'}});
  return json({id,mimeType:a.mime,sha256Checksum:'AB'.repeat(32),size:String(a.size),parents:[folderId],appProperties:{tfOwner:badOwner?'other':c.uid,tfCampaign:c.campaignId,tfCreative:c.adId}});
 };
 return {drive:createDriveStorage({clientId:'test',clientSecret:'test',refreshToken:'test',folderId,request}),requests,get refreshes(){return refreshes}};
}
test('refresh, resumable upload, verification and byte-range delivery',async()=>{
 const f=fixture(),d=f.drive;
 assert.equal(await d.verifyFolder(),true);
 const p=await d.begin(c,a);assert.equal(p.session,session);
 assert.deepEqual(await d.chunk(session,new Uint8Array(262144),0,a.size),{complete:false,offset:262144});
 assert.deepEqual(await d.status(session,a.size),{complete:false,offset:262144});
 assert.deepEqual(await d.chunk(session,new Uint8Array(3),262144,a.size),{complete:true,id,offset:a.size});
 const verified=await d.verify(id,c,a);assert.equal(verified.size,a.size);assert.equal(verified.sha256,'ab'.repeat(32));
 assert.ok(f.requests.some(r=>r.url.includes('sha256Checksum')));
 const r=await d.read(id,c,a,'bytes=0-2');assert.equal(r.status,206);assert.equal(r.headers.get('Content-Range'),'bytes 0-2/'+a.size);assert.equal(r.headers.get('Cache-Control'),'private, no-store');assert.equal(f.refreshes,1);
 assert.equal(f.requests.filter(x=>x.url===session).every(x=>!x.headers.has('Authorization')),true);
});
test('refuses unconfigured credentials, invalid assets, unrelated owners and hostile sessions',async()=>{
 assert.throws(()=>createDriveStorage({}),/DRIVE_NOT_CONFIGURED/);
 const d=fixture({badOwner:true}).drive;
 await assert.rejects(d.begin(c,{mime:'text/html',size:3}),/INVALID_ASSET/);
 await assert.rejects(d.begin(c,{mime:a.mime,size:501*1024*1024}),/INVALID_ASSET/);
 await assert.rejects(d.verify(id,c,a),/DRIVE_ASSET_MISMATCH/);
 await assert.rejects(d.read(id,c,a,'bytes=0-2'),/DRIVE_ASSET_MISMATCH/);
 await assert.rejects(d.status('https://evil.invalid',a.size),/INVALID_SESSION/);
 await assert.rejects(fixture({badSession:true}).drive.begin(c,a),/INVALID_SESSION/);
 await assert.rejects(d.chunk(session,new Uint8Array(3),0,a.size),/INVALID_CHUNK/);
});

test('recovers only the unique authorized app folder when the legacy folder returns 404',async()=>{
 const actual='app_created_folder';let parent='';
 const request=async(url,o)=>{
  if(url==='https://oauth2.googleapis.com/token')return json({access_token:'fixture-only',expires_in:3600});
  if(url.includes('/'+folderId+'?'))return new Response(null,{status:404});
  if(url.includes('/'+actual+'?'))return json({id:actual,mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:true}});
  if(url.includes('uploadType=resumable')){parent=JSON.parse(o.body).parents[0];return new Response(null,{headers:{Location:session}});}
  if(url.includes('taskflowPurpose'))return json({files:[{id:actual}]});
  throw Error('Unexpected URL');
 };
 const d=createDriveStorage({clientId:'test',clientSecret:'test',refreshToken:'test',folderId,request});
 await d.begin(c,a);assert.equal(parent,actual);
 const ambiguous=createDriveStorage({clientId:'test',clientSecret:'test',refreshToken:'test',folderId,request:async(url,o)=>url.includes('taskflowPurpose')?json({files:[{id:actual},{id:'other'}]}):request(url,o)});
 await assert.rejects(ambiguous.verifyFolder(),/DRIVE_FOLDER_NOT_AUTHORIZED/);
});

test('expired resumable sessions reconcile only a unique matching file in the authorized folder',async()=>{
 let files=[],lastProps;
 const uploadId=crypto.randomUUID();
 const request=async(url,o)=>{
  if(url==='https://oauth2.googleapis.com/token')return json({access_token:'fixture-only',expires_in:3600});
  if(url===session)return new Response(null,{status:410});
  if(url.includes('/'+folderId+'?'))return json({id:folderId,mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:true}});
  if(url.includes('uploadType=resumable')){lastProps=JSON.parse(o.body).appProperties;return new Response(null,{headers:{Location:session}})}
  const q=new URL(url).searchParams.get('q');
  assert.ok(q.includes('tfUpload')&&q.includes(uploadId)&&q.includes(folderId));
  return json({files});
 };
 const drive=createDriveStorage({clientId:'test',clientSecret:'test',refreshToken:'test',folderId,request});
 const coords={...c,uploadId};
 await drive.begin(coords,a);
 assert.equal(lastProps.tfUpload,uploadId);
 await assert.rejects(drive.status(session,a.size),/DRIVE_SESSION_EXPIRED/);
 assert.equal(await drive.completed(coords,a),null);
 files=[{id,appProperties:{tfUpload:'other'}}];
 await assert.rejects(drive.completed(coords,a),/DRIVE_INVALID_RESULT/);
 files=[{id,appProperties:lastProps}];
 assert.equal(await drive.completed(coords,a),id);
 files.push(files[0]);
 await assert.rejects(drive.completed(coords,a),/DRIVE_INVALID_RESULT/);
});

test('OAuth revocado se distingue de un corte transitorio y no inicia sesiones sin autorización',async()=>{
 for(const [status,error,expected] of [[400,'invalid_grant',/DRIVE_RECONNECT/],[401,'invalid_client',/DRIVE_RECONNECT/],[503,'temporarily_unavailable',/DRIVE_AUTH_FAILED/]]){
  let requests=0;
  const storage=createDriveStorage({clientId:'test',clientSecret:'test',refreshToken:'test',folderId,request:async url=>{
   assert.equal(url,'https://oauth2.googleapis.com/token');
   requests++;
   return Response.json({error},{status});
  }});
  await assert.rejects(storage.begin(c,a),expected);
  assert.equal(requests,1);
 }
});
