'use strict';
// ---- Follow with Beck & Becka ----
// Beck draws the map (what you could follow, from your own interests and follows, each with a "because" line).
// Becka walks it: one tap follows in place and she confirms what's on your feed now, "Follow all" on a bundle,
// "You keep opening Film — follow it?", and tidy-ups on the Following screen. Both only propose: every follow
// and unfollow here is the person's own tap. Followed means on your feed: after any follow the home feed
// refreshes in place with what it brought.

// ---------- every follow, wherever it happens ----------
const FOLLOW_PATH = /^\/(follows|beck\/follow-topic|beck\/follow-place|follow\/all)$/;
const apiBeforeFollow = api;
// eslint-disable-next-line no-global-assign
api = async function apiWithFollow(path, opts = {}) {
  const r = await apiBeforeFollow(path, opts);
  const m = String(opts.method || 'GET').toUpperCase();
  if ((m === 'POST' || m === 'DELETE') && FOLLOW_PATH.test(path)) {
    try { followChanged(m === 'POST', r, opts.body); } catch { /* never break the caller */ }
  }
  return r;
};
let homeRefreshTimer = null;
function followChanged(on, r, body) {
  if (on && r && r.feed) beckaConfirm(r.feed, body);
  document.dispatchEvent(new CustomEvent('feedessa:follows', { detail: { on, body } }));
  // The home feed refreshes in place (debounced, so quick taps in the strip land together).
  clearTimeout(homeRefreshTimer);
  homeRefreshTimer = setTimeout(() => { if (isHome() && typeof feedPage === 'function') feedPage({ soft: true }); }, 1100);
}
const isHome = () => (location.hash || '#/') === '#/' && !!document.querySelector('#view > .feed-root');

// ---------- Becka's confirmation ----------
let confirmEl = null; let confirmTimer = null;
function beckaCard(lines, actions = [], { live = 'polite', hold = 0 } = {}) {
  if (confirmEl) confirmEl.remove();
  clearTimeout(confirmTimer);
  const close = h('button', { class: 'fm-x', type: 'button', 'aria-label': 'Close' }, '×');
  const el = h('div', { class: 'fm-confirm', role: 'status', 'aria-live': live },
    helperAvatar('becka', 34), h('div', { class: 'fm-confirm-t' }, lines.map((l, i) => (i === 0 ? h('b', {}, l) : h('small', {}, l))),
      actions.length ? h('div', { class: 'fm-confirm-a' }, actions) : null), close);
  close.addEventListener('click', () => el.remove());
  document.body.append(el);
  confirmEl = el;
  confirmTimer = setTimeout(() => { if (el.isConnected) el.remove(); }, hold || (actions.length ? 14000 : 6500));
  return el;
}
function beckaConfirm(feed, body) {
  const name = feed.label || (body && body.topic ? 'That topic' : 'It');
  const n = (feed.posts || 0) + (feed.items || 0);
  const lines = [`${name} ${/^(they|those)/i.test(name) ? 'are' : 'is'} on your feed now`];
  if (feed.hiddenBy && feed.hiddenBy.length) {
    const what = feed.hiddenBy.map((x) => x.label).join(' and ');
    lines.push(`But ${what} ${feed.hiddenBy.length > 1 ? 'are' : 'is'} turned off in your Feed Control, so you won’t see ${feed.hiddenBy.length > 1 || feed.sourcesOff ? 'these posts' : 'its posts'} until you turn ${feed.hiddenBy.length > 1 ? 'them' : 'it'} back on.`);
    const btn = h('button', { class: 'btn small accent', type: 'button' }, `Turn ${feed.hiddenBy.length > 1 ? 'them' : feed.hiddenBy[0].label} back on`);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('/control', { method: 'PUT', body: { sources: Object.fromEntries(feed.hiddenBy.map((x) => [x.key === 'sources' ? 'feeds' : x.key, true])) } });
        beckaCard([`Done — ${what} ${feed.hiddenBy.length > 1 ? 'are' : 'is'} back on your feed`, 'Only because you tapped.']);
        if (isHome()) feedPage({ soft: true });
      } catch (e) { toast(e.message); btn.disabled = false; }
    });
    return beckaCard(lines, [btn, h('a', { class: 'btn small ghost', href: '#/control' }, 'Feed Control')], { live: 'assertive' });
  }
  lines.push(n > 0 ? `${n >= 200 ? '200+' : n} ${n === 1 ? 'post is' : 'posts are'} there now, newest first${feed.refreshing ? ' — more are loading' : ''}. New ones arrive on their own.`
    : feed.refreshing ? 'Its latest posts are loading now, and new ones arrive on their own.' : 'Nothing posted yet — its new posts will arrive on your feed on their own.');
  const see = !isHome() ? h('a', { class: 'btn small ghost', href: '#/' }, 'See your feed') : null;
  return beckaCard(lines, see ? [see] : []);
}

// ---------- shared pieces ----------
async function fmFollow(item, btn) {
  btn.disabled = true;
  const was = !!item.following;
  try {
    if (item.follow.topic) await api('/beck/follow-topic', { method: was ? 'DELETE' : 'POST', body: { topic: item.follow.topic } });
    else await api('/follows', { method: was ? 'DELETE' : 'POST', body: { type: item.follow.type, id: item.follow.id } });
    item.following = !was;
    if (was) toast(`Unfollowed ${item.name}`);
  } catch (e) { toast(e.message); }
  fmPaint(item, btn); btn.disabled = false;
}
function fmPaint(item, btn) {
  btn.textContent = item.following ? 'On your feed ✓' : 'Follow';
  btn.className = 'btn small ' + (item.following ? 'ghost' : 'accent');
  btn.setAttribute('aria-pressed', String(!!item.following));
  btn.setAttribute('aria-label', (item.following ? 'Unfollow ' : 'Follow ') + item.name);
}
async function fmDismiss(key, el) {
  try { await api('/follow/dismiss', { method: 'POST', body: { key } }); el.classList.add('gone'); setTimeout(() => el.remove(), 250); } catch (e) { toast(e.message); }
}
const fmHref = (x) => (x.type === 'topic' ? `#/topic/${x.topic}` : x.type === 'source' ? `#/source/${x.id}` : x.type === 'user' ? `#/u/${x.username}` : x.type === 'center' ? `#/center/${x.id}` : null);
function mapCard(x) {
  const btn = h('button', { type: 'button' }); fmPaint(x, btn);
  btn.addEventListener('click', () => fmFollow(x, btn));
  const href = fmHref(x);
  const card = h('div', { class: 'fm-card', 'data-key': x.key, 'data-type': x.type },
    h('span', { class: 'fm-kind' }, x.sub),
    href ? h('a', { class: 'fm-name', href }, x.name) : h('b', { class: 'fm-name' }, x.name),
    h('p', { class: 'fm-why' }, x.reason),
    x.latest ? h('p', { class: 'fm-latest' }, 'Latest: ', h('i', {}, x.latest.title)) : x.about ? h('p', { class: 'fm-latest' }, x.about) : null,
    h('div', { class: 'fm-act' }, btn, h('button', { class: 'btn small ghost', type: 'button', 'aria-label': 'Not now: ' + x.name, onclick: () => fmDismiss(x.key, card) }, 'Not now')));
  return card;
}
function nudgeCard(n) {
  const item = { ...n, following: false, follow: n.follow };
  const btn = h('button', { type: 'button' }); fmPaint(item, btn); btn.textContent = 'Follow';
  btn.addEventListener('click', async () => { await fmFollow(item, btn); if (item.following) card.classList.add('done'); });
  const card = h('div', { class: 'fm-nudge', 'data-key': n.key, role: 'group', 'aria-label': 'Becka noticed' },
    helperAvatar('becka', 32),
    h('div', { class: 'grow' }, h('b', {}, n.line), h('small', {}, n.reason + ' Nothing is followed unless you tap.'),
      h('div', { class: 'fm-act' }, btn, h('button', { class: 'btn small ghost', type: 'button', onclick: () => fmDismiss(n.key, card) }, 'Not now'), n.href ? h('a', { class: 'btn small ghost', href: n.href }, 'Open') : null)));
  return card;
}
function bundleCard(b) {
  const btn = h('button', { class: 'btn small accent', type: 'button' }, `Follow all ${b.items.length}`);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await api('/follow/all', { method: 'POST', body: { items: b.items.map((x) => ({ type: x.type, id: x.id })), name: b.name } });
      btn.textContent = 'On your feed ✓'; btn.className = 'btn small ghost'; card.classList.add('done');
    } catch (e) { toast(e.message); btn.disabled = false; }
  });
  const card = h('div', { class: 'fm-bundle', 'data-key': b.key },
    h('div', { class: 'fm-bundle-h' }, helperAvatar('becka', 30), h('div', {}, h('b', {}, b.name), h('small', {}, b.reason))),
    h('p', { class: 'fm-latest' }, b.line),
    h('div', { class: 'fm-act' }, btn, h('button', { class: 'btn small ghost', type: 'button', onclick: () => fmDismiss(b.key, card) }, 'Not now')));
  return card;
}

// ---------- Beck's map (Discover) ----------
async function beckMapSection() {
  const box = h('section', { class: 'fm-map', 'aria-label': 'Beck’s map: what to follow' }, loading());
  try {
    const d = await api('/follow/map');
    const secs = d.sections.filter((s) => s.items.length);
    box.replaceChildren(
      h('div', { class: 'fm-head' }, helperAvatar('beck', 40), h('div', {}, h('h2', {}, 'Beck’s map'), h('small', {}, d.basis))),
      d.nudges.length ? h('div', { class: 'fm-nudges' }, d.nudges.map(nudgeCard)) : null,
      d.bundles.length ? h('div', { class: 'fm-row fm-bundles' }, d.bundles.map(bundleCard)) : null,
      secs.map((s) => h('div', { class: 'fm-sec', 'data-sec': s.id }, h('h3', {}, s.title, h('small', {}, s.note)), h('div', { class: 'fm-row' }, s.items.map(mapCard)))),
      !secs.length && h('p', { class: 'muted' }, 'You already follow everything Beck would suggest from your interests. Pick more interests in Feed Control to widen the map.'),
      h('p', { class: 'small muted' }, d.note));
  } catch (e) { box.replaceChildren(errBox(e)); }
  return box;
}

// ---------- Home: "Build your feed" ----------
function beckStrip() {
  const box = h('section', { class: 'fm-strip hidden', 'aria-label': 'Build your feed' });
  api('/follow/map?strip=1').then((d) => {
    const items = [];
    const rows = d.sections.map((s) => s.items.slice());
    while (items.length < 10 && rows.some((r) => r.length)) for (const r of rows) if (r.length && items.length < 10) items.push(r.shift());
    if (!items.length && !d.bundles.length && !d.nudges.length) return;
    box.replaceChildren(
      h('div', { class: 'fm-head' }, helperAvatar('beck', 30), helperAvatar('becka', 30), h('div', { class: 'grow' }, h('b', {}, 'Build your feed'), h('small', {}, 'Beck’s picks from what you follow · one tap puts it on your feed')), h('a', { class: 'chip', href: '#/discover' }, 'Full map')),
      d.nudges.length ? nudgeCard(d.nudges[0]) : null,
      h('div', { class: 'fm-row' }, d.bundles.slice(0, 1).map(bundleCard), items.map(mapCard)));
    box.classList.remove('hidden');
  }).catch(() => { /* the feed works without it */ });
  return box;
}

// ---------- Following screen: Becka tidies, Beck fills gaps ----------
function followManagePanel() {
  const box = h('section', { class: 'fm-manage', 'aria-label': 'Becka and Beck' }, loading());
  api('/follow/manage').then((d) => {
    const tidyCard = (t) => {
      const btn = h('button', { class: 'btn small danger', type: 'button' }, t.action.label);
      const card = h('div', { class: 'fm-nudge', 'data-key': t.key }, helperAvatar('becka', 30), h('div', { class: 'grow' }, h('b', {}, t.line), h('small', {}, t.reason),
        h('div', { class: 'fm-act' }, btn, h('button', { class: 'btn small ghost', type: 'button', onclick: () => fmDismiss(t.key, card) }, 'Keep it'))));
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await api('/follows', { method: 'DELETE', body: { type: t.action.type, id: t.action.id } }); card.classList.add('done'); btn.textContent = 'Unfollowed'; setTimeout(() => render(), 700); } catch (e) { toast(e.message); btn.disabled = false; }
      });
      return card;
    };
    box.replaceChildren(
      h('div', { class: 'fm-head' }, helperAvatar('becka', 34), h('div', {}, h('h3', {}, 'Becka tidies up'), h('small', {}, 'Duplicates and follows you never open. You decide.'))),
      d.tidy.length ? h('div', { class: 'fm-nudges' }, d.tidy.map(tidyCard)) : h('p', { class: 'small muted fm-ok' }, 'Your follows look tidy — nothing duplicated, nothing forgotten.'),
      h('div', { class: 'fm-head' }, helperAvatar('beck', 34), h('div', {}, h('h3', {}, 'Beck finds the gaps'), h('small', {}, 'Interests you chose that nothing you follow covers yet.'))),
      d.gaps.length ? d.gaps.map((g) => h('div', { class: 'fm-sec', 'data-key': g.key }, h('h3', {}, g.line), h('div', { class: 'fm-row' }, g.items.map(mapCard))))
        : h('p', { class: 'small muted fm-ok' }, 'No gaps — every interest you chose has something on your feed.'),
      h('p', { class: 'small muted' }, d.note));
  }).catch((e) => box.replaceChildren(errBox(e)));
  return box;
}

// ---------- "You keep opening X" on the page itself ----------
function refOfHash(hash) {
  const p = (hash || '').replace(/^#/, '').split('?')[0];
  let m;
  if ((m = p.match(/^\/topic\/([a-z0-9-]+)\/([a-z0-9-]+)$/))) return `topic:${m[1]}/${m[2]}`;
  if ((m = p.match(/^\/cat\/([a-z0-9-]+)$/))) return `category:${m[1]}`;
  if ((m = p.match(/^\/source\/(\d+)$/))) return `source:${m[1]}`;
  if ((m = p.match(/^\/center\/(\d+)$/))) return `center:${m[1]}`;
  if ((m = p.match(/^\/c\/(\d+)$/))) return `community:${m[1]}`;
  if ((m = p.match(/^\/u\/([A-Za-z0-9_.-]{2,40})$/))) return `user:${m[1].toLowerCase()}`;
  if ((m = p.match(/^\/product\/([A-Za-z0-9-]{1,120})$/))) return `product:${m[1]}`;
  return null;
}
let nudgeSeq = 0;
function pageNudge() {
  const ref = refOfHash(location.hash); const seq = ++nudgeSeq;
  if (!ref || !F.me || !F.me.onboarded) return;
  setTimeout(async () => {
    if (seq !== nudgeSeq) return;
    try {
      const { nudges } = await api('/follow/nudges?ref=' + encodeURIComponent(ref));
      const view = document.getElementById('view');
      if (seq !== nudgeSeq || !nudges.length || !view || view.querySelector('.fm-nudge.page')) return;
      const card = nudgeCard(nudges[0]); card.classList.add('page');
      view.prepend(card);
    } catch { /* optional */ }
  }, 1200);
}
window.addEventListener('hashchange', pageNudge);
window.addEventListener('hashchange', () => { if (confirmEl && !confirmEl.querySelector('.fm-confirm-a .accent')) { confirmEl.remove(); confirmEl = null; } });
window.addEventListener('load', () => setTimeout(pageNudge, 600));
