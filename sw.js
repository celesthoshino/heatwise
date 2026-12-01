/**
 * HeatWise service worker — offline support.
 *
 * - Precaches every app file at install (a missing file never breaks the install).
 * - Same-origin GET: cache first, then refresh the cached copy in the background (stale-while-revalidate).
 * - Navigations to the app shell use the cached index.html, so the app opens offline.
 * - Cross-origin requests (weather APIs) are not touched: the app caches that data itself in localStorage.
 * - Old caches are deleted on activate; new versions take over immediately (skipWaiting + clients.claim).
 *
 * Bump VERSION whenever you deploy, so every visitor gets a fresh, consistent set of files.
 */
const VERSION = 'heatwise-v1.0.0';

/**
 * Every file the app needs, relative to this file (= the app root).
 * tests/sw.test.js checks that each one exists and that no shipped file is missing from this list.
 */
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',

  './css/base.css',
  './css/components.css',
  './css/timeline.css',
  './css/views/today.css',
  './css/views/week.css',
  './css/views/plan.css',
  './css/views/people.css',
  './css/views/learn.css',
  './css/views/settings.css',
  './css/views/onboarding.css',
  './css/views/replay.css',

  './js/app.js',
  './js/state.js',
  './js/ui.js',
  './js/icons.js',
  './js/format.js',
  './js/science.js',
  './js/climate.js',
  './js/risk.js',
  './js/planner.js',
  './js/advice.js',
  './js/api.js',
  './js/geo.js',
  './js/emergency.js',
  './js/replay.js',
  './js/ics.js',
  './js/print-plan.js',
  './js/components/place-picker.js',
  './js/components/timeline.js',
  './js/content/art.js',
  './js/content/health.js',
  './js/content/method.js',
  './js/content/profile.js',
  './js/content/sources.js',
  './js/content/text.js',
  './js/content/topics.js',
  './js/views/today.js',
  './js/views/week.js',
  './js/views/plan.js',
  './js/views/people.js',
  './js/views/learn.js',
  './js/views/settings.js',
  './js/views/onboarding.js',
  './js/views/replay.js',

  './assets/icons/icon.svg',
  './assets/icons/favicon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',

  './data/replays/index.json',
  './data/replays/pnw-2021.json',
  './data/replays/uk-2022.json',
  './data/replays/nyc-2023.json',
  './data/replays/delhi-2024.json',
];

/** URL of a file inside the app (works under any sub-path, e.g. /heatwise/). */
const appUrl = (path) => new URL(path, self.registration.scope).href;

/** True for requests the browser makes to open the app itself (/, /index.html). */
function isAppShell(url) {
  const scope = new URL(self.registration.scope);
  return url.pathname === scope.pathname || url.pathname === `${scope.pathname}index.html`;
}

/** Fetch from the network and store a good copy. */
async function fetchAndStore(cache, request, cacheKey = request) {
  const response = await fetch(request);
  if (response.ok && !response.redirected && (response.type === 'basic' || response.type === 'default')) {
    await cache.put(cacheKey, response.clone());
  }
  return response;
}

/** Cache first; refresh in the background so the next visit gets the latest file. */
async function cacheFirst(event) {
  const cache = await caches.open(VERSION);
  const cached = await cache.match(event.request);
  const fresh = fetchAndStore(cache, event.request);
  if (cached) {
    event.waitUntil(fresh.catch(() => undefined));
    return cached;
  }
  return fresh;
}

/** App shell navigations: cached index.html (instant, offline), refreshed in the background. */
async function appShell(event) {
  const cache = await caches.open(VERSION);
  const indexUrl = appUrl('./index.html');
  const cached = (await cache.match(indexUrl)) || (await cache.match(appUrl('./')));
  const fresh = fetchAndStore(cache, event.request, indexUrl);
  if (cached) {
    event.waitUntil(fresh.catch(() => undefined));
    return cached;
  }
  try {
    return await fresh;
  } catch {
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>HeatWise — offline</title>'
      + '<p style="font:16px system-ui;padding:24px">HeatWise needs a connection the first time it opens. Please reconnect and reload.</p>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
}

/** Other navigations (e.g. opening a data file directly): network, falling back to the cache. */
async function networkFirst(event) {
  try {
    return await fetch(event.request);
  } catch {
    const cache = await caches.open(VERSION);
    return (await cache.match(event.request)) || (await cache.match(appUrl('./index.html'))) || Response.error();
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // One by one, so a single missing file cannot fail the whole install.
    await Promise.allSettled(PRECACHE_URLS.map((path) => cache.add(new Request(appUrl(path), { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('heatwise-') && name !== VERSION).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // weather APIs: handled by the app
  if (request.mode === 'navigate') {
    event.respondWith(isAppShell(url) ? appShell(event) : networkFirst(event));
    return;
  }
  event.respondWith(cacheFirst(event));
});
