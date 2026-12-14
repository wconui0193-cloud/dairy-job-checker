// Network first, so jobs are always fresh; the saved copy is only used without signal.
const CACHE = 'dairy-jobs-v1', key = u => u.split('?')[0];
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = e.request.url;
  if (e.request.method !== 'GET' || new URL(u).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(key(u), c)); }
    return r;
  }).catch(() => caches.match(key(u))));
});
