/* V12.5 — deterministic quote; server independently recalculates the same formula. */
(()=>{'use strict';
function budgetImpressionQuote(budget,kind,start,end){
 const cents=Math.round(Number(budget)*100),limit=10000000;
 if(!Number.isFinite(Number(budget))||!Number.isSafeInteger(cents)||cents<100||cents>1000000000||Math.abs(Number(budget)*100-cents)>0.000001||!['daily','total'].includes(kind))return {valid:false,unit:0,target:0,capped:false};
 const validDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(String(v||''))&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
 const days=validDate(start)&&validDate(end)&&end>=start?Math.round((Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z'))/86400000)+1:0;
 const raw=Math.floor(cents/5),total=kind==='total'?raw:days?raw*days:0;
 return {valid:true,unit:Math.min(limit,raw),target:Math.min(limit,total),capped:raw>limit||total>limit};
}
function budgetImpressionFields(previous,budget,kind,start,end){
 const same=previous&&Number(previous.budget)===Number(budget)&&(previous.budgetType||'daily')===kind&&String(previous.start||'')===String(start||'')&&String(previous.end||'')===String(end||'');
 if(same&&previous.impressionPricingVersion!==1)return {impressionPricingVersion:0,requestedImpressions:Math.max(0,Math.min(10000000,Math.floor(Number(previous.requestedImpressions)||0)))};
 return {impressionPricingVersion:1,requestedImpressions:budgetImpressionQuote(budget,kind,start,end).target};
}
window.TaskFlowADSQuote=Object.freeze({quote:budgetImpressionQuote,fields:budgetImpressionFields});
})();
