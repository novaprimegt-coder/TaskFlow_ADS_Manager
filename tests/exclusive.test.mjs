import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8')
const block=html.slice(html.indexOf('async function handleAuthState(user)'),html.indexOf('function objectiveLabel'))
for(const kind of ['personal','business','ads'])test('ADS Manager · '+kind,async()=>{
 let entered=false,signedOut=false
 const user={uid:'sample'}
 const nothing=()=>{}
 const scope={embeddedSignup:false,window:{},fbAuth:{currentUser:user,signOut:async()=>{signedOut=true}},
   campaignWatchGeneration:1,disconnectCampaignWatch:nothing,disconnectAdminWatch:nothing,
   currentUser:null,selectedCampaignIds:new Set(),backgroundUpload:null,$:()=>({hidden:true}),
   communityRequest:async()=>({kind}),authMsg:nothing,getBusiness:async()=>({businessName:'Prueba'}),
   getAdminClaim:async()=>false,safeProfilePhotoData:nothing,countryCurrency:()=>"GTQ",paintBudgetCurrency:nothing,showPromoCredit:nothing,syncCommercialAccount:nothing,
   enterApp:()=>{entered=true},loadCommercialStatus:nothing}
 await runInNewContext(block+';handleAuthState',scope)(user)
 assert.equal(entered,kind==='ads')
 assert.equal(signedOut,kind!=='ads')
})
