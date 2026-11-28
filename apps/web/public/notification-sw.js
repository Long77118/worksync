/* global self */
self.addEventListener('push', event => {
  if (!event.data) return;
  let content;
  try { content = event.data.json(); } catch { return; }
  if (!content || typeof content.title !== 'string' || typeof content.message !== 'string' || typeof content.tag !== 'string') return;
  event.waitUntil(self.registration.showNotification(content.title, {
    body: content.message,
    tag: content.tag,
    icon: '/icon-192.png',
    data: { worksyncAttendance: true },
  }));
});

self.addEventListener('notificationclick', event => {
  if (event.notification.data?.worksyncAttendance !== true) return;
  event.notification.close();
  const route = new URL('/#home', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const window = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (window) {
      try {
        const attendance = await window.navigate(route);
        if (attendance) return attendance.focus();
      } catch { /* Open a fresh window if the existing client has closed. */ }
    }
    return self.clients.openWindow(route);
  })());
});
