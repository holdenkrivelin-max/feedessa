'use strict';
// ---- Feedessa client core: DOM helper, API, router, small utils. No innerHTML with user data anywhere. ----
const F = { me: null, routes: [], cats: null };

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'multiple') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) return c.forEach(add);
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  kids.forEach(add);
  return el;
}
// DOM replaceChildren/append don't flatten arrays or skip false/null; make them do so (h() children already do).
(function patchDom() {
  const flat = (args) => args.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : String(c)));
  for (const m of ['replaceChildren', 'append', 'prepend']) {
    const orig = Element.prototype[m];
    Element.prototype[m] = function (...args) { return orig.apply(this, flat(args)); };
  }
})();
const $ = (sel, root = document) => root.querySelector(sel);

const ICONS = {
  news: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h10M7 16h6"/>',
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  discover: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v12H4z"/><circle cx="12" cy="13.5" r="4"/>',
  heart: '<path d="M12 21s-8-5.3-8-11a4.5 4.5 0 018-2.7A4.5 4.5 0 0120 10c0 5.7-8 11-8 11z"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  bell: '<path d="M6 17V11a6 6 0 0112 0v6l2 2H4z"/><path d="M10 21h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  share: '<path d="M12 3v11"/><path d="M8 7l4-4 4 4"/><path d="M5 13v6a2 2 0 002 2h10a2 2 0 002-2v-6"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  pin: '<path d="M12 21s-6-6-6-11a6 6 0 0112 0c0 5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] || ''; // static strings only
  return s;
}
// The Eona OS face symbol (simple, original line-art face).
function eonaFace() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="8.6" cy="10" r="1.2" fill="currentColor"/><circle cx="15.4" cy="10" r="1.2" fill="currentColor"/><path d="M8 15c1.2 1.6 6.8 1.6 8 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
  return s;
}

async function api(path, { method = 'GET', body, form, quiet401 = false } = {}) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (form) opt.body = form;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch('/api' + path, opt); } catch { throw new Error(navigator.onLine === false ? 'You’re offline — this will work again when you reconnect.' : 'Network error — check your connection.'); }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && !path.startsWith('/auth/') && !quiet401) { F.me = null; if (typeof clearPrivateCaches === 'function') clearPrivateCaches(); go('#/auth'); throw new Error('Please sign in.'); }
  const fail = (msg) => { const e = new Error(msg); e.status = res.status; e.data = data; return e; };
  if (res.status === 429) throw fail((data && data.error) || 'Too many requests — please wait a moment.');
  if (!res.ok) throw fail((data && data.error) || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2800);
}

function timeAgo(iso) {
  const d = new Date(iso);
  const s = Math.floor((Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  if (s < 7 * 86400) return Math.floor(s / 86400) + 'd';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
const initial = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();
const domainOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

// ---- router ----
function route(pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, k) => (keys.push(k), '([^/?]+)')) + '(?:\\?(.*))?$');
  F.routes.push({ re, keys, handler, opts });
}
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
async function render() {
  const hash = location.hash || '#/';
  const path = hash.slice(1) || '/';
  for (const r of F.routes) {
    const m = path.match(r.re);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    params.query = Object.fromEntries(new URLSearchParams(m[r.keys.length + 1] || ''));
    return r.handler(params);
  }
  go('#/');
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });

function errBox(e) {
  const box = h('div', { class: 'err', role: 'alert' }, e.message || String(e));
  // Automatic safety refusals are always explained and can be disputed (a person reviews it).
  if (e && e.data && e.data.safety && typeof disputeButton === 'function') box.append(' ', disputeButton(e));
  return box;
}
