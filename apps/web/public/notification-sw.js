/* global self, MessageChannel */
async function foregroundCue(content) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) client.postMessage({ type: 'worksync:push' });
  const active = windows.find(client => client.focused && client.visibilityState === 'visible');
  if (!active || !content.chime) return false;
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    const finish = played => { port1.close(); resolve(played); };
    const timer = self.setTimeout(() => finish(false), 400);
    port1.onmessage = event => { self.clearTimeout(timer); finish(event.data === true); };
    active.postMessage({ type: 'worksync:cue', vibration: content.vibration, until: Date.now() + 350 }, [port2]);
  });
}

async function deliver(content) {
  if (content.reminder) {
    try {
      // Some embedded browsers expose setAppBadge without an OS service for workers.
      if (await self.caches.has('worksync-installed-badge-v1')) await self.navigator.setAppBadge?.(1);
    } catch { /* Optional OS badge. */ }
  }
  const played = await foregroundCue(content).catch(() => false);
  const options = {
    body: content.message, tag: content.tag, icon: '/icon-192.png', data: { worksyncAttendance: true },
  };
  const effect = played ? { silent: true } : content.vibration ? { vibrate: [90, 60, 90] } : {};
  try { await self.registration.showNotification(content.title, { ...options, ...effect }); }
  catch { await self.registration.showNotification(content.title, options); }
}

self.addEventListener('push', event => {
  if (!event.data) return;
  let content;
  try { content = event.data.json(); } catch { return; }
  if (!content || typeof content.title !== 'string' || typeof content.message !== 'string' || typeof content.tag !== 'string') return;
  event.waitUntil(deliver(content));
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
