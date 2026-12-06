'use strict';
// ---- Public sources: real publishers, writers, video channels and podcasts, read from their own feeds ----
// Browse surfaces (topic / category / source pages) show the latest items newest first, never ranked.
// Nothing enters the feed until the user taps Follow. Every item links out to the original.

function shareLink({ url, title, text }) {
  const fallback = () => {
    let m;
    const copy = h('button', { class: 'btn block', type: 'button' }, 'Copy link');
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(url); toast('Link copied'); m.close(); }
      catch { const inp = h('input', { value: url, readonly: true, 'aria-label': 'Link' }); copy.replaceWith(inp); inp.focus(); inp.select(); toast('Copy the link above'); }
    });
    m = modal('Share', h('div', { class: 'share-sheet' }, copy,
      h('a', { class: 'btn block ghost', href: 'sms:&body=' + encodeURIComponent(text + ' ' + url) }, 'Text it'),
      h('a', { class: 'btn block ghost', href: 'mailto:?subject=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(text + '\n' + url) }, 'Email')));
  };
  if (navigator.share) { navigator.share({ title, text, url }).catch((e) => { if (e && e.name !== 'AbortError') fallback(); }); return; }
  fallback();
}

const srcAvatar = (s) => h('div', { class: 'avatar src-av', 'data-kind': s.kind || '' }, initial(s.name));

// One item from a public source: a ticket-stub card (.post) with the publisher, original title, short excerpt,
// original time, thumbnail only if the feed has one, link-out, "Why you see this", Save and Share.
function itemCard(it, { onRemove } = {}) {
  const s = it.source;
  const card = h('article', { class: 'post src-item', 'data-item': it.id });
  card.append(h('div', { class: 'head' }, srcAvatar(s),
    h('div', { class: 'grow' }, h('a', { href: '#/source/' + s.id }, s.name),
      h('div', { class: 'small muted' }, s.kindLabel + ' · ' + domainOf(it.url) + ' · ', h('time', { datetime: it.publishedAt, title: new Date(it.publishedAt).toLocaleString() }, timeAgo(it.publishedAt))))));
  if (it.why && it.why.length) card.append(h('div', { class: 'why' }, 'Why you see this: ' + it.why.join(' · ')));
  const body = h('a', { class: 'src-link', href: it.url, target: '_blank', rel: 'noopener noreferrer nofollow', 'data-trusted': '1' },
    it.image ? h('img', { class: 'src-thumb', src: it.image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null,
    h('div', { class: 'src-text' }, h('h3', { class: 'src-title' }, it.title), it.excerpt ? h('p', { class: 'src-excerpt' }, it.excerpt) : null,
      h('span', { class: 'src-out' }, 'Read on ' + domainOf(it.url) + ' ↗')));
  card.append(body);
  const saveBtn = h('button', { type: 'button', 'aria-pressed': String(!!it.saved) }, icon('bookmark'), h('span', {}, it.saved ? 'Saved' : 'Save'));
  const paint = () => { saveBtn.classList.toggle('on', !!it.saved); saveBtn.setAttribute('aria-pressed', String(!!it.saved)); saveBtn.lastChild.textContent = it.saved ? 'Saved' : 'Save'; };
  paint();
  let busy = false;
  saveBtn.addEventListener('click', async () => {
    if (busy) return; busy = true;
    const was = !!it.saved; it.saved = !was; paint();
    try { await api(`/source-items/${it.id}/save`, { method: was ? 'DELETE' : 'POST' }); toast(it.saved ? 'Saved to your profile' : 'Removed from saved'); if (!it.saved && onRemove) onRemove(card); }
    catch (e) { it.saved = was; paint(); toast(e.message); }
    busy = false;
  });
  const shareBtn = h('button', { type: 'button', 'aria-label': 'Share' }, icon('share'), h('span', {}, 'Share'));
  shareBtn.addEventListener('click', () => shareLink({ url: it.url, title: it.title, text: `${it.title} — ${s.name} (found on Feedessa)` }));
  card.append(h('div', { class: 'actions' }, h('a', { class: 'src-open', href: it.url, target: '_blank', rel: 'noopener noreferrer nofollow', 'data-trusted': '1', 'aria-label': 'Open original' }, '↗', h('span', {}, 'Open')), saveBtn, shareBtn,
    typeof moreButton === 'function' ? moreButton('Item options', () => [{ label: 'Report this item', danger: true, run: () => openReport({ type: 'source_item', id: it.id, name: s.name }) }]) : null));
  return card;
}

// A source you could follow: name, kind, why line, latest post, Follow.
function sourceTile(s, { compact = false } = {}) {
  return h('div', { class: 'src-tile' + (compact ? ' compact' : '') },
    h('div', { class: 'src-tile-h' }, srcAvatar(s), h('div', { class: 'grow' }, h('a', { class: 't', href: '#/source/' + s.id }, s.name), h('div', { class: 's' }, s.kindLabel))),
    h('p', { class: 'src-why' }, s.why),
    s.latest ? h('p', { class: 'src-latest' }, h('span', {}, 'Latest: '), h('i', {}, s.latest.title), ' · ' + timeAgo(s.latest.publishedAt || s.latest.at)) : h('p', { class: 'src-latest' }, 'New posts load when you open it.'),
    h('div', { class: 'row' }, followBtn('source', s.id, s.following, { onchange: (on) => toast(on ? `Following ${s.name} — its new posts will appear in your feed` : `Unfollowed ${s.name}`) }),
      h('a', { class: 'btn small ghost', href: '#/source/' + s.id }, 'Preview')));
}

// "Sources to follow" + "Latest from these sources" for a topic or a category.
function sourcesSection(path, { name, share } = {}) {
  const box = h('section', { class: 'src-section' }, h('div', { class: 'src-h' }, h('h2', {}, 'Sources to follow'), h('span', { class: 'small muted' }, 'real public feeds')), skeletonPosts(1));
  let shown = false;
  const render = (r) => {
    const row = h('div', { class: 'src-row', role: 'list' });
    const first = r.sources.slice(0, 12);
    first.forEach((s) => row.append(h('div', { role: 'listitem' }, sourceTile(s))));
    const kids = [h('div', { class: 'src-h' }, h('h2', {}, 'Sources to follow'), h('span', { class: 'small muted' }, `${r.sources.length} real public feed${r.sources.length === 1 ? '' : 's'}${r.broader ? ' · includes ' + r.category.name : ''}`))];
    if (!r.sources.length) kids.push(h('div', { class: 'empty small' }, `No verified public source for ${name} yet. Add one by link below.`));
    else kids.push(row);
    if (r.sources.length > 12) {
      const all = h('button', { class: 'btn small ghost', type: 'button' }, `Show all ${r.sources.length}`);
      all.addEventListener('click', () => { r.sources.slice(12).forEach((s) => row.append(h('div', { role: 'listitem' }, sourceTile(s)))); all.remove(); });
      kids.push(all);
    }
    const head = h('div', { class: 'src-h' }, h('h2', {}, 'Latest from these sources'),
      h('span', { class: 'row' }, share && h('button', { class: 'btn small ghost', type: 'button', onclick: () => shareLink({ url: location.origin + '/' + share.path, title: share.title, text: `${share.title} on Feedessa` }) }, icon('share'), ' Share')));
    kids.push(head, h('p', { class: 'small muted' }, 'Newest first, straight from each publisher. Not in your feed unless you follow the source.'));
    const list = h('div', { class: 'src-list' });
    kids.push(list);
    box.replaceChildren(...kids);
    const empty = r.refreshing
      ? h('div', { class: 'empty small' }, 'Fetching the newest posts from these sources… refresh in a moment.')
      : h('div', { class: 'empty small' }, `Nothing published in the last month by these sources. Follow one and new posts will reach your feed as soon as they appear.`);
    let firstPage = r;
    pagedList(list, async (c) => { if (firstPage) { const x = firstPage; firstPage = null; return { posts: x.items, next: x.next }; } const y = await api(path + '?cursor=' + encodeURIComponent(c)); return { posts: y.items, next: y.next }; }, (it) => itemCard(it), r.sources.length ? empty : null);
    shown = true;
    // A cold topic (nothing cached yet) refreshes in the background; show the result once without a reload.
    if (r.refreshing && !r.items.length) setTimeout(async () => { if (!box.isConnected) return; try { const again = await api(path); if (again.items.length) render(again); } catch { /* keep the honest empty state */ } }, 5000);
  };
  api(path).then(render).catch((e) => { if (!shown) box.replaceChildren(errBox(e)); });
  return box;
}

// Paste a site or feed address; Feedessa looks for its RSS/Atom feed. Adding never follows by itself.
function addSourceBox({ compact = false } = {}) {
  const input = h('input', { type: 'url', inputmode: 'url', maxlength: '500', placeholder: 'Paste a site or feed address, e.g. theverge.com', 'aria-label': 'Website or feed address' });
  const out = h('div', { class: 'src-add-out', 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn small accent', type: 'submit' }, 'Find feed');
  const form = h('form', { class: 'src-add' + (compact ? ' compact' : ''), onsubmit: async (e) => {
    e.preventDefault();
    const url = input.value.trim(); if (url.length < 3) return;
    btn.disabled = true; out.replaceChildren(h('span', { class: 'spin' }), ' Looking for a public feed…');
    try {
      const r = await api('/sources/discover', { method: 'POST', body: { url } });
      out.replaceChildren(sourceTile({ ...r.source, latest: r.items[0] ? { title: r.items[0].title, at: r.items[0].publishedAt } : null }, { compact: true }));
    } catch (er) { out.replaceChildren(errBox(er)); }
    btn.disabled = false;
  } }, h('label', { class: compact ? 'sr' : 'small muted' }, 'Add a source by link'), h('div', { class: 'row' }, input, btn));
  return h('div', {}, form, out);
}

// #/source/:id — one source: who it is, why follow, its latest items.
async function sourcePage(params) {
  const view = h('div', {}, loading());
  shell(view, 'discover');
  try {
    const r = await api('/sources/' + encodeURIComponent(params.id));
    const s = r.source;
    view.replaceChildren(
      h('p', { class: 'small' }, h('a', { href: '#/discover', onclick: (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } } }, '← Back')),
      h('section', { class: 'src-hero' }, srcAvatar(s), h('div', { class: 'grow' }, h('h1', {}, s.name), h('p', { class: 'muted' }, `${s.kindLabel} · ${plural(s.followers, 'follower')} on Feedessa`),
        h('p', {}, s.why), h('div', { class: 'row wrap' }, followBtn('source', s.id, s.following, { onchange: (on) => toast(on ? 'Following — new posts will appear in your feed' : 'Unfollowed') }),
          h('a', { class: 'btn small ghost', href: s.homepage, target: '_blank', rel: 'noopener noreferrer nofollow' }, 'Website ↗')))),
      r.topics.length ? h('div', { class: 'tags' }, r.topics.map((t) => h('a', { class: 'chip', href: '#/topic/' + t.key }, t.name))) : null,
      sectionHead('Latest', h('span', { class: 'small muted' }, 'newest first · from ' + domainOf(s.homepage))));
    const list = h('div'); view.append(list);
    let firstPage = r;
    await pagedList(list, async (c) => { if (firstPage) { const x = firstPage; firstPage = null; return { posts: x.items, next: x.next }; } const y = await api(`/sources/${s.id}?cursor=` + encodeURIComponent(c)); return { posts: y.items, next: y.next }; },
      (it) => itemCard(it), h('div', { class: 'empty small' }, r.refreshing ? 'Fetching the newest posts… refresh in a moment.' : 'No posts from the last month.'));
    view.append(h('p', { class: 'small muted' }, 'Titles and short excerpts come from the publisher’s public feed. Tap any item to read it on their site.'));
  } catch (e) { view.replaceChildren(errBox(e)); }
}
route('/source/:id', async (p) => { if (!F.me) { try { await refreshMe(); } catch { return go('#/auth'); } } if (!F.me.onboarded) return go('#/onboarding'); return sourcePage(p); });
