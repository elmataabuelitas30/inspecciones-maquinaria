// Service worker: la aplicación (HTML/JS/CSS) abre sin conexión. Los datos viajan por la API y se guardan en IndexedDB.
const V = 'insp-v1';
const SHELL = ['/', '/styles.css', '/app.js', '/store.js', '/manifest.webmanifest', '/icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {   // cualquier ruta (/i/<token>, /#/panel): red con límite de 3 s, si no, el shell guardado
    e.respondWith(Promise.race([fetch(req), timeout(3000)]).then((r) => { const c = r.clone(); caches.open(V).then((ca) => ca.put('/', c)); return r; }).catch(() => caches.match('/')));
    return;
  }
  e.respondWith(caches.open(V).then(async (c) => {     // estáticos: stale-while-revalidate
    const hit = await c.match(req);
    const net = fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
