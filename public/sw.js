/* Feedessa service worker. Build __BUILD__ (generated per deploy by the server). */
'use strict';
const BUILD = '__BUILD__';
const SHELL = "__SHELL__";
const SHELL_CACHE = 'feedessa-shell-' + BUILD;
const DATA_CACHE = 'feedessa-data-v1';
const MEDIA_CACHE = 'feedessa-media-v1';
const MEDIA_MAX = 150;
// Private API responses cached for offline start: who you are + the first page of YOUR feed.
const DATA_PATHS = ['/api/me', '/api/feed', '/api/categories'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('feedessa-shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const offlineJson = () => new Response(JSON.stringify({ error: 'You’re offline. Showing what was saved on this device.' }), { status: 503, headers: { 'Content-Type': 'application/json' } });

async function trim(cacheName, max) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - max; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // storage media: browser HTTP cache (long max-age) handles it
  if (url.pathname === '/api/stream' || url.pathname === '/sw.js') return;

  // App navigations: network first, cached shell when offline.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/', { ignoreSearch: true })));
    return;
  }
  // Fingerprinted static assets: cache first (immutable).
  if (/^\/(js|css|brand)\//.test(url.pathname) || url.pathname === '/manifest.webmanifest' || url.pathname === '/favicon.svg') {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok && url.searchParams.has('v')) { const copy = res.clone(); caches.open(SHELL_CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  // Uploaded media served by this origin (dev / local disk): cache first, bounded.
  if (url.pathname.startsWith('/uploads/')) {
    e.respondWith(caches.open(MEDIA_CACHE).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') { c.put(req, res.clone()); trim(MEDIA_CACHE, MEDIA_MAX); }
      return res;
    }));
    return;
  }
  // First page of private data: network first, last good copy when offline.
  if (DATA_PATHS.includes(url.pathname) && !url.search) {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(DATA_CACHE).then((c) => c.put(req, copy)); }
      else if (res.status === 401) caches.delete(DATA_CACHE);
      return res;
    }).catch(async () => (await caches.match(req)) || offlineJson()));
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    e.respondWith(fetch(req).catch(() => offlineJson()));
  }
});

// ---- optional Web Push ("near you" alerts). Only ever shows what the server sent: a title, a line, a link. ----
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Feedessa', body: e.data ? e.data.text() : '' }; }
  const url = typeof d.url === 'string' && d.url.startsWith('/') ? d.url : '/';
  e.waitUntil(self.registration.showNotification(d.title || 'Feedessa', { body: d.body || '', tag: d.tag || undefined, icon: '/brand/icon-192.png', badge: '/brand/favicon-32.png', data: { url } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if (new URL(c.url).origin === self.location.origin && 'focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
