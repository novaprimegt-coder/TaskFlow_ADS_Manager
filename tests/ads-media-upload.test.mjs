import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const rules = readFileSync(new URL("../storage.ads.rules.example", import.meta.url), "utf8");
test("todos los espacios tienen un proveedor alternativo", () => {
 assert.match(html,/const providers=isVertical&&ad\._blob\.size>5\*1024\*1024&&ad\._blob\.size<=90\*1024\*1024\?\['firebase','blob'\]:\['blob','firebase'\];/);
 assert.match(html,/const attemptBlob=async\(\)=>/); assert.match(html,/const attemptFirebase=async\(\)=>/);
 assert.match(html,/for\(let i=0;i<providers\.length;i\+\+\)/);
});
test("se admiten los formatos de imagen, GIF y video", () => {
 for(const mime of ["image/jpeg","image/png","image/webp","image/gif","video/mp4","video/webm"]) {
  assert.ok(html.includes(mime),"Falta "+mime);
  assert.ok(rules.includes(mime.split("/")[1]),"Storage no contempla "+mime);
 }
 assert.match(html,/MEDIA_MAX_BYTES=500\*1024\*1024/);
});
test("se validan dimensiones, duración y archivo almacenado", () => {
 assert.match(html,/creativeSizeAllowed\(info\.width,info\.height,spec\)/);
 assert.match(html,/info\.duration<9\.95\|\|info\.duration>180\.05/);
 assert.match(html,/getDownloadURL\(\)/);
 assert.match(html,/No se pudo comprobar el archivo guardado/);
 assert.match(html,/ad\.storagePath=uploaded\.storagePath/);
});

test("un cambio de formato no borra archivos y se solicita permiso para sustituir o quitar",()=>{
 assert.doesNotMatch(html,/adDrafts\.forEach\(a=>\{a\.mediaMeta=null/);
 assert.match(html,/function creativeFitsPlacement/);
 assert.match(html,/confirm\('¿Sustituir el creativo/);
 assert.match(html,/confirm\('¿Quitar este anuncio/);
 assert.doesNotMatch(html,/stale\.map\(old=>withDeadline\(deleteCreative/);
 assert.doesNotMatch(html,/normalizeCampaign\(c\)\.ads\.map\(a=>deleteCreative/);
});
test("persistencia y recuperación: copia local, ID estable, borrador remoto sin publicación",()=>{
 assert.match(html,/function mediaEditorCampaignId\(\)/);
 assert.match(html,/await storeDraftMedia\(id,\[\{id:ad\.id,_blob:file\}\]\)/);
 assert.match(html,/await uploadCreative\(id,a,c\.placement\)/);
 assert.match(html,/if\(remoteSaved&&!pending\)void clearDraftMedia\(id\)/);
 assert.match(html,/!a\.pendingMediaLocal&&creativeFitsPlacement/);
 assert.match(html,/if\(a\.src&&a\.mediaMeta&&!a\.pendingMediaLocal\)continue/);
 assert.match(html,/function requestCloseMediaEditor/);
 assert.match(html,/El creativo anterior se conserva/);
});
test("se verifica tamaño y metadatos remotos antes de confirmar",()=>{
 assert.match(html,/result\.ref\.getMetadata\(\)/);
 assert.match(html,/Number\(storedMeta\.size\)!==ad\._blob\.size/);
 assert.match(html,/await probeCreativeMedia\(candidate\.src/);
 assert.match(html,/uploaded=candidate;break/);
 assert.match(html,/tfLoadRetries/);
});
