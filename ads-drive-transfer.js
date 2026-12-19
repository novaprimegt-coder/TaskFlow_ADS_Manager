// Shared by the ADS editor and its isolated service worker. Never cache requests.
;(function (root) {
  'use strict'
  const endpoint = 'https://vgjpzvkfzahziwzwwkbx.supabase.co/functions/v1/taskflow-ads-media-drive-v1212'
  const dbname = 'tf_ads_draft_files_v1',
    suffix = '#drive-v2',
    tag = 'tf-ads-drive-transfer-v2'
  const names = new WeakMap(),
    inflight = new Map()
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const db = () =>
    new Promise((ok, fail) => {
      const r = indexedDB.open(dbname, 1)
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains('files')) r.result.createObjectStore('files')
      }
      r.onerror = r.onblocked = () => fail(Error('DRAFT_DB_UNAVAILABLE'))
      r.onsuccess = () => ok(r.result)
    })
  async function tx(mode, fn) {
    const d = await db()
    try {
      return await new Promise((ok, fail) => {
        const t = d.transaction('files', mode)
        let result
        t.oncomplete = () => ok(result)
        t.onerror = t.onabort = () => fail(t.error || Error('DRAFT_DB_FAILED'))
        fn(t.objectStore('files'), (v) => {
          result = v
        })
      })
    } finally {
      d.close()
    }
  }
  const read = (key, blob = false) =>
    tx('readonly', (s, set) => {
      const a = s.get(key + suffix),
        data = blob ? s.get(key) : null
      if (data) data.onsuccess = () => set({ job: a.result, file: data.result })
      else a.onsuccess = () => set(a.result)
    })
  const change = (key, id, patch) =>
    tx('readwrite', (s, set) => {
      const q = s.get(key + suffix)
      q.onsuccess = () => {
        const j = q.result
        if (!j || j.id !== id) return
        const delta = typeof patch === 'function' ? patch(j) : patch
        if (!delta) return
        const next = { ...j, ...delta, updated: Date.now() }
        s.put(next, key + suffix)
        set(next)
      }
    })
  async function jobs(uid) {
    const keys = await tx('readonly', (s, set) => {
      const r = s.getAllKeys()
      r.onsuccess = () =>
        set(
          r.result
            .filter((k) => typeof k === 'string' && k.endsWith(suffix) && (!uid || k.startsWith(uid + '/')))
            .map((k) => k.slice(0, -suffix.length)),
        )
    })
    return (await Promise.all(keys.map((k) => read(k)))).filter(Boolean)
  }
  // The media and its generation are committed by the SAME IndexedDB transaction.
  // Matching a filename or a length is not sufficient to resume a different asset.
  function track(store, key, file) {
    const job = {
      key,
      id: crypto.randomUUID(),
      size: file.size,
      mime: file.type,
      offset: 0,
      phase: 'local',
      updated: Date.now(),
    }
    store.put(job, key + suffix)
    names.set(file, job)
  }
  function restore(store, key, file) {
    const q = store.get(key + suffix)
    q.onsuccess = () => {
      if (q.result) names.set(file, q.result)
      else if (store.transaction.mode === 'readwrite') track(store, key, file)
    }
  }
  async function locate(file, key, placement) {
    const version = names.get(file)
    if (!version || version.key !== key) return
    const j = await read(key)
    if (!j || j.id !== version.id || j.mime !== file.type || j.size !== file.size) throw Error('DRAFT_REPLACED')
    if (j.placement && j.placement !== placement) {
      const reset = await change(key, j.id, {
        id: crypto.randomUUID(),
        phase: 'local',
        grant: null,
        offset: 0,
        placement,
      })
      if (!reset) throw Error('DRAFT_REPLACED')
      names.set(file, reset)
      return reset
    }
    return j
  }
  const MiB = 1024 * 1024
  async function part(j, file, bytes, probe = false) {
    const headers = { 'X-Upload-Id': j.id, 'X-Upload-Grant': j.grant }
    let body
    if (!probe) {
      headers['X-Upload-Offset'] = String(j.offset)
      headers['Content-Type'] = 'application/octet-stream'
      body = file.slice(j.offset, Math.min(j.size, j.offset + bytes))
      if (!body.size) throw Error('INVALID_PART')
    }
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 115000)
    try {
      const r = await fetch(endpoint + (probe ? '/status' : '/part'), {
        method: 'POST',
        headers,
        body,
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      })
      const x = await r.json().catch(() => ({}))
      if (r.status === 503 && x.code === 'DRIVE_RECONNECT') throw Error('DRIVE_RECONNECT')
      if (!r.ok || !x.ok) throw Object.assign(Error('ARCHIVE_RETRY'), { status: r.status })
      if (
        x.uploadId !== j.id ||
        !Number.isSafeInteger(x.offset) ||
        (x.offset < j.offset && !(x.atStart && x.offset === 0)) ||
        x.offset > j.size ||
        (!x.complete && x.offset === j.size) ||
        (x.complete && (x.archiveId !== j.id || x.offset !== j.size))
      )
        throw Object.assign(Error('INVALID_RECEIPT'), { status: 400 })
      return x
    } finally {
      clearTimeout(timer)
    }
  }
  async function pump(key) {
    const { job: j, file } = await read(key, true)
    if (!j || j.phase !== 'uploading' || !j.grant) return
    if (!(file instanceof Blob) || file.size !== j.size || file.type !== j.mime) {
      await change(key, j.id, { phase: 'missing', grant: null })
      return
    }
    let chunk = j.chunk || 4 * MiB,
      failures = 0,
      probe = false
    for (;;) {
      const cur = await read(key)
      if (!cur || cur.id !== j.id || cur.phase !== 'uploading' || !cur.grant) return
      if (cur.until <= Date.now()) {
        await change(key, j.id, (old) =>
          old.phase === 'uploading' && old.until <= Date.now() ? { phase: 'renew', grant: null } : null,
        )
        return
      }
      try {
        const start = Date.now(),
          r = await part(cur, file, chunk, probe)
        if (r.complete) {
          await change(key, j.id, (old) =>
            old.phase === 'uploading' ? { phase: 'stored', grant: null, offset: j.size } : null,
          )
          return
        }
        if (!probe && r.offset === cur.offset) throw Error('NO_PROGRESS')
        if (!probe) {
          const elapsed = Date.now() - start
          if (elapsed < 6000) chunk = Math.min(8 * MiB, chunk * 2)
          if (elapsed > 30000) chunk = Math.max(MiB, chunk / 2)
        }
        if (r.offset > cur.offset) failures = 0
        probe = false
        await change(key, j.id, (old) =>
          old.phase === 'uploading'
            ? {
                offset:
                  r.atStart && r.offset === 0 && old.offset === cur.offset ? 0 : Math.max(old.offset, r.offset),
                chunk,
              }
            : null,
        )
      } catch (e) {
        if (e.message === 'DRIVE_RECONNECT') {
          await change(key, j.id, (old) =>
            old.grant === cur.grant && old.phase === 'uploading'
              ? { phase: 'renew', grant: null, status: 'DRIVE_RECONNECT' }
              : null,
          )
          return
        }
        if ([400, 401, 403, 404, 415, 429].includes(e.status)) {
          await change(key, j.id, (old) =>
            old.grant === cur.grant && old.phase === 'uploading'
              ? { phase: e.status === 401 ? 'renew' : 'failed', grant: null, status: e.status }
              : null,
          )
          return
        }
        if (++failures >= 5 || root.navigator?.onLine === false) throw Error('DRIVE_SYNC_PENDING')
        if (e.status === 413) chunk = MiB
        probe = true
        await wait(Math.min(8000, 550 * 2 ** failures) + Math.random() * 250)
      }
    }
  }
  async function run(key) {
    if (inflight.has(key)) return inflight.get(key)
    const lane = Array.from(key).reduce((v, c) => v + c.charCodeAt(0), 0) % 2
    const execute = () =>
      root.navigator?.locks ? root.navigator.locks.request(tag + ':lane:' + lane, () => pump(key)) : pump(key)
    const promise = (
      root.navigator?.locks ? root.navigator.locks.request(tag + ':' + key, execute) : execute()
    ).finally(() => inflight.delete(key))
    inflight.set(key, promise)
    return promise
  }
  async function drain() {
    let retry = false
    const pending = (await jobs()).filter((x) => x.phase === 'uploading' && x.grant)
    for (const j of pending)
      try {
        await run(j.key)
      } catch {
        retry = true
      }
    if (retry) throw Error('DRIVE_SYNC_PENDING')
  }
  let registration
  async function register() {
    if (!root.navigator?.serviceWorker || !root.isSecureContext) return null
    try {
      const r = await (registration ||= navigator.serviceWorker.register('./ads-drive-worker.js?v=1230', {
        scope: './ads-transfer/',
        updateViaCache: 'none',
      }))
      for (let i = 0; i < 60 && !r.active; i++) await wait(50)
      return r.active ? r : null
    } catch {
      registration = null
      return null
    }
  }
  async function kick(key) {
    const r = await register()
    if (r) {
      try {
        r.active.postMessage({ type: tag, key })
        if (r.sync) void r.sync.register(tag).catch(() => {})
        return true
      } catch {}
    }
    void run(key).catch(() => {})
    return false
  }
  async function flag(job, placement) {
    await change(job.key, job.id, (old) =>
      ['local', 'renew', 'failed', 'paused'].includes(old.phase) ? { placement, phase: 'renew' } : null,
    )
  }
  async function send(j, x, placement, signal, progress) {
    const { key, id } = j
    if (
      x.uploadId !== id ||
      !x.grant ||
      !Number.isSafeInteger(x.until) ||
      !Number.isSafeInteger(x.offset) ||
      x.offset < 0 ||
      x.offset >= j.size
    )
      throw Error('ARCHIVE_PROGRESS_INVALID')
    if (
      !(await change(key, id, (old) =>
        old.phase === 'paused'
          ? null
          : {
              grant: x.grant,
              until: x.until,
              phase: 'uploading',
              offset: x.atStart && x.offset === 0 ? 0 : Math.max(old.offset, x.offset),
              placement,
              status: null,
            },
      ))
    )
      throw Error('DRAFT_REPLACED')
    let worker = await kick(key),
      next = Date.now() + 14000,
      last = -1
    for (;;) {
      if (signal?.aborted) throw Error('ARCHIVE_CANCELLED')
      const v = await read(key)
      if (!v || v.id !== id) throw Error('DRAFT_REPLACED')
      if (v.phase === 'stored' && v.offset === j.size) {
        progress(100)
        return { archiveId: id }
      }
      if (v.phase === 'renew' && v.status === 'DRIVE_RECONNECT') throw Error('DRIVE_RECONNECT')
      if (v.phase !== 'uploading')
        throw Object.assign(Error('ARCHIVE_' + String(v.phase).toUpperCase()), { status: v.status })
      if (v.offset !== last) {
        const reset = last > 0 && v.offset === 0
        last = v.offset
        progress(Math.min(99, Math.floor((v.offset * 100) / v.size)), {
          worker,
          offset: last,
          size: v.size,
          restarted: reset,
        })
      }
      if (Date.now() >= next && navigator.onLine !== false) {
        worker = await kick(key)
        next = Date.now() + 14000
      }
      await wait(450)
    }
  }
  async function pause(uid) {
    for (const j of await jobs(uid))
      if (['uploading', 'renew'].includes(j.phase))
        await change(j.key, j.id, (old) =>
          ['uploading', 'renew'].includes(old.phase) ? { grant: null, phase: 'paused' } : null,
        )
  }
  async function resume(user, start, onStatus, renewOnly = false) {
    let failed = false
    // Restoring one invalid/stale grant must not prevent all subsequent jobs.
    for (const j of await jobs(user.uid))
      try {
        if (!['renew', 'uploading', 'stored'].includes(j.phase) || !j.placement || (renewOnly && j.phase !== 'renew')) continue
        if (j.phase === 'stored') {
          onStatus?.(j)
          continue
        }
        if (!j.grant || Date.now() >= j.until) {
          const [uid, campaignId, adId] = j.key.split('/')
          if (uid !== user.uid) continue
          const r = await start({
            user,
            campaignId,
            adId,
            placement: j.placement,
            id: j.id,
            mime: j.mime,
            size: j.size,
          })
          if (r.uploadId !== j.id || !Number.isSafeInteger(r.offset) || r.offset < 0 || r.offset > j.size) continue
          const update = (patch) =>
            change(j.key, j.id, (old) => (['uploading', 'renew'].includes(old.phase) ? patch : null))
          if (r.complete && r.archiveId === j.id && r.offset === j.size) {
            const stored = await update({ phase: 'stored', grant: null, offset: j.size })
            if (stored) onStatus?.(stored)
            continue
          }
          if (
            !r.grant ||
            !Number.isSafeInteger(r.until) ||
            r.until <= Date.now() ||
            r.offset >= j.size ||
            (r.offset < j.offset && !(r.atStart && r.offset === 0))
          ) {
            failed = true
            continue
          }
          if (!(await update({ phase: 'uploading', grant: r.grant, offset: r.offset, until: r.until, status: null }))) continue
        }
        await kick(j.key)
        onStatus?.(j)
      } catch (e) {
        if (e.message === 'DRIVE_RECONNECT') throw e
        failed = true
      }
    if (failed) throw Error('DRIVE_SYNC_PENDING')
  }
  root.TaskFlowDriveQueue = Object.freeze({
    track,
    restore,
    locate,
    register,
    flag,
    send,
    pause,
    resume,
    run,
    drain,
    tag,
    jobs,
  })
  if (root.document)
    root.addEventListener('online', () => {
      void jobs()
        .then((rows) => rows.filter((x) => x.phase === 'uploading').forEach((x) => void kick(x.key)))
        .catch(() => {})
    })
})(globalThis)
