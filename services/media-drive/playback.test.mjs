import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHash,webcrypto} from 'node:crypto';
const source=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const server=source('index.ts').replace(/^import .*$/gm,'');
const client=source('../../ads-drive-archive-v1212.js');
const html=source('../../index.html');
const origin='https://novaprimegt-coder.github.io';
const root='https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-ads-media-drive-v1212';
const request={campaignId:'cmp_test',adId:'ad_test',archiveId:'12345678-abcd-1234-1234-123456789abc'};
const {campaignId,adId,archiveId}=request,src=root+'/play/'+campaignId+'/'+adId+'/'+archiveId;
const file=new Blob(['abcdef'],{type:'video/mp4'});
const checksum=createHash('sha256').update('abcdef').digest('hex');
const media={size:file.size,mime:file.type,placement:'interaction'};
const user={uid:'owner',getIdToken:async()=>'owner'};
function service(){
 const state={
  row:{id:archiveId,owner_uid:'owner',campaign_id:campaignId,creative_id:adId,state:'stored',
   placement:'interaction',mime:file.type,bytes_confirmed:file.size,byte_size:file.size,drive_file_id:'private-google-id'},
  delivery:{campaign_id:campaignId,owner_uid:'owner',is_eligible:false,creative_ids:[adId],placement:'interaction',billing_state:'paid',billing_last_checked_at:new Date().toISOString()},
  ads:{status:'active',approvalStatus:'approved',src},reads:0,calls:[],time:Date.now()
 };
 function from(table){
  const row=table==='taskflow_ads_drive_uploads'?state.row:state.delivery;
  let found=true;
  return {select(){return this},eq(k,v){found=found&&row[k]===v;return this},order(){return this},
   limit(){return {data:found?[row]:[]}},maybeSingle(){return {data:found?row:null}}};
 }
 const str=stringValue=>({stringValue});
 const storage={
  async verify(){return {sha256:checksum}},
  async read(id,coords,asset,range){
   state.reads++;assert.equal(id,'private-google-id');assert.equal(coords.uid,'owner');assert.equal(asset.size,file.size);
   if(range)return new Response(file.slice(0,2),{status:206,headers:{'Content-Range':'bytes 0-1/6','Content-Type':file.type}});
   return new Response(file);
  }
 };
 const env={SUPABASE_SERVICE_ROLE_KEY:'fixture',DRIVE_CLIENT_SECRET:'test-only'};
 const ctx={Response,Request,Headers,Uint8Array,URL,TextEncoder,TextDecoder,AbortSignal,crypto:webcrypto,console:{warn(){}},
  Date:class extends Date{static now(){return state.time}},
  Deno:{env:{get:k=>env[k]},serve:handler=>state.handler=handler},
  createClient:()=>({from}),createDriveStorage:()=>storage,createRemoteJWKSet:()=>null,
  jwtVerify:async token=>({payload:{sub:token,taskflowAdsAdmin:token==='admin'}}),
  fetch:async (url,options)=>{
   if(url.endsWith('/adsManager/business'))return Response.json({fields:{ownerUid:str(options.headers.Authorization.split(' ')[1])}});
   const fields={id:str(adId),src:str(state.ads.src),type:str('video'),placement:str('interaction')};
   return Response.json({fields:{ownerUid:str('owner'),campaignId:str(campaignId),status:str(state.ads.status),
    approvalStatus:str(state.ads.approvalStatus),ads:{arrayValue:{values:[{mapValue:{fields}}]}}}});
  }};
 runInNewContext(server,ctx);
 state.fetch=(url,options={})=>{
  const headers=new Headers(options.headers);
  if(options.method==='POST')headers.set('Origin',origin);
  state.calls.push(new URL(url).pathname.split('/').at(-1));
  return state.handler(new Request(url,{...options,headers}));
 };
 state.post=(path,body,token='owner')=>state.fetch(root+'/'+path,{method:'POST',headers:token?{Authorization:'Bearer '+token}:{},body:JSON.stringify(body)});
 return state;
}
test('Private original: owner or authorized reviewer, short-lived signed ranges and no public draft',async()=>{
 const app=service();
 assert.equal((await app.post('preview',request,'')).status,401);
 assert.equal((await app.post('preview',request,'other')).status,404);
 assert.equal((await app.fetch(src)).status,404);
 assert.equal((await app.post('preview',request,'admin')).status,200);
 app.ads.src='https://other.test/file';
 assert.equal((await app.post('preview',request,'admin')).status,404);
 const x=await (await app.post('preview',request)).json();
 assert.equal(x.src,src);assert.equal(x.size,file.size);assert.equal(x.mime,file.type);
 assert.ok(!JSON.stringify(x).includes('private-google-id'));
 const result=await app.fetch(x.previewUrl,{headers:{Range:'bytes=0-1'}});
 assert.equal(result.status,206);assert.equal(result.headers.get('Content-Range'),'bytes 0-1/6');assert.equal(await result.text(),'ab');
 assert.equal((await app.fetch(x.previewUrl.replace(adId,'ad_new'))).status,404);
 assert.equal((await app.fetch(x.previewUrl+'1')).status,404);
 app.time+=301000;
 assert.equal((await app.fetch(x.previewUrl)).status,404);
 assert.equal(app.reads,1);
});
test('Public playback requires current approval, owner, matching URL, placement, billing, dates and quota',async()=>{
 const app=service(),d=app.delivery;
 d.is_eligible=true;
 assert.equal(await (await app.fetch(src)).text(),'abcdef');
 assert.equal((await app.fetch(src,{method:'HEAD'})).headers.get('Content-Length'),'6');
 assert.equal((await app.fetch(src,{headers:{Range:'bytes=0-2,3-4'}})).status,416);
 for(const [object,changes] of [[d,{is_eligible:false}],[d,{owner_uid:'other'}],[d,{goal_suspended:true}],
  [d,{impression_goal:5,goal_delivered:5}],[d,{billing_state:'trial',billing_trial_expires_at:'2000-01-01'}],
  [d,{end_date:'2001-01-01'}],[d,{creative_ids:[]}],[d,{placement:'entry'}],
  [app.ads,{src:src+'wrong'}],[app.ads,{status:'paused'}],[app.ads,{approvalStatus:'pending'}],
  [app.row,{bytes_confirmed:5}],[app.row,{state:'uploading'}]]){
  const previous={...object};Object.assign(object,changes);
  assert.equal((await app.fetch(src)).status,404,JSON.stringify(changes));
  for(const key of Object.keys(changes))delete object[key];Object.assign(object,previous);
 }
 assert.equal(app.reads,1);
});
function browser(app,expectedSrc=src){
 const context={window:{},WeakMap,crypto:webcrypto,AbortController,Blob,setTimeout,clearTimeout,fetch:app.fetch,console:{warn(){}},
  currentUser:{id:user.uid},fbAuth:{currentUser:user},currentAdDraftId:null,navigator:{},MEDIA_MAX_BYTES:524288000,MEDIA_UPLOAD_LIMIT_MS:600000,
  placementSpecs:{interaction:{accept:'video/mp4,image/gif'}},creativeSizeAllowed:()=>true,validMediaCoordinates(){},setMediaStatus(){},msg(){},fbStorage:null,$:()=>({hidden:true}),
  probeCreativeMedia:async url=>{
   assert.ok(url.startsWith(expectedSrc+'?exp='));
   const response=await app.fetch(url,{headers:{Range:'bytes=0-1'}});assert.equal(response.status,206);
   return {width:1080,height:1920,duration:25};
  }};
 runInNewContext(client+html.slice(html.indexOf('const confirmedArchiveCopies='),html.indexOf('function mediaKey(')),context);
 return context;
}
const draft=()=>({id:adId,placement:'interaction',pendingMediaLocal:true,_blob:file,mediaMeta:{...media,kind:'video',width:1080,height:1920,duration:25}});
test('Recover exact local draft and launch through a verified private read when Firebase and Blob are down',async()=>{
 const app=service(),ctx=browser(app),ad=draft();
 assert.equal(await ctx.uploadCreative(campaignId,ad,'interaction'),src);
 assert.equal(ad.mediaMeta.driveArchiveId,archiveId);assert.equal(ad.pendingMediaLocal,false);assert.equal(ad._blob,null);
 assert.equal(ad.storagePath,'drive:'+archiveId);assert.ok(!JSON.stringify(ad).includes('sig='));
 assert.deepEqual(app.calls,['recover','preview',archiveId]);
 assert.equal((await app.fetch(ad.src)).status,404);
 app.delivery.is_eligible=true;assert.equal((await app.fetch(ad.src)).status,200);
});
test('A replaced file of identical size, another owner or placement never recovers the stored asset',async()=>{
 const app=service();
 for(const [params,token] of [[{placement:'entry'},'owner'],[{},'other'],[{adId:'ad_different'},'owner']]){
  const x=await (await app.post('recover',{...request,...media,...params},token)).json();
  assert.deepEqual(x.matches,[]);
 }
 const realFetch=app.fetch;
 let starts=0;
 app.fetch=async (url,options)=>{
  if(!url.endsWith('/start'))return realFetch(url,options);
  starts++;
  const {id}=JSON.parse(options.body);
  return Response.json({ok:true,complete:true,archiveId:id,offset:file.size});
 };
 const other=new Blob(['abcdeg'],{type:file.type});
 const result=await browser(app).window.TaskFlowAdsDriveArchive({file:other,user,campaignId,adId,placement:media.placement});
 assert.equal(starts,1);assert.notEqual(result.archiveId,archiveId);
});
test('Unplayable original keeps the selected file and can retry without a second upload',async()=>{
 const app=service(),ctx=browser(app),ad=draft(),probe=ctx.probeCreativeMedia;
 ctx.probeCreativeMedia=async()=>({width:2160,height:3840,duration:25});
 await assert.rejects(ctx.uploadCreative(campaignId,ad,'interaction'),/No se confirmó/);
 assert.equal(ad._blob,file);assert.equal(ad.pendingMediaLocal,true);assert.equal(ad.src,undefined);
 ctx.probeCreativeMedia=probe;
 assert.equal(await ctx.uploadCreative(campaignId,ad,'interaction'),src);
 assert.equal(app.calls.filter(x=>x==='recover').length,1);
});
test('Fresh form can recover an identical prior upload, scoped to advertiser, placement and checksum',async()=>{
 const app=service(),ctx=browser(app,root+'/play/cmp_reset/ad_reset/'+archiveId),ad={...draft(),id:'ad_reset'};
 const result=await ctx.uploadCreative('cmp_reset',ad,'interaction');
 assert.equal(result,root+'/play/cmp_reset/ad_reset/'+archiveId);
 assert.deepEqual(app.calls,['recover','preview',archiveId]);
 assert.equal((await app.fetch(result)).status,404);
 const params={...request,...media,adId:'ad_reset',campaignId:'cmp_reset',matchPrevious:true};
 for(const [body,uid] of [[params,'other'],[{...params,placement:'entry'},'owner'],[{...params,mime:'video/webm'},'owner']]){
  assert.deepEqual((await (await app.post('recover',body,uid)).json()).matches,[]);
 }
});
test('A dropped first video probe uses a fresh preview without repeating a single upload part',async()=>{
 const app=service(),ctx=browser(app),probe=ctx.probeCreativeMedia;
 let failures=0;
 ctx.probeCreativeMedia=async url=>{if(failures++===0)throw Error('connection interrupted');return probe(url)};
 assert.equal(await ctx.uploadCreative(campaignId,draft(),'interaction'),src);
 assert.deepEqual(app.calls,['recover','preview','preview',archiveId]);
});
test('An expired Firebase session refreshes once, with the same receipt',async()=>{
 const app=service(),send=app.fetch,auth=[];
 app.fetch=async (url,options)=>{
  auth.push(options.headers.Authorization);
  return auth.length===1?Response.json({ok:false,code:'NO_SESSION'},{status:401}):send(url,options);
 };
 const access={uid:'owner',getIdToken:async force=>force?'owner':'expired'};
 const value=await browser(app).window.TaskFlowAdsDriveMedia.preview(src,access,media);
 assert.ok(value.startsWith(src+'?exp='));
 assert.deepEqual(auth,['Bearer expired','Bearer owner']);
});

test('Drive primero aun con las otras dos rutas disponibles, en imagen, GIF y video',async()=>{
 for(const mime of ['image/png','image/gif','video/mp4']){
  const ctx=browser(service()),ad=draft(),steps=[];
  ctx.fbStorage=true;ctx.placementSpecs.interaction.accept+=',image/png';
  ad._blob=new Blob(['abcdef'],{type:mime});
  ad.mediaMeta={...ad.mediaMeta,kind:mime==='video/mp4'?'video':'image',mime};
  ctx.window.TaskFlowAdsDriveArchive=async({progress})=>{steps.push('drive');progress(100);return {archiveId}};
  ctx.window.TaskFlowAdsDriveMedia={url:()=>src,preview:async()=>{steps.push('preview');return src+'?signed'}};
  ctx.storeMediaInFirebase=async()=>steps.push('firebase');
  ctx.window.TaskFlowAdsFileUpload=async()=>steps.push('blob');
  ctx.probeCreativeMedia=async url=>{assert.equal(url,src+'?signed');steps.push('read');return {width:1080,height:1920,duration:25}};
  assert.equal(await ctx.uploadCreative(campaignId,ad,'interaction'),src);
  assert.deepEqual(steps,['drive','preview','read']);
 }
});
test('Blob solo se intenta tras fallar reproducción de Drive y almacenamiento de Firebase',async()=>{
 const ctx=browser(service()),order=[],ad=draft();
 ctx.window.TaskFlowAdsDriveArchive=async()=>{order.push('drive');return {archiveId}};
 ctx.window.TaskFlowAdsDriveMedia={url:()=>src,preview:async()=>{order.push('preview');throw Object.assign(Error(),{status:404})}};
 ctx.fbStorage=true;ctx.storeMediaInFirebase=async()=>{order.push('firebase');throw Error('offline')};
 ctx.withDeadline=p=>p;ctx.SECURE_MEDIA_URL='https://example.test/upload';
 ctx.window.TaskFlowAdsFileUpload=async()=>{order.push('blob');return {src:'https://example.test/file',storagePath:'blob:ads/media/owner/'+campaignId+'/'+adId+'/file'}};
 ctx.probeCreativeMedia=async()=>({width:1080,height:1920,duration:25});
 assert.equal(await ctx.uploadCreative(campaignId,ad,'interaction'),'https://example.test/file');
 assert.deepEqual(order,['drive','preview','firebase','blob']);
 ctx.window.TaskFlowAdsDriveMedia.preview=async()=>{throw Object.assign(Error(),{status:403})};
 await assert.rejects(ctx.uploadCreative(campaignId,draft(),'interaction'),/autorizó/);
 assert.deepEqual(order,['drive','preview','firebase','blob','drive']);
});
