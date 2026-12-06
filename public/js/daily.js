'use strict';
// ---- Daily habits: the brief + "You're all caught up", streaks, today's prompt, live standings,
// "near you" (Beck) controls, and the week in review. No innerHTML with user data (h() builds text nodes). ----
Object.assign(ICONS, {
  spark: '<path d="M12 3c1.2 3.6 3.4 5.2 3.4 8.6A3.4 3.4 0 0112 15a3.4 3.4 0 01-3.4-3.4c0-1.5.6-2.6 1.4-3.6C10.6 10 12 9.4 12 3z"/><path d="M7 14.5A5 5 0 0012 21a5 5 0 005-6.5"/>',
  check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 014.8 1c0 1.7-2.4 2-2.4 3.7M12 17v.4"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
});
const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
const dIcon = (name, cls = 'dicon') => { const s = icon(name); s.setAttribute('class', cls); return s; };
const todayKey = () => new Date().toLocaleDateString('en-CA');
const sinceLabel = (iso) => {
  const d = new Date(iso); const s = (Date.now() - d.getTime()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
function streakChip(n, { label = 'day streak', today = true } = {}) {
  if (!n) return null;
  return h('span', { class: 'streak-chip' + (today ? '' : ' dim'), title: `${n}-${label}`, 'aria-label': `${n}-${label}` }, dIcon('spark'), String(n));
}

// ---------- the brief ----------
function fetchBrief() { const tz = localTz(); return api('/daily/brief' + (tz ? '?tz=' + encodeURIComponent(tz) : '')); }
function briefCard(b) {
  if (!b) return null;
  const hiddenKey = 'feedessa-brief-hidden-' + todayKey();
  const box = h('section', { class: 'brief card', 'aria-label': 'Since you were last here' });
  const paint = () => {
    const collapsed = localStorage.getItem(hiddenKey) === '1';
    const dateLine = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    const head = h('div', { class: 'brief-head' },
      h('div', {}, h('div', { class: 'kicker' }, 'Today · ' + dateLine), h('h2', {}, b.firstVisit ? 'Welcome in' : 'Since you were last here')),
      h('div', { class: 'row', style: 'gap:.4rem' }, b.streak.current > 1 ? h('a', { href: '#/week', class: 'streak-link' }, streakChip(b.streak.current), h('span', { class: 'small muted' }, 'days')) : null,
        h('button', { class: 'link small', type: 'button', 'aria-expanded': String(!collapsed), onclick: () => { localStorage.setItem(hiddenKey, collapsed ? '0' : '1'); paint(); } }, collapsed ? 'Show' : 'Hide')));
    if (collapsed) { box.classList.add('collapsed'); box.replaceChildren(head); return; }
    box.classList.remove('collapsed');
    const kids = [head];
    if (b.total > 0) {
      kids.push(h('p', { class: 'brief-sum' }, h('b', {}, `${b.capped ? b.total + '+' : b.total} new`), ` from ${plural(b.groups.length + b.moreGroups, 'thing', 'things')} you follow · since ${sinceLabel(b.since)}`));
      const kindLabel = (g) => (g.type === 'person' ? g.sub : { source: 'Source', topic: 'Whole topic', place: 'Place', community: 'Community' }[g.type] || g.sub);
      const groupEl = (g) => h(g.href ? 'a' : 'span', { class: 'bgroup', href: g.href || null, ...(g.external ? { target: '_blank', rel: 'noopener noreferrer' } : {}) },
        h('span', { class: 'bg-n' }, String(g.count)), h('span', { class: 'bg-t' }, h('b', {}, g.name), h('small', {}, kindLabel(g))));
      kids.push(h('div', { class: 'brief-groups' }, b.groups.map(groupEl), b.moreGroups ? h('span', { class: 'bgroup more' }, `+${b.moreGroups} more`) : null));
      if (b.newest.length) kids.push(h('ol', { class: 'brief-newest', 'aria-label': 'Newest' }, b.newest.map((n) => h('li', {},
        h('a', { href: n.href, ...(n.external ? { target: '_blank', rel: 'noopener noreferrer' } : {}) }, n.title), h('span', { class: 'small muted' }, ` · ${n.by} · ${timeAgo(n.at)}`)))));
      kids.push(h('p', { class: 'small muted', style: 'margin:.5rem 0 0' }, 'Newest first, only from what you follow. Scroll to the “caught up” line and you’ve seen it all.'));
    } else {
      kids.push(h('p', { class: 'brief-sum' }, dIcon('check'), h('b', {}, ' You’re all caught up.'), b.firstVisit ? ' Follow a few things and this is where new posts get counted for you.' : ` Nothing new from what you follow since ${sinceLabel(b.since)}.`));
    }
    const extra = [];
    if (b.prompt) extra.push(h('a', { class: 'brief-tile', href: '#/cat/' + b.prompt.category.slug + '?prompt=1' }, dIcon('question'),
      h('span', {}, h('small', {}, `Today’s prompt · ${b.prompt.category.name}`), h('b', {}, b.prompt.text), h('small', { class: 'muted' }, b.prompt.answered ? 'You answered · see what others said' : 'Answer it'))));
    extra.push(h('a', { class: 'brief-tile' + (b.weekReview.ready ? ' ready' : ''), href: '#/week' }, dIcon('calendar'),
      h('span', {}, h('small', {}, b.weekReview.ready ? 'It’s Sunday' : 'This week'), h('b', {}, b.weekReview.ready ? 'Your week in review is ready' : 'Your week so far'), h('small', { class: 'muted' }, 'Private until you share it'))));
    kids.push(h('div', { class: 'brief-tiles' }, extra));
    box.replaceChildren(...kids);
  };
  paint();
  return box;
}
// Wraps a feed renderer: drops the "You're all caught up" line at the person's last-seen point.
function withCaughtUp(render, b) {
  if (!b || b.firstVisit) return render;
  const since = Date.parse(b.since); let placed = false;
  return (p) => {
    const el = render(p);
    const at = Date.parse((p && (p.createdAt || p.publishedAt)) || '');
    if (placed || !at || at > since) return el;
    placed = true;
    const frag = document.createDocumentFragment();
    frag.append(h('div', { class: 'caughtup', role: 'separator', 'aria-label': 'You’re all caught up' },
      h('span', { class: 'cu-line', 'aria-hidden': 'true' }), h('span', { class: 'cu-t' }, dIcon('check'), h('b', {}, 'You’re all caught up'), h('small', {}, `Below: what you saw before ${sinceLabel(b.since)}`)), h('span', { class: 'cu-line', 'aria-hidden': 'true' })), el);
    return frag;
  };
}

// ---------- today's prompt ----------
function answerItem(a, { onChange } = {}) {
  const menu = a.own
    ? h('button', { class: 'link small', type: 'button', onclick: async () => { if (!confirm('Delete your answer?')) return; try { await api('/prompts/answers/' + a.id, { method: 'DELETE' }); toast('Answer deleted'); onChange && onChange(); } catch (e) { toast(e.message); } } }, 'Delete')
    : h('button', { class: 'link small muted', type: 'button', 'aria-label': `Report ${a.user.displayName}'s answer`, onclick: async () => {
      const reason = prompt('What’s wrong with this answer? (optional)'); if (reason === null) return;
      try { await api(`/prompts/answers/${a.id}/report`, { method: 'POST', body: { reason } }); toast('Reported. It’s hidden for you.'); onChange && onChange(); } catch (e) { toast(e.message); }
    } }, 'Report');
  return h('div', { class: 'answer' + (a.own ? ' own' : '') },
    h('div', { class: 'avatar sm' + (a.user.accountType === 'publisher' ? ' pub' : '') }, initial(a.user.displayName)),
    h('div', { class: 'grow' },
      h('div', { class: 'spread' }, h('span', {}, h('a', { class: 't', href: '#/u/' + a.user.username }, a.own ? 'You' : a.user.displayName), a.followed ? h('span', { class: 'small muted' }, ' · you follow') : null, h('span', { class: 'small muted' }, ' · ' + timeAgo(a.createdAt))), menu),
      h('p', { class: 'ans-body' }, a.body)));
}
function promptCard(slug, { compact = false, focus = false, preload = null } = {}) {
  const box = h('section', { class: 'promptcard card' + (compact ? ' compact' : ''), 'aria-label': 'Today’s prompt' }, loading());
  let data = null;
  const draw = () => {
    const d = data; const p = d.prompt;
    const ta = h('textarea', { rows: compact ? '2' : '3', maxlength: '500', placeholder: 'Your answer (500 characters max)', 'aria-label': 'Your answer', id: compact ? null : 'prompt-answer' }, '');
    const count = h('small', { class: 'muted' }, '0/500');
    ta.addEventListener('input', () => { count.textContent = `${ta.value.length}/500`; });
    const err = h('div');
    const form = h('form', { class: 'ans-form', onsubmit: async (e) => {
      e.preventDefault(); err.replaceChildren();
      try { data = await api(`/prompts/${slug}/answers`, { method: 'POST', body: { body: ta.value, key: p.key } }); toast('Answer posted'); draw(); } catch (ex) { if (/ended/.test(ex.message)) { await load(); toast(ex.message); } else err.replaceChildren(errBox(ex)); }
    } }, ta, h('div', { class: 'spread' }, count, h('button', { class: 'btn small accent', type: 'submit' }, d.mine ? 'Update answer' : 'Answer')), err);
    if (d.mine) ta.value = d.mine.body;
    const all = [...d.followed, ...d.everyone];
    const shown = compact ? all.slice(0, 2) : null;
    const lists = compact
      ? (shown.length ? h('div', { class: 'answers' }, shown.map((a) => answerItem(a, { onChange: load }))) : null)
      : h('div', {},
        d.mine ? h('div', { class: 'answers' }, answerItem(d.mine, { onChange: load })) : null,
        sectionHead('From people you follow', h('span', { class: 'small muted' }, 'newest first')),
        d.followed.length ? h('div', { class: 'answers' }, d.followed.map((a) => answerItem(a, { onChange: load }))) : h('p', { class: 'small muted' }, 'No one you follow has answered yet.'),
        sectionHead('Everyone', h('span', { class: 'small muted' }, 'newest first')),
        d.everyone.length ? h('div', { class: 'answers' }, d.everyone.map((a) => answerItem(a, { onChange: load }))) : h('p', { class: 'small muted' }, d.followed.length || d.mine ? 'No other answers yet.' : 'No answers yet. Be the first.'));
    box.replaceChildren(
      h('div', { class: 'kicker' }, dIcon('question'), ` Today’s prompt · ${p.category.name}`),
      h('h3', { class: 'prompt-q' }, p.text),
      compact && d.mine ? h('p', { class: 'small' }, h('b', {}, 'Your answer: '), d.mine.body) : form,
      lists,
      compact ? h('button', { class: 'link small', type: 'button', onclick: () => openPromptSheet(slug) }, all.length ? `See all ${plural(all.length + (d.mine ? 1 : 0), 'answer')}` : (d.mine ? 'See answers' : 'Open')) : null,
      !compact ? h('p', { class: 'small muted' }, 'A new question every day at midnight ET. One answer each; answering again edits it. Answers aren’t ranked.') : null);
    if (focus && !d.mine) setTimeout(() => ta.focus({ preventScroll: false }), 60);
  };
  async function load() { try { data = await api('/prompts/' + slug); draw(); } catch (e) { box.replaceChildren(errBox(e)); } }
  if (preload) { data = preload; draw(); } else load();
  return box;
}
function openPromptSheet(slug) { modal('Today’s prompt', promptCard(slug)); }
// In a topic group chat: a slim strip under the header (kept across header repaints).
function topicPromptStrip(header, c) {
  const slug = c && c.kind === 'group' && c.topic && c.topic.categorySlug;
  let strip = header.__prompt;
  if (!slug) { if (strip) { strip.remove(); header.__prompt = null; } return; }
  if (strip && strip.dataset.slug === slug) { if (!strip.isConnected) header.after(strip); return; }
  if (strip) strip.remove();
  strip = h('div', { class: 'promptstrip', 'data-slug': slug }, h('span', { class: 'small muted' }, 'Loading today’s prompt…'));
  header.__prompt = strip; header.after(strip);
  api('/prompts/' + slug).then((d) => {
    const n = d.followed.length + d.everyone.length + (d.mine ? 1 : 0);
    strip.replaceChildren(h('button', { class: 'ps-btn', type: 'button', onclick: () => openPromptSheet(slug) }, dIcon('question'),
      h('span', { class: 'grow' }, h('small', {}, `Today in ${d.prompt.category.name}`), h('b', {}, d.prompt.text)),
      h('span', { class: 'chip' }, d.mine ? 'Answered' : n ? plural(n, 'answer') : 'Answer')));
  }).catch(() => strip.remove());
}

// ---------- live predictions ----------
function sparkline(series) {
  const max = Math.max(1, ...series);
  const w = 84; const hgt = 22; const step = series.length > 1 ? w / (series.length - 1) : w;
  const pts = series.map((v, i) => `${(i * step).toFixed(1)},${(hgt - (v / max) * (hgt - 2) - 1).toFixed(1)}`).join(' ');
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', `0 0 ${w} ${hgt}`); s.setAttribute('class', 'spark'); s.setAttribute('aria-hidden', 'true');
  const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  pl.setAttribute('points', series.length > 1 ? pts : `0,${hgt - 1} ${w},${hgt - 1}`);
  s.append(pl);
  return s;
}
function moveLabel(t) {
  if (t.rankYesterday === null || t.rankYesterday === undefined) return null;
  const d = t.rankYesterday - t.rank;
  return h('span', { class: 'move' + (d > 0 ? ' up' : d < 0 ? ' down' : ''), title: 'Change since yesterday' }, d > 0 ? `▲${d}` : d < 0 ? `▼${-d}` : '—');
}
function dailyStandingsCard(pre) {
  const box = h('section', { class: 'standings card', 'aria-label': 'Today’s standings' }, loading());
  const paint = (d) => {
    if (d && d.error) { box.replaceChildren(errBox(d.error)); return; }
    const status = (m) => ({ leading: 'Leading', tied: 'Tied for first', behind: `Behind by ${m.behindBy} pts`, quiet: 'No activity yet' }[m.status]);
    const mine = d.mine.length
      ? h('div', { class: 'mypicks' }, h('b', {}, 'How your picks are doing'), d.mine.map((m) => h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, m.topic), h('div', { class: 's' }, `Staked ${m.stake} · #${m.rank} with ${m.score} pts${m.today ? ` · +${m.today} today` : ''}`)),
        h('span', { class: 'chip' + (m.status === 'leading' || m.status === 'tied' ? ' accent' : '') }, status(m)))))
      : h('p', { class: 'small muted' }, d.nextWeekPicks.length ? `Your picks for next week (${d.nextWeekPicks.map((x) => x.name).join(', ')}) start counting Monday.` : 'You have no picks counting this week.');
    if (!d.hasData) {
      box.replaceChildren(h('div', { class: 'kicker' }, 'Today’s standings'), h('h3', {}, 'Nothing has moved yet'),
        h('p', { class: 'small' }, 'There’s no real activity in any topic this week yet, so there are no numbers to show. Standings start moving as people follow, post and like.'), mine);
      return;
    }
    let list;
    box.replaceChildren(
      h('div', { class: 'spread' }, h('div', {}, h('div', { class: 'kicker' }, `Today’s standings · day ${d.week.days.length} of 7`), h('h3', {}, d.activityToday ? `+${d.activityToday} pts across topics today` : 'Quiet so far today')),
        h('span', { class: 'small muted' }, 'updates live')),
      mine,
      list = h('ol', { class: 'stand-list' }, d.standings.map((t, i) => h('li', { class: i >= 5 ? 'extra' : '' },
        h('span', { class: 'rk' }, '#' + t.rank), h('span', { class: 'grow' }, h('b', {}, t.name), h('small', { class: 'muted' }, ` ${t.score} pts${t.today ? ` · +${t.today} today` : ''}${t.saves ? ` · ${t.saves} saves` : ''}`)),
        sparkline(t.series), moveLabel(t)))),
      d.standings.length > 5 ? h('button', { class: 'link small', type: 'button', onclick: (e) => { list.classList.toggle('all'); e.target.textContent = list.classList.contains('all') ? 'Show top 5' : `Show all ${d.standings.length} topics`; } }, `Show all ${d.standings.length} topics`) : null,
      h('p', { class: 'small muted' }, d.formula + '. Real counts only.'));
  };
  if (pre) paint(pre); else api('/predictions/daily').then(paint).catch((e) => box.replaceChildren(errBox(e)));
  return box;
}

// ---------- near you (Beck) in Feed Control ----------
function urlB64ToUint8(b64) { const pad = '='.repeat((4 - (b64.length % 4)) % 4); const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map((c) => c.charCodeAt(0))); }
function nearbyControl(preload) {
  const box = h('div', { class: 'card nearby' }, loading());
  let s = null;
  const draw = () => {
    if (preload && s !== preload) Object.assign(preload, s); // keep a Feed Control repaint current
    const city = h('input', { type: 'text', placeholder: 'City or neighborhood', 'aria-label': 'City or neighborhood', maxlength: '80' });
    const err = h('div');
    const saveCity = h('button', { class: 'btn small', type: 'button', onclick: async () => { err.replaceChildren(); try { s = await api('/daily/location', { method: 'POST', body: { city: city.value } }); toast('Location saved'); draw(); } catch (e) { err.replaceChildren(errBox(e)); } } }, 'Save');
    const useMine = h('button', { class: 'btn small ghost', type: 'button', onclick: () => {
      if (!navigator.geolocation) { toast('Location isn’t available on this device.'); return; }
      useMine.disabled = true;
      navigator.geolocation.getCurrentPosition(async (pos) => {
        try { s = await api('/daily/location', { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude, label: 'Near me' } }); toast('Location saved'); draw(); } catch (e) { toast(e.message); useMine.disabled = false; }
      }, () => { toast('Location permission was declined.'); useMine.disabled = false; }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
    } }, 'Use my location');
    const pushRow = s.push.available && s.on ? switchRow('Also send to this device', 'A push notification, even when Feedessa is closed (if your browser allows it)', s.push.devices > 0, async (v, input) => {
      try {
        if (!v) { s = await api('/push/subscribe', { method: 'DELETE', body: {} }); toast('Push turned off'); return draw(); }
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser can’t receive push notifications. On iPhone, add Feedessa to your Home Screen first.');
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw new Error('Notifications are blocked for Feedessa in this browser.');
        const reg = await navigator.serviceWorker.ready;
        const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(s.push.publicKey) });
        s = await api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } }); toast('Push is on for this device'); draw();
      } catch (e) { input.checked = false; toast(e.message); }
    }) : null;
    box.replaceChildren(
      h('b', {}, 'Near you'), h('span', { class: 'small muted' }, ' · with Beck'),
      switchRow('Tell me when something I follow happens near me', `Posts from people, topics or places you follow, tagged within ${s.radiusKm} km of your saved location. Off unless you turn it on.`, s.on, async (v) => {
        try { s = await api('/daily/nearby', { method: 'PUT', body: { on: v } }); toast(v ? 'Near-you alerts on' : 'Near-you alerts off'); draw(); } catch (e) { toast(e.message); draw(); }
      }),
      h('div', { class: 'small', style: 'margin:.4rem 0' }, s.location ? h('span', {}, 'Your location: ', h('b', {}, s.location.name)) : h('span', { class: 'muted' }, 'No saved location yet. Alerts need one; it stays private to you.')),
      h('div', { class: 'row wrap', style: 'gap:.4rem' }, city, saveCity, useMine), err,
      pushRow,
      h('p', { class: 'small muted', style: 'margin-bottom:0' }, 'Only real locations: the place a post is tagged at, never a guess.'));
  };
  if (preload) { s = preload; draw(); } else api('/daily/nearby').then((r) => { s = r; draw(); }).catch((e) => box.replaceChildren(errBox(e)));
  return box;
}

// ---------- week in review ----------
const WR_LABELS = { saved: 'What you saved', followed: 'What you followed', posted: 'What you posted', answered: 'Prompts you answered', streaks: 'Your streaks', predictions: 'Your predictions' };
function shareLink(url, text) {
  const full = location.origin + url;
  const fallback = () => {
    let m;
    const copy = h('button', { class: 'btn block', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(full); toast('Link copied'); m.close(); } catch { toast('Copy: ' + full); } } }, 'Copy link');
    m = modal('Share', h('div', { class: 'share-sheet' }, copy,
      h('a', { class: 'btn block ghost', href: 'sms:&body=' + encodeURIComponent(text + ' ' + full) }, 'Text it (iMessage)'),
      h('a', { class: 'btn block ghost', href: 'mailto:?subject=' + encodeURIComponent('My week on Feedessa') + '&body=' + encodeURIComponent(text + '\n' + full) }, 'Email')));
  };
  if (navigator.share) { navigator.share({ title: 'My week on Feedessa', text, url: full }).catch((e) => { if (e && e.name === 'AbortError') return; fallback(); }); return; }
  fallback();
}
async function weekReviewPage(params) {
  const view = h('div', { class: 'weekreview' }, loading());
  shell(view, 'profile');
  const which = params.query.w === 'previous' || params.query.w === 'current' ? params.query.w : '';
  const render = () => { if (view.isConnected) weekReviewPage(params); };
  try {
    const r = await api('/daily/week' + (which ? '?week=' + which : ''));
    const weekParam = r.week === r.weeks.current ? 'current' : r.week === r.weeks.previous ? 'previous' : r.week;
    const range = (() => { const a = new Date(r.week + 'T12:00:00'); const b = new Date(a.getTime() + 6 * 864e5); const f = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); return `${f(a)} – ${f(b)}`; })();
    const row = (key, big, sub) => h('div', { class: 'wr-row' }, h('span', { class: 'wr-l' }, WR_LABELS[key]), h('b', { class: 'wr-n' }, big), h('span', { class: 'wr-s' }, sub));
    const rows = [
      row('saved', String(r.saved.total), r.saved.total ? r.saved.topics.join(' · ') || 'saved posts' : 'Nothing saved'),
      row('followed', String(r.followed.total), r.followed.total ? r.followed.byType.map((x) => `${x.count} ${x.label}${x.names.length ? ' (' + x.names.join(', ') + ')' : ''}`).join(' · ') : 'No new follows'),
      row('posted', String(r.posted.posts), r.posted.posts ? `${r.posted.topics.join(' · ')}${r.posted.likesReceived ? ` · ${plural(r.posted.likesReceived, 'like')}` : ''}${r.posted.commentsReceived ? ` · ${plural(r.posted.commentsReceived, 'comment')}` : ''}` : 'No posts'),
      row('answered', String(r.answered.total), r.answered.total ? r.answered.topics.join(' · ') : 'No prompts answered'),
      row('streaks', `${r.streaks.current}d`, `${r.streaks.daysThisWeek} of 7 days checked in · best ${r.streaks.best}d${r.streaks.chatStreaks ? ` · ${plural(r.streaks.chatStreaks, 'chat')} on a streak` : ''}`),
      row('predictions', String(r.predictions.picks.length), r.predictions.picks.length ? r.predictions.picks.map((p) => `${p.topic}: ${p.result === 'open' ? 'still open' : p.result}`).join(' · ') + (r.predictions.net !== null ? ` · net ${r.predictions.net > 0 ? '+' : ''}${r.predictions.net} pts` : '') : (r.predictions.nextWeek && r.predictions.nextWeek.length ? `None counting this week · picked for next week: ${r.predictions.nextWeek.map((x) => x.topic).join(', ')}` : 'No picks')),
    ];
    const shareBtn = h('button', { class: 'btn accent', type: 'button', onclick: () => openShare() }, icon('share'), r.share ? ' Share again' : ' Share…');
    view.replaceChildren(
      h('p', { class: 'small' }, h('a', { href: '#/profile' }, '← Profile')),
      h('div', { class: 'segtabs', role: 'tablist' },
        h('a', { role: 'tab', class: weekParam === 'current' ? 'on' : '', href: '#/week?w=current', 'aria-selected': String(weekParam === 'current') }, 'This week'),
        h('a', { role: 'tab', class: weekParam === 'previous' ? 'on' : '', href: '#/week?w=previous', 'aria-selected': String(weekParam === 'previous') }, 'Last week')),
      h('section', { class: 'wr-card card', 'aria-label': 'Week in review' },
        h('div', { class: 'kicker' }, `Your week in review · ${range}`),
        h('h1', {}, r.inProgress ? 'Your week so far' : 'Your week'),
        r.empty ? h('p', { class: 'muted' }, 'A quiet week: nothing saved, followed, posted or answered. That’s fine. This card only ever shows what really happened.') : null,
        rows,
        h('p', { class: 'small muted' }, r.inProgress ? 'This week ends Monday 12:00 AM ET. Every Sunday your card is ready to share.' : 'Monday to Sunday, ET.')),
      h('div', { class: 'row wrap', style: 'gap:.5rem;margin-top:.8rem' }, shareBtn,
        h('a', { class: 'btn ghost', href: `/api/daily/week/image?week=${encodeURIComponent(weekParam)}`, download: `feedessa-week-${r.week}.png` }, 'Save image')),
      r.share ? h('div', { class: 'card', style: 'margin-top:.8rem' }, h('b', {}, 'Shared'), h('p', { class: 'small' }, 'Anyone with the link sees only: ', r.share.sections ? Object.keys(r.share.sections).filter((k) => r.share.sections[k]).map((k) => WR_LABELS[k].toLowerCase()).join(', ') : '', '.'),
        h('div', { class: 'row wrap', style: 'gap:.5rem' }, h('a', { class: 'btn small ghost', href: r.share.url, target: '_blank', rel: 'noopener' }, 'Open link'),
          h('button', { class: 'btn small danger', type: 'button', onclick: async () => { try { await api('/daily/week/share', { method: 'DELETE', body: { week: weekParam } }); toast('Stopped sharing. The old link no longer works.'); render(); } catch (e) { toast(e.message); } } }, 'Stop sharing')))
        : h('p', { class: 'small muted', style: 'margin-top:.8rem' }, 'Private: nobody else can see this card until you share it, and you choose exactly what goes on it.'));
    function openShare() {
      const picks = Object.fromEntries(r.sectionKeys.map((k) => [k, r.share && r.share.sections ? !!r.share.sections[k] : !['answered', 'predictions'].includes(k)]));
      const preview = h('img', { class: 'wr-preview', alt: 'Preview of the card you are sharing', width: '1200', height: '630' });
      const refresh = () => { preview.src = `/api/daily/week/image?week=${encodeURIComponent(weekParam)}&sections=${Object.keys(picks).filter((k) => picks[k]).join(',')}`; };
      const err = h('div');
      const boxes = r.sectionKeys.map((k) => h('label', { class: 'checkrow' }, h('input', { type: 'checkbox', checked: picks[k], onchange: (e) => { picks[k] = e.target.checked; refresh(); } }), h('span', {}, WR_LABELS[k])));
      const go2 = async (mode) => {
        err.replaceChildren();
        if (!Object.values(picks).some(Boolean)) { err.replaceChildren(errBox(new Error('Choose at least one thing to share.'))); return; }
        try {
          if (mode === 'image') {
            const blob = await (await fetch(preview.src, { credentials: 'same-origin' })).blob();
            const file = new File([blob], `feedessa-week-${r.week}.png`, { type: 'image/png' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'My week on Feedessa' }); m.close(); return; }
            const a = h('a', { href: URL.createObjectURL(blob), download: file.name }); document.body.append(a); a.click(); a.remove(); toast('Image saved'); m.close(); return;
          }
          const s = await api('/daily/week/share', { method: 'POST', body: { week: weekParam, sections: picks } });
          m.close(); render();
          shareLink(s.url, 'My week on Feedessa');
        } catch (e) { if (e && e.name === 'AbortError') return; err.replaceChildren(errBox(e)); }
      };
      const m = modal('Share your week', h('div', {},
        h('p', { class: 'small' }, 'Pick what goes on the card. Nothing else is shared, and people you follow are only counted, never named.'),
        h('div', { class: 'wr-picks' }, boxes), preview, err,
        h('button', { class: 'btn accent block', type: 'button', onclick: () => go2('link') }, 'Share link (iMessage, anywhere)'),
        h('button', { class: 'btn ghost block', type: 'button', style: 'margin-top:.4rem', onclick: () => go2('image') }, 'Share image only')));
      refresh();
    }
  } catch (e) { view.replaceChildren(errBox(e)); }
}
