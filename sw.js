// Offline support. Bump VERSION whenever app files change so phones pick up the update.
const VERSION = 'v11';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'data.js', 'manifest.webmanifest', 'vendor/leaflet.js', 'vendor/leaflet.css', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open('shell-' + VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('shell-') && k !== 'shell-' + VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.hostname === 'server.arcgisonline.com') {
    // Map imagery: use the saved copy if there is one, otherwise fetch it and keep it.
    e.respondWith(caches.open('tiles-v1').then(async c => (await c.match(e.request.url)) || fetch(e.request).then(r => { if (r.ok) c.put(e.request.url, r.clone()); return r; })));
  } else if (u.origin === location.origin) {
    // App files: network first so updates arrive, saved copy when there is no signal.
    e.respondWith(fetch(e.request).then(r => { if (r.ok) { const cp = r.clone(); caches.open('shell-' + VERSION).then(c => c.put(e.request, cp)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
  }
});
