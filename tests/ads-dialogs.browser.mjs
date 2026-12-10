import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const path=p=>fileURLToPath(new URL('../'+p,import.meta.url));
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:360,height:740},isMobile:true,hasTouch:true});
 let nativeDialogs=0;page.on('dialog',d=>{nativeDialogs++;void d.dismiss()});
 await page.setContent('<form id="form"><div class="field"><label for="country">País</label><select id="country" name="country"><option value="">Elige zona</option><option value="ALL" selected>Anuncios generales · Sin zona</option><option value="GT">Guatemala</option></select></div><label>Región<select id="region" disabled><option>Todas</option></select></label><button id="delete" type="button">Eliminar anuncio</button></form>');
 await page.addStyleTag({path:path('ads-dialogs-v12-4.css')});await page.addScriptTag({path:path('ads-dialogs-v12-4.js')});
 await page.evaluate(()=>{window.changes=0;window.inputs=0;const c=document.getElementById('country');c.addEventListener('change',()=>window.changes++);c.addEventListener('input',()=>window.inputs++);document.getElementById('delete').onclick=async()=>{window.answer=await window.TaskFlowADSDialogs.confirm('¿Quitar este anuncio?',{title:'Eliminar anuncio',accept:'Eliminar anuncio',danger:true})}});
 const trigger=page.getByRole('button',{name:'País: Anuncios generales · Sin zona'});
 await trigger.click();await page.getByRole('option',{name:'Guatemala'}).click();
 assert.equal(await page.locator('#country').inputValue(),'GT');
 assert.deepEqual(await page.evaluate(()=>[window.changes,window.inputs]),[1,1]);
 assert.equal(await page.getByRole('button',{name:'Región: Todas'}).isDisabled(),true);
 await page.evaluate(()=>{document.getElementById('country').value='ALL';const region=document.getElementById('region');region.disabled=false;region.innerHTML='<option>Huehuetenango</option>';});
 await page.getByRole('button',{name:'Región: Huehuetenango'}).click();await page.keyboard.press('Escape');
 assert.equal(await page.locator('dialog[open]').count(),0);
 await page.locator('#delete').click();
 await page.getByRole('button',{name:'Cancelar',exact:true}).click();assert.equal(await page.evaluate(()=>window.answer),false);
 await page.locator('#delete').click();await page.getByRole('alertdialog').getByRole('button',{name:'Eliminar anuncio',exact:true}).click();assert.equal(await page.evaluate(()=>window.answer),true);
 await page.evaluate(()=>{document.getElementById('form').insertAdjacentHTML('beforeend','<label>Formato<select id="format"><option>Banner</option><option>Inicio</option></select></label>')});
 await page.getByRole('button',{name:'Formato: Banner'}).click();await page.getByRole('option',{name:'Inicio'}).click();assert.equal(await page.locator('#format').inputValue(),'Inicio');
 assert.equal(nativeDialogs,0);
 console.log('Mobile select, dynamic fields, native events, cancellation and confirmation verified.');
}finally{await browser.close()}
