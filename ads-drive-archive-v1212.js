// Private original upload, exact draft recovery and temporary advertiser preview.
(function(){
 const ENDPOINT='https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-ads-media-drive-v1212';
 const CHUNK=4*1024*1024, active=new WeakMap();
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 async function request(action,opts,signal){
  const controller=new AbortController(),abort=()=>controller.abort();
  if(signal?.aborted)throw Error('ARCHIVE_CANCELLED');
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,110000);
  try{
   const token=await opts.user.getIdToken();
   const res=await fetch(ENDPOINT+'/'+action,{method:'POST',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal,headers:{Authorization:'Bearer '+token,...opts.headers},body:opts.body});
   const x=await res.json().catch(()=>({}));
   if(!res.ok||x.ok!==true){const e=Error(x.code||'ARCHIVE_UNAVAILABLE');e.status=res.status;throw e}
   return x;
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
 }
 async function retry(fn,signal){
  let e;for(let i=0;i<4;i++){if(signal?.aborted)throw Error('ARCHIVE_CANCELLED');try{return await fn()}catch(err){e=err;if([400,401,403,404,415,429].includes(err.status))throw err;if(i<3)await delay(1000*(i+1))}}throw e;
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
 async function recover(file,user,campaignId,adId,placement,signal){
  if(!crypto.subtle?.digest||file.size>160*1024*1024)return null;
  const result=await request('recover',{user,headers:{'Content-Type':'application/json'},body:JSON.stringify({campaignId,adId,placement,mime:file.type,size:file.size})},signal);
  if(!result.matches?.length||signal?.aborted)return null;
  const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  const hex=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  const id=result.matches.find(x=>x.sha256===hex)?.archiveId;
  if(!id)return null;
  url(campaignId,adId,id);
  return id;
 }
 window.TaskFlowAdsDriveMedia=Object.freeze({url,preview});
 async function archive({file,user,campaignId,adId,placement,signal,progress=()=>{}}){
  let saved=active.get(file);
  const scope=[user.uid,campaignId,adId,placement].join('|');
  if(!saved||saved.scope!==scope){
   const recovered=await recover(file,user,campaignId,adId,placement,signal).catch(()=>null);
   if(signal?.aborted)throw Error('ARCHIVE_CANCELLED');
   saved={scope,id:recovered||crypto.randomUUID(),complete:!!recovered};
   active.set(file,saved);
  }
  if(saved.complete){progress(100);return {archiveId:saved.id}}
  const id=saved.id;
  let x=await retry(()=>request('start',{user,headers:{'Content-Type':'application/json'},body:JSON.stringify({id,campaignId,adId,placement,mime:file.type,size:file.size})},signal),signal);
  let noProgress=0;
  while(!x.complete){
   const offset=Number(x.offset);
   if(!Number.isSafeInteger(offset)||offset<0||offset>=file.size)throw Error('ARCHIVE_PROGRESS_INVALID');
   progress(Math.round(offset/file.size*100));
   const body=file.slice(offset,Math.min(file.size,offset+CHUNK));
   try{x=await retry(()=>request('part',{user,headers:{'Content-Type':'application/octet-stream','X-Upload-Id':id,'X-Upload-Offset':String(offset)},body},signal),signal)}
   catch(e){if([400,401,403,404,415,429].includes(e.status))throw e;x=await retry(()=>request('status',{user,headers:{'X-Upload-Id':id}},signal),signal)}
   if(!x.complete&&Number(x.offset)<=offset){if(++noProgress>3)throw Error('ARCHIVE_PROGRESS_INVALID');await delay(1000)}else noProgress=0;
  }
  if(x.archiveId!==id||Number(x.offset)!==file.size)throw Error('ARCHIVE_NOT_CONFIRMED');
  saved.complete=true;progress(100);return {archiveId:id};
 }
 window.TaskFlowAdsDriveArchive=archive;
})();
