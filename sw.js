/* Service worker : réseau d'abord (toujours la dernière version du site), copie en cache si hors connexion. */
const V = 'umami-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || /\.mp4$/i.test(u.pathname) || r.headers.has('range')) return;
  e.respondWith(fetch(r).then((resp) => {
    if (resp.ok) { const c = resp.clone(); caches.open(V).then((ch) => ch.put(r, c)); }
    return resp;
  }).catch(() => caches.match(r).then((m) => m || caches.match('./index.html'))));
});
