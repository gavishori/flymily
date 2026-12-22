// Makes the app open at once on a return visit, and open without a connection.
// The page itself: from the network, or the saved copy when that takes more than 2.5 seconds or fails.
// Its scripts, styles, icon and the pinned libraries: from the saved copy. Their addresses carry a version, so a
// new release asks for new ones. The app's own files are also refreshed behind the scenes.
// Trip data, prices, maps and every other request are not touched.

const CACHE = 'flymily-1';
const SCOPE = new URL(self.registration.scope);
const LIBRARIES = /^https:\/\/(www\.gstatic\.com\/firebasejs\/|unpkg\.com\/leaflet@|cdn\.jsdelivr\.net\/npm\/dayjs@|fonts\.googleapis\.com\/|fonts\.gstatic\.com\/)/;
const PAGE_WAIT_MS = 2500;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('flymily-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

async function save(request, response) {
  if (!response.ok) return;
  const cache = await caches.open(CACHE);
  await cache.put(request, response);
  // Earlier versions of the same file are of no more use
  const url = new URL(request.url ?? request);
  if (url.origin !== SCOPE.origin || !url.search) return;
  for (const key of await cache.keys()) {
    const other = new URL(key.url);
    if (other.origin === url.origin && other.pathname === url.pathname && other.search !== url.search) await cache.delete(key);
  }
}

async function page(event) {
  const key = new URL('./index.html', SCOPE).href;
  const fresh = fetch(event.request);
  const saved = await caches.match(key);
  let servedSaved = false;
  const before = saved?.clone();
  // When the saved copy was shown and a newer one arrives, the open page is told, so a release isn't missed
  event.waitUntil(fresh.then(async (response) => {
    const text = await response.clone().text();
    await save(key, response.clone());
    if (!servedSaved || !before || (await before.text()) === text) return;
    const client = await self.clients.get(event.resultingClientId);
    client?.postMessage('flymily-updated');
  }).catch(() => {}));
  if (!saved) return fresh;
  const late = new Promise((resolve) => setTimeout(resolve, PAGE_WAIT_MS));
  const first = await Promise.race([fresh.catch(() => null), late]);
  if (first) return first;
  servedSaved = true;
  return saved;
}

async function file(event, refresh) {
  const saved = await caches.match(event.request);
  if (saved && !refresh) return saved;
  const fresh = fetch(event.request);
  event.waitUntil(fresh.then((response) => save(event.request, response.clone())).catch(() => {}));
  return saved || fresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (LIBRARIES.test(request.url)) return event.respondWith(file(event, false));
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const path = url.pathname.slice(SCOPE.pathname.length);
  if (request.mode === 'navigate') {
    if (path === '' || path === 'index.html') event.respondWith(page(event));
    return;
  }
  if (url.searchParams.has('v') && /\.(js|css|png)$/.test(path)) event.respondWith(file(event, true));
});
