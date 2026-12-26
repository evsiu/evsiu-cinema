/* evsiu Media service worker: cache the app shell for offline start + install.
   - navigations: network first, fall back to cached index.html (SPA) only when the network fails or says nothing for
     SILENT_MS (a server that hangs accepts the connection and never answers: the page stayed blank for as long as it
     hung, Dec 2026); the app's start-up check (app/updateCheck.ts) reloads into the live build as soon as the server answers
   - VERSION is replaced with the build's own cache name at build time (web/vite.config.ts swVersion), so every
     release retires the previous shell and its assets on activate
   - hashed /assets/*: cache first (immutable)
   - /api/* and media (HLS, streams, images from the BFF): never cached here (BFF + browser cache handle them) */
const VERSION = '__EVSIU_SHELL_CACHE__';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './boot-watch.js'];

const SILENT_MS = 6000;

/** the server's answer, or `saved()` when it fails or stays silent; with nothing saved, whatever the server ends up saying */
function orSaved(net, saved) {
  return new Promise((done) => {
    const t = setTimeout(() => saved().then((r) => r && done(r)), SILENT_MS);
    net.then(
      (r) => { clearTimeout(t); done(r); },
      () => { clearTimeout(t); saved().then((r) => done(r || new Response('Offline', { status: 503 }))); },
    );
  });
}

self.addEventListener('install', (e) => {
  // one missing file must not stop the worker installing (downloads and push depend on it)
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => undefined)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== 'evsiu-dl-v1').map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.includes('/api/') || url.pathname.includes('/media/')) return;
  if (req.mode === 'navigate') {
    const net = fetch(req).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(VERSION).then((c) => c.put('./index.html', copy));
      return res;
    });
    e.respondWith(orSaved(net, () => caches.match('./index.html').then((r) => r || caches.match('./'))));
    return;
  }
  // the boot watchdog (index.html): network first, the shell's copy when the server is down, so a start from the cached shell can still recover
  if (url.pathname.endsWith('/boot-watch.js')) {
    e.respondWith(orSaved(fetch(req), () => caches.match('./boot-watch.js')));
    return;
  }
  // hashed assets, and the avatar art (fixed names: the per-build VERSION refreshes them every release)
  if (url.pathname.includes('/assets/') || url.pathname.includes('/avatars/')) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(VERSION).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});

/* Round 8: "Ready to watch" Web Push (server/src/routes/status-notify.ts + webpush.ts). The payload is JSON:
   { title, body, url, tag, id }. Clicking focuses an open evsiu window (navigating it) or opens one. */
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch (_) {
    d = { body: e.data ? e.data.text() : '' };
  }
  e.waitUntil(
    self.registration.showNotification(d.title || 'evsiu Media', {
      body: d.body || '',
      tag: d.tag || undefined,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      data: { url: d.url || './' },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.registration.scope) && 'focus' in c) {
          if ('navigate' in c) c.navigate(url).catch(() => {});
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

/* Downloads & offline: /_dl/<id>/<file> is answered from the Cache API ("evsiu-dl-v1"), with Range support (video
   seeking), and only while the copy is valid: the app keeps each copy's expiry in IndexedDB ("evsiu-downloads") and the
   worker refuses an ended one even if the app never got to delete it. */
const DL = 'evsiu-dl-v1';
function dlExpiry(id) {
  return new Promise((res) => {
    try {
      const r = indexedDB.open('evsiu-downloads', 1);
      r.onerror = () => res(null);
      r.onupgradeneeded = () => { r.transaction.abort(); res(null); };
      r.onsuccess = () => {
        const g = r.result.transaction('d', 'readonly').objectStore('d').get(id);
        g.onsuccess = () => res(g.result ? g.result.rec : null);
        g.onerror = () => res(null);
      };
    } catch (_) { res(null); }
  });
}
async function serveDl(req, url) {
  const parts = url.pathname.split('/'); // ['', '_dl', id, file]
  const id = decodeURIComponent(parts[2] || '');
  const rec = await dlExpiry(id);
  if (!rec || rec.revokedAt || Date.now() >= rec.expiresAt) return new Response('This download has ended', { status: 410 });
  const c = await caches.open(DL);
  const hit = await c.match(url.pathname);
  if (!hit) return new Response('Not downloaded', { status: 404 });
  const range = req.headers.get('range');
  if (!range) return hit;
  const buf = await hit.arrayBuffer();
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m && m[1] ? parseInt(m[1], 10) : 0;
  let end = m && m[2] ? Math.min(parseInt(m[2], 10), buf.byteLength - 1) : buf.byteLength - 1;
  if (m && !m[1] && m[2]) { start = Math.max(0, buf.byteLength - parseInt(m[2], 10)); end = buf.byteLength - 1; }
  if (start >= buf.byteLength) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${buf.byteLength}` } });
  return new Response(buf.slice(start, end + 1), { status: 206, headers: { 'content-type': hit.headers.get('content-type') || 'application/octet-stream', 'content-range': `bytes ${start}-${end}/${buf.byteLength}`, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) } });
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'GET' && url.origin === location.origin && url.pathname.startsWith('/_dl/')) e.respondWith(serveDl(e.request, url));
});
