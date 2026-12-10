import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('no quedan confirmaciones nativas en el administrador ni en sus módulos',()=>{
 for(const path of ['index.html','ads-manager-modules.js']){
  const src=read(path);assert.doesNotMatch(src,/(?:^|[^\w.])(?:confirm|alert|prompt)\s*\(|window\.(?:confirm|alert|prompt)\s*\(/m);
  assert.match(src,/await window\.TaskFlowADSDialogs\.confirm/);
 }
});
test('los selectores conservan el elemento y las acciones de formulario',()=>{
 const js=read('ads-dialogs-v12-4.js'),css=read('ads-dialogs-v12-4.css');
 new Script(js);
 assert.match(js,/select\.selectedIndex=index/);
 assert.match(js,/select\.dispatchEvent\(new Event\('change',\{bubbles:true\}\)\)/);
 assert.match(js,/select\.matches\(':disabled'\)/);
 assert.match(js,/MutationObserver/);
 assert.match(js,/dialog\.showModal\(\)/);
 assert.match(js,/cancel\.onclick=\(\)=>finish\(false\)/);
 assert.match(css,/color-scheme:dark/);
 assert.match(read('index.html'),/ads-dialogs-v12-4\.js/);
});
