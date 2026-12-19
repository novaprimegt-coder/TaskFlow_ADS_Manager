import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { runInNewContext } from 'node:vm'
import { setTimeout as wait } from 'node:timers/promises'
const source = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const endpoint = 'https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-ads-media-drive-v1212'
const sha = (v) => createHash('sha256').update(v).digest('hex')
const MiB = 1024 * 1024
let expire,
  expired,
  largeId,
  largeDigest,
  binary,
  stored,
  limit,
  grant,
  drop,
  closed,
  rows,
  sizes,
  after,
  seenIds,
  requests,
  issue
function reset() {
  expire = false
  expired = false
  limit = 0
  stored = null
  grant = null
  closed = false
  rows = new Map()
  sizes = []
  after = 0
  seenIds = new Set()
  requests = []
  issue = null
}
const db = {
  rpc: async (_, v) => {
    if (!rows.has(v.p_id))
      rows.set(v.p_id, {
        id: v.p_id,
        owner_uid: v.p_uid,
        campaign_id: v.p_campaign,
        creative_id: v.p_creative,
        mime: v.p_mime,
        byte_size: v.p_size,
        state: 'reserved',
        bytes_confirmed: 0,
      })
    return { data: true }
  },
  from: () => {
    let where = [],
      patch
    const run = () => {
      let r = [...rows.values()].find((x) => where.every(([k, v]) => x[k] === v))
      if (patch && r) Object.assign(r, patch)
      return { data: r ? { ...r } : null }
    }
    return {
      update(x) {
        patch = x
        return this
      },
      select() {
        return this
      },
      eq(k, v) {
        where.push([k, v])
        return this
      },
      or() {
        return this
      },
      order() {
        return this
      },
      limit() {
        return { data: [] }
      },
      maybeSingle: async () => run(),
      then(fn) {
        fn(run())
      },
    }
  },
}
let connected = true
const storage = {
  async verifyFolder() {
    if (!connected) throw Error('DRIVE_RECONNECT')
    return true
  },
  begin: async () => ({ session: 'private' }),
  completed: async () => (stored ? 'private-file' : null),
  status: async () => {
    if (expire && !expired && limit > 0) {
      expired = true
      if (!stored) limit = 0
      throw Error('DRIVE_SESSION_EXPIRED')
    }
    return { complete: !!stored, offset: limit, id: 'private-file' }
  },
  chunk: async (_, data, offset, size) => {
    await wait(230)
    assert.equal(offset, limit)
    assert.deepEqual(Buffer.from(data), binary.subarray(offset, offset + data.length))
    limit += data.length
    sizes.push(data.length)
    if (closed) after += data.length
    if (limit === size) {
      stored = sha(binary)
      if (expire && !expired) throw Error('DRIVE_TIMEOUT')
    }
    return { complete: !!stored, offset: limit, id: 'private-file' }
  },
  verify: async () => ({ size: binary.length, id: 'private-file', sha256: stored }),
}
const context = {
  Error,
  Uint8Array,
  URL,
  TextEncoder,
  TextDecoder,
  AbortSignal,
  crypto,
  console: { warn() {} },
  Response,
  Request,
  Headers,
  createClient: () => db,
  createDriveStorage: () => storage,
  createRemoteJWKSet: () => null,
  jwtVerify: async (token) => ({ payload: { sub: token } }),
  Deno: { env: { get: () => 'dummy-secret' }, serve: (f) => (context.serve = f) },
  fetch: async () => Response.json({ fields: { ownerUid: { stringValue: 'user_a' } } }),
}
runInNewContext(source('services/media-drive/index.ts').replace(/^import .*$/gm, ''), context)
const server = createServer(async (req, res) => {
  try {
    const path = req.url.split('?')[0],
      js = path.slice(1)
    if (
      [
        'ads-drive-archive-v1212.js',
        'ads-drive-digest.js',
        'ads-drive-transfer.js',
        'ads-drive-worker.js',
      ].includes(js)
    ) {
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' })
      return res.end(source(js).replaceAll(endpoint, origin + '/media'))
    }
    if (path === '/ads-upload-version.json') return res.end('{"build":1230}')
    if (path === '/file') return res.end(binary)
    if (path.startsWith('/media/')) {
      const buffers = []
      for await (const chunk of req) buffers.push(chunk)
      const h = new Headers(req.headers)
      h.set('origin', 'https://novaprimegt-coder.github.io')
      const action = path.split('/').pop()
      if (action === 'recover' && stored === 'large') {
        requests.push(action)
        return res.end(JSON.stringify({ ok: true, matches: [{ archiveId: largeId, sha256: largeDigest }] }))
      }
      requests.push(action)
      if (action === 'part' || action === 'status') {
        seenIds.add(h.get('x-upload-id'))
        grant = h.get('x-upload-grant')
        assert.ok(grant)
        assert.equal(h.has('authorization'), false)
      }
      const bytes = Buffer.concat(buffers)
      const r = await context.serve(
        new Request(endpoint + '/' + action, { method: 'POST', headers: h, body: bytes }),
      )
      const text = await r.text()
      assert.ok(!text.includes('private-file'))
      if (drop && action === 'part' && limit && (binary.length < 100 * MiB || limit >= 64 * MiB)) {
        drop = false
        res.writeHead(503).end('{}')
        return
      }
      res.writeHead(r.status, { 'Content-Type': 'application/json' })
      return res.end(text)
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(
      `<meta name="tf-ads-media-build" content="1230"><script src="./ads-drive-transfer.js"></script><script src="./ads-drive-archive-v1212.js"></script>`,
    )
  } catch (e) {
    issue = e
    res.writeHead(500).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ headless: true })
async function until(fn) {
  for (let n = 0; n < 600; n++) {
    if (issue) throw issue
    if (await fn()) return
    await wait(90)
  }
  throw Error('timeout ' + JSON.stringify({ limit, sizes, requests, issue }))
}
async function launch(page, type, reopen = false) {
  await page.goto(origin)
  await page.evaluate(
    async ({ type, reopen }) => {
      const q = window.TaskFlowDriveQueue
      const reg = await q.register()
      if (!reg) throw Error('No se registró el worker')
      const user = { uid: 'user_a', getIdToken: async () => 'user_a' }
      const key = 'user_a/campaign_a/advert_a'
      const db = await new Promise((ok, fail) => {
        const r = indexedDB.open('tf_ads_draft_files_v1', 1)
        r.onupgradeneeded = () => r.result.createObjectStore('files')
        r.onsuccess = () => ok(r.result)
        r.onerror = fail
      })
      let file = reopen ? null : new Blob([await (await fetch('/file')).arrayBuffer()], { type })
      await new Promise((ok, fail) => {
        const tx = db.transaction('files', 'readwrite'),
          s = tx.objectStore('files')
        if (reopen) {
          const r = s.get(key)
          r.onsuccess = () => {
            file = r.result
            q.restore(s, key, file)
          }
        } else {
          s.put(file, key)
          q.track(s, key, file)
        }
        tx.oncomplete = ok
        tx.onerror = fail
      })
      db.close()
      window.samples = []
      window.result = window.TaskFlowAdsDriveArchive({
        file,
        user,
        campaignId: 'campaign_a',
        adId: 'advert_a',
        placement: type === 'image/gif' ? 'banner' : 'entry',
        progress: (n, details) => window.samples.push([n, !!details?.worker]),
      })
    },
    { type, reopen },
  )
}
try {
  reset()
  connected = false
  binary = Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),randomBytes(8192)])
  const retryPage = await browser.newPage()
  await launch(retryPage,'image/png')
  assert.equal(await retryPage.evaluate(() => window.result.catch(e => e.message)), 'DRIVE_RECONNECT')
  assert.equal(rows.size,0)
  assert.equal(requests.filter(x => x==='start').length,1)
  const original = await retryPage.evaluate(async () => (await TaskFlowDriveQueue.jobs('user_a'))[0].id)
  // On login with an expired Google grant the browser must not repeatedly
  // reserve the same creative, or start another user's draft after sign-out.
  await retryPage.evaluate(async () => {
    const user = { uid: 'user_a', getIdToken: async () => 'user_a' }
    window.rejoin = () => TaskFlowAdsResumeDrive(user, (job, retry) => { window.didResume = retry })
      .catch(e => { if (e.message !== 'DRIVE_RECONNECT') throw e })
    await window.rejoin()
    TaskFlowAdsStopDrive()
    window.dispatchEvent(new Event('online'))
  })
  assert.equal(requests.filter(x => x==='start').length,2)
  await retryPage.evaluate(() => window.rejoin())
  assert.equal(rows.size,0)
  connected = true
  await retryPage.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('online'))
  })
  await until(() => stored && retryPage.evaluate(() => window.didResume))
  assert.equal(requests.filter(x => x==='start').length,4)
  assert.equal(rows.size,1)
  assert.equal(stored,sha(binary))
  await launch(retryPage,'image/png',true)
  assert.equal((await retryPage.evaluate(() => window.result)).archiveId,original)
  assert.equal(rows.size,1)
  assert.equal(stored,sha(binary))
  await retryPage.close()
  console.log('PASS Drive desconectado sin reservas, recuperación del archivo al autorizar')
  for (const [type, header, file, stress] of [
    ['image/png', '89504e470d0a1a0a'],
    ['image/gif', '474946383961'],
    ['video/mp4', '0000001866747970'],
    ...(process.env.TF_DRIVE_STRESS === '1' ? [['video/mp4', '0000001866747970', '', true]] : []),
    ...(process.env.TF_TEST_MEDIA
      ? [
          ['image/png', '', 'taskflow-ad-vertical.png'],
          ['image/gif', '', 'taskflow-ad-banner.gif'],
          ['video/webm', '', 'taskflow-ad-test.webm'],
        ]
      : []),
  ]) {
    reset()
    drop = type === 'video/mp4'
    expire = (type === 'image/gif' && !file) || (type === 'image/png' && !!file)
    binary = file
      ? readFileSync(process.env.TF_TEST_MEDIA + '/' + file)
      : randomBytes(stress ? 203786953 : 13 * MiB + 111)
    Buffer.from(header, 'hex').copy(binary)
    const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 360, height: 800 } })
    const page = await ctx.newPage()
    await launch(page, type)
    await until(() => requests.includes('part'))
    let session
    if (file || stress) {
      session = await ctx.newCDPSession(page)
      await session.send('Page.setWebLifecycleState', { state: 'frozen' })
    } else await page.close()
    closed = true
    await until(() => stored && [...rows.values()].some((x) => x.state === 'stored'))
    assert.ok(after > 0 && after >= binary.length - 4 * MiB)
    if (session) {
      await session.send('Page.setWebLifecycleState', { state: 'active' })
      assert.ok((await page.evaluate(() => window.result)).archiveId)
      await page.close()
    }
    assert.equal(stored, sha(binary))
    if (stress) {
      assert.equal(
        sizes.reduce((a, b) => a + b, 0),
        binary.length,
      )
      assert.ok(sizes.length <= 29)
    }
    assert.equal(seenIds.size, 1)
    const receipt = [...seenIds][0]
    const reopened = await ctx.newPage()
    await launch(reopened, type, true)
    const result = await reopened.evaluate(() => window.result)
    assert.equal(result.archiveId, receipt)
    assert.equal(rows.size, 1)
    const snapshot = await reopened.evaluate(async () => [
      (await TaskFlowDriveQueue.jobs('user_a'))[0],
      (await TaskFlowDriveQueue.jobs('other')).length,
    ])
    assert.equal(snapshot[0].grant, null)
    assert.equal(snapshot[1], 0)
    assert.equal(snapshot[0].phase, 'stored')
    const denied = async (action, token) =>
      context.serve(
        new Request(endpoint + '/' + action, {
          method: 'POST',
          headers: {
            Origin: 'https://novaprimegt-coder.github.io',
            'X-Upload-Grant': token,
            'X-Upload-Id': receipt,
          },
        }),
      )
    assert.equal((await denied('preview', grant)).status, 401)
    assert.equal((await denied('part', grant.slice(0, -1) + (grant.endsWith('0') ? '1' : '0'))).status, 401)
    if (type === 'video/mp4' || (expire && file)) assert.ok(requests.includes('status'))
    if (expire) {
      assert.ok(expired)
      if (file) assert.equal(sizes.length, 1)
      else
        assert.equal(
          sizes.reduce((a, b) => a + b, 0),
          binary.length + 4 * MiB,
        )
    }
    console.log(
      'PASS',
      type,
      'bytes',
      binary.length,
      file || stress ? 'página congelada' : 'sin pestaña',
      after,
      'bloques',
      sizes.join(','),
      'SHA-256 idéntico, recuperación sin duplicado',
      type === 'video/mp4'
        ? '· respuesta perdida'
        : expire
          ? file
            ? '· sesión caducada y último recibo recuperado'
            : '· sesión caducada y reinicio con la misma reserva'
          : '',
    )
    await ctx.close()
  }
  reset()
  stored = 'large'
  largeId = crypto.randomUUID()
  const largeSize = 203786953
  const hash = createHash('sha256')
  for (let off = 0; off < largeSize; off += MiB) hash.update(Buffer.alloc(Math.min(MiB, largeSize - off), 17))
  largeDigest = hash.digest('hex')
  const p = await browser.newPage()
  await p.goto(origin)
  const checks = await p.evaluate(async () => {
    const db = await new Promise((ok) => {
      const r = indexedDB.open('tf_ads_draft_files_v1', 1)
      r.onupgradeneeded = () => r.result.createObjectStore('files')
      r.onsuccess = () => ok(r.result)
    })
    const q = TaskFlowDriveQueue,
      keys = ['a', 'b', 'c'].map((x) => 'old_user/campaign/old_' + x)
    const file = new Blob(['legacy'], { type: 'image/png' })
    await new Promise((ok, fail) => {
      const tx = db.transaction('files', 'readwrite'),
        s = tx.objectStore('files')
      for (const key of keys) {
        s.put(file, key)
        const r = s.get(key)
        r.onsuccess = () => q.restore(s, key, r.result)
      }
      tx.oncomplete = ok
      tx.onabort = fail
    })
    db.close()
    for (const j of await q.jobs('old_user')) await q.flag(j, 'entry')
    let failure = false
    await q
      .resume({ uid: 'old_user' }, async (j) => {
        if (j.adId === 'old_a') throw Error('network')
        return { complete: true, offset: j.size, archiveId: j.id, uploadId: j.id }
      })
      .catch(() => {
        failure = true
      })
    await q.pause('old_user')
    return [failure, ...(await q.jobs('old_user')).map((v) => v.phase)]
  })
  assert.deepEqual(checks, [true, 'paused', 'stored', 'stored'])
  console.log('PASS tres borradores heredados · fallo aislado y pausa por cuenta')
  const recovered = await p.evaluate(async (size) => {
    const block = new Uint8Array(1024 * 1024).fill(17),
      data = Array(Math.ceil(size / block.length)).fill(block)
    const file = new Blob(data).slice(0, size, 'video/mp4')
    file.arrayBuffer = () => {
      throw Error('No leer el vídeo completo en memoria')
    }
    return window.TaskFlowAdsDriveArchive({
      file,
      user: { uid: 'user_a', getIdToken: async () => 'user_a' },
      campaignId: 'campaign_b',
      adId: 'advert_b',
      placement: 'entry',
    })
  }, largeSize)
  assert.equal(recovered.archiveId, largeId)
  assert.deepEqual(requests, ['recover'])
  console.log('PASS video', largeSize, 'bytes, original idéntico verificado por bloques sin segunda subida')
} finally {
  await browser.close()
  server.closeAllConnections()
  server.close()
}
