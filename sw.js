const CACHE_NAME = 'offline-card-hub-pwa-v4';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './games/guandan.html',
  './games/shuangsheng.html',
  './shared/sound.js',
  './shared/guandan-engine.js',
  './shared/shuangsheng-engine.js'
];

function isValidResponse(reqUrl, resp) {
  if (!resp || !resp.ok || resp.status !== 200 || resp.type !== 'basic') return false;
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  const path = reqUrl.pathname.toLowerCase();
  if (path.endsWith('.js')) return ct.includes('javascript') || ct.includes('ecmascript');
  if (path.endsWith('.json') || path.endsWith('manifest.json')) return ct.includes('json');
  if (path.endsWith('.png')) return ct.includes('image/png');
  if (path.endsWith('.html') || path.endsWith('/')) return ct.includes('text/html');
  return true;
}

function fetchWithTimeout(request, timeoutMs = 1500) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  return fetch(request, controller ? { signal: controller.signal } : undefined)
    .finally(() => {
      if (timer) clearTimeout(timer);
    });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => {
        if (cached) return cached;
        return fetchWithTimeout(event.request, 1500)
          .then((resp) => {
            if (isValidResponse(url, resp)) {
              const copy = resp.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
            }
            return resp;
          })
          .catch(() => caches.match('./index.html'));
      })
    );
    return;
  }

  // Cache-First with safe network fallback for precached static assets
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetchWithTimeout(event.request, 2500)
        .then((resp) => {
          if (isValidResponse(url, resp)) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return resp;
        })
        .catch(() => caches.match('./index.html'));
    })
  );
});
