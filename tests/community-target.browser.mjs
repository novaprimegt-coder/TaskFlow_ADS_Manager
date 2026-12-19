import { chromium } from 'playwright'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import vm from 'node:vm'
const files = fileURLToPath(new URL('../', import.meta.url))
const root = 'https://novaprimegt-coder.github.io/TaskFlow_ADS_Manager/'
const offer = {
  id: crypto.randomUUID(),
  version: 2,
  kind: 'curso',
  title: 'Estudio con enfoque',
  summary: { duration: 7 },
}
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  let published = false
  await page.route('**/*', (route) => {
    const req = route.request(),
      url = new URL(req.url())
    if (url.pathname.endsWith('/geo/available'))
      return route.fulfill({
        headers: { 'Access-Control-Allow-Origin': '*' },
        json: {
          source: 'consented-active-taskflow-users',
          activeWithinDays: 30,
          areas: [{ level: 'country', country: 'GT' }],
        },
      })
    if (url.pathname.endsWith('/taskflow-communities')) {
      const { action, input } = req.postDataJSON()
      const valid = input.id === offer.id && input.version === 2 && input.owner === 'aula' && published
      return route.fulfill({
        status: action === 'promotions' || valid ? 200 : 403,
        headers: { 'Access-Control-Allow-Origin': '*' },
        json:
          action === 'promotions' ? (published ? [offer] : []) : valid ? { ok: true } : { error: 'No disponible' },
      })
    }
    if (!req.url().startsWith(root)) return route.abort()
    const path = url.pathname.split('/TaskFlow_ADS_Manager/')[1] || 'index.html'
    if (path === 'index.html')
      return route.fulfill({
        contentType: 'text/html',
        body: readFileSync(files + path, 'utf8').replace(
          '  initFirebase();',
          `
     currentUser={id:'aula',uid:'aula',company:'Aula Norte',hasBusiness:true};
     fbAuth={currentUser:{uid:'aula',getIdToken:async()=>'synthetic'}};
     $('authView').hidden=true;$('appView').hidden=false;
     tfGeoUid='aula';tfGeoLastAt=Date.now();tfGeoLoaded=true;tfGeoAreas=[{level:'country',country:'GT'}];
     openNew();tfGeoRender();setStep(4);
     window.readTarget=async()=>{
       commitCurrentAd();
       const c=campaignDraftFromForm('test-demo','Prueba');
       await validateOffers(c,'aula');
       return {ad:c.ads[0],country:c.country};
     };
     return;`,
        ),
      })
    if (!path.includes('..') && existsSync(files + path)) return route.fulfill({ path: files + path })
    return route.abort()
  })
  await page.goto(root)
  await page.locator('#destination').fill('https://example.org/')
  const select = (type) => page.locator('#tfTargetMode').selectOption(type)
  await select('internal')
  await page.getByText('Publica una oferta para promocionarla').waitFor()
  await select('url')
  assert.equal((await page.evaluate(() => window.readTarget())).ad.destination, 'https://example.org/')
  published = true
  await select('internal')
  await page.locator('#tfOfferQuery').fill('estudio')
  await page.locator('#tfOfferSelect').selectOption({ index: 1 })
  const chosen = await page.evaluate(() => window.readTarget())
  assert.deepEqual(chosen.ad.target, { id: offer.id, kind: 'curso', version: 2 })
  assert.equal(chosen.country, 'GT')
  assert.ok(!(await page.locator('#destination').isVisible()))
  await page.locator('#tfOfferPreview').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(450)
  if (process.env.TF_EVIDENCE) await page.screenshot({ path: process.env.TF_EVIDENCE + '/10-ads.png' })
  published = false
  await assert.rejects(
    page.evaluate(() => window.readTarget()),
    /No disponible/,
  )
  assert.deepEqual(errors, [])
  const src = readFileSync(files + 'services/delivery/supabase-edge/index.ts', 'utf8')
  const lib = src.slice(src.indexOf('function internalTarget('), src.indexOf('async function sync(req,db)'))
  const ctx = {}
  vm.runInNewContext(lib + ';this.target=internalTarget;this.verify=permitTarget', ctx)
  const t = ctx.target(chosen.ad.destination)
  assert.equal(t.item_id, offer.id)
  assert.equal(t.edition, 2)
  assert.equal(ctx.target('https://example.org/'), null)
  assert.equal(await ctx.verify({ rpc: async () => ({ error: true }) }, 'alumno', 'aula', t), false)
  console.log('PASS A01 A02 · selector GT, permisos, URL anterior, borrador y suspensión')
} finally {
  await browser.close()
}
