'use strict';
// Colour scoping for the Bright theme. Pure presentation: it only sets data-cat attributes that categories.css reads.
//  1. <html data-cat> follows the route (#/cat/:slug, #/topic/:slug/..., #/discover?category=:slug), so a category page is wholly in its colour.
//  2. Places that show only a category's NAME (tiles, tabs, chips, "Food and hospitality · 3 followers") get data-cat from the name.
(function () {
  const slugs = new Set(Object.values(CATEGORY_SLUG_BY_NAME));
  function routeCat() {
    const h = location.hash || '';
    let m = /^#\/cat\/([a-z]+)/.exec(h) || /^#\/topic\/([a-z]+)\//.exec(h) || /^#\/discover\?(?:.*&)?category=([a-z]+)/.exec(h);
    return m && slugs.has(m[1]) ? m[1] : '';
  }
  function setRoute() { const c = routeCat(); if (c) document.documentElement.dataset.cat = c; else delete document.documentElement.dataset.cat; }
  window.addEventListener('hashchange', setRoute); setRoute();

  const NAME_ONLY = '.chip,.ob-tabs button,.hx-chip,.catcard,.kicker';
  const first = (el) => { for (const n of el.childNodes) { if (n.nodeType === 3 && n.textContent.trim()) return n.textContent.trim(); if (n.nodeType === 1 && !n.matches('svg,.meta,.tick')) { const t = n.textContent.trim(); if (t) return t; } } return ''; };
  function tag(root) {
    if (!root || root.nodeType !== 1) return;
    const apply = (el, name) => { const s = CATEGORY_SLUG_BY_NAME[name]; if (s && el.dataset.cat !== s) el.dataset.cat = s; };
    const all = [];
    if (root.matches && root.matches(NAME_ONLY)) all.push(root);
    root.querySelectorAll(NAME_ONLY).forEach((e) => all.push(e));
    for (const el of all) { if (el.dataset.cat) continue; const t = (el.textContent || '').trim(); if (CATEGORY_SLUG_BY_NAME[t]) apply(el, t); else if (el.matches('.ob-tabs button') && CATEGORY_SLUG_BY_SHORT[t]) el.dataset.cat = CATEGORY_SLUG_BY_SHORT[t]; else if (el.matches('.catcard')) apply(el, first(el)); }
    root.querySelectorAll('.cat-tile .ct-name').forEach((n) => { const t = n.closest('.cat-tile'); if (t && !t.dataset.cat) apply(t, n.textContent.trim()); });
    root.querySelectorAll('.item .t, .stand-list .grow').forEach((n) => { const sl = CATEGORY_SLUG_BY_NAME[n.textContent.trim()]; const it = sl && n.closest('.item,li'); if (it && !it.dataset.cat) it.dataset.cat = sl; });
    root.querySelectorAll('.item .s, .item .small').forEach((n) => { const m = /^([^·]+?) ·/.exec(n.textContent.trim()); if (m && CATEGORY_SLUG_BY_NAME[m[1]]) { const it = n.closest('.item'); if (it && !it.dataset.cat) apply(it, m[1]); } });
  }
  let pending = new Set(), scheduled = false;
  const flush = () => { scheduled = false; const p = pending; pending = new Set(); p.forEach((n) => { if (n.isConnected) tag(n); }); };
  const mo = new MutationObserver((muts) => { for (const m of muts) m.addedNodes.forEach((n) => { if (n.nodeType === 1) pending.add(n); }); if (pending.size && !scheduled) { scheduled = true; requestAnimationFrame(flush); } });
  const start = () => { mo.observe(document.body, { childList: true, subtree: true }); tag(document.body); };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
