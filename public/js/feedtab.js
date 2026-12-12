'use strict';
// Feed tab: real articles about exactly what you follow, strictly newest first. Never ranked, never padded.
async function feedTabPage() {
  const root = h('div', { class: 'feedtab-root' },
    h('div', { class: 'ft-head' }, h('h1', {}, 'Feed'), h('p', { class: 'small muted' }, 'Real articles about exactly what you follow — newest first. No algorithm, no ranking.')),
    h('p', { class: 'small muted ft-loading' }, 'Fetching the latest articles…'));
  shell(root, 'feed');
  let d;
  try { d = await api('/feedtab'); } catch (e) { root.querySelector('.ft-loading').textContent = e.message; return; }
  if (!document.body.contains(root)) return;
  root.querySelector('.ft-loading').remove();
  if (!d.following.length) {
    root.append(richEmpty({ art: 'search', title: 'You aren’t following anything yet', body: 'Your Feed only shows real articles about the topics, places, products and news sources you follow. Follow something — say, Xbox — and the latest Xbox news shows up here, newest first.', actions: [{ label: 'Discover', href: '#/discover' }, { label: 'Search', href: '#/search', kind: 'ghost' }] }));
    return;
  }
  const chips = h('div', { class: 'ft-following' }, h('span', { class: 'small muted' }, 'Showing news for: '),
    d.following.map((f) => h('span', { class: 'chip ft-chip', title: f.label }, f.name)),
    h('a', { class: 'small', href: '#/following' }, 'Manage'));
  root.append(chips);
  if (d.failed && d.failed.length) root.append(h('p', { class: 'small muted' }, `Couldn’t reach the news source for ${d.failed.join(', ')} just now — it will retry shortly.`));
  if (!d.items.length) {
    root.append(richEmpty({ compact: true, art: 'search', title: 'No articles yet', body: 'Nothing has been published about what you follow yet, or the sources haven’t answered. Feedessa never fills this space with anything else — check back soon.' }));
    return;
  }
  root.append(h('ol', { class: 'ft-list' }, d.items.map((it) => h('li', { class: 'ft-item card' },
    h('a', { class: 'ft-link', href: it.url, target: '_blank', rel: 'noopener noreferrer' },
      it.image && h('img', { class: 'ft-img', src: it.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }),
      h('div', { class: 'ft-body' },
        h('div', { class: 'ft-meta small muted' }, it.publisher ? h('strong', {}, it.publisher) : domainOf(it.url), ' · ', h('time', { datetime: it.publishedAt, title: new Date(it.publishedAt).toLocaleString() }, timeAgo(it.publishedAt))),
        h('h3', { class: 'ft-title' }, it.title),
        it.excerpt && h('p', { class: 'ft-ex small' }, it.excerpt))),
    h('div', { class: 'ft-why small muted' }, 'Because you follow ', it.via.map((v, i) => [i ? ', ' : '', h('strong', {}, v.name), ` (${v.label})`]))))));
}
