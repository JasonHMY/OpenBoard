const CACHE = 'ob-shell-v1';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith('ob-shell-') && key !== CACHE)
    .map(key => caches.delete(key)));
  await self.clients.claim();
})()));

async function asset(request) {
  const cache = await caches.open(CACHE).catch(() => null);
  const cached = cache && await cache.match(request).catch(() => null);
  if (cached) return cached;
  const res = await fetch(request);
  if (cache && res.ok && res.type === 'basic' && !res.redirected
    && !/text\/html/i.test(res.headers.get('content-type'))
    // A stale version URL after a deploy is served with no-cache.
    && !/no-store|no-cache/i.test(res.headers.get('cache-control'))) {
    await cache.put(request, res.clone()).catch(() => {});
  }
  return res;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    // Documents contain per-request nonces. Never persist or replay a page.
    event.respondWith(fetch(request).catch(() => new Response(
      '<!doctype html><meta name="viewport" content="width=device-width"><title>Offline</title>'
      + '<p>Offline &middot; <a href="">Retry</a></p>',
      { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
    )));
    return;
  }
  if (/^\/(?:owner|api|admin|mcp)(?:\/|$)/.test(url.pathname)
    || !/\.(?:css|js|svg|png|webmanifest)$/.test(url.pathname)
    || !/^\?v=[0-9a-f]{12}$/.test(url.search)) return;
  event.respondWith(asset(request));
});
