'use strict'
// Restricted registration scope. No fetch handler or access to the application's cache.
importScripts('./ads-drive-transfer.js?v=1229')
const queue = self.TaskFlowDriveQueue
self.addEventListener('message', (event) => {
  if (
    event.data?.type !== queue.tag ||
    typeof event.data.key !== 'string' ||
    !event.source?.url?.startsWith(new URL('./', self.location.href).href)
  )
    return
  event.waitUntil(
    queue.run(event.data.key).catch(async () => {
      if (self.registration.sync) await self.registration.sync.register(queue.tag)
    }),
  )
})
self.addEventListener('sync', (event) => {
  if (event.tag === queue.tag) event.waitUntil(queue.drain())
})
