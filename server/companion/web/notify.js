// No fetch handler, workspace reads, action buttons, caches, or payload URLs.
// The push service can wake this worker even when the app is closed.
self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('OpenDawn', {
      body: 'You have an update. Open OpenDawn to check it.',
      tag: 'opendawn-update',
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const home = new URL('/', self.location.origin).href
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const app = windows.find((client) => client.url === home)
      if (app) return app.focus()
      return self.clients.openWindow(home)
    })(),
  )
})
