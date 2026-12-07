'use strict';
// ---- Showcase layer: illustrations, rich empty states and clearly-labelled interactive PREVIEWS ----
// Nothing in this file talks to the server or creates data. Every mock card is wrapped in a "Preview" label and
// uses role names ("A baker"), never people names, so nothing pretends to be real activity.
const SVGNS = 'http://www.w3.org/2000/svg';
const CAT10 = ['Technology and innovation', 'Business and entrepreneurship', 'Food and hospitality', 'Entertainment and culture', 'Sports and fitness', 'Travel and experiences', 'Fashion and beauty', 'News and current events', 'Education and creativity', 'Lifestyle and everyday interests'];
const prefersReduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

// ---------- illustrations (static, original line-art in the brand palette) ----------
const SPIRAL = 'M120 80m0 0a3 3 0 0 1 6 0a8 8 0 0 1-16 0a13 13 0 0 1 26 0a18 18 0 0 1-36 0a23 23 0 0 1 46 0';
const ART = {
  feed: `<rect class="gd" x="52" y="22" width="136" height="112" rx="14" transform="rotate(-5 120 80)"/><rect class="gd" x="52" y="22" width="136" height="112" rx="14" transform="rotate(4 120 80)"/>
    <rect class="cf gs" x="46" y="18" width="148" height="124" rx="14"/><circle class="kf" cx="68" cy="40" r="9"/><rect class="ln" x="84" y="33" width="64" height="5" rx="2.5"/><rect class="ln s" x="84" y="43" width="40" height="4" rx="2"/>
    <path class="gs sp" d="${SPIRAL}" transform="translate(0 6)"/><rect class="ln" x="64" y="118" width="112" height="5" rx="2.5"/>`,
  discover: `<circle class="gd" cx="120" cy="80" r="62"/><circle class="cf gs" cx="120" cy="80" r="44"/><path class="kf" d="M146 54l-14 36-36 14 14-36z"/><circle class="gf" cx="120" cy="80" r="4"/>
    <circle class="gf" cx="58" cy="52" r="5"/><circle class="gf o" cx="188" cy="104" r="5"/><circle class="gf o" cx="170" cy="30" r="4"/><circle class="kf o" cx="62" cy="116" r="4"/>`,
  search: `<rect class="cf gs" x="30" y="30" width="180" height="40" rx="20"/><circle class="gs" cx="62" cy="50" r="9"/><path class="gs" d="M69 57l8 8"/><rect class="ln" x="90" y="46" width="70" height="6" rx="3"/>
    <rect class="cf gd" x="46" y="86" width="148" height="22" rx="11"/><rect class="cf gd" x="46" y="116" width="148" height="22" rx="11"/><circle class="gf" cx="60" cy="97" r="4"/><circle class="gf" cx="60" cy="127" r="4"/>`,
  people: `<circle class="kf" cx="82" cy="70" r="26"/><circle class="gf" cx="120" cy="64" r="30"/><circle class="kf o2" cx="158" cy="70" r="26"/><path class="cs" d="M72 70h20M82 60v20" /><circle class="gd cfl" cx="120" cy="64" r="12"/>
    <rect class="cf gs" x="64" y="108" width="112" height="28" rx="14"/><text x="120" y="127" text-anchor="middle" class="tx">Follow</text>`,
  bookmark: `<path class="cf gs" d="M92 22h56v110l-28-20-28 20z"/><path class="gf" d="M108 22h24v34l-12-8-12 8z"/><rect class="cf gd" x="26" y="48" width="48" height="60" rx="8"/><rect class="cf gd" x="166" y="48" width="48" height="60" rx="8"/>`,
  gallery: `<rect class="cf gs" x="28" y="26" width="52" height="52" rx="8"/><rect class="kf" x="94" y="26" width="52" height="52" rx="8"/><rect class="cf gs" x="160" y="26" width="52" height="52" rx="8"/><rect class="gf" x="28" y="90" width="52" height="52" rx="8"/><rect class="cf gs" x="94" y="90" width="52" height="52" rx="8"/><rect class="kf" x="160" y="90" width="52" height="52" rx="8"/>
    <circle class="gf" cx="46" cy="44" r="6"/><path class="gs" d="M28 70l16-14 14 10 10-8 12 12"/><path class="cs" d="M94 126l16-18 14 12 10-8 12 14"/><circle class="cs2" cx="186" cy="116" r="12"/>`,
  center: `<circle class="gd" cx="120" cy="80" r="70"/><circle class="gd" cx="120" cy="80" r="48"/><circle class="gs cf" cx="120" cy="80" r="26"/><circle class="gf" cx="120" cy="80" r="9"/>
    <circle class="kf" cx="64" cy="70" r="6"/><circle class="kf" cx="166" cy="48" r="6"/><circle class="gf" cx="178" cy="108" r="6"/><circle class="kf" cx="100" cy="132" r="5"/>`,
  becka: `<circle class="gf" cx="78" cy="84" r="34"/><g transform="translate(78 84) scale(1.45) translate(-24 -24)" fill="none" style="stroke:var(--on-accent)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M19.6 13.4c0-6 8.8-6 8.8 0"/><path d="M15.2 13.6h17.6l-2.6 4.2H17.8z" style="fill:var(--on-accent)"/><path d="M17.4 17.8h13.2v14.4H17.4z"/><path d="M15 32.2h18l1.6 3.8H13.4z" style="fill:var(--on-accent)"/><path d="M24 20.8c2.5 2.8 3.1 4.7 1.5 6.6-.8 1-2.2 1-3 0-1.6-1.9-1-3.8 1.5-6.6z" style="fill:var(--on-accent)" stroke="none"/></g><path class="cf gs" d="M126 36h84a10 10 0 0 1 10 10v44a10 10 0 0 1-10 10h-62l-22 16v-16a10 10 0 0 1-10-10V46a10 10 0 0 1 10-10z" />
    <rect class="ln" x="138" y="54" width="56" height="5" rx="2.5"/><rect class="ln s" x="138" y="66" width="38" height="4" rx="2"/><rect class="gf" x="138" y="78" width="36" height="16" rx="8"/>`,
  camera: `<path class="gs" d="M40 54V36h18M200 54V36h-18M40 108v18h18M200 108v18h-18"/><rect class="cf gs" x="76" y="52" width="88" height="58" rx="10"/><circle class="gs" cx="120" cy="81" r="17"/><circle class="gf" cx="120" cy="81" r="7"/><path class="gs" d="M96 52l6-10h36l6 10"/>
    <rect class="gf" x="30" y="132" width="52" height="16" rx="8"/><rect class="kf" x="94" y="132" width="52" height="16" rx="8"/><rect class="cf gs" x="158" y="132" width="52" height="16" rx="8"/>`,
  bell: `<path class="cf gs" d="M80 108V78a40 40 0 0 1 80 0v30l12 14H68z"/><path class="gs" d="M108 130a12 12 0 0 0 24 0"/><circle class="gf" cx="158" cy="44" r="9"/>`,
  sliders: `<path class="gs" d="M40 46h160M40 80h160M40 114h160"/><circle class="gf" cx="150" cy="46" r="11"/><circle class="kf" cx="92" cy="80" r="11"/><circle class="gf" cx="168" cy="114" r="11"/>`,
  profile: `<circle class="kf" cx="120" cy="56" r="28"/><path class="gs cfl" d="M62 140c0-30 26-46 58-46s58 16 58 46z"/><circle class="gd" cx="120" cy="56" r="36"/>`,
};
function art(name, { label = '', compact = false } = {}) {
  const wrap = h('div', { class: 'art' + (compact ? ' compact' : '') });
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 240 160');
  if (label) { s.setAttribute('role', 'img'); s.setAttribute('aria-label', label); } else s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ART[name] || ''; // static strings only
  wrap.append(s);
  return wrap;
}
// The hero animation: only the amethyst sources pass the gate. Grey ones stop at it.
function gateArt() {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 360 290'); s.setAttribute('role', 'img');
  s.setAttribute('aria-label', 'Illustration: three sources you follow send posts into your feed. Three you do not follow are stopped at the gate.');
  const ys = [66, 145, 224]; const greys = [105, 184, 263];
  s.innerHTML = `
    <rect class="gt-phone" x="226" y="30" width="116" height="232" rx="22"/><rect x="262" y="38" width="44" height="5" rx="2.5" class="gt-notch"/>
    ${ys.map((y, i) => `<rect class="gt-card" x="238" y="${y - 24 + (i === 0 ? 8 : 0)}" width="92" height="${i === 0 ? 42 : 48}" rx="10"/><rect class="gt-ln" x="248" y="${y - 12 + (i === 0 ? 8 : 0)}" width="50" height="5" rx="2.5"/><rect class="gt-ln s" x="248" y="${y - 2 + (i === 0 ? 8 : 0)}" width="70" height="4" rx="2"/>`).join('')}
    ${ys.map((y, i) => `<path class="gt-flow d${i}" d="M52 ${y}H236"/><circle class="gt-node" cx="36" cy="${y}" r="15"/><path class="gt-tick" d="M29 ${y}l5 5 9-10"/>`).join('')}
    ${greys.map((y) => `<path class="gt-block" d="M50 ${y}H168"/><circle class="gt-grey" cx="36" cy="${y}" r="12"/><path class="gt-x" d="M174 ${y - 6}l12 12m0-12l-12 12"/>`).join('')}
    <g class="gt-gate"><rect x="194" y="30" width="6" height="22" rx="3"/><rect x="194" y="82" width="6" height="42" rx="3"/><rect x="194" y="160" width="6" height="42" rx="3"/><rect x="194" y="238" width="6" height="24" rx="3"/></g>
    <text class="gt-cap" x="36" y="22">You follow</text><text class="gt-cap g" x="36" y="284">Everything else</text><text class="gt-cap" x="284" y="282" text-anchor="middle">Your feed</text>`;
  const w = h('div', { class: 'gate-art' }); w.append(s); return w;
}

// ---------- "Preview" wrapper + mock building blocks ----------
function pvTag(text = 'Preview') { return h('span', { class: 'pv-tag' }, h('i', { 'aria-hidden': 'true' }), text, h('span', { class: 'sr' }, ' — sample content, not real activity')); }
function pv(children, { note, cls = '' } = {}) {
  return h('div', { class: 'pv ' + cls }, pvTag(), h('div', { class: 'pv-body' }, children), note && h('p', { class: 'pv-note' }, note));
}
const THUMBS = { loaf: ['#ff7b5c', '#f5a60b'], rain: ['#1d5fd6', '#0b7f8c'], stage: ['#8b47d6', '#d11f68'], plate: ['#d11f68', '#ff7b5c'], wing: ['#0a7a47', '#a8cf3f'], news: ['#8c1c26', '#2b2c93'] };
function thumb(kind) {
  const [a, b] = THUMBS[kind] || THUMBS.loaf;
  const t = h('div', { class: 'mthumb', 'aria-hidden': 'true', style: `background:linear-gradient(135deg,${a},${b})` });
  const s = document.createElementNS(SVGNS, 'svg'); s.setAttribute('viewBox', '0 0 100 40'); s.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  s.innerHTML = '<circle cx="78" cy="14" r="9" fill="rgba(236,236,238,.85)"/><path d="M0 40L26 18l16 12 22-20 36 30z" fill="rgba(15,15,17,.45)"/>';
  t.append(s); return t;
}
// A mock post. Class is .mpost (never .post) so it can't be mistaken for, or counted as, a real post.
function mpost({ role, text, tag, why, ago = '', kind = 'loaf', filler = '', rank = '' }) {
  const like = h('button', { type: 'button', 'aria-pressed': 'false', class: 'mlike' }, icon('heart'), h('span', {}, 'Like'));
  like.addEventListener('click', () => { const on = like.getAttribute('aria-pressed') !== 'true'; like.setAttribute('aria-pressed', String(on)); like.classList.toggle('on', on); like.lastChild.textContent = on ? 'Liked' : 'Like'; });
  const save = h('button', { type: 'button', 'aria-pressed': 'false', class: 'msave' }, icon('bookmark'), h('span', {}, 'Save'));
  save.addEventListener('click', () => { const on = save.getAttribute('aria-pressed') !== 'true'; save.setAttribute('aria-pressed', String(on)); save.classList.toggle('on', on); save.lastChild.textContent = on ? 'Saved' : 'Save'; });
  return h('article', { class: 'mpost' + (filler ? ' filler' : '') },
    h('div', { class: 'mhead' }, h('div', { class: 'mav', 'aria-hidden': 'true' }, filler ? '?' : role[0].toUpperCase()), h('div', { class: 'grow' }, h('b', {}, role), h('div', { class: 'small muted' }, (filler ? filler : 'Sample source') + (ago ? ' · ' + ago : ''))), rank && h('span', { class: 'rank' }, rank)),
    h('div', { class: 'mbody' }, text), thumb(kind),
    h('div', { class: 'mtags' }, h('span', { class: 'chip accent' }, tag)),
    why && h('div', { class: 'mwhy' }, why),
    !filler && h('div', { class: 'mact' }, like, save));
}

// ---------- the interactive "only what you follow" preview ----------
const DEMO_SOURCES = [
  { id: 'baker', role: 'A home baker', text: 'Today’s loaf, scored and proofed overnight.', tag: 'Food and hospitality', ago: '4m', kind: 'loaf' },
  { id: 'photog', role: 'A street photographer', text: 'Rain on the avenue, 6:42 a.m.', tag: 'Entertainment and culture', ago: '11m', kind: 'rain' },
  { id: 'jazz', role: 'A jazz club', text: 'Doors are open for the late set tonight.', tag: 'Entertainment and culture', ago: '26m', kind: 'stage' },
  { id: 'chef', role: 'A chef', text: 'The duck confit, plated.', tag: 'Food and hospitality', ago: '1h', kind: 'plate' },
  { id: 'museum', role: 'A museum', text: 'A new wing opens on Saturday.', tag: 'Travel and experiences', ago: '3h', kind: 'wing' },
  { id: 'news', role: 'A local news outlet', text: 'Council votes on the bike-lane plan.', tag: 'News and current events', ago: '5h', kind: 'news' },
];
const DEMO_FILLER = [
  { role: 'Suggested for you', text: 'A creator you never chose, because it keeps you here.', tag: 'Suggested', filler: 'You didn’t follow this', kind: 'stage', rank: '#1 by engagement' },
  { role: 'Trending now', text: 'Ten things everyone is arguing about this minute.', tag: 'Trending', filler: 'You didn’t follow this', kind: 'news', rank: '#2 by engagement' },
  { role: 'Sponsored', text: 'A product that followed you across the internet.', tag: 'Ad', filler: 'You didn’t follow this', kind: 'plate', rank: '#3 by engagement' },
];
function followDemo({ compact = false } = {}) {
  const followed = new Set(); let mode = 'feedessa';
  const seg = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Compare feeds' });
  const chips = h('div', { class: 'srcs' });
  const out = h('div', { class: 'demo-feed', 'aria-live': 'polite' });
  const caption = h('p', { class: 'demo-cap' });
  const paint = () => {
    seg.replaceChildren(...[['feedessa', 'Feedessa'], ['typical', 'A typical feed']].map(([k, l]) => h('button', { type: 'button', role: 'tab', class: mode === k ? 'active' : '', 'aria-selected': String(mode === k), onclick: () => { mode = k; paint(); } }, l)));
    chips.classList.toggle('dim', mode === 'typical');
    chips.replaceChildren(...DEMO_SOURCES.map((s) => {
      const on = followed.has(s.id);
      return h('button', { type: 'button', class: 'src-chip' + (on ? ' on' : ''), 'aria-pressed': String(on), disabled: mode === 'typical', onclick: () => { on ? followed.delete(s.id) : followed.add(s.id); paint(); } },
        h('span', { class: 'src-dot', 'aria-hidden': 'true' }, on ? '✓' : '+'), s.role.replace(/^An? /, ''));
    }));
    if (mode === 'feedessa') {
      const mine = DEMO_SOURCES.filter((s) => followed.has(s.id));
      out.replaceChildren(...(mine.length
        ? mine.map((s) => mpost({ ...s, why: 'Why you see this: you follow ' + s.role.toLowerCase() }))
        : [h('div', { class: 'demo-empty' }, art('feed', { compact: true }), h('b', {}, 'Nothing yet — and that’s the point.'), h('span', {}, 'Tap a source above to follow it. Only its posts will ever appear here.'))]));
      caption.textContent = followed.size ? `${plural(followed.size, 'source')} followed → ${plural(mine.length, 'post')} shown, newest first. Nothing you didn’t choose.` : 'Your feed starts empty and fills only from what you follow.';
    } else {
      const mix = [DEMO_FILLER[0], DEMO_SOURCES[0], DEMO_FILLER[1], DEMO_SOURCES[2], DEMO_FILLER[2]];
      out.replaceChildren(...mix.map((m, i) => mpost(m.filler ? m : { ...m, rank: '#' + (i + 1) + ' by engagement', why: '' })));
      caption.textContent = 'Ranked by what keeps you scrolling. Filler is injected, order is hidden, and the rules aren’t yours.';
    }
  };
  paint();
  return pv(h('div', { class: 'demo' + (compact ? ' compact' : '') }, seg, h('div', { class: 'demo-lbl' }, 'Tap to follow six sample sources'), chips, out, caption), {});
}

// ---------- rich empty states ----------
// opts: art, title, body, steps[], actions[{label,href|onclick,kind}], peek (a Preview node), compact
function richEmpty({ art: artName, title, body, steps, actions, peek, compact = false }) {
  const btn = (a) => (a.href ? h('a', { class: 'btn ' + (a.kind || 'accent') + (compact ? ' small' : ''), href: a.href }, a.label) : h('button', { class: 'btn ' + (a.kind || 'accent') + (compact ? ' small' : ''), type: 'button', onclick: a.onclick }, a.label));
  return h('section', { class: 'rempty' + (compact ? ' compact' : '') },
    artName && art(artName, { compact }), h('h3', {}, title), body && h('p', { class: 'rbody' }, body),
    steps && h('ol', { class: 'rsteps' }, steps.map((s) => h('li', {}, s))),
    peek, actions && h('div', { class: 'ractions' }, actions.map(btn)));
}
const TOUR_LINK = { label: 'Take the 60-second tour', href: '#/tour', kind: 'ghost' };

function miniPeekFeed() {
  return pv(mpost({ role: 'A creator you follow', text: 'This is how a post will look — and why it’s here.', tag: 'Your category', ago: 'just now', kind: 'loaf', why: 'Why you see this: you follow this creator' }), { note: 'Sample card. Your real posts appear in this space, newest first.' });
}
function peekGallery() {
  return pv(h('div', { class: 'peek-grid', 'aria-hidden': 'true' }, [0, 1, 2, 3, 4, 5].map((i) => h('i', { class: 'k' + i }))), { note: 'Placeholders. Every capture you post lands here, tagged for subject, place and category.' });
}
function peekCenter() {
  return pv(h('div', { class: 'peek-center' },
    h('div', { class: 'crumbs' }, 'Main attraction ', h('b', {}, 'A sample exhibit'), h('span', { class: 'muted' }, ' — part of A sample museum › A sample city')),
    h('ul', { class: 'thread' }, ['First capture of the exhibit', 'Another angle, later that day', 'A friend’s capture (only if you follow them)'].map((t, i) => h('li', {}, h('i', { 'aria-hidden': 'true' }), t)))),
  { note: 'How a thread grows: same main attraction, one widening thread — still only from sources you follow.' });
}
