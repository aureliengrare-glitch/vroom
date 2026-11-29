/// <reference lib="webworker" />
/**
 * App-shell service worker. Strategy (ARCHITECTURE.md §PWA):
 * - install: precache the build's file list (injected by vite.config.ts), skipWaiting.
 * - activate: delete caches of older versions, clients.claim().
 * - fetch: only same-origin GETs are considered. /api/*, /auth/*, /healthz are NEVER
 *   intercepted or cached (pass-through to network). Navigations: network first,
 *   fall back to cached "/" when offline. Precached assets: cache first.
 *   Map tiles (cross-origin) are not cached.
 */
export {};

declare const self: ServiceWorkerGlobalScope;
declare const __PRECACHE_MANIFEST__: { version: string; urls: string[] };

const MANIFEST = __PRECACHE_MANIFEST__;
const CACHE = `shell-v3-${MANIFEST.version}`;
const NEVER_CACHE = [/^\/api(?:\/|$)/, /^\/auth(?:\/|$)/, /^\/healthz$/];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(MANIFEST.urls);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE.some((re) => re.test(url.pathname))) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          return await fetch(req);
        } catch {
          return (await caches.match('/', { cacheName: CACHE })) ?? Response.error();
        }
      })(),
    );
    return;
  }

  if (MANIFEST.urls.includes(url.pathname)) {
    event.respondWith((async () => (await caches.match(req, { cacheName: CACHE })) ?? fetch(req))());
  }
});
