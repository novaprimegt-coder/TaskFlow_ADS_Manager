// Private original upload, exact draft recovery and temporary advertiser preview.
(function(){
 const ENDPOINT='https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-ads-media-drive-v1212';
 // A WebView may restore an older HTML document after a release. Only refresh
 // a safely idle page, never an editor, an upload, a login form or an error.
 (function watchRelease(){
  if(typeof document==='undefined'||!document.currentScript?.src)return;
  const built=1230;
  const page=Number(document.querySelector('meta[name="tf-ads-media-build"]')?.content||0);
  let touched=false,lastCheck=0,reloading=false;
  document.addEventListener('input',()=>{touched=true},{capture:true,once:true});
  function refresh(next){
   if(!Number.isSafeInteger(next)||next<1||Math.min(page,built)>=next||touched||reloading)return;
   if(document.visibilityState!=='visible'||document.querySelector('dialog[open],#campaignModal:not([hidden]),#tfBackgroundUpload:not([hidden])'))return;
   if(window.TaskFlowAdsMediaBusy?.()||document.querySelector('input[type="password"]')?.value)return;
   if(document.readyState==='complete'&&document.querySelector('#authView:not([hidden])'))return;
   const target=new URL(location.href);
   if(Number(target.searchParams.get('adsMediaBuild')||0)>=next)return;
   target.searchParams.set('adsMediaBuild',String(next));
   reloading=true;
   location.replace(target.href);
  }
  async function check(){
   if(touched||reloading||document.visibilityState!=='visible')return;
   refresh(Math.max(page,built));
   if(reloading||Date.now()-lastCheck<60000)return;
   lastCheck=Date.now();
   const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),4000);
   try{
    const r=await fetch('./ads-upload-version.json?t='+lastCheck,{cache:'no-store',credentials:'omit',signal:ctrl.signal});
    if(r.ok)refresh((await r.json()).build);
   }catch(_){ /* Offline operation must never depend on a release check. */ }
   finally{clearTimeout(timer)}
  }
  void check();
  window.addEventListener('pageshow',check);
  document.addEventListener('visibilitychange',check);
 })();
 const CHUNK=4*1024*1024, active=new WeakMap();
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 async function request(action,opts,signal){
  const controller=new AbortController(),abort=()=>controller.abort();
  if(signal?.aborted)throw Error('ARCHIVE_CANCELLED');
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,action==='recover'?16000:action==='preview'?20000:110000);
  try{
   const send=async token=>fetch(ENDPOINT+'/'+action,{method:'POST',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal,headers:{Authorization:'Bearer '+token,...opts.headers},body:opts.body});
   let res=await send(await opts.user.getIdToken());
   if(res.status===401&&!controller.signal.aborted)res=await send(await opts.user.getIdToken(true));
   const x=await res.json().catch(()=>({}));
   if(!res.ok||x.ok!==true){const e=Error(x.code||'ARCHIVE_UNAVAILABLE');e.status=res.status;throw e}
   return x;
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
 }
 async function retry(fn,signal){
  let e;for(let i=0;i<4;i++){if(signal?.aborted)throw Error('ARCHIVE_CANCELLED');try{return await fn()}catch(err){e=err;if(err.message==='DRIVE_RECONNECT'||[400,401,403,404,415,429].includes(err.status))throw err;if(i<3)await delay(1000*(i+1))}}throw e;
 }
 const PREFIX=ENDPOINT+'/play/';
 function url(campaignId,adId,archiveId){
  if(![campaignId,adId].every(id=>/^[a-z0-9_-]{3,128}$/i.test(id))||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(archiveId))throw Error('ARCHIVE_COORDINATES');
  return PREFIX+campaignId+'/'+adId+'/'+archiveId;
 }
 async function preview(src,user,meta){
  if(!src.startsWith(PREFIX))return src;
  const [campaignId,adId,archiveId]=src.slice(PREFIX.length).split('/');
  if(url(campaignId,adId,archiveId)!==src)throw Error('ARCHIVE_COORDINATES');
  const result=await request('preview',{user,headers:{'Content-Type':'application/json'},body:JSON.stringify({campaignId,adId,archiveId})});
  if(result.src!==src||!result.previewUrl?.startsWith(src+'?exp=')||
     (meta?.size&&Number(meta.size)!==result.size)||(meta?.mime&&meta.mime!==result.mime))throw Error('ARCHIVE_MISMATCH');
  return result.previewUrl;
 }
 // Retry a saved draft only when the exact content agrees. Avoid buffering very
 // large videos to hash them on mobile. They can still use resumable upload.
 async function checksum(file,signal){
  if(file.size<=8*1024*1024){
   const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
   return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  }
  if(typeof Worker==='undefined')return null;
  const worker=new Worker('./ads-drive-digest.js?v=1229');
  return new Promise(resolve=>{
   const end=hex=>{clearTimeout(timer);worker.terminate();signal?.removeEventListener('abort',stop);resolve(hex)};
   const stop=()=>end(null),timer=setTimeout(stop,110000);
   signal?.addEventListener('abort',stop,{once:true});
   worker.onmessage=e=>end(e.data);worker.onerror=stop;
   worker.postMessage(file);
  });
 }
 async function recover(file,user,campaignId,adId,placement,signal){
  if(!crypto.subtle?.digest||file.size>500*1024*1024)return null;
  const result=await request('recover',{user,headers:{'Content-Type':'application/json'},body:JSON.stringify({campaignId,adId,placement,mime:file.type,size:file.size,matchPrevious:true})},signal);
  if(!result.matches?.length||signal?.aborted)return null;
  const hex=await checksum(file,signal);
  if(!hex||signal?.aborted)return null;
  const id=result.matches.find(x=>x.sha256===hex)?.archiveId;
  if(!id)return null;
  url(campaignId,adId,id);
  return id;
 }
 const isDrive=src=>typeof src==='string'&&src.startsWith(PREFIX);
 const isBlob=src=>/^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(src||'');
 // El catálogo anterior conserva la URL de origen como identificador. La copia
 // Full HD se lee de Drive solo si el manifiesto coincide con esa misma versión.
 async function rendition(cid,ad,version='v1216'){
  const duration=Number(ad.duration??ad.mediaMeta?.duration);
  if(!['v1216','v1215'].includes(version)||!Number.isFinite(duration)||duration<9.95||
    ![cid,ad.id].every(id=>/^[a-z0-9_-]{3,128}$/i.test(id||'')))return null;
  const root=ENDPOINT.replace('media-drive-v1212','rendition-'+version),path='/'+cid+'/'+ad.id;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
  try{
   const r=await fetch(root+'/manifest'+path,{cache:'no-store',credentials:'omit',signal:controller.signal});
   if(!r.ok)return null;
   const copy=await r.json();
   return copy.source===ad.src&&copy.url===root+'/media'+path&&copy.width===1080&&copy.height===1920&&
    Number.isFinite(copy.duration)&&Math.abs(copy.duration-duration)<=.25&&Number.isSafeInteger(copy.bytes)&&copy.bytes>0&&
    copy.bytes<=(version==='v1216'?12:8)*1024*1024?copy.url:null;
  }catch(_){return null}finally{clearTimeout(timer)}
 }
 async function preferred(cid,ad,user){
  const {src,mediaMeta:meta}=ad;
  if(isDrive(src))return preview(src,user,meta);
  if(meta?.driveArchiveId){
   try{return await preview(url(cid,ad.id,meta.driveArchiveId),user,meta)}
   catch(e){if([400,401,403,415].includes(e?.status)||e?.message==='ARCHIVE_MISMATCH')throw e}
  }
  if(isBlob(src)&&meta?.kind==='video'){
   for(const version of ['v1216','v1215']){
    const copy=await rendition(cid,ad,version);
    if(copy)return copy;
   }
  }
  return src;
 }
 window.TaskFlowAdsDriveMedia=Object.freeze({url,preview,preferred,isDrive,isBlob,rendition});
 async function beginUpload({user,signal,...meta}){
  return retry(()=>request('start',{user,headers:{'Content-Type':'application/json'},body:JSON.stringify({...meta,background:true})},signal),signal)
 }
 // Only the account that saved the local file may restart its transfer.
 // Retrying the original never launches a campaign or authorizes a payment.
 let session=null;
 function stop(){
  if(session)clearTimeout(session.timer);
  session=null;
 }
 function later(s){
  if(!s||s!==session||s.timer||!s.current())return;
  s.waiting=true;
  s.timer=setTimeout(()=>{s.timer=null;void wake()},s.delay);
  s.delay=Math.min(300000,s.delay*2);
 }
 async function resume(s,retry){
  if(s!==session||!s.current())return;
  const start=meta=>{
   if(s!==session||!s.current())throw Error('ARCHIVE_CANCELLED');
   return beginUpload(meta);
  };
  try{
   await window.TaskFlowDriveQueue?.resume(s.user,start,job=>{
    if(s===session&&s.current())s.onStatus?.(job,retry);
   },retry);
  }catch(err){
   if(err.message==='DRIVE_RECONNECT'||(retry&&err.message==='DRIVE_SYNC_PENDING'))later(s);
   if(!retry)throw err;
  }
 }
 async function wake(){
  const s=session;
  if(!s?.waiting||s.busy)return;
  if(!s.current())return stop();
  if(document.hidden||navigator.onLine===false)return;
  if(Date.now()-s.last<15000||s.busyEditor())return later(s);
  clearTimeout(s.timer);
  s.timer=null;s.waiting=false;s.last=Date.now();s.busy=true;
  try{await resume(s,true)}finally{s.busy=false}
 }
 window.TaskFlowAdsStopDrive=stop;
 window.TaskFlowAdsResumeDrive=(user,onStatus,current=()=>true,busyEditor=()=>false)=>{
  stop();
  session={user,onStatus,current,busyEditor,delay:45000,last:0};
  return resume(session,false);
 };
 if(typeof document!=='undefined'){
  document.addEventListener('visibilitychange',wake);
  window.addEventListener('online',wake);
  window.addEventListener('pageshow',wake);
 }
 async function archive({file,user,campaignId,adId,placement,signal,progress=()=>{}}){
  let saved=active.get(file);
  const scope=[user.uid,campaignId,adId,placement].join('|');
  const queue=window.TaskFlowDriveQueue;
  const job=await queue?.locate(file,[user.uid,campaignId,adId].join('/'),placement);
  if(!saved||saved.scope!==scope){
   const recovered=job?.placement?null:await recover(file,user,campaignId,adId,placement,signal).catch(()=>null);
   if(signal?.aborted)throw Error('ARCHIVE_CANCELLED');
   saved={scope,id:recovered||job?.id||crypto.randomUUID(),complete:!!recovered};
   active.set(file,saved);
  }
  if(saved.complete){progress(100);return {archiveId:saved.id}}
  const id=saved.id;
  if(job&&job.id===id)await queue.flag(job,placement);
  const start=()=>beginUpload({user,signal,id,campaignId,adId,placement,mime:file.type,size:file.size});
  let x=await start();
  if(!x.complete&&job&&job.id===id&&x.grant){
   try{
    await queue.send(job,x,placement,signal,progress);
   }catch(err){
    if(err.message!=='ARCHIVE_RENEW')throw err;
    x=await start();
    if(!x.complete)await queue.send(job,x,placement,signal,progress);
   }
   // Never substitute a local worker message for the server's receipt.
   x=await start();
   if(!x.complete)throw Error('ARCHIVE_NOT_CONFIRMED');
  }
  let noProgress=0;
  while(!x.complete){
   const offset=Number(x.offset);
   if(!Number.isSafeInteger(offset)||offset<0||offset>=file.size)throw Error('ARCHIVE_PROGRESS_INVALID');
   progress(Math.min(99,Math.floor(offset/file.size*100)));
   const body=file.slice(offset,Math.min(file.size,offset+CHUNK));
   try{x=await retry(()=>request('part',{user,headers:{'Content-Type':'application/octet-stream','X-Upload-Id':id,'X-Upload-Offset':String(offset)},body},signal),signal)}
   catch(e){if(e.message==='DRIVE_RECONNECT'||[400,401,403,404,415,429].includes(e.status))throw e;x=await retry(()=>request('status',{user,headers:{'X-Upload-Id':id}},signal),signal)}
   if(!x.complete&&Number(x.offset)<=offset){if(++noProgress>3)throw Error('ARCHIVE_PROGRESS_INVALID');await delay(1000)}else noProgress=0;
  }
  if(x.archiveId!==id||Number(x.offset)!==file.size)throw Error('ARCHIVE_NOT_CONFIRMED');
  saved.complete=true;progress(100);return {archiveId:id};
 }
 // All valid files are handed off before playback checks can be delayed by screen lock.
 // Window and worker never race a second start for the same blob and creative.
 const live=new WeakMap();
 function shared(input){
  const key=[input.user.uid,input.campaignId,input.adId,input.placement].join('|');
  const previous=live.get(input.file);
  if(previous?.key===key){
   if(input.progress){
    previous.listeners.add(input.progress);
    if(previous.last)input.progress(...previous.last);
   }
   return previous.promise;
  }
  const state={key,listeners:new Set(input.progress?[input.progress]:[])};
  state.promise=archive({...input,progress:(...values)=>{
   state.last=values;
   for(const cb of state.listeners)cb(...values);
  }}).catch(err=>{
   if(err.message==='DRIVE_RECONNECT'&&session?.user.uid===input.user.uid)later(session);
   throw err;
  }).finally(()=>{if(live.get(input.file)===state)live.delete(input.file)});
  live.set(input.file,state);
  return state.promise;
 }
 window.TaskFlowAdsDriveArchive=shared;
 window.TaskFlowAdsQueueBatch=(user,campaignId,ads)=>{
  if(!window.TaskFlowDriveQueue||!user||!ads.length)return;
  for(const ad of ads){
   void shared({user,campaignId,adId:ad.id,placement:ad.placement,file:ad._blob}).catch(()=>{});
  }
 };
})();
