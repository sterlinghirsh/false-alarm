// Reasonable Service Worker for False Alarm Game
// Network-first for HTML, Stale-while-revalidate for assets

// Served from the page's folder (falsealarm.io/), so its scope is
// that folder. It handles only same-origin GETs inside the scope: the game server
// is another origin and is never cached. HTML is network-first, so a new build
// reaches players on their next load; Vite's script names carry content hashes, so
// each new page's HTML prunes the hashed assets (assets/) it no longer names.
const CACHE_NAME = 'false-alarm-v2';
const SCOPE = new URL(self.registration.scope).pathname;
const DEVELOPMENT = location.hostname === 'localhost' ||
                   location.hostname === '127.0.0.1';

// Install event - minimal precaching
self.addEventListener('install', (event) => {
  console.log('Service Worker installing with reasonable caching strategy');
  // Skip waiting to activate immediately
  self.skipWaiting();
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  console.log('Service Worker activating');
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          if (cacheName !== CACHE_NAME) {
            console.log('Deleting old cache:', cacheName);
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  // Take control immediately
  self.clients.claim();
});

// Fetch event - reasonable caching strategies
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  
  // Only same-origin GETs inside our scope; everything else goes straight out.
  if (request.method !== 'GET' || url.origin !== location.origin ||
      !url.pathname.startsWith(SCOPE) || url.pathname.endsWith('/ws') ||
      url.pathname.endsWith('/build.txt')) {
    return;
  }

  // Development mode: Always fetch fresh for HTML
  if (DEVELOPMENT && request.destination === 'document') {
    event.respondWith(
      fetch(request).catch(() => {
        console.log('Network failed for HTML, trying cache');
        return caches.match(request);
      })
    );
    return;
  }

  // Network-first for HTML (immediate title/content updates)
  if (request.destination === 'document') {
    event.respondWith(networkFirst(request, event));
    return;
  }

  // Stale-while-revalidate for JS/CSS (fast but updates in background)
  if (request.destination === 'script' || request.destination === 'style') {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  // Cache-first for images and other assets
  if (request.destination === 'image') {
    event.respondWith(cacheFirst(request));
    return;
  }

  // Let other requests pass through normally
});

// Network-first strategy (good for HTML). A fresh page prunes the old builds' assets.
async function networkFirst(request, event) {
  try {
    const networkResponse = await fetch(request);
    if (networkResponse.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, networkResponse.clone());
      event.waitUntil(networkResponse.clone().text().then(html => pruneAssets(cache, request.url, html)));
    }
    return networkResponse;
  } catch (error) {
    console.log('Network failed, trying cache for:', request.url);
    const cachedResponse = await caches.match(request);
    if (cachedResponse) {
      return cachedResponse;
    }
    throw error;
  }
}

// Deletes cached hashed scripts and styles (assets/*.js, *.css) that this page's HTML doesn't name: an old build's. The
// page has one entry script and one stylesheet (no lazy chunks); other assets (images a script imports) are left.
async function pruneAssets(cache, pageUrl, html) {
  const named = new Set();
  for (const m of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    named.add(new URL(m[1], pageUrl).href);
  }
  const assets = new URL('assets/', self.registration.scope).href;
  const keys = await cache.keys();
  await Promise.all(keys
    .filter(r => r.url.startsWith(assets) && /\.(js|css)$/.test(new URL(r.url).pathname) && !named.has(r.url))
    .map(r => cache.delete(r)));
}

// Stale-while-revalidate strategy (good for JS/CSS)
async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cachedResponse = await cache.match(request);
  
  // Fetch in background regardless
  const fetchPromise = fetch(request).then(response => {
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  }).catch(error => {
    console.log('Background fetch failed for:', request.url);
    return null;
  });

  // Return cached version immediately if available, otherwise wait for network
  if (cachedResponse) {
    return cachedResponse;
  }
  
  // Offline with nothing cached: a network error (respondWith rejects a null).
  return (await fetchPromise) || Response.error();
}

// Cache-first strategy (good for images)
async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cachedResponse = await cache.match(request);
  
  if (cachedResponse) {
    return cachedResponse;
  }
  
  try {
    const networkResponse = await fetch(request);
    if (networkResponse.ok) {
      cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (error) {
    console.log('Network failed for:', request.url);
    throw error;
  }
}