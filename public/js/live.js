'use strict';
// ---- Live updates, offline awareness, PWA install + service worker ----
// Live: Server-Sent Events from /api/stream. If the server says live updates are unavailable (503/429) or
// the browser has no EventSource, fall back to polling /api/feed/updates once a minute while the tab is
// visible. Nothing is ever auto-inserted into the feed: the viewer gets a "new posts" pill and chooses.
const Live = { es: null, mode: 'off', pollTimer: null, listeners: {} };
function onLive(type, fn) { (Live.listeners[type] = Live.listeners[type] || new Set()).add(fn); return () => Live.listeners[type].delete(fn); }
function emitLive(type, data) { (Live.listeners[type] || []).forEach((fn) => { try { fn(data); } catch { /* ignore */ } }); }

function liveStart() {
  if (!F.me || Live.mode !== 'off') return;
  if (!('EventSource' in window)) return livePoll();
  Live.mode = 'sse';
  const es = new EventSource('/api/stream');
  Live.es = es;
  let opened = false;
  es.addEventListener('hello', () => { opened = true; });
  ['post', 'counts', 'notif'].forEach((t) => es.addEventListener(t, (e) => { let d = {}; try { d = JSON.parse(e.data); } catch { /* */ } emitLive(t, d); }));
  es.onerror = () => {
    // CLOSED = the server refused (e.g. 503 "unavailable"): switch to polling. CONNECTING = auto-retry.
    if (es.readyState === EventSource.CLOSED || !opened) { es.close(); Live.es = null; Live.mode = 'off'; livePoll(); liveRetryLater(); }
  };
}
// Polling is a fallback, not a life sentence: a deploy or a free-tier wake-up briefly answers 502/503, which
// closes the EventSource for good. Try live updates again every 2 minutes while the tab is visible.
function liveRetryLater() {
  clearTimeout(Live.retryTimer);
  Live.retryTimer = setTimeout(() => {
    if (!F.me || Live.mode !== 'poll') return;
    if (document.hidden) return liveRetryLater();
    liveStop(); liveStart();
  }, 120000);
}
function livePoll() {
  if (Live.mode === 'poll') return;
  Live.mode = 'poll';
  const tick = () => { if (!document.hidden && F.me) emitLive('tick', {}); };
  Live.pollTimer = setInterval(tick, 60000);
  Live.visTick = tick; document.addEventListener('visibilitychange', tick);
}
function liveStop() {
  if (Live.es) Live.es.close();
  clearInterval(Live.pollTimer); clearTimeout(Live.retryTimer);
  if (Live.visTick) { document.removeEventListener('visibilitychange', Live.visTick); Live.visTick = null; }
  Live.es = null; Live.mode = 'off';
}

// Live counters on any visible card (your own liked/saved state is left alone).
onLive('counts', (d) => {
  document.querySelectorAll(`article.post[data-post="${Number(d.id)}"]`).forEach((card) => {
    const p = card._post;
    if (p) { p.likes = d.likes; p.comments = d.comments; }
    const l = card.querySelector('.n-likes'); if (l) l.textContent = String(d.likes);
    const c = card.querySelector('.n-comments'); if (c) c.textContent = String(d.comments);
  });
});
onLive('notif', () => {
  const b = $('#bell-badge');
  if (!b || !F.me) return;
  F.me.unread = (F.me.unread || 0) + 1;
  b.textContent = String(F.me.unread); b.classList.remove('hidden');
});

// ---- offline banner ----
function paintOnline() {
  let bar = $('#offline-bar');
  if (navigator.onLine) { if (bar) bar.remove(); return; }
  if (!bar) { bar = h('div', { id: 'offline-bar', class: 'offline-bar', role: 'status' }, 'You’re offline — showing what was saved on this device.'); document.body.append(bar); }
}
window.addEventListener('online', paintOnline);
window.addEventListener('offline', paintOnline);

// ---- install prompt (Android/desktop Chrome, Edge) ----
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; document.dispatchEvent(new Event('feedessa:installable')); });
window.addEventListener('appinstalled', () => { deferredInstall = null; try { localStorage.setItem('fd-install-dismissed', '1'); } catch { /* */ } });
function installCard() {
  let dismissed = false;
  try { dismissed = localStorage.getItem('fd-install-dismissed') === '1'; } catch { /* */ }
  if (dismissed || window.matchMedia('(display-mode: standalone)').matches) return null;
  const card = h('div', { class: 'card install hidden', role: 'region', 'aria-label': 'Install Feedessa' },
    h('div', { class: 'spread' },
      h('div', {}, h('b', {}, 'Install Feedessa'), h('div', { class: 'small muted' }, 'Open it like an app, straight from your home screen.')),
      h('div', { class: 'row' },
        h('button', { class: 'btn small accent', onclick: async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice.catch(() => null); deferredInstall = null; card.remove(); } }, 'Install'),
        h('button', { class: 'link small', 'aria-label': 'Not now', onclick: () => { try { localStorage.setItem('fd-install-dismissed', '1'); } catch { /* */ } card.remove(); } }, 'Not now'))));
  const show = () => card.classList.remove('hidden');
  if (deferredInstall) show(); else document.addEventListener('feedessa:installable', show, { once: true });
  return card;
}

// ---- service worker (offline shell + last feed) ----
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    // A first visit also fires controllerchange (the new worker claims the page); only a REPLACED worker is an update.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('/sw.js').catch(() => { /* not fatal */ });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded || !hadController || !navigator.serviceWorker.controller) return;
      reloaded = true;
      toast('Feedessa was updated — pull to refresh for the newest version.');
    });
  });
}
// Signed-out devices must not keep anyone's cached feed.
function clearPrivateCaches() {
  if ('caches' in window) caches.keys().then((ks) => ks.filter((k) => k.startsWith('feedessa-data')).forEach((k) => caches.delete(k))).catch(() => {});
  liveStop();
}
