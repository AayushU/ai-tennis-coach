// Service worker: makes the app work offline.
// Same-origin files are served cache-first and refreshed in the background (stale-while-revalidate);
// calls to food databases on other origins always go to the network.
const CACHE = 'macros-v6';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'fonts/dm-sans-latin-standard-normal.woff2', 'fonts/archivo-latin-standard-normal.woff2',
  'icons/icon-192.png', 'icons/apple-touch-icon.png',
  'js/main.js', 'js/vendor/preact-htm.js',
  'js/lib/dates.js', 'js/lib/nutrients.js', 'js/lib/db.js', 'js/lib/files.js', 'js/lib/foodmodel.js', 'js/lib/importer.js',
  'js/lib/store.js', 'js/lib/insights.js', 'js/lib/online.js', 'js/lib/search.js', 'js/lib/usda.js', 'js/lib/barcode.js', 'js/lib/ghealth.js', 'js/lib/healthsync.js', 'js/lib/version.js', 'js/lib/update.js',
  'js/lib/algo/trend.js', 'js/lib/algo/expenditure.js', 'js/lib/algo/program.js',
  'js/ui/h.js', 'js/ui/icon-paths.js', 'js/ui/charts.js', 'js/ui/app.js', 'js/ui/dashboard.js', 'js/ui/foodlog.js',
  'js/ui/foodsearch.js', 'js/ui/dialogs.js', 'js/ui/strategy.js', 'js/ui/detail.js', 'js/ui/detail2.js', 'js/ui/more.js', 'js/ui/health.js', 'js/ui/onboarding.js',
];
// Large files fetched on first use, then kept for offline use.
const LAZY = ['data/usda.json', 'data/fndds.json', 'js/vendor/barcode-detector.js', 'js/vendor/zxing_reader.wasm'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 'reload' skips the browser's own HTTP cache, so a new version never installs yesterday's files.
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    // Best effort: do not fail the install if a large file cannot be fetched right now.
    await Promise.allSettled(LAZY.map((u) => cache.add(u)));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // online food lookups: straight to the network
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    // Addresses with a query string (a sign-in coming back from Google, test switches) are answered but never stored.
    const refresh = fetch(req).then((res) => { if (res && res.ok && !url.search) cache.put(req, res.clone()); return res; }).catch(() => null);
    if (cached) { event.waitUntil(refresh); return cached; }
    const res = await refresh;
    return res || (req.mode === 'navigate' ? (await cache.match('index.html')) : Response.error());
  })());
});
