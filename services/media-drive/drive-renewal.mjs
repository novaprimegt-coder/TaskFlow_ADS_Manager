// Server only. No browser can read a refresh token or nominate a Drive directory.
// The operator arms a short-lived, single-use link in Vault after checking the
// existing application-owned folder. No link or consent is created on startup.
const PERMIT = 'taskflow_ads_drive_reconnect_v1'
const GRANT = 'taskflow_ads_drive_grant_v1'
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const COOKIE = '__Host-tf_drive_oauth'
const TOKEN = 'https://oauth2.googleapis.com/token'
const text = new TextEncoder()
const hex = bytes => [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, '0')).join('')
const digest = async s => crypto.subtle.digest('SHA-256', text.encode(s))
const hash = async s => hex(await digest(s))
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)))
const valid = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const binding = conf => hash([conf.clientId, conf.folderId, conf.refreshToken].join('|'))

export function driveVault(db) {
  async function read(sql, name) {
    const [row] = await sql`select decrypted_secret as value from vault.decrypted_secrets where name=${name}`
    return row ? JSON.parse(row.value) : null
  }
  return {
    permit: () => read(db, PERMIT),
    grant: () => read(db, GRANT),
    save: (permit, value) => db.begin(async sql => {
      // Consume exactly the permit we validated. A new permit, replay or
      // concurrent browser can never overwrite the winning authorization.
      // Vault grants DELETE and the update_secret function, not direct UPDATE.
      // Use the same transaction lock as the operator issuing the permit.
      await sql`select pg_advisory_xact_lock(139087812)`
      const current = await read(sql, PERMIT)
      if (!current || current.key !== permit.key || current.folder !== permit.folder ||
          !Number.isSafeInteger(current.until) || current.until <= Date.now()) throw Error('EXPIRED')
      const [used] = await sql`delete from vault.secrets where name=${PERMIT} returning id`
      if (!used) throw Error('EXPIRED')
      const [prev] = await sql`select id from vault.secrets where name=${GRANT}`
      const data = JSON.stringify(value)
      if (prev) await sql`select vault.update_secret(${prev.id}::uuid, ${data})`
      else await sql`select vault.create_secret(${data}, ${GRANT})`
    }),
  }
}

// An explicit rotation of the original server configuration takes precedence.
export async function renewedToken(config, vault) {
  const saved = await vault.grant()
  if (saved?.binding === await binding(config) && typeof saved.refreshToken === 'string' && saved.refreshToken)
    return saved.refreshToken
  return config.refreshToken
}

const respond = (status, message, headers = {}) => new Response(message, {
  status,
  headers: {
    'content-type': 'text/plain; charset=utf-8',
    'referrer-policy': 'no-referrer',
    'cache-control': 'private, no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    ...headers,
  },
})
const cookie = (sid, seconds) => COOKIE + '=' + sid + '; Max-Age=' + seconds + '; Secure; HttpOnly; Path=/; SameSite=Lax'
const expired = () => respond(410, 'El enlace no es válido o ya se usó.')
const finish = (status, message) => respond(status, message, { 'set-cookie': cookie('', 0) })

// Only the existing private application directory can be used, even if an
// unrelated Google account authorizes the client or knows the operator link.
async function verifyRenewal(conf, refreshToken, expected, request) {
  const token = await request(TOKEN, {
    method: 'POST', body: new URLSearchParams({
      client_id: conf.clientId, client_secret: conf.clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token',
    }),
  })
  if (!token.ok) return false
  const { access_token, scope } = await token.json()
  if (!access_token || (scope && scope !== SCOPE)) return false
  const headers = { Authorization: 'Bearer ' + access_token }
  const files = 'https://www.googleapis.com/drive/v3/files'
  const query = new URLSearchParams({
    q: "trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='taskflowPurpose' and value='adsMediaV1212' }",
    fields: 'nextPageToken,files(id,ownedByMe,capabilities(canAddChildren))', spaces: 'drive', pageSize: '2',
  })
  const result = await request(files + '?' + query, { headers })
  if (!result.ok) return false
  const list = await result.json()
  const folder = list.files?.[0]
  if (list.nextPageToken || list.files?.length !== 1 || !folder?.ownedByMe ||
      folder.capabilities?.canAddChildren !== true || await hash(folder.id) !== expected) return false
  // Match the same choice of folder made by the production storage adapter.
  if (folder.id === conf.folderId) return true
  const earlier = await request(files + '/' + encodeURIComponent(conf.folderId) + '?fields=id', { headers })
  return earlier.status === 404
}

export async function reconnect(req, root, config, vault, transport = fetch) {
  const url = new URL(req.url)
  const start = url.pathname.endsWith('/reconnect')
  const key = url.searchParams.get(start ? 'ticket' : 'state')
  if (req.method !== 'GET' || !valid(key)) return expired()
  try {
    const permit = await vault.permit()
    if (!permit || !valid(permit.folder) || !valid(permit.key) ||
        !Number.isSafeInteger(permit.until) || permit.until <= Date.now()) return expired()
    const callback = root + '/google-return'
    if (start) {
      if (permit.key !== await hash(key)) return expired()
      const verifier = random()
      const challenge = btoa(String.fromCharCode(...new Uint8Array(await digest(verifier))))
        .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
      const params = new URLSearchParams({
        client_id: config.clientId, redirect_uri: callback, response_type: 'code',
        scope: SCOPE, access_type: 'offline', prompt: 'consent', state: await hash(verifier + '|' + permit.key),
        code_challenge_method: 'S256', code_challenge: challenge,
      })
      return respond(302, null, {
        location: 'https://accounts.google.com/o/oauth2/v2/auth?' + params,
        'set-cookie': cookie(verifier, 600),
      })
    }
    const code = url.searchParams.get('code')
    const verifier = req.headers.get('cookie')?.split(/;\s*/).find(x => x.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1)
    if (!valid(verifier) || key !== await hash(verifier + '|' + permit.key) ||
        !code || code.length > 4096 || url.searchParams.has('error'))
      return finish(400, 'Autorización incompleta. Se conservó la conexión anterior.')
    const request = (url, options) => transport(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12000) })
    const response = await request(TOKEN, {
      method: 'POST', body: new URLSearchParams({
        code, code_verifier: verifier, client_id: config.clientId, client_secret: config.clientSecret,
        redirect_uri: callback, grant_type: 'authorization_code',
      }),
    })
    if (!response.ok) return finish(400, 'Google no aceptó el código. Vuelve a abrir el enlace de conexión.')
    const grant = await response.json()
    if (!grant.refresh_token || grant.scope !== SCOPE ||
        !await verifyRenewal(config, grant.refresh_token, permit.folder, request))
      return finish(403, 'No se confirmó el acceso de la cuenta propietaria a la carpeta original de anuncios.')
    await vault.save(permit, { binding: await binding(config), refreshToken: grant.refresh_token })
    return finish(200, 'Drive conectado. Vuelve a TaskFlow ADS y abre tu borrador para continuar.')
  } catch {
    return finish(503, 'No se pudo verificar la conexión. Vuelve a intentarlo desde el enlace original.')
  }
}
