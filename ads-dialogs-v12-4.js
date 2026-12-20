/* TaskFlow ADS — diálogos y selectores propios, sin ventanas nativas del navegador. */
(()=>{
'use strict';
const entries=new Map(),skipIds=new Set(['statusFilter','approvalFilter','orderFilter']);
let active=null,serial=0,scheduled=false;
const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el};
const button=(cls,text)=>{const b=make('button',cls,text);b.type='button';return b};
function labelFor(select){
 const named=select.getAttribute('aria-label');
 if(named)return named;
 const ids=(select.getAttribute('aria-labelledby')||'').split(/\s+/).filter(Boolean);
 if(ids.length){const text=ids.map(id=>document.getElementById(id)?.textContent||'').join(' ').trim();if(text)return text}
 const label=select.labels?.[0]||select.closest('.field')?.querySelector('label');
 if(label){const copy=label.cloneNode(true);copy.querySelectorAll('select,button,input,textarea,small').forEach(n=>n.remove());const text=copy.textContent.trim();if(text)return text}
 return 'Seleccionar opción';
}
const available=option=>option&&!option.disabled&&!option.hidden&&!option.closest('optgroup')?.disabled&&!option.closest('optgroup')?.hidden;
function sync(entry){
 const {select,trigger,value}=entry;
 if(!select.isConnected)return;
 const text=select.selectedOptions[0]?.textContent?.trim()||'Seleccionar opción';
 if(value.textContent!==text)value.textContent=text;
 const disabled=select.matches(':disabled');
 if(trigger.disabled!==disabled)trigger.disabled=disabled;
 const name=labelFor(select)+': '+text;
 if(trigger.getAttribute('aria-label')!==name)trigger.setAttribute('aria-label',name);
}
function finish(result){
 const state=active;if(!state)return;active=null;
 if(state.entry)state.entry.trigger.setAttribute('aria-expanded','false');
 try{if(state.dialog.open&&typeof state.dialog.close==='function')state.dialog.close()}catch(_){}
 state.dialog.remove();
 if(state.fallback)for(const node of state.inert)node.inert=false;
 if(state.restore?.isConnected&&!state.restore.disabled)state.restore.focus({preventScroll:true});
 state.resolve(result);
}
function openDialog({title,description,kind,restore,entry,build}){
 if(active)return Promise.resolve(null);
 return new Promise(resolve=>{
  const dialog=make('dialog','tf-ads-native-replacement');
  const id='tfAdsDialogTitle'+(++serial);
  dialog.setAttribute('aria-labelledby',id);dialog.setAttribute('aria-modal','true');
  dialog.setAttribute('role',kind==='confirm'?'alertdialog':'dialog');
  const card=make('div','tf-ads-dialog-card'),head=make('header','tf-ads-dialog-head');
  const copy=make('div','tf-ads-dialog-copy');
  copy.append(make('span','tf-ads-dialog-brand','TASKFLOW ADS'));
  const heading=make('h2','',title);heading.id=id;copy.append(heading);
  const close=button('tf-ads-dialog-close','×');close.setAttribute('aria-label','Cerrar');close.onclick=()=>finish(null);
  head.append(copy,close);card.append(head);
  if(description){const p=make('p','tf-ads-dialog-description',description);p.id=id+'Description';dialog.setAttribute('aria-describedby',p.id);card.append(p)}
  const state={dialog,entry,restore,resolve,inert:[],fallback:false};active=state;
  build(card);
  dialog.append(card);document.body.append(dialog);
  dialog.addEventListener('cancel',e=>{e.preventDefault();finish(null)});
  dialog.addEventListener('close',()=>{if(active===state)finish(null)});
  dialog.addEventListener('click',e=>{if(e.target===dialog)finish(null)});
  dialog.addEventListener('keydown',e=>{
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish(null);return}
   if(e.key==='Tab'){
    const nodes=[...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),[tabindex="0"]')].filter(n=>!n.hidden&&!n.closest('[hidden]'));
    if(!nodes.length){e.preventDefault();return}
    const first=nodes[0],last=nodes[nodes.length-1];
    if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}
    else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}
   }
  });
  try{dialog.showModal()}catch(_){
   state.fallback=true;dialog.classList.add('tf-ads-dialog-fallback');dialog.setAttribute('open','');
   for(const node of document.body.children){if(node!==dialog&&!node.inert){node.inert=true;state.inert.push(node)}}
  }
  if(entry)entry.trigger.setAttribute('aria-expanded','true');
  (dialog.querySelector('[data-tf-initial-focus]')||close).focus({preventScroll:true});
 });
}
function confirmAction(message,opts={}){
 return openDialog({title:opts.title||'Confirmar acción',description:String(message),kind:'confirm',restore:document.activeElement,build(card){
  const footer=make('footer','tf-ads-dialog-actions');
  const cancel=button('tf-ads-dialog-secondary','Cancelar');cancel.dataset.tfInitialFocus='';cancel.onclick=()=>finish(false);
  const accept=button('tf-ads-dialog-primary'+(opts.danger?' tf-ads-dialog-danger':''),opts.accept||'Confirmar');accept.onclick=()=>finish(true);
  footer.append(cancel,accept);card.append(footer);
 }}).then(result=>result===true);
}
function choose(entry){
 const select=entry.select;if(!select.isConnected||select.matches(':disabled')||active)return;
 return openDialog({title:labelFor(select),kind:'select',restore:entry.trigger,entry,build(card){
  const list=make('div','tf-ads-dialog-options');list.setAttribute('role','listbox');list.setAttribute('aria-label',labelFor(select));
  const options=[...select.options];
  function render(){
   list.replaceChildren();
   for(const option of options){
    if(option.hidden||option.closest('optgroup')?.hidden)continue;
    const item=button('tf-ads-dialog-option','');item.setAttribute('role','option');
    const selected=option===select.options[select.selectedIndex];
    item.setAttribute('aria-selected',String(selected));item.disabled=!available(option);
    const title=make('span','tf-ads-option-label',option.textContent.trim());
    const mark=make('span','tf-ads-option-mark',selected?'✓':'');mark.setAttribute('aria-hidden','true');item.append(title,mark);
    if(selected&&!item.disabled)item.dataset.tfInitialFocus='';
    item.onclick=()=>{
     if(!select.isConnected||select.matches(':disabled')||!available(option)||![...select.options].includes(option)){finish(null);return}
     const index=[...select.options].indexOf(option),changed=select.selectedIndex!==index;
     select.selectedIndex=index;finish(true);sync(entry);
     if(changed){select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}));sync(entry)}
    };
    list.append(item);
   }
   if(!list.querySelector('[data-tf-initial-focus]')){const first=list.querySelector('button:not(:disabled)');if(first)first.dataset.tfInitialFocus=''}
  }
  render();
  list.addEventListener('keydown',e=>{
   if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
   const items=[...list.querySelectorAll('button:not(:disabled)')];if(!items.length)return;
   e.preventDefault();const current=items.indexOf(document.activeElement);
   const next=e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowDown'?(current+1)%items.length:(current<=0?items.length-1:current-1);
   items[next].focus();
  });
  card.append(list);
  const footer=make('footer','tf-ads-dialog-actions tf-ads-select-actions');
  const cancel=button('tf-ads-dialog-secondary','Cancelar');cancel.onclick=()=>finish(null);footer.append(cancel);card.append(footer);
 }});
}
function enhance(select){
 if(select.id==='businessCountry'&&document.documentElement.classList.contains('tfSignup'))return;
 if(entries.has(select)||skipIds.has(select.id)||select.multiple||select.size>1||select.dataset.tfEnhanced)return;
 const trigger=button('tf-ads-select-trigger','');trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-expanded','false');
 const value=make('span','tf-ads-select-value'),caret=make('span','tf-ads-select-caret');caret.setAttribute('aria-hidden','true');trigger.append(value,caret);
 const entry={select,trigger,value};entries.set(select,entry);
 select.classList.add('tf-ads-select-native');select.tabIndex=-1;select.setAttribute('aria-hidden','true');select.insertAdjacentElement('afterend',trigger);
 trigger.addEventListener('click',e=>{e.preventDefault();choose(entry)});
 trigger.addEventListener('keydown',e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();choose(entry)}});
 select.addEventListener('click',e=>{e.preventDefault();choose(entry)});
 select.addEventListener('change',()=>sync(entry));select.addEventListener('input',()=>sync(entry));
 select.addEventListener('invalid',()=>{sync(entry);trigger.focus({preventScroll:true})});
 // Keep original form field, value and event listeners intact, including programmatic writes.
 for(const key of ['value','selectedIndex']){
  const descriptor=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,key);
  if(descriptor?.get&&descriptor?.set)try{Object.defineProperty(select,key,{configurable:true,get(){return descriptor.get.call(this)},set(v){descriptor.set.call(this,v);sync(entry)}})}catch(_){}
 }
 sync(entry);
}
function refresh(){
 scheduled=false;
 for(const [select,entry] of entries){if(!select.isConnected){if(active?.entry===entry)finish(null);entry.trigger.remove();entries.delete(select)}else{if(active?.entry===entry&&select.matches(':disabled'))finish(null);sync(entry)}}
 document.querySelectorAll('select').forEach(enhance);
}
function schedule(){if(!scheduled){scheduled=true;queueMicrotask(refresh)}}
function start(){
 refresh();
 const observer=new MutationObserver(records=>{
  if(records.some(r=>r.type==='attributes'||r.target.closest?.('select')||[...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===1&&(n.matches?.('select,option,optgroup')||n.querySelector?.('select')))))schedule();
 });
 observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','selected','hidden','label','aria-label','aria-labelledby'],characterData:true});
 document.addEventListener('reset',()=>setTimeout(refresh,0),true);
}
window.TaskFlowADSDialogs=Object.freeze({confirm:confirmAction,refresh});
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();
