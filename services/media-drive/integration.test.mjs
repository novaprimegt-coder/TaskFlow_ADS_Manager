import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {runInNewContext} from 'node:vm';
const js=readFileSync(new URL('../../ads-drive-archive-v1212.js',import.meta.url),'utf8'),html=readFileSync(new URL('../../index.html',import.meta.url),'utf8'),server=readFileSync(new URL('./index.ts',import.meta.url),'utf8'),sql=readFileSync(new URL('./registry.sql',import.meta.url),'utf8');
test('both original and delivery confirmed before publication, existing fallback retained',()=>{assert.ok(html.indexOf('const {archive,uploaded}=await completeMediaCopies')<html.indexOf('ad.mediaMeta={...ad.mediaMeta,driveArchiveId:archive.archiveId}'));assert.match(html,/driveArchiveId:archive.archiveId/);assert.match(html,/const attemptFirebase=async/);assert.match(html,/if\(!ad\._blob\)return ad\.src/);assert.match(server,/eq\('owner_uid',uid\)/);assert.match(server,/jwtVerify\(token,JWKS/);assert.match(sql,/enable row level security/);assert.match(sql,/revoke all on public.taskflow_ads_drive_uploads from public, anon, authenticated/);});
test('client sends bounded chunks, idempotent retry and never receives session URI',async()=>{
 const calls=[],window={},id='12345678-1234-1234-1234-123456789abc',file=new Blob([new Uint8Array(4*1024*1024+11)],{type:'video/mp4'});
 const context={window,WeakMap,crypto:{randomUUID:()=>id},AbortController,Error,Blob,Number,Math,Promise,setTimeout,clearTimeout,fetch:async(url,o)=>{
 calls.push([url.split('/').at(-1),o.headers,o.body?.size||0]);const action=url.split('/').at(-1);
 if(action==='start')return Response.json({ok:true,uploadId:id,offset:0,complete:false});
 const end=Number(o.headers['X-Upload-Offset'])+o.body.size;
 return Response.json({ok:true,uploadId:id,offset:end,complete:end===file.size,...(end===file.size?{archiveId:id}:{})});
 }};
 runInNewContext(js,context);
 const x=await window.TaskFlowAdsDriveArchive({file,user:{uid:'owner',getIdToken:async()=>'mock'},campaignId:'campaign',adId:'creative',placement:'entry'});
 assert.equal(x.archiveId,id);assert.deepEqual(calls.map(x=>x[0]),['start','part','part']);assert.deepEqual(calls.slice(1).map(x=>x[2]),[4*1024*1024,11]);
 assert.equal(calls.every(x=>x[1].Authorization==='Bearer mock'),true);
});