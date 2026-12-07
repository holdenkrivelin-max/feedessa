'use strict';
// ---- Feed the Feed, Digital Tag products, QR digital tags, small-business places ----
// Discovery only: every page here proposes; a follow happens only when the person taps Follow.
const ffQs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
function openFtf(params) { go('#/ftf?' + ffQs(params)); }

// ---------- where (for nearby places) ----------
const FF_WHERE_KEY = 'ff.where';
function ffWhere() { try { return JSON.parse(sessionStorage.getItem(FF_WHERE_KEY) || 'null'); } catch { return null; } }
function ffSetWhere(w) { try { if (w) sessionStorage.setItem(FF_WHERE_KEY, JSON.stringify(w)); else sessionStorage.removeItem(FF_WHERE_KEY); } catch { /* private mode */ } }
const ffWhereQs = (w) => (w ? (Number.isFinite(w.lat) ? { lat: w.lat, lng: w.lng, label: w.label || '' } : { city: w.city }) : {});
// Browser-side city geocode (the server's map services are sometimes blocked from the host).
async function ffGeocodeInBrowser(q) {
  try {
    const j = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?' + new URLSearchParams({ name: q, count: '1', language: 'en', format: 'json' }))).json();
    const r = j && j.results && j.results[0];
    if (r && Number.isFinite(r.latitude)) return { lat: +r.latitude.toFixed(4), lng: +r.longitude.toFixed(4), label: r.name };
  } catch { /* fall through */ }
  try {
    const j = await (await fetch('https://photon.komoot.io/api/?' + new URLSearchParams({ q, limit: '1', lang: 'en' }))).json();
    const f = j && j.features && j.features[0];
    if (f) return { lat: +f.geometry.coordinates[1].toFixed(4), lng: +f.geometry.coordinates[0].toFixed(4), label: f.properties.name || q };
  } catch { /* none */ }
  return null;
}
function whereBar(current, onChange, { label = 'Places near' } = {}) {
  const city = h('input', { type: 'text', placeholder: 'City or neighborhood', 'aria-label': 'City for nearby places', maxlength: '80', value: current && current.city ? current.city : '' });
  const status = h('span', { class: 'small muted ff-where-now' }, current ? (current.label || current.city || 'your location') : 'not set');
  const loc = h('button', { type: 'button', class: 'btn small ghost' }, '📍 Use my location');
  loc.addEventListener('click', () => {
    if (!navigator.geolocation) return toast('This device can’t share its location.');
    loc.disabled = true;
    navigator.geolocation.getCurrentPosition((pos) => { loc.disabled = false; const w = { lat: +pos.coords.latitude.toFixed(5), lng: +pos.coords.longitude.toFixed(5), label: 'where you are' }; ffSetWhere(w); onChange(w); },
      () => { loc.disabled = false; toast('Location not shared.'); }, { timeout: 8000, maximumAge: 60000 });
  });
  const form = h('form', { class: 'ff-where-form', onsubmit: (e) => { e.preventDefault(); const v = city.value.trim(); if (!v) return; const w = { city: v }; ffSetWhere(w); onChange(w); } }, city, h('button', { class: 'btn small', type: 'submit' }, 'Go'));
  return h('div', { class: 'ff-where' }, h('div', { class: 'small' }, h('b', {}, label + ': '), status), h('div', { class: 'row wrap' }, loc, form));
}

// ---------- follow buttons ----------
function ffToggle(label, following, doIt) {
  let state = !!following; let busy = false;
  const b = h('button', { type: 'button', class: 'btn small' });
  const paint = () => { b.textContent = state ? 'Following ✓' : label; b.className = 'btn small ' + (state ? 'ghost' : 'accent'); b.setAttribute('aria-pressed', String(state)); };
  paint();
  b.addEventListener('click', async () => { if (busy) return; busy = true; const was = state; state = !state; paint(); try { await doIt(!was); } catch (e) { state = was; paint(); toast(e.message); } busy = false; });
  return b;
}
const topicFollowBtn = (t) => ffToggle('Follow', t.following, (on) => api('/beck/follow-topic', { method: on ? 'POST' : 'DELETE', body: { topic: t.key } }));
function placeFollowBtn(p) {
  return ffToggle('Follow place', p.following, async (on) => {
    if (on) { const r = await api('/beck/follow-place', { method: 'POST', body: { ref: p.ref } }); p.centerId = r.center.id; toast(`Following ${p.name} — its posts will reach your feed`); }
    else if (p.centerId) await api('/follows', { method: 'DELETE', body: { type: 'center', id: p.centerId } });
  });
}

// ---------- shared pieces ----------
const ffSection = (title, why, ...kids) => h('section', { class: 'ff-sec' }, h('h2', { class: 'ff-h' }, title), why && h('p', { class: 'ff-why' }, h('b', {}, 'Why this is related: '), why), ...kids);
const ffEmpty = (text) => h('p', { class: 'ff-empty small muted' }, text);
function ffRow({ title, sub, why, href, right, lead }) {
  return h('div', { class: 'ff-row' }, lead || null,
    h('div', { class: 'grow' }, href ? h('a', { href, class: 'ff-row-t' }, title) : h('b', { class: 'ff-row-t' }, title), sub && h('div', { class: 'small muted' }, sub), why && h('div', { class: 'ff-row-why' }, why)),
    right || null);
}
// Feed the Feed / digital-tag shares go through the one Share component (share.js): same sheet, same ?ref= attribution.
function ffShare({ url, title, text }) { feShare({ url, title, text }); }
function showQr(title, svgUrl, linkUrl, caption) {
  const full = linkUrl.startsWith('http') ? linkUrl : location.origin + linkUrl;
  modal(title, h('div', { class: 'ff-qr-sheet' },
    h('div', { class: 'ff-qr-box' }, h('img', { src: svgUrl, width: '240', height: '240', alt: 'QR code for ' + full })),
    h('p', { class: 'small muted center' }, caption || 'Anyone can scan this with a phone camera to open it.'),
    h('p', { class: 'center small ff-qr-url' }, full),
    h('div', { class: 'row wrap', style: 'justify-content:center' },
      h('button', { class: 'btn small', type: 'button', onclick: () => ffShare({ url: full, title: 'Feedessa', text: title }) }, 'Share link'),
      h('a', { class: 'btn small ghost', href: svgUrl, download: 'feedessa-tag.svg' }, 'Download QR'))));
}

// ---------- places: fair carousel + list ----------
function placesBlock(pd, { onWhere, title = 'Places nearby', emptyHint } = {}) {
  const box = h('div', { class: 'ff-places' });
  if (!pd) return box;
  if (onWhere) box.append(whereBar(ffWhere(), onWhere));
  if (!pd.places || !pd.places.length) {
    box.append(h('div', { class: 'ff-empty card small' }, pd.message || emptyHint || 'No matching places found nearby on OpenStreetMap.'));
    return box;
  }
  let mode = 'cards';
  const toggle = h('div', { class: 'ff-seg', role: 'tablist', 'aria-label': 'Places view' });
  const body = h('div');
  const paintToggle = () => toggle.replaceChildren(['cards', 'list'].map((k) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === k), class: mode === k ? 'on' : '', onclick: () => { mode = k; paintToggle(); paint(); } }, k === 'cards' ? 'One at a time' : 'List')));
  const card = (p, i) => h('article', { class: 'ff-pcard', 'data-ref': p.ref, 'aria-label': `${i + 1} of ${pd.places.length}: ${p.name}` },
    h('div', { class: 'ff-pcard-top' }, h('span', { class: 'chip' }, p.band), h('span', { class: 'small muted' }, `${i + 1} / ${pd.places.length}`)),
    h('h3', {}, p.name),
    h('div', { class: 'small muted' }, [p.kind, p.cuisine, p.distanceLabel].filter(Boolean).join(' · ')),
    h('div', { class: 'row wrap ff-badges' }, p.independent && h('span', { class: 'chip', title: 'OpenStreetMap lists no brand or operator for this place' }, 'Independent'), p.claimed && h('span', { class: 'chip accent' }, 'Run by the owner')),
    p.description && h('p', { class: 'small' }, p.description),
    p.address && h('div', { class: 'small muted' }, p.address), p.hours && h('div', { class: 'small muted' }, '🕒 ' + p.hours),
    h('p', { class: 'ff-row-why' }, p.why),
    h('div', { class: 'row wrap' }, placeFollowBtn(p),
      p.centerId && h('a', { class: 'btn small ghost', href: '#/center/' + p.centerId }, 'Open place'),
      p.website && h('a', { class: 'btn small ghost', href: p.website, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'Website'),
      !p.claimed && h('button', { type: 'button', class: 'link small', onclick: () => claimPlace({ ref: p.ref, name: p.name }) }, 'Own this place? Claim it')));
  function paint() {
    if (mode === 'list') {
      body.replaceChildren(h('div', { class: 'list ff-plist' }, pd.places.map((p) => ffRow({ title: p.name, href: p.centerId ? '#/center/' + p.centerId : null,
        sub: [p.band, p.kind, p.distanceLabel, p.independent ? 'Independent' : '', p.claimed ? 'Run by the owner' : ''].filter(Boolean).join(' · '), right: placeFollowBtn(p) }))));
      return;
    }
    const track = h('div', { class: 'ff-track', tabindex: '0', 'aria-roledescription': 'carousel', 'aria-label': title }, pd.places.map(card));
    const prev = h('button', { type: 'button', class: 'iconbtn ff-nav', 'aria-label': 'Previous place', onclick: () => track.scrollBy({ left: -track.clientWidth, behavior: 'smooth' }) }, '‹');
    const next = h('button', { type: 'button', class: 'iconbtn ff-nav', 'aria-label': 'Next place', onclick: () => track.scrollBy({ left: track.clientWidth, behavior: 'smooth' }) }, '›');
    track.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') next.click(); if (e.key === 'ArrowLeft') prev.click(); });
    body.replaceChildren(h('div', { class: 'ff-carousel' }, prev, track, next), h('p', { class: 'small muted center' }, 'Swipe to slide through places one at a time.'));
  }
  paintToggle(); paint();
  box.append(h('div', { class: 'row ff-places-head' }, h('span', { class: 'small muted grow' }, pd.where ? `Near ${pd.where.name}` : '', pd.bands && pd.bands.length ? ' · ' + pd.bands.map((b) => `${b.label.toLowerCase()}: ${b.count}`).join(', ') : ''), toggle), body,
    pd.order && h('details', { class: 'ff-order small' }, h('summary', {}, 'How places are ordered'), h('p', {}, pd.order)),
    pd.attribution && h('p', { class: 'ff-tiny muted' }, pd.attribution));
  return box;
}
function claimPlace({ ref, centerId, name }) {
  let m;
  const role = h('input', { type: 'text', maxlength: '80', placeholder: 'e.g. Owner, manager', 'aria-label': 'Your role' });
  const contact = h('input', { type: 'text', maxlength: '160', placeholder: 'Business phone, email or website', 'aria-label': 'How to verify' });
  const note = h('textarea', { maxlength: '600', rows: '3', placeholder: 'Anything that helps verify (optional)', 'aria-label': 'Note' });
  const err = h('div');
  const send = h('button', { class: 'btn accent block', type: 'button' }, 'Send claim');
  send.addEventListener('click', async () => {
    send.disabled = true; err.replaceChildren();
    try { const r = await api('/places/claim', { method: 'POST', body: { ref, centerId, role: role.value, contact: contact.value, note: note.value } }); m.close(); toast(r.already ? 'Your claim is already waiting for review' : 'Claim sent — we’ll verify it'); }
    catch (e) { err.replaceChildren(errBox(e)); send.disabled = false; }
  });
  m = modal('Claim ' + name, h('div', {},
    h('p', { class: 'small muted' }, 'Run this place? Claim its page to post updates and offers to the people who follow it, and to edit its hours, description and links. Free, no middleman. The Feedessa team verifies every claim.'),
    h('label', {}, 'Your role'), role, h('label', {}, 'How we can verify'), contact, h('label', {}, 'Note'), note, err, send));
}

// ---------- renderers for related groups ----------
function subjectsBlock(g) {
  const s = g.subjects;
  const rows = [];
  if (s.category) rows.push(ffRow({ title: s.category.name, sub: 'Whole category', why: s.category.why, href: '#/cat/' + s.category.slug, right: followBtn('category', s.category.id, s.category.following) }));
  if (s.brand) rows.push(ffRow({ title: s.brand.name, sub: 'Brand', why: s.brand.why, right: followBtn('subject', s.brand.subjectId, s.brand.following) }));
  for (const t of s.list) rows.push(ffRow({ title: t.name, href: `#/topic/${t.key}`, sub: t.categoryName + (t.hop ? ' · related topic' : ''), why: t.why, right: topicFollowBtn(t) }));
  return ffSection('Topics & categories', s.why || (rows.length ? 'What this item is about' : ''), rows.length ? h('div', { class: 'list' }, rows) : ffEmpty('No matching topics yet.'));
}
function sourcesBlock(g) {
  const s = g.sources;
  if (!s.available) return ffSection('Outlets, creators & companies', '', ffEmpty(s.note));
  const rows = s.list.map((x) => ffRow({ title: x.name, href: '#/source/' + x.id, sub: [x.official ? 'Official' : '', x.kind, (x.homepage || '').replace(/^https?:\/\/(www\.)?/, '').split('/')[0]].filter(Boolean).join(' · '), why: x.why,
    right: ffToggle('Follow', x.following, (on) => api('/follows', { method: on ? 'POST' : 'DELETE', body: { type: 'source', id: x.id } })) }));
  const items = (s.items || []).map((it) => typeof itemCard === 'function' ? itemCard(it) : h('a', { class: 'ff-item', href: it.url || it.link, target: '_blank', rel: 'noopener noreferrer nofollow' }, h('b', {}, it.title), h('span', { class: 'small muted' }, [it.source && (it.source.name || it.source), it.publishedAt && timeAgo(it.publishedAt)].filter(Boolean).join(' · '))));
  return ffSection('Outlets, creators & companies', s.why, rows.length ? h('div', { class: 'list' }, rows) : ffEmpty(s.note), items.length ? h('div', { class: 'ff-items' }, h('h3', { class: 'small muted' }, 'Latest from these sources'), items) : null);
}
function peopleBlock(g) {
  const rows = g.people.list.map((u) => ffRow({ lead: h('div', { class: 'avatar' }, initial(u.displayName)), title: u.displayName, href: '#/u/' + u.username, sub: '@' + u.username + (u.last ? ' · active ' + timeAgo(u.last) : ''), why: u.why, right: followBtn('user', u.id, u.following) }));
  return ffSection('People on Feedessa', g.people.why, rows.length ? h('div', { class: 'list' }, rows) : ffEmpty('Nobody else on Feedessa has posted about this yet — you could be first.'));
}
function postsBlock(g) {
  return ffSection('Newest posts', g.posts.why, g.posts.list.length ? h('div', {}, g.posts.list.map((p) => postCard(p, { nested: true }))) : ffEmpty('No posts about this yet.'));
}

// ---------- Feed the Feed page ----------
async function ftfPage(params) {
  const view = h('div', { class: 'ff' }, loading());
  shell(view, 'discover');
  const base = {}; for (const k of ['post', 'product', 'topic', 'text', 'link']) if (params.query[k]) base[k] = params.query[k];
  if (!Object.keys(base).length) { await ftfStart(view); return; } // opened without an item: a start page, no /api/ftf? request
  const load = async () => {
    try {
      const d = await api('/ftf?' + ffQs({ ...base, ...ffWhereQs(ffWhere()) }));
      let saved = d.saved;
      const saveBtn = h('button', { type: 'button', class: 'btn small' + (saved ? ' ghost' : '') }, saved ? 'Saved ✓' : 'Save page');
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          if (saved) { await api('/ftf/saves/' + saved, { method: 'DELETE' }); saved = null; } else { saved = (await api('/ftf/saves', { method: 'POST', body: { kind: d.item.kind, ref: d.item.ref, title: d.item.title } })).id; }
          saveBtn.textContent = saved ? 'Saved ✓' : 'Save page'; saveBtn.className = 'btn small' + (saved ? ' ghost' : ''); toast(saved ? 'Saved — find it under Profile › Feed the Feed' : 'Removed');
        } catch (e) { toast(e.message); }
        saveBtn.disabled = false;
      });
      const inf = d.inference;
      const head = h('header', { class: 'ff-hero' },
        h('div', { class: 'ff-kicker' }, 'Feed the Feed'),
        h('h1', {}, d.item.title || 'This item'),
        h('p', { class: 'small muted' }, d.item.kind === 'post' ? 'A post' : d.item.kind === 'product' ? 'A product' : d.item.kind === 'topic' ? 'A topic' : d.item.kind === 'link' ? 'A link' + (d.item.link && d.item.link.siteName ? ` from ${d.item.link.siteName}` : '') : 'Something you captured'),
        (inf.category || inf.topics.length) && h('div', { class: 'ff-infer' }, h('span', { class: 'small muted' }, 'About: '),
          inf.category && h('span', { class: 'chip accent', title: inf.category.why }, inf.category.name),
          inf.topics.map((t) => h('span', { class: 'chip', title: t.why.join(' · ') }, t.name))),
        h('div', { class: 'row wrap ff-actions' }, saveBtn, h('button', { type: 'button', class: 'btn small ghost', onclick: () => ffShare({ url: d.share, title: 'Feed the Feed', text: `Everything related to “${d.item.title}” on Feedessa` }) }, 'Share')),
        h('p', { class: 'small muted' }, 'Everything below is real and related. Tap Follow on what you want — nothing is followed for you, and your feed stays in time order.'));
      if (!d.groups) { view.replaceChildren(head, h('div', { class: 'card' }, d.empty)); return; }
      const g = d.groups;
      view.replaceChildren(head, subjectsBlock(g), sourcesBlock(g), peopleBlock(g),
        ffSection('Places nearby', g.places.why, placesBlock(g.places, { onWhere: () => load() })), postsBlock(g), h('p', { class: 'small muted' }, d.note));
    } catch (e) { view.replaceChildren(errBox(e)); }
  };
  await load();
}

// Feed the Feed opened with nothing to look up (#/ftf): explain it and offer the ways in, plus saved pages.
async function ftfStart(view) {
  let saves = [];
  try { saves = (await api('/ftf/saves')).saves || []; } catch { /* optional */ }
  view.replaceChildren(
    h('header', { class: 'ff-hero' },
      h('div', { class: 'ff-kicker' }, 'Feed the Feed'),
      h('h1', {}, 'Everything related to one thing'),
      h('p', { class: 'small muted' }, 'Start from a post, a product, a topic or a link, and Feed the Feed gathers the related subjects, sources, people, places and newest posts. Tap Follow on what you want — nothing is followed for you.')),
    h('div', { class: 'card' },
      h('div', { class: 'row wrap' },
        h('button', { type: 'button', class: 'btn small accent', onclick: () => openCapture() }, 'Capture something'),
        h('a', { class: 'btn small ghost', href: '#/discover' }, 'Browse topics'))),
    h('h2', { class: 'ff-h' }, 'Saved Feed the Feed pages'),
    saves.length ? h('div', { class: 'list' }, saves.map((s) => ffRow({ title: s.title, sub: s.kind, href: '#/ftf?' + ffQs({ [s.kind]: s.ref }) }))) : ffEmpty('Nothing saved yet.'));
}

// ---------- product & tag pages ----------
function productHero(p, { tag } = {}) {
  const img = p.image ? h('img', { class: 'ff-prod-img', src: p.image, alt: p.name, width: '120', height: '120', loading: 'lazy', referrerpolicy: 'no-referrer' }) : h('div', { class: 'ff-prod-img ff-prod-ph', 'aria-hidden': 'true' }, '🏷');
  return h('header', { class: 'ff-prod' }, img,
    h('div', { class: 'grow' }, h('div', { class: 'ff-kicker' }, tag ? 'Digital Tag' : 'Product'), h('h1', {}, p.name),
      h('div', { class: 'small muted' }, [p.brand, p.quantity].filter(Boolean).join(' · ')),
      h('div', { class: 'small muted' }, p.sourceUrl ? h('a', { href: p.sourceUrl, target: '_blank', rel: 'noopener noreferrer nofollow' }, p.sourceLabel) : p.sourceLabel, p.barcode ? ` · ${p.barcode}` : ''),
      h('div', { class: 'row wrap', style: 'margin-top:.35rem' }, p.category && h('a', { class: 'chip accent', href: '#/cat/' + p.category.slug }, p.category.name), (p.topics || []).map((t) => h('a', { class: 'chip', href: '#/topic/' + t.key }, t.name)))));
}
async function productPage(params, { tagId } = {}) {
  const view = h('div', { class: 'ff' }, loading());
  shell(view, 'discover');
  let tag = null;
  const load = async () => {
    try {
      if (tagId && !tag) tag = (await api('/tags/' + tagId)).tag;
      const key = tag ? tag.product.slug : params.key;
      const w = ffWhere();
      const d = await api(`/products/${encodeURIComponent(key)}?` + ffQs({ ...(w ? ffWhereQs(w) : {}), tag: tag && !w ? tag.id : '' }));
      const p = d.product;
      const kids = [productHero(p, { tag })];
      if (tag) {
        kids.push(h('div', { class: 'card ff-tagline' },
          h('div', {}, 'Tagged by ', h('a', { href: '#/u/' + tag.author.username }, tag.author.displayName), tag.place && tag.place.name ? ` · ${tag.place.precision === 'city' ? 'in ' : tag.place.precision === 'place' ? 'at ' : ''}${tag.place.name}` : '', ' · ', timeAgo(tag.createdAt)),
          tag.place && tag.place.note && h('div', { class: 'small muted' }, tag.place.note),
          h('div', { class: 'row wrap', style: 'margin-top:.4rem' },
            tag.postId && h('a', { class: 'btn small ghost', href: '#/post/' + tag.postId }, 'Open post'),
            tag.own && h('button', { type: 'button', class: 'btn small danger', onclick: async () => { if (!confirm('Delete this tag? Its post is removed too.')) return; try { await api('/tags/' + tag.id, { method: 'DELETE' }); toast('Tag deleted'); go('#/profile'); } catch (e) { toast(e.message); } } }, 'Delete tag'),
            !tag.own && h('button', { type: 'button', class: 'link small', onclick: () => reportTag(tag) }, 'Report'))));
      }
      kids.push(h('div', { class: 'row wrap ff-actions' },
        ffToggle('Follow product', p.following, (on) => api('/follows', { method: on ? 'POST' : 'DELETE', body: { type: 'product', id: p.id } })),
        d.groups.subjects.brand && ffToggle(`Follow ${d.groups.subjects.brand.name}`, d.groups.subjects.brand.following, (on) => api('/follows', { method: on ? 'POST' : 'DELETE', body: { type: 'subject', id: d.groups.subjects.brand.subjectId } })),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => (tag ? showQr('Digital tag', tag.qr, tag.permalink, 'Scan to open this tag.') : showQr(p.name, d.qr, d.permalink, 'Scan to open this product.')) }, 'QR code'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => ffShare({ url: tag ? tag.permalink : d.permalink, title: p.name, text: `${p.name} on Feedessa` }) }, 'Share'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => openTagProduct({ barcode: p.barcode, name: p.barcode ? '' : p.name, brand: p.barcode ? '' : p.brand }) }, 'Tag it too'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => openFtf({ product: p.id }) }, 'Feed the Feed')));
      kids.push(h('p', { class: 'small muted' }, `${plural(p.followers, 'follower')} · tagged ${plural(p.tagCount, 'time')} on Feedessa. Following the product brings new tags of it into your feed, in time order.`));
      const around = d.around;
      const tagRows = around.tags.map((t) => ffRow({ title: t.place || 'Somewhere nearby', href: '#/tag/' + t.id, sub: `${t.author.displayName} · ${timeAgo(t.createdAt)}${t.distance !== null ? ' · ' + (t.distance < 950 ? Math.max(50, Math.round(t.distance / 50) * 50) + ' m' : (t.distance / 1000).toFixed(1) + ' km') : ''}` }));
      kids.push(h('section', { class: 'ff-sec ff-around' }, h('h2', { class: 'ff-h' }, 'Around here'),
        around.places.why && h('p', { class: 'ff-why' }, h('b', {}, 'Why this is related: '), around.places.why),
        placesBlock(around.places, { onWhere: () => load(), title: 'Places around ' + p.name }),
        h('h3', { class: 'ff-h3' }, 'Tags of this product nearby'),
        around.tagsWhy && h('p', { class: 'ff-why' }, around.tagsWhy),
        tagRows.length ? h('div', { class: 'list' }, tagRows) : ffEmpty(around.where ? 'No one else has tagged it within 5 km yet.' : 'Set a location to see tags nearby.')));
      const g = d.groups;
      kids.push(h('div', { class: 'ff-kicker', style: 'margin-top:1.4rem' }, 'Feeds the feed'), subjectsBlock(g), sourcesBlock(g), peopleBlock(g), postsBlock(g), h('p', { class: 'small muted' }, d.note));
      view.replaceChildren(...kids);
    } catch (e) { view.replaceChildren(errBox(e)); }
  };
  await load();
}
function reportTag(tag) {
  const reason = prompt('What’s wrong with this tag? (fraud, fake product, harassment…)');
  if (!reason || !reason.trim()) return;
  api('/reports', { method: 'POST', body: { userId: tag.author.id, postId: tag.postId, reason: `Product tag #${tag.id}: ${reason.trim()}`.slice(0, 500) } }).then(() => toast('Reported — thank you')).catch((e) => toast(e.message));
}

// ---------- scanner ----------
function ffLoadScript(src) { return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`) && window.ZXing) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Couldn’t load the scanner.')); document.head.append(s); }); }
async function openScanner(onCode) {
  const video = h('video', { class: 'ff-scan-video', playsinline: true, muted: true, autoplay: true });
  const status = h('p', { class: 'small muted center', role: 'status' }, 'Starting the camera…');
  let stream = null; let stopped = false; let reader = null;
  const cleanup = () => { stopped = true; try { if (reader) reader.reset(); } catch { /* ignore */ } if (stream) stream.getTracks().forEach((t) => t.stop()); };
  const m = modal('Scan a barcode', h('div', { class: 'ff-scan' }, h('div', { class: 'ff-scan-wrap' }, video, h('div', { class: 'ff-scan-frame', 'aria-hidden': 'true' })), status,
    h('p', { class: 'ff-tiny muted center' }, 'The camera image never leaves your phone — only the barcode number is used.')), { onclose: cleanup });
  const done = (code) => { if (stopped) return; cleanup(); m.close(); onCode(code); };
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { status.textContent = 'This browser can’t use the camera. Type the barcode digits instead.'; return; }
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); } catch { status.textContent = 'Camera not available or not allowed. Type the barcode digits instead.'; return; }
  if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
  video.srcObject = stream; try { await video.play(); } catch { /* autoplay */ }
  status.textContent = 'Point the camera at the barcode…';
  if ('BarcodeDetector' in window) {
    try {
      const supported = typeof BarcodeDetector.getSupportedFormats === 'function' ? await BarcodeDetector.getSupportedFormats() : null;
      const formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'].filter((f) => !supported || supported.includes(f));
      if (formats.length) {
        const det = new BarcodeDetector({ formats });
        const loop = async () => {
          if (stopped) return;
          try { const r = await det.detect(video); const hit = r.find((x) => /^\d{6,14}$/.test(x.rawValue)); if (hit) return done(hit.rawValue); } catch { /* frame not ready */ }
          setTimeout(loop, 200);
        };
        loop();
        return;
      }
    } catch { /* fall back to ZXing */ }
  }
  try {
    status.textContent = 'Loading the scanner…';
    await ffLoadScript('/vendor/zxing.min.js');
    if (stopped) return;
    const hints = new Map();
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8, ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E, ZXing.BarcodeFormat.CODE_128]);
    reader = new ZXing.BrowserMultiFormatReader(hints, 250);
    status.textContent = 'Point the camera at the barcode…';
    reader.decodeFromStream(stream, video, (result) => { if (result && /^\d{6,14}$/.test(result.getText())) done(result.getText()); });
  } catch (e) { status.textContent = e.message + ' Type the barcode digits instead.'; }
}

// ---------- tag a product ----------
function openTagProduct(pre = {}) {
  let m; let found = null; let named = false; let where = null; let pickRef = null; let photo = null;
  const code = h('input', { type: 'text', inputmode: 'numeric', pattern: '[0-9 ]*', maxlength: '18', placeholder: 'Barcode digits', 'aria-label': 'Barcode', value: pre.barcode || '' });
  const name = h('input', { type: 'text', maxlength: '120', placeholder: 'Product name', 'aria-label': 'Product name', value: pre.name || '' });
  const brand = h('input', { type: 'text', maxlength: '60', placeholder: 'Brand (optional)', 'aria-label': 'Brand', value: pre.brand || '' });
  const note = h('textarea', { maxlength: '1000', rows: '2', placeholder: 'Say something about it (optional)', 'aria-label': 'Note' });
  const photoIn = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif', class: 'hidden', 'aria-label': 'Add a photo' });
  const photoLbl = h('span', { class: 'small muted' }, 'No photo');
  photoIn.addEventListener('change', () => { photo = photoIn.files[0] || null; photoLbl.textContent = photo ? photo.name : 'No photo'; });
  const result = h('div', { class: 'ff-lookup', 'aria-live': 'polite' });
  const nameBox = h('div', { class: 'hidden' }, h('label', {}, 'Product name'), name, h('label', {}, 'Brand'), brand, h('p', { class: 'ff-tiny muted' }, 'Only what you type is saved — Feedessa never fills in product details it doesn’t know.'));
  const showName = (msg) => { named = true; nameBox.classList.remove('hidden'); if (msg) result.replaceChildren(h('div', { class: 'card small' }, msg)); };
  const lookup = async () => {
    const v = code.value.replace(/\s+/g, '');
    if (!v) return showName('Type the product name below.');
    result.replaceChildren(loading());
    try {
      const r = await api('/products/lookup?barcode=' + encodeURIComponent(v));
      if (r.found) {
        found = r.product; named = false; nameBox.classList.add('hidden');
        result.replaceChildren(h('div', { class: 'card ff-found' }, found.image ? h('img', { src: found.image, alt: '', width: '64', height: '64', referrerpolicy: 'no-referrer' }) : null,
          h('div', {}, h('b', {}, found.name), h('div', { class: 'small muted' }, [found.brand, found.quantity].filter(Boolean).join(' · ')), h('div', { class: 'ff-tiny muted' }, 'From ' + found.sourceLabel))));
        loadPlaces();
      } else { found = null; showName(r.message); if (r.known) { name.value = r.known.name; brand.value = r.known.brand || ''; } }
    } catch (e) { result.replaceChildren(errBox(e)); }
  };
  const scanBtn = h('button', { type: 'button', class: 'btn accent block' }, '▦  Scan barcode');
  scanBtn.addEventListener('click', () => openScanner((c) => { code.value = c; lookup(); }));
  const whereNow = h('div', { class: 'small muted' }, 'Not set — your tag can still be posted without a place.');
  const placeList = h('div', { class: 'ff-pick' });
  async function loadPlaces() {
    if (!where) return;
    placeList.replaceChildren(h('p', { class: 'small muted' }, h('span', { class: 'spin' }), ' Looking for real places nearby…'));
    try {
      const r = await api('/tag-places?' + ffQs({ ...ffWhereQs(where), barcode: found ? found.barcode : '' }));
      if (!r.places || !r.places.length) { placeList.replaceChildren(h('p', { class: 'small muted' }, r.message || 'No matching places found nearby.')); return; }
      placeList.replaceChildren(h('div', { class: 'small' }, h('b', {}, 'At one of these places? '), h('span', { class: 'muted' }, '(optional, shown fairly — see below)')),
        h('div', { class: 'list' }, r.places.slice(0, 12).map((p) => h('label', { class: 'ff-pick-row' }, h('input', { type: 'radio', name: 'ffpick', value: p.ref, onchange: () => { pickRef = p.ref; } }), h('span', { class: 'grow' }, h('b', {}, p.name), h('span', { class: 'small muted' }, ` · ${p.kind} · ${p.distanceLabel}${p.independent ? ' · Independent' : ''}`))))),
        h('label', { class: 'ff-pick-row' }, h('input', { type: 'radio', name: 'ffpick', value: '', checked: true, onchange: () => { pickRef = null; } }), h('span', {}, 'None of these')),
        r.order && h('details', { class: 'ff-order ff-tiny' }, h('summary', {}, 'How places are ordered'), h('p', {}, r.order)));
    } catch (e) { placeList.replaceChildren(h('p', { class: 'small muted' }, e.message)); }
  }
  const setWhere = async (w) => {
    where = w; pickRef = null;
    whereNow.textContent = w.city ? `City: ${w.city}` : 'Your location — others see it only within about 500 m, never the exact spot.';
    if (w.city && !Number.isFinite(w.lat)) { const g = await ffGeocodeInBrowser(w.city); if (g) { where = { ...w, cityLat: g.lat, cityLng: g.lng }; } }
    loadPlaces();
  };
  const err = h('div');
  const go1 = h('button', { type: 'button', class: 'btn accent block' }, 'Tag it');
  go1.addEventListener('click', async () => {
    err.replaceChildren(); go1.disabled = true; go1.textContent = 'Tagging…';
    const fd = new FormData();
    const c = code.value.replace(/\s+/g, '');
    if (c) fd.set('barcode', c);
    if (named || !c) { if (name.value.trim()) fd.set('name', name.value.trim()); if (brand.value.trim()) fd.set('brand', brand.value.trim()); }
    if (note.value.trim()) fd.set('note', note.value.trim());
    if (pickRef) fd.set('placeRef', pickRef);
    else if (where && Number.isFinite(where.lat)) { fd.set('lat', where.lat); fd.set('lng', where.lng); }
    else if (where && where.city) { fd.set('city', where.city); if (where.cityLat) { fd.set('cityLat', where.cityLat); fd.set('cityLng', where.cityLng); } }
    if (photo) fd.set('media', photo);
    try {
      const r = await api('/tags', { method: 'POST', form: fd });
      m.close(); toast('Tagged ✓ — it’s in your feed and on the product page'); go('#/tag/' + r.tag.id);
    } catch (e) {
      if (/name/i.test(e.message)) showName();
      err.replaceChildren(errBox(e)); go1.disabled = false; go1.textContent = 'Tag it';
    }
  });
  m = modal('Tag a product', h('div', { class: 'ff-tagsheet' },
    h('p', { class: 'small muted' }, 'Scan a barcode or name a product, add where you found it, and it opens everything around it. Your tag reaches people who follow you, the product, its brand or the place — in time order.'),
    scanBtn,
    h('div', { class: 'row', style: 'margin-top:.5rem' }, code, h('button', { type: 'button', class: 'btn small', onclick: lookup }, 'Look up')),
    h('button', { type: 'button', class: 'link small', onclick: () => showName() }, 'No barcode? Type the name instead'),
    result, nameBox,
    h('h3', { class: 'ff-h3' }, 'Where'), whereNow,
    whereBar(null, (w) => setWhere(w), { label: 'Location' }), placeList,
    h('h3', { class: 'ff-h3' }, 'Photo (optional)'), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small ghost', onclick: () => photoIn.click() }, 'Add a photo'), photoLbl, photoIn),
    h('p', { class: 'ff-tiny muted' }, 'Location data is stripped from photos before they’re saved.'),
    h('h3', { class: 'ff-h3' }, 'Note'), note, err, go1));
  if (pre.barcode) lookup(); else if (pre.name) showName();
}

// ---------- center page: place panel (claim, owner tools, stats) ----------
async function placePanel(centerId) {
  const box = h('div', { class: 'ff-placepanel' });
  try {
    const { place: p } = await api('/places/' + centerId);
    const kids = [];
    if (p.claimed) kids.push(h('div', { class: 'small' }, h('span', { class: 'chip accent' }, 'Run by the owner'), p.owner ? ` · managed by @${p.owner.username}` : ''));
    if (p.description) kids.push(h('p', {}, p.description));
    if (p.hours) kids.push(h('div', { class: 'small muted' }, '🕒 ' + p.hours));
    if (p.links.length) kids.push(h('div', { class: 'row wrap small' }, p.links.map((l) => h('a', { href: l, target: '_blank', rel: 'noopener noreferrer nofollow' }, l.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)))));
    if (p.claimable) kids.push(p.myClaim && p.myClaim.status === 'pending' ? h('p', { class: 'small muted' }, 'Your claim for this place is waiting for review.') : h('button', { type: 'button', class: 'btn small ghost', onclick: () => claimPlace({ centerId: p.id, name: p.name }) }, 'Claim this place'));
    if (p.stats) kids.push(h('div', { class: 'card small ff-stats' }, h('b', {}, 'Page stats'), h('div', { class: 'row wrap' },
      h('div', { class: 'stat' }, h('b', {}, String(p.stats.follows)), h('span', {}, 'follows')), h('div', { class: 'stat' }, h('b', {}, String(p.stats.tags)), h('span', {}, 'product tags')),
      h('div', { class: 'stat' }, h('b', {}, String(p.stats.views)), h('span', {}, 'page views')), h('div', { class: 'stat' }, h('b', {}, String(p.stats.views7)), h('span', {}, 'views, 7 days'))), h('p', { class: 'ff-tiny muted' }, p.stats.note)));
    if (p.isOwner) {
      const desc = h('textarea', { rows: '3', maxlength: '600', 'aria-label': 'Description', value: p.description });
      const hours = h('input', { type: 'text', maxlength: '200', 'aria-label': 'Hours', placeholder: 'e.g. Mo-Fr 08:00-18:00', value: p.hours });
      const links = h('input', { type: 'text', maxlength: '800', 'aria-label': 'Links', placeholder: 'https://… (space-separated, up to 5)', value: p.links.join(' ') });
      const save = h('button', { type: 'button', class: 'btn small' }, 'Save details');
      save.addEventListener('click', async () => { save.disabled = true; try { await api('/places/' + p.id, { method: 'PUT', body: { description: desc.value, hours: hours.value, links: links.value } }); toast('Saved'); } catch (e) { toast(e.message); } save.disabled = false; });
      const body = h('textarea', { rows: '3', maxlength: '1000', 'aria-label': 'Update or offer', placeholder: 'Share an update or an offer with your followers' });
      const kind = h('select', { 'aria-label': 'Kind' }, h('option', { value: 'update' }, 'Update'), h('option', { value: 'offer' }, 'Offer'));
      const send = h('button', { type: 'button', class: 'btn small accent' }, 'Post to followers');
      send.addEventListener('click', async () => { send.disabled = true; try { await api(`/places/${p.id}/posts`, { method: 'POST', body: { body: body.value, kind: kind.value } }); body.value = ''; toast('Posted — it reaches only this place’s followers'); render(); } catch (e) { toast(e.message); } send.disabled = false; });
      kids.push(h('details', { class: 'card ff-owner', open: true }, h('summary', {}, h('b', {}, 'Manage this place')),
        h('label', {}, 'Description'), desc, h('label', {}, 'Hours'), hours, h('label', {}, 'Links'), links, save,
        h('h3', { class: 'ff-h3' }, 'Post an update or offer'), h('p', { class: 'ff-tiny muted' }, 'Goes only to the chronological feeds of people who follow this place. Never boosted, never shown anywhere else.'),
        h('div', { class: 'row' }, kind), body, send));
    }
    box.replaceChildren(...kids);
  } catch { /* panel is optional */ }
  return box;
}

// ---------- admin: claims ----------
async function adminClaimsPage() {
  const view = h('div', {}, loading());
  shell(view, 'profile');
  try {
    const { claims } = await api('/admin/claims');
    const row = (c) => h('div', { class: 'card ff-claim' },
      h('div', {}, h('b', {}, c.placeName), h('span', { class: 'small muted' }, ` · ${c.kind || 'place'} · `), h('a', { href: '#/center/' + c.centerId, class: 'small' }, 'open')),
      h('div', { class: 'small' }, `@${c.username} (${c.displayName}) · ${c.role} · ${c.contact}`), c.note && h('div', { class: 'small muted' }, c.note),
      h('div', { class: 'small muted' }, `${c.status} · ${timeAgo(c.createdAt)}`),
      c.status === 'pending' && h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn small accent', onclick: async () => { try { await api('/admin/claims/' + c.id, { method: 'POST', body: { decision: 'approve' } }); toast('Approved'); render(); } catch (e) { toast(e.message); } } }, 'Approve'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: async () => { try { await api('/admin/claims/' + c.id, { method: 'POST', body: { decision: 'reject' } }); toast('Rejected'); render(); } catch (e) { toast(e.message); } } }, 'Reject')));
    view.replaceChildren(h('h1', {}, 'Place claims'), h('p', { class: 'small muted' }, 'Approve only after verifying the claimant runs the business (call or email the contact from the business’s own public listing).'),
      claims.length ? claims.map(row) : h('p', { class: 'muted' }, 'No claims yet.'));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ---------- my tags & saved pages (profile) ----------
async function myTagsPage() {
  const view = h('div', { class: 'ff' }, loading());
  shell(view, 'profile');
  try {
    const [{ tags }, { saves }] = await Promise.all([api('/tags'), api('/ftf/saves')]);
    view.replaceChildren(h('h1', {}, 'My digital tags'),
      h('div', { class: 'row wrap' }, h('button', { type: 'button', class: 'btn small accent', onclick: () => openTagProduct() }, 'Tag a product'),
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => showQr('My digital tag', `/qr/u/${encodeURIComponent(F.me.user.username)}.svg`, `/u/${encodeURIComponent(F.me.user.username)}`, 'Scan to open your Feedessa profile.') }, 'My profile QR')),
      h('h2', { class: 'ff-h' }, 'Products I tagged'),
      tags.length ? h('div', { class: 'list' }, tags.map((t) => ffRow({ lead: t.product.image ? h('img', { src: t.product.image, alt: '', width: '40', height: '40', class: 'ff-thumb', referrerpolicy: 'no-referrer' }) : null, title: t.product.name, href: '#/tag/' + t.id, sub: [t.product.brand, t.place && t.place.name, timeAgo(t.createdAt)].filter(Boolean).join(' · ') }))) : ffEmpty('No tags yet.'),
      h('h2', { class: 'ff-h' }, 'Saved Feed the Feed pages'),
      saves.length ? h('div', { class: 'list' }, saves.map((s) => ffRow({ title: s.title, sub: s.kind, href: '#/ftf?' + ffQs({ [s.kind]: s.ref }) }))) : ffEmpty('Nothing saved yet.'));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ---------- post overflow menu ----------
function postMenu(p) {
  let m;
  const close = () => m && m.close();
  m = modal('Post options', h('div', { class: 'share-sheet' },
    h('button', { class: 'btn block', type: 'button', onclick: () => { close(); openFtf({ post: p.id }); } }, 'Feed the Feed — everything related'),
    p.productTag && h('a', { class: 'btn block ghost', href: '#/tag/' + p.productTag.id, onclick: close }, 'Open product tag'),
    p.link && h('button', { class: 'btn block ghost', type: 'button', onclick: () => { close(); openFtf({ link: p.link }); } }, 'Feed the Feed from this link'),
    !p.own && h('button', { class: 'btn block ghost', type: 'button', onclick: () => { close(); if (typeof openReport === 'function') openReport({ type: 'post', id: p.id, user: p.author, name: p.author.displayName }); else { const reason = prompt('What’s wrong with this post?'); if (reason && reason.trim()) api('/reports', { method: 'POST', body: { targetType: 'post', targetId: p.id, category: 'other', details: reason.trim().slice(0, 1000) } }).then(() => toast('Reported — thank you')).catch((e) => toast(e.message)); } } }, p.productTag ? 'Report this tag' : 'Report')));
}
function productTagBlock(p) {
  const t = p.productTag;
  return h('a', { class: 'ff-ptag', href: '#/tag/' + t.id },
    t.image ? h('img', { src: t.image, alt: '', width: '56', height: '56', loading: 'lazy', referrerpolicy: 'no-referrer' }) : h('span', { class: 'ff-ptag-ph', 'aria-hidden': 'true' }, '🏷'),
    h('span', { class: 'grow' }, h('span', { class: 'ff-tiny muted' }, 'Digital Tag · product'), h('b', {}, t.name), t.brand && h('span', { class: 'small muted' }, t.brand)), h('span', { class: 'small' }, 'Around it →'));
}

// (main.js's needAuth isn't defined yet when this file runs, so the same check inline)
const ffAuth = (fn) => async (params) => { if (!F.me) { try { await refreshMe(); } catch { return go('#/auth'); } } if (!F.me.onboarded) return go('#/onboarding'); return fn(params); };
route('/ftf', ffAuth(ftfPage));
route('/tag/:id', ffAuth((p) => productPage(p, { tagId: p.id })));
route('/product/:key', ffAuth((p) => productPage(p)));
route('/tags', ffAuth(myTagsPage));
route('/admin/claims', ffAuth(adminClaimsPage));
