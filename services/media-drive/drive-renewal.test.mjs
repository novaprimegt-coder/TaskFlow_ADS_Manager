import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createDriveStorage } from './drive-client.mjs'
import { reconnect, renewedToken } from './drive-renewal.mjs'

const root = 'https://taskflow.example.test/drive'
const scope = 'https://www.googleapis.com/auth/drive.file'
const config = { clientId: 'app', clientSecret: 'local-only', refreshToken: 'expired', folderId: 'legacy' }
const hash = (s, format = 'hex') => createHash('sha256').update(s).digest(format)
const ticket = 'ab'.repeat(32)
async function fixture(opts = {}) {
  let saved, calls = 0
  let accepted = { key: hash(ticket), folder: hash('original'), until: Date.now() + 60000 }
  const store = {
    permit: async () => accepted,
    grant: async () => saved,
    save: async (p, data) => {
      if (p !== accepted || !accepted) throw Error('Expired')
      saved = data
      accepted = null
    },
  }
  const open = (key = ticket) => reconnect(new Request(root + '/reconnect?ticket=' + key), root, config, store)
  const response = await open()
  assert.equal(response.status, 302)
  const location = new URL(response.headers.get('location'))
  const auth = location.searchParams
  const cookie = response.headers.get('set-cookie')
  assert.match(cookie, /Secure; HttpOnly; Path=\/; SameSite=Lax/)
  assert.equal(location.origin, 'https://accounts.google.com')
  assert.equal(auth.get('scope'), scope)
  assert.equal(auth.get('access_type'), 'offline')
  assert.equal(auth.get('prompt'), 'consent')
  assert.equal(auth.get('redirect_uri'), root + '/google-return')
  assert.equal(auth.get('code_challenge_method'), 'S256')
  assert.ok(!location.href.includes(ticket) && !location.href.includes(config.clientSecret))
  const transport = async (url, options) => {
    calls++
    if (url.startsWith('https://oauth2.googleapis.com/')) {
      const body = options.body
      if (body.get('grant_type') === 'authorization_code') {
        if (hash(body.get('code_verifier'), 'base64url') !== auth.get('code_challenge')) throw Error('PKCE')
        if (opts.denied) return Response.json({ error:'invalid_grant' }, { status: 400 })
        return Response.json({ scope: opts.scope || scope, refresh_token: opts.missing ? null : 'new-test-token' })
      }
      if (body.get('refresh_token') !== 'new-test-token' || opts.failed) return new Response(null, {status:400})
      return Response.json({ access_token: 'short-grant', scope })
    }
    if (options.headers.Authorization !== 'Bearer short-grant') throw Error('Token')
    if (url.includes('/legacy?')) return new Response(null, { status: opts.ambiguous ? 200 : 404 })
    const folder = { id: opts.id || 'original', ownedByMe: !opts.foreign, capabilities: { canAddChildren: !opts.readOnly } }
    return Response.json({ files: opts.duplicate ? [folder,folder] : [folder] })
  }
  const finish = (state = auth.get('state'), session = cookie.split(';')[0]) =>
    reconnect(new Request(root + '/google-return?code=test&state=' + state, {
      headers: { cookie: session },
    }), root, config, store, transport)
  return { store, open, finish, get calls() { return calls }, expire() { accepted.until = 1 } }
}

test('Drive solo acepta consentimiento para la carpeta privada original y evita repetirlo', async () => {
  const f = await fixture()
  const results = await Promise.all([f.finish(),f.finish()])
  assert.equal(results.filter(r => r.ok).length,1)
  for (const r of results) assert.doesNotMatch(await r.text(), /new-test-token|short-grant|local-only/)
  assert.equal((await f.finish()).status, 410)
  assert.equal((await f.open()).status, 410)
  assert.equal(await renewedToken(config, f.store), 'new-test-token')
  assert.equal(await renewedToken({ ...config, refreshToken:'admin-change' }, f.store), 'admin-change')
})

test('Drive no intercambia códigos sin la sesión del navegador y el estado vigente', async () => {
  const f = await fixture()
  assert.equal((await f.open('a'.repeat(64))).status, 410)
  assert.equal((await f.finish('b'.repeat(64))).status, 400)
  assert.equal((await f.finish(undefined, '')).status, 400)
  f.expire()
  assert.equal((await f.finish()).status, 410)
  assert.equal(f.calls, 0)
  assert.equal(await renewedToken(config, f.store), 'expired')
})

test('Permiso rechazado, incompleto, excesivo o de otra carpeta no sustituye el anterior', async () => {
  for (const opts of [{denied:true},{missing:true},{failed:true},{scope:'other'}, {id:'other'},
                      {readOnly:true},{foreign:true},{duplicate:true},{ambiguous:true}]) {
    const f = await fixture(opts)
    assert.equal((await f.finish()).ok, false, JSON.stringify(opts))
    assert.equal(await renewedToken(config, f.store), 'expired')
  }
})

test('El adaptador recoge la renovación sin reiniciar el proceso, incluso con la carpeta en memoria', async () => {
  let now = 0, current = 'first', active = 'first', calls = 0
  const adapter = createDriveStorage({ ...config, now:()=>now, loadRefreshToken:async()=>current,
    request:async (url,opts) => {
      if (url.includes('/token')) {
        calls++
        if (opts.body.get('refresh_token') !== active)
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        return Response.json({ access_token:'access', expires_in:3600 })
      }
      return Response.json({id:'legacy',mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:true}})
    } })
  await adapter.verifyFolder()
  active = 'second'
  now = 3600000
  await assert.rejects(adapter.verifyFolder(), /DRIVE_RECONNECT/)
  current = 'second'
  await Promise.all([adapter.verifyFolder(), adapter.verifyFolder()])
  assert.equal(calls, 3)
})
