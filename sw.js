const PREFIX = 'keyfall-shell-' + self.registration.scope + '-';
const CACHE = PREFIX + 'v2';
const SHELL = [
  'index.html',
  'manifest.webmanifest',
  'icon.svg',
  'icon-192.png',
  'icon-512.png'
].map((file) => new URL(file, self.registration.scope).href);
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(PREFIX) && key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  url.hash = '';
  url.search = '';
  const key =
    event.request.mode === 'navigate' && url.href === self.registration.scope
      ? SHELL[0]
      : url.href;
  if (SHELL.includes(key))
    event.respondWith(
      caches
        .open(CACHE)
        .then(async (cache) => (await cache.match(key)) || fetch(event.request))
    );
});
