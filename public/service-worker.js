const CACHE_PREFIX = 'vision-os-beta-';
const CACHE_NAME = `${CACHE_PREFIX}v20`;
const WASM_VARIANTS = ['vision_wasm_internal', 'vision_wasm_module_internal', 'vision_wasm_nosimd_internal'];
const APP_SHELL = ['./', './index.html', './manifest.webmanifest', './icons/vision.svg', './icons/vision-180.png', './icons/vision-192.png', './icons/vision-512.png', './models/hand-cc0.glb', './models/hand_landmarker.task', ...WASM_VARIANTS.flatMap((variant) => [`./mediapipe/wasm/${variant}.js`, `./mediapipe/wasm/${variant}.wasm`]), './environments/venice-360.jpg', './environments/loft-360.jpg', './offline.html'];
// Media are fetched on first use and cached then: a missing or interrupted download must never
// make the whole install fail (which leaves the device with no offline shell at all).
const LAZY_ASSETS = ['./music/Morning.mp3', './music/Evening.mp3', './music/Late-Night-Radio.mp3'];
const SCOPE_URL = new URL('./', self.location.href);
const INDEX_URL = new URL('./index.html', self.location.href).href;
const CACHEABLE_ASSET = /^(?:assets\/|icons\/|models\/|mediapipe\/|environments\/|music\/|manifest\.webmanifest$|offline\.html$)/;

function isCacheableAsset(url) {
  if (url.origin !== SCOPE_URL.origin || !url.pathname.startsWith(SCOPE_URL.pathname)) return false;
  return CACHEABLE_ASSET.test(url.pathname.slice(SCOPE_URL.pathname.length));
}

function isShellNavigation(request) {
  const url = new URL(request.url);
  return url.origin === SCOPE_URL.origin && (url.href === SCOPE_URL.href || url.href === INDEX_URL);
}

function canCache(response) {
  return response.ok && response.type === 'basic' && !/(?:^|,)\s*(?:no-store|private)\s*(?:,|$)/i.test(response.headers.get('cache-control') || '');
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME)
    // addAll is atomic: one failed request aborts the whole install. Fetch the critical shell
    // file by file, then warm the media best-effort.
    .then((cache) => Promise.all([
      ...APP_SHELL.map((url) => cache.add(url).catch(() => undefined)),
      ...LAZY_ASSETS.map((url) => cache.add(url).catch(() => undefined))
    ]))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    if (!isShellNavigation(request)) return;
    event.respondWith(fetch(request).then((response) => {
      if (canCache(response)) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(INDEX_URL, copy)));
      }
      return response;
    }).catch(async () => (await caches.match(INDEX_URL)) || (await caches.match(new URL('./offline.html', SCOPE_URL).href)) || Response.error()));
    return;
  }

  const cacheable = isCacheableAsset(url) && !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(request.headers.get('cache-control') || '');
  if (!cacheable) return;
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request).then((response) => {
    if (canCache(response)) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
    }
    return response;
  })));
});
