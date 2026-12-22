// Généré au build par tools/pwa-plugin.ts. Ne pas modifier dans dist/.
const PRECACHE = __PRECACHE__;
// Le cache est propre à chaque jeu : plusieurs jeux peuvent partager une même origine.
const PREFIX = `pwa:${self.registration.scope}:`;
const CACHE = PREFIX + __VERSION__;

self.addEventListener('install', (event) => {
  const requests = PRECACHE.map((url) => new Request(url, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(requests)));
});

// Pas de skipWaiting : une page ouverte garde les fichiers de sa version jusqu'à sa fermeture.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(request.mode === 'navigate' ? networkFirst(request) : cacheFirst(request));
});

async function networkFirst(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cached = await (await caches.open(CACHE)).match('./index.html', { ignoreVary: true });
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request) {
  // ignoreVary : beaucoup de serveurs répondent « Vary: Origin », or les modules JS sont demandés
  // avec un en-tête Origin absent au moment du pré-cache. Sans cela, ils manquent hors ligne.
  const cached = await (await caches.open(CACHE)).match(request, { ignoreVary: true });
  return cached ?? fetch(request);
}
