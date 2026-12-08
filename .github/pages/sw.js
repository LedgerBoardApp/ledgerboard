'use strict';

const CACHE_NAME = 'ledgerboard-app-v1-__LEDGERBOARD_CACHE_VERSION__';
const SCOPE_URL = new URL('./', self.registration.scope);
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
].map((path) => new URL(path, SCOPE_URL).href);
const APP_SHELL_SET = new Set(APP_SHELL);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) => name.startsWith('ledgerboard-app-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== SCOPE_URL.origin) {
    return;
  }

  const requestedUrl = new URL(request.url);
  requestedUrl.search = '';
  if (request.mode === 'navigate' && requestedUrl.pathname.startsWith(SCOPE_URL.pathname)) {
    event.respondWith(
      caches.match(new URL('./index.html', SCOPE_URL).href)
        .then((cached) => cached || fetch(request)),
    );
    return;
  }

  if (!APP_SHELL_SET.has(requestedUrl.href)) {
    return;
  }
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(async (cached) => {
      if (cached) return cached;
      const response = await fetch(request);
      if (!response.ok) return response;
      const responseToCache = response.clone();
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, responseToCache);
      return response;
    }),
  );
});
