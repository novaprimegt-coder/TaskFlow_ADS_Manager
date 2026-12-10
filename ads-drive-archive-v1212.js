// Google Drive archives original creative. Existing fast delivery remains independent.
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
 async function archive({file,user,campaignId,adId,placement,signal,progress=()=>{}}){
  let saved=active.get(file);
  const scope=[user.uid,campaignId,adId,placement].join('|');
  if(!saved||saved.scope!==scope){saved={scope,id:crypto.randomUUID()};active.set(file,saved)}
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
  progress(100);return {archiveId:id};
 }
 window.TaskFlowAdsDriveArchive=archive;
})();
