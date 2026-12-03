const CACHE_VERSION = 'pdf-editor-offline-v1';
const APP_SHELL = ['./', './index.html', './manifest.webmanifest', './favicon.svg', './icon-192.png', './icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(cache => cache.addAll(APP_SHELL).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_VERSION).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function isCacheableAsset(url) {
  return /\.(?:js|mjs|css|wasm|gz|png|svg|woff2|ttf|otf|bcmap|json|webmanifest)$/i.test(url.pathname)
    || url.pathname.includes('/assets/')
    || url.pathname.includes('/pdfjs/')
    || url.pathname.includes('/ocr/');
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Navigation requests: network first, fallback to cached shell when offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then(cache => cache.put('./index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.match('./index.html').then(cached => cached || caches.match('./'))),
    );
    return;
  }

  // Same-origin static assets & OCR/WASM packs: cache-first with background refresh
  const sameOrigin = url.origin === self.location.origin;
  const isTesseractCdn = url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('tessdata');
  if ((sameOrigin && isCacheableAsset(url)) || isTesseractCdn) {
    event.respondWith(
      caches.match(request).then(cached => {
        if (cached) return cached;
        return fetch(request).then(response => {
          if (response && (response.ok || response.type === 'opaque')) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then(cache => cache.put(request, copy)).catch(() => {});
          }
          return response;
        });
      }),
    );
  }
});
