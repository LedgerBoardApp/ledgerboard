'use strict';

const CACHE_NAME = 'ledgerboard-app-v1-__LEDGERBOARD_CACHE_VERSION__';
// Stamped from the same verified inputs as the document, so an active or waiting
// worker can describe the build it would serve.
// eslint-disable-next-line no-undef -- replaced with a JSON literal when the artifact is built.
const BUILD_INFO = Object.freeze(__LEDGERBOARD_BUILD_INFO__);
const SCOPE_URL = new URL('./', self.registration.scope);
const APP_SHELL = [
  './',
  './index.html',
  './diagram/',
  './diagram/index.html',
  './about/',
  './about/index.html',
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
    return;
  }
  if (event.data?.type === 'ledgerboard:build-info') {
    event.ports[0]?.postMessage({ type: 'ledgerboard:build-info', build: BUILD_INFO });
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
    const diagram = new URL('./diagram/', SCOPE_URL);
    const about = new URL('./about/', SCOPE_URL);
    const shell = [diagram.pathname, `${diagram.pathname}index.html`, diagram.pathname.slice(0, -1)]
      .includes(requestedUrl.pathname) ? './diagram/index.html'
      : [about.pathname, `${about.pathname}index.html`, about.pathname.slice(0, -1)]
        .includes(requestedUrl.pathname) ? './about/index.html' : './index.html';
    event.respondWith(
      caches.match(new URL(shell, SCOPE_URL).href)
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
