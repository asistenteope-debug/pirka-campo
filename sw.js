// Pirka Campo: guarda el programa en el teléfono para que abra sin señal.
// Los datos (proyectos, registros pendientes) los guarda la app en el almacenamiento local, no aquí.
const CACHE = 'pirka-campo-v10';
const ARCHIVOS = ['./', './index.html', './shell.js', './config.js', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pirka-campo-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Google Drive y el inicio de sesión van siempre por la red
  // primero la copia guardada (abre al instante aunque la señal sea débil) y por detrás se trae la versión nueva, que se usa en la siguiente apertura
  const red = fetch(e.request, { cache: 'no-cache' }).then(async r => { if (r.ok && !u.search) await (await caches.open(CACHE)).put(e.request, r.clone()); return r; });
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || red.catch(() => caches.match('./index.html'))));
  e.waitUntil(red.catch(() => { }));
});
