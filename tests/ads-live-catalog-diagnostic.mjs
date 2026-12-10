// Read-only audit of the public catalog. Never print media URLs, names, identifiers or user data.
const url='https://firestore.googleapis.com/v1/projects/taskflow-b0ece/databases/(default)/documents/adsPublicCampaigns';
const d=v=>v?.stringValue??(v?.integerValue!==undefined?Number(v.integerValue):v?.doubleValue??v?.booleanValue??(v?.arrayValue?(v.arrayValue.values||[]).map(d):v?.mapValue?Object.fromEntries(Object.entries(v.mapValue.fields||{}).map(([k,v])=>[k,d(v)])):null));
let count=0,token='';
do{
 const u=new URL(url);u.searchParams.set('pageSize','100');if(token)u.searchParams.set('pageToken',token);
 const r=await fetch(u,{signal:AbortSignal.timeout(15000)});console.log('Catalog HTTP',r.status);if(!r.ok)throw Error('Catalog unavailable');
 const body=await r.json();
 for(const doc of body.documents||[]){
  const c=Object.fromEntries(Object.entries(doc.fields||{}).map(([k,v])=>[k,d(v)]));
  if(c.status!=='active'||c.approvalStatus!=='approved')continue;
  const formats=(c.ads||[]).map(a=>({placement:a.placement??c.placement,type:a.type,width:a.width,height:a.height,duration:a.duration,https:typeof a.src==='string'&&a.src.startsWith('https://')}));
  console.log(JSON.stringify({audit:'active-public-campaign',placement:c.placement,general:!c.country||c.country.toUpperCase()==='ALL',hasRegion:!!c.region,hasCity:!!c.city,ageMin:c.ageMin,ageMax:c.ageMax,interestCount:Array.isArray(c.interestTopics)?c.interestTopics.length:null,start:c.start,end:c.end,formats,idsMatch:doc.name.endsWith('/'+c.campaignId)}));count++;
 }
 token=body.nextPageToken||'';
}while(token);
console.log('Active public campaigns:',count);
