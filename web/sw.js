// Makes Shipwatch work offline after one online visit, and still pick up updates.
// Covers /SHIPWATCH/ and /SHIPWATCH/v2/.
// - Code (page, scripts, styles, json): network-first, so an online visit always gets the latest, with the
//   cached copy as the offline fallback. This is why a change never has to be re-shipped to anyone.
// - Big, content-named files (the runtime .wasm, model .bin parts, voices, sample, icons): cache-first, kept
//   on the device. A new model gets a new filename, so it is fetched fresh; it is never served stale.
const CACHE = 'shipwatch-v3';
const SHELL = [
  './', './index.html', './app.js', './detector.js', './decode.js', './engine.js', './worker.js', './tracker.js', './style.css',
  './settings.json', './manifest.webmanifest', './icon-192.png', './icon-512.png', './sample.mp4',
  './vendor/ort.webgpu.min.mjs', './vendor/ort-wasm-simd-threaded.asyncify.mjs', './vendor/ort-wasm-simd-threaded.asyncify.wasm',
  './v2/', './v2/index.html', './v2/multi.js', './v2/detector.js', './v2/decode.js', './v2/engine.js', './v2/worker.js', './v2/tracker.js', './v2/style.css', './v2/manifest.webmanifest',
  './models/models.json',
  './voice/ship-detected.wav', './voice/ship-close.wav', './voice/ship-urgent.wav', './voice/ship-many.wav',
  './voice/boat-detected.wav', './voice/boat-close.wav', './voice/boat-urgent.wav', './voice/boat-many.wav',
  './voice/vessel-detected.wav', './voice/vessel-close.wav', './voice/vessel-urgent.wav', './voice/vessel-many.wav',
];
const isCode = (p) => p.endsWith('/') || /\.(html|js|mjs|css|json|webmanifest)$/.test(p);
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== 'shipwatch-models').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const store = (res) => { if (res && res.ok && !url.pathname.endsWith('.bin')) { const r = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, r)); } return res; };
  if (isCode(url.pathname) || e.request.mode === 'navigate') {
    // network-first: latest when online, cache when not
    e.respondWith(fetch(e.request).then(store).catch(async () =>
      (await caches.match(e.request)) || (e.request.mode === 'navigate' ? (await caches.match('./index.html')) || caches.match('./') : Promise.reject(new Error('offline')))));
  } else {
    // cache-first: big, content-named assets
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then(store)));
  }
});
