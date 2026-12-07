'use strict';
// ---- Becka & Beck: two helpers that only ever PROPOSE ----
// Becka curates people (creators, chefs, friends, companies, communities). Beck explores topics, subtopics and
// real places on the map. Every card has Follow / Not now / Why; a follow happens only on the user's own tap.
const HELPERS = {
  becka: { name: 'Becka', role: 'People curator', hello: 'Hi, I’m Becka.', line: 'I find people worth following — creators, chefs, friends, companies and communities — and I always tell you why. I only suggest; you decide.', placeholder: 'e.g. bakers, jazz musicians, local cafés', other: 'beck' },
  beck: { name: 'Beck', role: 'Explorer · topics & places', hello: 'I’m Beck.', line: 'I explore topics, the subtopics inside them, and real places on the map. Ask me anything you’re curious about — I’ll explain it and suggest what to follow.', placeholder: 'e.g. ramen in Lisbon, street photography, climbing near me', other: 'becka' },
};
const SVGN = 'http://www.w3.org/2000/svg';
let avSeq = 0;
function helperAvatar(who, size = 44) {
  const s = document.createElementNS(SVGN, 'svg');
  const g = 'hxg' + (++avSeq);
  s.setAttribute('viewBox', '0 0 48 48'); s.setAttribute('width', size); s.setAttribute('height', size);
  s.setAttribute('class', 'hx-av ' + who); s.setAttribute('aria-hidden', 'true');
  const c = (v) => `style="fill:var(${v})"`; const st = (v) => `style="stop-color:var(${v})"`;
  // static markup only (colours come from CSS variables)
  s.innerHTML = who === 'beck'
    ? `<defs><radialGradient id="${g}" cx="35%" cy="30%" r="80%"><stop offset="0" ${st('--plum-lift')}/><stop offset="1" ${st('--bg')}/></radialGradient></defs><circle cx="24" cy="24" r="23" fill="url(#${g})" style="stroke:var(--accent)" stroke-width="1.5"/><circle cx="24" cy="24" r="14" fill="none" style="stroke:var(--accent)" stroke-opacity=".45" stroke-width="1"/><path d="M24 9l3.2 11.8L39 24l-11.8 3.2L24 39l-3.2-11.8L9 24l11.8-3.2z" ${c('--accent')}/><path d="M24 9l3.2 11.8L24 24z M39 24l-11.8 3.2L24 24z" ${c('--rose')}/><circle cx="24" cy="24" r="2.2" ${c('--bg')}/>`
    // Becka: a line-art lantern (Beck draws the map, Becka walks you through it) in the same circle frame, stroke and colours as Beck’s compass.
    : `<defs><radialGradient id="${g}" cx="35%" cy="30%" r="80%"><stop offset="0" ${st('--plum-lift')}/><stop offset="1" ${st('--bg')}/></radialGradient></defs><circle cx="24" cy="24" r="23" fill="url(#${g})" style="stroke:var(--accent)" stroke-width="1.5"/><g fill="none" style="stroke:var(--accent)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M19.6 13.4c0-6 8.8-6 8.8 0"/><path d="M15.2 13.6h17.6l-2.6 4.2H17.8z" ${c('--accent')}/><path d="M17.4 17.8h13.2v14.4H17.4z"/><path d="M15 32.2h18l1.6 3.8H13.4z" ${c('--accent')}/></g><path d="M24 20.8c2.5 2.8 3.1 4.7 1.5 6.6-.8 1-2.2 1-3 0-1.6-1.9-1-3.8 1.5-6.6z" ${c('--accent')}/>`;
  return s;
}
// Primary actions use the app's .btn.accent (Graphite slate); secondary ones .btn.ghost.
const hxCls = (cls = '') => 'btn small hxb ' + (/\bprimary\b/.test(cls) ? 'accent ' : /\bghost\b/.test(cls) ? 'ghost ' : '') + cls;
const hxBtn = (label, cls, onclick, attrs = {}) => h('button', { class: hxCls(cls), type: 'button', onclick, ...attrs }, label);
const fmtM = (m) => (m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(1)} km`);

// One proposal card. s = { key, kind, title, reason, accept, role?, topic?, place?, following? }
function proposalCard(s, { who, onGone, onAsk } = {}) {
  const card = h('div', { class: 'hx-card', 'data-key': s.key });
  const kindLabel = { interest: 'Interest', subject: 'Subject', creator: 'Creator', publisher: 'Company or publisher', community: 'Community', center: 'Place', tidy: 'Tidy up', reminder: 'Reminder', friend: 'Friend', topic: 'Topic', place: 'Place', source: 'Public source', invite: 'Invites' };
  const chip = h('span', { class: 'hx-chip ' + (s.kind || '') }, s.role || (s.kind === 'topic' && s.topic ? s.topic.categoryName : s.kind === 'place' && s.place ? s.place.kind : s.kind === 'source' && s.source ? s.source.kindLabel : kindLabel[s.kind] || s.kind));
  const whyBox = h('div', { class: 'hx-why hidden' });
  const fillWhy = () => {
    whyBox.replaceChildren(s.topic || s.place ? null : h('p', {}, s.reason), !s.topic && !s.place ? h('p', { class: 'hx-mute' }, 'Nothing changes unless you tap ' + s.accept.label + '.') : null);
    if (s.topic) {
      whyBox.append(h('p', {}, s.topic.about));
      if (s.topic.sources && s.topic.sources.length) whyBox.append(h('p', { class: 'hx-mute' }, 'Look for: ' + s.topic.sources.join(' · ')));
      whyBox.append(h('div', { class: 'row wrap' }, h('a', { class: 'hx-link', href: `#/topic/${s.topic.category}/${s.topic.slug}`, onclick: () => closeHelpers() }, 'Open topic →'),
        s.topic.placeable && hxBtn('Places for this', 'ghost tiny', () => onAsk && onAsk('beck', { topic: s.topic.key, topicName: s.topic.name })),
        hxBtn('Who to follow', 'ghost tiny', () => onAsk && onAsk('becka', { ask: s.topic.name }))));
    }
    if (s.place) {
      const p = s.place;
      whyBox.append(h('p', { class: 'hx-mute' }, [p.kind, p.cuisine, p.address, fmtM(p.distance) + ' away'].filter(Boolean).join(' · ')),
        h('div', { class: 'row wrap' }, h('a', { class: 'hx-link', href: `https://www.openstreetmap.org/${p.ref.replace('osm:', '')}`, target: '_blank', rel: 'noopener noreferrer' }, 'See on OpenStreetMap ↗'),
          p.website && h('a', { class: 'hx-link', href: p.website, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'Website ↗')));
    }
  };
  const accept = hxBtn(s.following ? 'Following ✓' : s.accept.label, 'primary', null, { disabled: !!s.following });
  accept.addEventListener('click', () => helperAct(s, s.accept, card, accept, onGone));
  const notNow = hxBtn(s.kind === 'reminder' ? 'Later' : 'Not now', 'ghost', async () => {
    try { await api(who === 'beck' ? '/beck/dismiss' : '/becka/dismiss', { method: 'POST', body: { key: s.key } }); (onGone || ((c) => c.remove()))(card); } catch (e) { toast(e.message); }
  });
  const whyBtn = hxBtn('Why?', 'ghost', () => { if (whyBox.classList.contains('hidden')) fillWhy(); whyBox.classList.toggle('hidden'); whyBtn.setAttribute('aria-expanded', String(!whyBox.classList.contains('hidden'))); }, { 'aria-expanded': 'false' });
  const row = h('div', { class: 'hx-actions' }, accept);
  if (s.alt) { const alt = hxBtn(s.alt.label, 'ghost'); alt.addEventListener('click', () => helperAct(s, s.alt, card, alt, onGone)); row.append(alt); }
  row.append(notNow, whyBtn);
  const sp = typeof proposalSharePath === 'function' ? proposalSharePath(s) : null;
  if (sp) row.append(shareChip(sp, { cls: 'btn small hxb ghost', aria: 'Share ' + sp.title }));
  const latest = s.kind === 'source' && s.source ? h('div', { class: 'src-latest' },
    s.source.latest ? h('span', {}, 'Latest: ', h('i', {}, s.source.latest.title), ' · ' + timeAgo(s.source.latest.at)) : h('span', {}, 'Posts load when you open it.'),
    h('a', { class: 'hx-link', href: '#/source/' + s.source.id, onclick: () => closeHelpers() }, 'Preview →')) : null;
  card.append(chip, h('div', { class: 'hx-title' }, s.title), h('p', { class: 'hx-reason' }, s.reason), latest, whyBox, row);
  return card;
}

async function helperAct(s, a, card, btn, onGone) {
  btn.disabled = true;
  try {
    if (a.action === 'follow') await api('/follows', { method: 'POST', body: { type: a.type, id: a.id } });
    else if (a.action === 'unfollow') await api('/follows', { method: 'DELETE', body: { type: a.type, id: a.id } });
    else if (a.action === 'unhide') await api('/control/hide', { method: 'DELETE', body: { type: a.type, id: a.id } });
    else if (a.action === 'addInterest') { const me = await refreshMe(); await api('/me', { method: 'PUT', body: { interests: [...new Set([...me.interests.map((i) => i.id), a.id])] } }); }
    else if (a.action === 'followTopic') await api('/beck/follow-topic', { method: 'POST', body: { topic: a.topic } });
    else if (a.action === 'followPlace') await api('/beck/follow-place', { method: 'POST', body: { ref: a.ref } });
    else if (a.action === 'goto') { closeHelpers(); return go(a.href); }
    refreshMe().catch(() => {});
    toast('Done — only because you tapped');
    if (/follow/i.test(a.action) && a.action !== 'unfollow') { btn.textContent = 'Following ✓'; card.classList.add('done'); setTimeout(() => (onGone ? onGone(card) : card.remove()), 900); }
    else if (onGone) onGone(card); else card.remove();
  } catch (e) { toast(e.message); btn.disabled = false; }
}

let helperModal = null;
function closeHelpers() { if (helperModal) { const m = helperModal; helperModal = null; m.close(); } }
function openBecka(opts) { return openHelper('becka', opts); }
function openBeck(opts) { return openHelper('beck', opts); }

// The helper sheet: a two-tab switcher (Becka | Beck) so a handoff is just a tap.
function openHelper(who = 'becka', opts = {}) {
  closeHelpers();
  const body = h('div', { class: 'hx-body' });
  const m = modal('Your helpers', body, { onclose: () => { helperModal = null; refreshBeckaBadge(); } });
  helperModal = m;
  const sheet = m.el.querySelector('.sheet'); sheet.classList.add('hx');
  const tabs = h('div', { class: 'hx-tabs', role: 'tablist' });
  const pane = h('div', { class: 'hx-pane' });
  const show = (w, o = {}) => {
    tabs.replaceChildren(...['becka', 'beck'].map((k) => h('button', { class: 'hx-tab' + (k === w ? ' on' : ''), role: 'tab', 'aria-selected': String(k === w), onclick: () => show(k) }, helperAvatar(k, 28), h('span', {}, h('b', {}, HELPERS[k].name), h('small', {}, k === 'becka' ? 'people' : 'topics & places')))));
    pane.replaceChildren(loading());
    (w === 'beck' ? beckPane : beckaPane)(pane, o, show);
    sheet.scrollTop = 0;
  };
  body.append(tabs, pane);
  show(who, opts);
  return m;
}

// Chat-like ask box shared by both helpers. Returns { el, say, thread }
function askBox(who, onSubmit) {
  const H = HELPERS[who];
  const thread = h('div', { class: 'hx-thread', 'aria-live': 'polite' });
  const input = h('input', { type: 'search', id: who + '-ask', maxlength: '280', placeholder: H.placeholder, 'aria-label': `Ask ${H.name}`, autocomplete: 'off' });
  const say = (from, ...kids) => { const b = h('div', { class: 'hx-msg ' + from }, from === 'them' ? helperAvatar(who, 26) : null, h('div', { class: 'hx-bubble' }, kids)); thread.append(b); if (from === 'me') setTimeout(() => b.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30); return b; };
  const form = h('form', { class: 'hx-ask', onsubmit: (e) => { e.preventDefault(); const q = input.value.trim(); if (q.length < 2) return; input.value = ''; onSubmit(q); } },
    h('label', { for: who + '-ask', class: 'sr' }, `Ask ${H.name}`), input, h('button', { class: hxCls('primary'), type: 'submit' }, 'Ask'));
  return { el: h('div', {}, thread, form), say, thread, input };
}

function helperHead(who) {
  const H = HELPERS[who];
  return h('div', { class: 'hx-head' }, helperAvatar(who, 52), h('div', {}, h('div', { class: 'hx-name' }, H.hello, h('span', { class: 'hx-role' }, H.role)), h('p', { class: 'hx-line' }, H.line)));
}

// ---------- Becka pane ----------
async function beckaPane(pane, opts, show) {
  try {
    const data = await api('/becka');
    refreshBeckaBadge();
    const onAsk = (w, o) => show(w, o);
    const ask = askBox('becka', async (q) => {
      ask.say('me', q);
      const wait = ask.say('them', h('span', { class: 'spin' }), ' Looking through real people and places…');
      try {
        const r = await api('/becka/ask', { method: 'POST', body: { text: q } });
        const items = [...(r.interests || []), ...(r.suggestions || [])];
        const kids = [];
        if (r.answer) kids.push(h('p', {}, r.answer));
        else if (items.length) kids.push(h('p', {}, `Here’s who and what I found for “${q}”. Tap Why? on any card.`));
        else kids.push(h('p', {}, `No real person, community or place on Feedessa matches “${q}” yet — and I never invent them.`));
        if (!(r.sources || []).length) kids.push(addSourceBox({ compact: true }));
        if (r.teach && r.teach.length) r.teach.forEach((t) => kids.push(h('p', { class: 'hx-mute' }, `For ${t.topic}, look for ${t.lookFor.slice(0, 3).join(', ')}.`)));
        if (r.expanded && r.expanded.length) kids.push(h('p', { class: 'hx-mute' }, 'Also looked for: ' + r.expanded.join(', ')));
        if (r.handoff) kids.push(hxBtn(r.handoff.label + ' →', 'handoff', () => show('beck', { ask: r.handoff.text })));
        wait.querySelector('.hx-bubble').replaceChildren(kids);
        items.forEach((s) => ask.thread.append(proposalCard(s, { who: 'becka', onAsk })));
      } catch (e) { wait.querySelector('.hx-bubble').replaceChildren(errBox(e)); }
    });
    ask.say('them', 'Tell me what you’re into and I’ll find people who post about it. Want places or topics instead? ', hxBtn('Ask Beck →', 'handoff', () => show('beck')));

    const sug = h('div');
    const gone = (card) => { card.remove(); if (!sug.querySelector('.hx-card')) sug.replaceChildren(h('p', { class: 'hx-empty' }, 'All caught up. I’ll suggest more as you follow, search, like and capture.')); refreshBeckaBadge(); };
    if (data.suggestions.length) data.suggestions.forEach((s) => sug.append(proposalCard(s, { who: 'becka', onGone: gone, onAsk })));
    else sug.append(h('p', { class: 'hx-empty' }, 'No real people to suggest yet — Feedessa is new and I never invent anyone. Below is who to look for; follow a few and I’ll get specific.'));

    const teach = h('div', { class: 'hx-teach' }, (data.coldStart || []).map((c) => h('details', { class: 'hx-kb' },
      h('summary', {}, h('b', {}, c.name), h('span', {}, `${c.people.length} kinds of people`)),
      h('ul', {}, c.people.map((p) => h('li', {}, p))),
      h('div', { class: 'row wrap' }, hxBtn('Find them in Discover', 'ghost tiny', () => { closeHelpers(); go('#/discover?category=' + c.category); }), hxBtn(`Ask Beck about ${c.name.split(' and ')[0]} topics`, 'ghost tiny', () => show('beck', { category: c.category }))))));

    const prof = h('details', { class: 'hx-kb' }, h('summary', {}, h('b', {}, 'What I know you like'), h('span', {}, `${(data.profile || []).length} signals`)));
    if (data.profile && data.profile.length) {
      prof.append(h('p', { class: 'hx-mute' }, 'Every item lists its source. Remove anything you don’t want me to use. This never changes your feed by itself.'));
      data.profile.forEach((sig) => { const el = h('div', { class: 'hx-sig' }, h('div', { class: 'grow' }, h('b', {}, sig.label), h('div', { class: 'hx-mute' }, sig.source + ' — ' + sig.reason)),
        hxBtn('Remove', 'ghost tiny', async (e) => { e.target.disabled = true; try { await api('/becka/forget', { method: 'POST', body: { key: sig.key } }); el.remove(); toast('Removed from what I know'); } catch (er) { toast(er.message); e.target.disabled = false; } })); prof.append(el); });
    } else prof.append(h('p', { class: 'hx-mute' }, 'I learn from your interests, searches, likes, saves, comments, captures, who you follow and who they follow.'));

    pane.replaceChildren(helperHead('becka'), ask.el, h('div', { class: 'row spread hx-picks-h' }, h('h3', { class: 'hx-h' }, 'People for you'), data.suggestions.length ? picksChip('becka') : null), sug, h('h3', { class: 'hx-h' }, 'Who to look for'), teach, prof, h('p', { class: 'hx-foot' }, 'Becka only proposes. Nothing reaches your feed unless you tap Follow.'));
    if (opts.ask) { ask.input.value = opts.ask; ask.el.querySelector('form').requestSubmit(); }
  } catch (e) { pane.replaceChildren(errBox(e)); }
}

// ---------- Beck pane ----------
async function beckPane(pane, opts, show) {
  try {
    const data = await api('/beck');
    const onAsk = (w, o) => show(w, o);
    const placesBox = h('div', { class: 'hx-places' });
    const placeCards = h('div');
    let myCoords = null;
    const cityIn = h('input', { type: 'search', id: 'beck-city', maxlength: '80', placeholder: 'A city or neighbourhood', 'aria-label': 'City for Beck to explore', value: data.place.city || '' });
    const status = h('p', { class: 'hx-mute' });
    const renderPlaces = (r, label) => {
      placeCards.replaceChildren();
      if (r.needLocation || r.unavailable) { status.textContent = r.message; return; }
      status.replaceChildren(`${r.places.length ? r.places.length + ' real places' : 'No matching places'} near ${r.where.name}${label ? ' for ' + label : ''}. `, h('span', { class: 'hx-attr' }, r.attribution || ''));
      const gone = (c) => c.remove();
      r.places.forEach((s) => placeCards.append(proposalCard(s, { who: 'beck', onGone: gone, onAsk })));
    };
    const geocodeClient = async (q) => {
      try {
        const j = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?' + new URLSearchParams({ name: q, count: '1', language: 'en', format: 'json' }))).json();
        const r = j.results && j.results[0];
        if (r && Number.isFinite(+r.latitude)) return { lat: r.latitude, lng: r.longitude, label: r.name || q };
      } catch { /* try Photon */ }
      try {
        const j = await (await fetch('https://photon.komoot.io/api/?' + new URLSearchParams({ q, limit: '1', lang: 'en' }))).json();
        const f = j.features && j.features[0]; const c = f && f.geometry && f.geometry.coordinates;
        if (c && Number.isFinite(+c[0])) return { lat: c[1], lng: c[0], label: (f.properties && f.properties.name) || q };
      } catch { /* leave it to the server error */ }
      return null;
    };
    const loadPlaces = async (q, label) => {
      status.replaceChildren(h('span', { class: 'spin' }), ' Checking the map…'); placeCards.replaceChildren();
      try {
        let r = await api('/beck/places?' + new URLSearchParams(q).toString());
        // Server geocoders can be blocked from the host; the browser often can still name the city.
        if ((r.unavailable || r.needLocation) && q.city && !q.lat) {
          const g = await geocodeClient(q.city);
          if (g) r = await api('/beck/places?' + new URLSearchParams({ lat: String(g.lat), lng: String(g.lng), label: g.label, ...(q.topic ? { topic: q.topic } : {}) }).toString());
        }
        renderPlaces(r, label);
      } catch (e) { status.textContent = e.message; }
    };
    const locBtn = hxBtn('📍 Near me', 'ghost', () => {
      if (!navigator.geolocation) return toast('This device can’t share its location.');
      status.replaceChildren(h('span', { class: 'spin' }), ' Waiting for your location…');
      navigator.geolocation.getCurrentPosition((pos) => { myCoords = { lat: pos.coords.latitude.toFixed(4), lng: pos.coords.longitude.toFixed(4) }; loadPlaces({ lat: pos.coords.latitude.toFixed(4), lng: pos.coords.longitude.toFixed(4), label: 'where you are', ...(opts.topic ? { topic: opts.topic } : {}) }, opts.topicName); },
        () => { status.textContent = 'Location not shared. Type a city instead.'; }, { timeout: 8000, maximumAge: 300000 });
    });
    const cityForm = h('form', { class: 'hx-ask', onsubmit: (e) => { e.preventDefault(); if (cityIn.value.trim().length < 2) return; loadPlaces({ city: cityIn.value.trim(), save: '1', ...(opts.topic ? { topic: opts.topic } : {}) }, opts.topicName); } },
      h('label', { for: 'beck-city', class: 'sr' }, 'City'), cityIn, h('button', { class: hxCls('primary'), type: 'submit' }, 'Explore'));
    placesBox.append(h('p', {}, opts.topicName ? `Places for “${opts.topicName}”: pick where to look.` : 'Real places from OpenStreetMap that fit what you follow. Following a place brings posts captured there into your feed.'), cityForm, h('div', { class: 'row wrap' }, locBtn), status, placeCards);

    const ask = askBox('beck', async (q) => {
      ask.say('me', q);
      const wait = ask.say('them', h('span', { class: 'spin' }), ' Thinking…');
      try {
        const body = { text: q };
        const c = myCoords || (opts.lat && opts.lng ? { lat: opts.lat, lng: opts.lng } : null);
        if (c) { body.lat = c.lat; body.lng = c.lng; }
        const r = await api('/beck/ask', { method: 'POST', body });
        const kids = [h('p', {}, r.reply)];
        if (r.places) {
          if (r.places.needLocation || r.places.unavailable) kids.push(h('p', { class: 'hx-mute' }, r.places.message));
          else kids.push(h('p', { class: 'hx-mute' }, `${r.places.places.length} real places near ${r.places.where.name}. ${r.places.attribution || ''}`));
        }
        if (!(r.sources || []).length && !r.places) kids.push(addSourceBox({ compact: true }));
        if (r.handoff) kids.push(hxBtn(r.handoff.label + ' →', 'handoff', () => show('becka', { ask: r.handoff.text })));
        wait.querySelector('.hx-bubble').replaceChildren(kids);
        [...(r.sources || []), ...r.suggestions, ...(r.places && r.places.places ? r.places.places : []), ...r.deeper].forEach((s) => ask.thread.append(proposalCard(s, { who: 'beck', onAsk })));
        if (r.places && r.places.needLocation) { placesBox.scrollIntoView({ behavior: 'smooth', block: 'start' }); cityIn.focus(); }
      } catch (e) { wait.querySelector('.hx-bubble').replaceChildren(errBox(e)); }
    });
    ask.say('them', data.coldStart ? 'You’re just getting started, so here are good first topics from every interest. Ask me about anything — a hobby, a dish, a city.' : 'Ask me about a topic, or where to find it — “coffee in Paris”, “climbing near me”. Want people instead? ', !data.coldStart && hxBtn('Ask Becka →', 'handoff', () => show('becka')));

    const sug = h('div');
    const gone = (card) => { card.remove(); if (!sug.querySelector('.hx-card')) sug.replaceChildren(h('p', { class: 'hx-empty' }, 'That’s every topic I had for now. Explore by interest below.')); };
    data.suggestions.forEach((s) => sug.append(proposalCard(s, { who: 'beck', onGone: gone, onAsk })));

    const explore = h('div', { class: 'hx-teach' }, data.explore.map((c) => {
      const d = h('details', { class: 'hx-kb', open: opts.category === c.slug ? '' : null }, h('summary', {}, h('b', {}, c.name), h('span', {}, `${c.topics} topics`)), h('p', { class: 'hx-mute' }, c.intro));
      const list = h('div', { class: 'hx-topics' });
      d.addEventListener('toggle', async () => {
        if (!d.open || list.childElementCount) return;
        list.append(c.starters.map((t) => h('a', { class: 'hx-topic', href: `#/topic/${t.key}`, onclick: () => closeHelpers() }, t.name)));
        list.append(h('a', { class: 'hx-topic more', href: '#/cat/' + c.slug, onclick: () => closeHelpers() }, 'All of ' + c.name.split(' and ')[0] + ' →'));
      });
      d.append(list, h('div', { class: 'row wrap' }, hxBtn('Places for this', 'ghost tiny', () => { opts.topic = null; opts.topicName = c.name; placesBox.scrollIntoView({ behavior: 'smooth' }); loadPlaces({ category: c.slug, ...(cityIn.value.trim() ? { city: cityIn.value.trim() } : {}) }, c.name); }), hxBtn('Who to follow', 'ghost tiny', () => show('becka', { ask: c.name.split(' and ')[0] }))));
      if (d.open) d.dispatchEvent(new Event('toggle'));
      return d;
    }));

    pane.replaceChildren(helperHead('beck'), ask.el,
      h('div', { class: 'row spread hx-picks-h' }, h('h3', { class: 'hx-h' }, data.coldStart ? 'Good first topics' : 'Topics for you'), data.suggestions.length ? picksChip('beck') : null), sug,
      h('h3', { class: 'hx-h', id: 'beck-places' }, 'Places'), placesBox,
      h('h3', { class: 'hx-h' }, 'Explore by interest'), explore,
      h('p', { class: 'hx-foot' }, 'Beck only proposes. Topics come from his built-in guide; places from OpenStreetMap. Nothing reaches your feed unless you tap Follow.'));

    // Opened with context (topic page, capture result, handoff)
    if (opts.lat && opts.lng) loadPlaces({ lat: opts.lat, lng: opts.lng, label: opts.label || 'your capture', ...(opts.topic ? { topic: opts.topic } : {}), ...(opts.category ? { category: opts.category } : {}) }, opts.topicName);
    else if (opts.topic || opts.category) { if (data.place.city || data.place.hasCapture) loadPlaces({ ...(opts.topic ? { topic: opts.topic } : { category: opts.category }) }, opts.topicName); else status.textContent = 'Tell me a city, or tap Near me, and I’ll look for places.'; }
    else if (data.place.city || data.place.hasCapture) loadPlaces({});
    else status.textContent = 'Tell me a city, or tap Near me, and I’ll look for real places that fit your interests.';
    if (opts.topic || opts.lat) setTimeout(() => placesBox.scrollIntoView({ block: 'start' }), 60);
    if (opts.ask) { ask.input.value = opts.ask; ask.el.querySelector('form').requestSubmit(); }
  } catch (e) { pane.replaceChildren(errBox(e)); }
}

// ---------- entry points ----------
// A compact strip with both helpers, used on the feed, Discover and category pages. It is UI, not content:
// nothing here is a post and nothing enters the feed.
function helperStrip({ context = 'feed', category, categoryName } = {}) {
  const lines = {
    feed: ['People worth following', 'Topics & places near you'],
    discover: ['Who to follow here', 'Topics & places to explore'],
    category: [`Who to follow in ${categoryName || 'this interest'}`, `Topics & places in ${categoryName || 'this interest'}`],
  }[context];
  return h('div', { class: 'hx-strip', role: 'group', 'aria-label': 'Your helpers' },
    h('button', { class: 'hx-strip-b', type: 'button', onclick: () => openHelper('becka', category ? { ask: categoryName ? categoryName.split(' and ')[0] : '' } : {}) }, helperAvatar('becka', 34), h('span', {}, h('b', {}, 'Becka'), h('small', {}, lines[0]))),
    h('button', { class: 'hx-strip-b', type: 'button', onclick: () => openHelper('beck', category ? { category } : {}) }, helperAvatar('beck', 34), h('span', {}, h('b', {}, 'Beck'), h('small', {}, lines[1]))));
}

// Beck's topics for one category, from the built-in guide (cold-start friendly)
async function beckCategoryBlock(slug, name) {
  const box = h('div', { class: 'hx-catblock' });
  try {
    const r = await api('/beck/topic-list/' + encodeURIComponent(slug));
    box.append(h('div', { class: 'hx-catblock-h' }, helperAvatar('beck', 30), h('div', {}, h('b', {}, `Beck’s guide to ${(name || r.name || '').split(' and ')[0]}`), h('small', {}, r.intro))),
      h('div', { class: 'hx-topics' }, r.topics.map((t) => h('a', { class: 'hx-topic' + (t.following ? ' on' : ''), href: `#/topic/${t.key}` }, t.following ? '✓ ' + t.name : t.name))));
  } catch { /* the page works without it */ }
  return box;
}

// ---------- topic page (#/topic/:cat/:slug) ----------
async function topicPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'discover');
  try {
    const d = await api(`/beck/topic/${encodeURIComponent(params.cat)}/${encodeURIComponent(params.slug)}`);
    const t = d.topic;
    let following = d.following;
    const fb = hxBtn('', 'primary');
    const paint = () => { fb.textContent = following ? 'Following ✓' : 'Follow topic'; fb.setAttribute('aria-pressed', String(following)); };
    paint();
    fb.addEventListener('click', async () => {
      fb.disabled = true;
      try { await api('/beck/follow-topic', { method: following ? 'DELETE' : 'POST', body: { topic: t.key } }); following = !following; paint(); toast(following ? 'Following — posts on this topic will reach your feed' : 'Unfollowed'); } catch (e) { toast(e.message); }
      fb.disabled = false;
    });
    view.replaceChildren(
      h('p', { class: 'small' }, h('a', { href: '#/cat/' + d.category.slug }, '← ' + d.category.name)),
      h('section', { class: 'hx-topic-hero' },
        h('div', { class: 'hx-kicker' }, helperAvatar('beck', 26), 'Beck explains'),
        h('h1', {}, t.name),
        h('p', { class: 'hx-about' }, t.about),
        h('div', { class: 'hx-actions' }, fb, t.placeable && hxBtn('Places for this', 'ghost', () => openHelper('beck', { topic: t.key, topicName: t.name })), hxBtn('Ask Beck', 'ghost', () => openHelper('beck', { ask: t.name })), hxBtn('Feed the Feed', 'ghost', () => openFtf({ topic: t.key }))),
        h('p', { class: 'hx-mute' }, d.subject ? `${d.subject.followers === 1 ? '1 person follows' : d.subject.followers + ' people follow'} this on Feedessa · ${plural(d.subject.posts, 'post')}` : 'Nobody on Feedessa follows this yet — you could be first. Following it brings posts tagged with it into your feed.')),
      sourcesSection(`/sources/topic/${encodeURIComponent(params.cat)}/${encodeURIComponent(params.slug)}`, { name: t.name, share: { title: t.name, kind: 'topic', path: `/s/topic/${t.key}` } }),
      h('section', { class: 'hx-card flat' }, h('h3', { class: 'hx-h' }, 'What to look for'),
        h('ul', {}, d.lookFor.sources.map((s) => h('li', {}, s[0].toUpperCase() + s.slice(1)))),
        h('div', { class: 'hx-handoff' }, helperAvatar('becka', 30), h('div', { class: 'grow' }, h('b', {}, 'Becka'), h('small', {}, 'finds real people who post about this')), hxBtn(d.handoff.label.replace('Ask Becka ', '').replace(/^w/, 'W') + ' →', 'handoff', () => openHelper('becka', { ask: t.name })))),
      d.related.length > 0 && h('section', {}, h('h3', { class: 'rhead' }, 'Related topics'), h('div', { class: 'hx-topics' }, d.related.map((r) => h('a', { class: 'hx-topic' + (r.following ? ' on' : ''), href: `#/topic/${r.key}` }, (r.following ? '✓ ' : '') + r.name, h('small', {}, r.category === t.category ? '' : ' · ' + r.category))))),
      h('p', { class: 'small muted' }, d.note));
  } catch (e) { view.replaceChildren(errBox(e)); }
}
route('/topic/:cat/:slug', async (p) => { if (!F.me) { try { await refreshMe(); } catch { return go('#/auth'); } } if (!F.me.onboarded) return go('#/onboarding'); return topicPage(p); });
// Leaving the screen (any hash change) closes the helper sheet so it never covers the next page.
window.addEventListener('hashchange', () => closeHelpers());
