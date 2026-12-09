const CACHE_NAME = 'garaz-cockpit-v2';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon.svg',
  './css/utilities.css',
  './css/style.css',
  './js/app.js',
  './js/audio.js',
  './js/ble-ftms.js',
  './js/controls.js',
  './js/engine.js',
  './js/export.js',
  './js/gpx.js',
  './js/intervals.js',
  './js/metrics.js',
  './js/storage.js',
  './js/views/gpx-3d.js',
  './js/views/pro-hud.js',
  './js/views/road25d.js',
  './js/views/video-sync.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never cache external origins (Intervals.icu API, OSM/Terrarium map tiles, CDNs)
  if (url.origin !== self.location.origin) return;

  // Network-First strategy with cache fallback for local static app shell
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req, { ignoreSearch: true });
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const fallback = await caches.match('./index.html');
          if (fallback) return fallback;
        }
        throw new Error('Offline and not cached');
      })
  );
});
