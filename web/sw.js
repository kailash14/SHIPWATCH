// Makes Shipwatch work offline after one online visit. Covers /SHIPWATCH/ and /SHIPWATCH/v2/.
// The page, code, runtime and voices are kept here on install. Big model files (.bin) are kept by
// detector.js in its own cache the first time a model is loaded, so load each model once while online.
const CACHE = 'shipwatch-shell-v1';
const SHELL = [
  './', './index.html', './app.js', './detector.js', './decode.js', './engine.js', './worker.js', './tracker.js', './style.css',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './sample.mp4',
  './vendor/ort.webgpu.min.mjs', './vendor/ort-wasm-simd-threaded.asyncify.mjs', './vendor/ort-wasm-simd-threaded.asyncify.wasm',
  './v2/', './v2/index.html', './v2/multi.js', './v2/detector.js', './v2/decode.js', './v2/engine.js', './v2/worker.js', './v2/tracker.js', './v2/style.css', './v2/manifest.webmanifest',
  './models/models.json',
  './voice/ship-detected.wav', './voice/ship-close.wav', './voice/ship-urgent.wav', './voice/ship-many.wav',
  './voice/boat-detected.wav', './voice/boat-close.wav', './voice/boat-urgent.wav', './voice/boat-many.wav',
  './voice/vessel-detected.wav', './voice/vessel-close.wav', './voice/vessel-urgent.wav', './voice/vessel-many.wav',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const hit = await caches.match(e.request);
    if (hit) return hit;
    try {
      const res = await fetch(e.request);
      // Keep same-origin files for next time, except the big model parts (detector.js caches those itself).
      if (res && res.ok && !url.pathname.endsWith('.bin')) { const c = await caches.open(CACHE); c.put(e.request, res.clone()); }
      return res;
    } catch (err) {
      if (e.request.mode === 'navigate') return (await caches.match('./index.html')) || (await caches.match('./'));
      throw err;
    }
  })());
});
