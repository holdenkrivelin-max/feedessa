'use strict';
// ---- Discover, Search, Following, Profile, Category/Community/Center, Feed Control, Notifications, About ----

const DISCOVER_NOTE = h.bind(null, 'div', { class: 'note' });

async function discoverPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'discover');
  try {
    const slug = params.query.category || '';
    const [{ categories }, d] = await Promise.all([api('/categories'), api('/discover' + (slug ? '?category=' + encodeURIComponent(slug) : ''))]);
    view.replaceChildren(
      h('h1', {}, 'Discover'),
      DISCOVER_NOTE('Explore freely. ', h('b', {}, 'Nothing here enters your home feed unless you tap Follow.')),
      helperStrip(slug ? { context: 'category', category: slug, categoryName: d.category.name } : { context: 'discover' }),
      !slug && typeof beckMapSection === 'function' ? h('div', { class: 'fm-map-slot' }) : null,
      h('div', { class: 'row wrap', style: 'margin:.6rem 0' },
        h('a', { class: 'chip' + (!slug ? ' on' : ''), href: '#/discover' }, 'All interests'),
        categories.map((c) => h('a', { class: 'chip' + (slug === c.slug ? ' on' : ''), href: '#/discover?category=' + c.slug }, c.name))),
      slug && h('p', { class: 'small' }, h('a', { href: '#/cat/' + slug }, 'Open the “' + d.category.name + '” page →')),
      sectionHead('Interests'),
      h('div', { class: 'catgrid' }, categories.filter((c) => !slug || c.slug === slug).map((c) => h('a', { class: 'catcard' + (c.picked ? ' on' : ''), href: '#/cat/' + c.slug }, c.name, h('span', { class: 'meta' }, `${plural(c.creators, 'creator')} · ${plural(c.subjects, 'subject')} · ${plural(c.communities, 'community', 'communities')}`)))),
      (!d.creators.length && !d.publishers.length && !d.subjects.length && !d.communities.length)
        ? richEmpty({ art: 'discover', title: 'Discover starts with you', body: 'Feedessa is new and has no pre-made accounts, so there’s nothing to browse yet — and nothing fake pretending otherwise. Creators, subjects and communities appear here as real people join and post.',
          steps: ['Open an interest above', 'Create the first subject or community there', 'Invite friends, post, and let others find you'],
          actions: [{ label: 'Open an interest', href: '#/cat/' + ((categories.find((c) => c.picked) || categories[0]).slug) }, TOUR_LINK] })
        : [sectionHead('Creators'), listOrEmpty(d.creators.map(userItem), 'No creators here yet.'),
          sectionHead('Publishers'), listOrEmpty(d.publishers.map(userItem), 'No publishers here yet.'),
          sectionHead('Subjects'), listOrEmpty(d.subjects.map((s) => subjectItem(s, { showCat: true })), 'No subjects yet. Open a category to create one.'),
          sectionHead('Communities'), listOrEmpty(d.communities.map((c) => communityItem(c, { showCat: true })), 'No communities yet. Open a category to start one.')]);
    const slot = view.querySelector('.fm-map-slot');
    if (slot) beckMapSection().then((m) => slot.replaceWith(m));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

async function categoryPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'discover');
  try {
    const promptP = typeof promptCard === 'function' ? api('/prompts/' + params.slug).catch(() => null) : null;
    const blocksP = categoryBlocks(params.slug);
    const beckP = beckCategoryBlock(params.slug, null); // starts now; filled in after the page paints
    const d = await api('/categories/' + params.slug);
    const blocks = await blocksP;
    const prompt = promptP ? await promptP : null;
    const beckSlot = h('div', { class: 'hx-catslot' });
    view.replaceChildren(
      h('p', { class: 'small' }, h('a', { href: '#/discover' }, '← Discover')),
      h('h1', {}, d.category.name),
      DISCOVER_NOTE('Browsing this page never changes your feed. Only a Follow tap does.'),
      beckSlot,
      helperStrip({ context: 'category', category: params.slug, categoryName: d.category.name }),
      sourcesSection('/sources/category/' + encodeURIComponent(params.slug), { name: d.category.name, share: { title: d.category.name, kind: 'category', path: '/s/cat/' + params.slug } }),
      typeof topicSocialBar === 'function' ? topicSocialBar(d.category) : null,
      prompt ? h('div', { id: 'topic-prompt' }, promptCard(params.slug, { compact: !params.query.prompt, focus: !!params.query.prompt, preload: prompt })) : null,
      blocks,
      sectionHead('Recent posts here', h('span', { class: 'small muted' }, 'newest first · not in your feed unless you follow')));
    const list = h('div'); view.append(list);
    if (!d.posts.length) list.append(richEmpty({ compact: true, art: 'feed', title: 'No posts here yet', body: 'Be the first to post in this category — or follow it above and its posts will show up in your feed as soon as anyone writes one.', actions: [{ label: 'Write a post', href: '#/compose' }] }));
    d.posts.forEach((p) => list.append(postCard(p)));
    beckP.then((b) => { if (b && beckSlot.isConnected) beckSlot.replaceChildren(...b.childNodes); }).catch(() => {});
    if (params.query.prompt) setTimeout(() => document.getElementById('topic-prompt')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 120);
    view.append(h('p', { class: 'small' }, h('a', { href: '#/control' }, d.category.hidden ? 'This category is hidden in your Feed Control.' : 'Hide this category from your feed →')));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

async function communityPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'discover');
  try {
    const d = await api('/communities/' + params.id);
    const c = d.community;
    view.replaceChildren(h('p', { class: 'small' }, h('a', { href: '#/discover' }, '← Discover')), h('h1', {}, c.name),
      h('p', { class: 'muted' }, c.categoryName + ' · ' + plural(c.followers, 'follower')), c.description && h('p', {}, c.description),
      h('div', { class: 'row' }, followBtn('community', c.id, c.following), h('a', { class: 'btn small ghost', href: '#/compose' }, 'Post'), shareChip({ kind: 'community', target: c.id, path: `/s/c/${c.id}`, title: c.name, text: `${c.name} — a community on Feedessa` })),
      DISCOVER_NOTE('Following a community is what brings its posts into your feed.'), h('h3', { style: 'margin-top:1rem' }, 'Posts'));
    await pagedList(view, (b) => api(`/communities/${c.id}` + (b ? '?before=' + b : '')), (p) => postCard(p), richEmpty({ compact: true, art: 'people', title: 'No posts in this community yet', body: 'Follow it to bring its posts into your feed, or start the conversation.', actions: [{ label: 'Write a post', href: '#/compose' }] }));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ===== Search =====
async function searchPage(params) {
  const view = h('div');
  shell(view, 'search');
  const q = params.query.q || '';
  const input = h('input', { type: 'search', value: q, placeholder: 'Search topics, creators', 'aria-label': 'Search', maxlength: '80', autofocus: !q });
  const out = h('div');
  view.append(h('h1', {}, 'Search'), h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); go('#/search?q=' + encodeURIComponent(input.value.trim())); } }, input, h('button', { class: 'btn accent', type: 'submit' }, 'Go')), out);
  if (!q) return out.append(richEmpty({ art: 'search', title: 'Search for anything you care about', body: 'Search finds interests, topics, creators, communities, places and posts. It never adds anything to your feed — only a Follow tap does. Becka can use your searches to suggest things (you control that in Feed Control).',
    peek: h('div', { class: 'row wrap', style: 'justify-content:center' }, ['street photography', 'ramen', 'jazz', 'sourdough'].map((t) => h('a', { class: 'chip', href: '#/search?q=' + encodeURIComponent(t) }, t))),
    actions: [{ label: 'Browse by interest', href: '#/discover', kind: 'ghost' }] }));
  out.append(loading());
  try {
    const [r, sr] = await Promise.all([api('/search?q=' + encodeURIComponent(q)), q.trim().length >= 2 ? api('/sources?q=' + encodeURIComponent(q)).catch(() => ({ sources: [] })) : { sources: [] }]);
    const none = !r.interests.length && !r.creators.length && !r.publishers.length && !r.subjects.length && !r.communities.length && !r.posts.length && !sr.sources.length;
    out.replaceChildren(
      none && richEmpty({ art: 'search', title: 'No results', body: `Nothing matches “${q}” yet. Feedessa only shows what real people have posted, so a quiet search is an honest one — try another word, or be the first to post about it.`, actions: [{ label: 'Browse interests', href: '#/discover' }, { label: 'Write a post', href: '#/compose', kind: 'ghost' }] }),
      r.interests.length > 0 && [sectionHead('Interests'), h('div', { class: 'list' }, r.interests.map((c) => h('div', { class: 'item' }, h('a', { class: 't grow', href: '#/cat/' + c.slug }, c.name), followBtn('category', c.id, c.following, { label: 'Follow category' }))))],
      sr.sources.length > 0 && [sectionHead('Public sources', h('span', { class: 'small muted' }, 'real feeds · follow to add to your feed')), h('div', { class: 'src-row', role: 'list' }, sr.sources.map((x) => h('div', { role: 'listitem' }, sourceTile(x))))],
      r.subjects.length > 0 && [sectionHead('Topics (subjects)'), h('div', { class: 'list' }, r.subjects.map((s) => subjectItem(s, { showCat: true })))],
      r.communities.length > 0 && [sectionHead('Communities'), h('div', { class: 'list' }, r.communities.map((c) => communityItem(c, { showCat: true })))],
      r.creators.length > 0 && [sectionHead('Creators'), h('div', { class: 'list' }, r.creators.map(userItem))],
      r.publishers.length > 0 && [sectionHead('Publishers'), h('div', { class: 'list' }, r.publishers.map(userItem))],
      (r.centers || []).length > 0 && [sectionHead('Places & attractions'), h('div', { class: 'list' }, r.centers.map((c) => h('div', { class: 'item' }, h('a', { class: 't grow', href: '#/center/' + c.id }, c.name), followBtn('center', c.id, c.following, { label: 'Follow' }))))],
      r.posts.length > 0 && [sectionHead('Content', h('span', { class: 'small muted' }, 'search results are not your feed')), r.posts.map((p) => postCard(p))]);
  } catch (e) { out.replaceChildren(errBox(e)); }
}

// ===== Following manager =====
async function followingPage() {
  const view = h('div', {}, loading());
  shell(view, 'profile');
  try {
    const d = await api('/following');
    const row = (type, id, title, sub, href) => {
      const el = h('div', { class: 'item' }, h('div', { class: 'grow' }, href ? h('a', { class: 't', href }, title) : h('div', { class: 't' }, title), h('div', { class: 's' }, sub)));
      el.append(h('button', { class: 'btn small danger', 'aria-label': 'Unfollow ' + title, onclick: async (e) => { e.target.disabled = true; try { await api('/follows', { method: 'DELETE', body: { type, id } }); el.remove(); toast(`Unfollowed ${title} — its posts are off your feed`); } catch (er) { toast(er.message); e.target.disabled = false; } } }, 'Unfollow'));
      return el;
    };
    const last = (x) => `${plural(x.posts, 'post')} · ${x.lastPostAt ? 'last ' + timeAgo(x.lastPostAt) + ' ago' : 'no posts yet'}`;
    d.centers = d.centers || []; d.sources = d.sources || []; d.products = d.products || [];
    const total = d.creators.length + d.publishers.length + d.subjects.length + d.communities.length + d.categories.length + d.centers.length + d.sources.length + d.products.length;
    view.replaceChildren(h('p', { class: 'small' }, h('a', { href: '#/profile' }, '← Profile')), h('h1', {}, 'Following'),
      h('p', { class: 'muted' }, 'Everything that can reach your feed, in one place. Unfollow anything with one tap.'),
      typeof followManagePanel === 'function' ? followManagePanel() : null,
      !total && richEmpty({ art: 'people', title: 'You aren’t following anything', body: 'This is your control room: every creator, subject, community, category and place that can reach your feed will be listed here, each with a one-tap Unfollow.', steps: ['Find something in Discover or Search', 'Tap Follow', 'It appears here — and in your feed'], actions: [{ label: 'Discover', href: '#/discover' }, TOUR_LINK] }),
      d.creators.length > 0 && [sectionHead(`Creators (${d.creators.length})`), h('div', { class: 'list' }, d.creators.map((u) => row('user', u.id, u.displayName, `@${u.username} · ${last(u)}`, '#/u/' + u.username)))],
      d.publishers.length > 0 && [sectionHead(`Publishers (${d.publishers.length})`), h('div', { class: 'list' }, d.publishers.map((u) => row('user', u.id, u.displayName, `@${u.username} · ${last(u)}`, '#/u/' + u.username)))],
      d.subjects.length > 0 && [sectionHead(`Subjects (${d.subjects.length})`), h('div', { class: 'list' }, d.subjects.map((s) => row('subject', s.id, s.name, `${s.categoryName} · ${last(s)}`)))],
      d.communities.length > 0 && [sectionHead(`Communities (${d.communities.length})`), h('div', { class: 'list' }, d.communities.map((c) => row('community', c.id, c.name, `${c.categoryName} · ${last(c)}`, '#/c/' + c.id)))],
      d.categories.length > 0 && [sectionHead(`Whole categories (${d.categories.length})`), h('p', { class: 'small muted' }, 'These show every post tagged to the category, from anyone.'), h('div', { class: 'list' }, d.categories.map((c) => row('category', c.id, c.name, last(c), '#/cat/' + c.slug)))],
      d.centers.length > 0 && [sectionHead(`Places & attractions (${d.centers.length})`), h('div', { class: 'list' }, d.centers.map((c) => row('center', c.id, c.name, last(c), '#/center/' + c.id)))],
      d.products.length > 0 && [sectionHead(`Products & brands (${d.products.length})`), h('p', { class: 'small muted' }, 'Every Digital Tag of these products reaches your feed.'), h('div', { class: 'list' }, d.products.map((x) => row('product', x.id, x.name, `${x.brand ? x.brand + ' · ' : ''}${last(x)}`, '#/product/' + (x.slug || x.id))))],
      d.sources.length > 0 && [sectionHead(`Public sources (${d.sources.length})`), h('p', { class: 'small muted' }, 'Publishers, writers, channels and podcasts read from their public feeds.'), h('div', { class: 'list src-followed' }, d.sources.map((x) => row('source', x.id, x.name, last(x), '#/source/' + x.id)))],
      h('section', { class: 'card', style: 'margin-top:1rem' }, h('b', {}, 'Follow any site with a feed'), addSourceBox()));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ===== Profiles =====
function galleryGrid(posts) {
  return h('div', { class: 'gallery' }, posts.filter((p) => p.media).map((p) => {
    const m = p.media.type.startsWith('image/') ? h('img', { src: p.media.url, alt: p.body || 'Capture', loading: 'lazy' }) : h('video', { src: p.media.url + '#t=0.1', muted: true, preload: 'metadata' });
    return h('a', { href: '#/post/' + p.id, 'aria-label': p.body || 'Open capture' }, m);
  }));
}
async function profilePage(params) {
  const tab = params.tab || 'interests';
  const view = h('div', {}, loading());
  shell(view, 'profile');
  try {
    await refreshMe();
    const me = F.me;
    const d = await api('/users/' + me.user.username);
    const tabs = h('div', { class: 'tabs', role: 'tablist' }, [['interests', 'Interests'], ['following', 'Following'], ['saved', 'Saved'], ['gallery', 'Gallery'], ['posts', 'Posts']].map(([k, l]) => h('button', { class: tab === k ? 'active' : '', role: 'tab', onclick: () => go('#/profile/' + k) }, l)));
    const content = h('div');
    view.replaceChildren(
      h('div', { class: 'row gap' }, h('div', { class: 'avatar' + (me.user.accountType === 'publisher' ? ' pub' : ''), style: 'width:64px;height:64px;font-size:1.8rem' }, initial(me.user.displayName)),
        h('div', { class: 'grow' }, h('h1', { style: 'margin:0' }, me.user.displayName, typeof founderBadge === 'function' ? founderBadge(me.user) : null), h('div', { class: 'muted' }, '@' + me.user.username + (me.user.accountType === 'publisher' ? ' · Publisher' : '')))),
      me.user.bio && h('p', {}, me.user.bio),
      h('div', { class: 'row card', style: 'margin:.8rem 0' }, h('div', { class: 'stat' }, h('b', {}, String(d.stats.posts)), h('span', {}, 'posts')), h('div', { class: 'stat' }, h('b', {}, String(d.stats.captures)), h('span', {}, 'captures')), h('div', { class: 'stat' }, h('b', {}, String(me.followers)), h('span', {}, 'followers')), h('div', { class: 'stat' }, h('b', {}, String(Object.values(me.followCounts.reduce((a, c) => ({ ...a, [c.type]: c.n }), {})).reduce((a, b) => a + b, 0))), h('span', {}, 'following'))),
      h('div', { class: 'row wrap' }, h('button', { class: 'btn small', onclick: () => editProfile() }, 'Edit profile'), h('a', { class: 'btn small ghost', href: '#/control' }, 'Feed Control'), h('a', { class: 'btn small ghost', href: '#/tags' }, 'Digital tags'), h('button', { class: 'btn small ghost', type: 'button', onclick: () => showQr('My digital tag', `/qr/u/${encodeURIComponent(me.user.username)}.svg`, `/u/${encodeURIComponent(me.user.username)}`, 'Scan to open your Feedessa profile.') }, 'My QR'), me.isAdmin && h('a', { class: 'btn small ghost', href: '#/admin/claims' }, 'Place claims'), h('a', { class: 'btn small ghost', href: '#/security' }, 'Security & privacy', me.safety && me.safety.unread ? h('span', { class: 'dot-badge', 'aria-label': plural(me.safety.unread, 'new alert') }, String(me.safety.unread)) : null), h('a', { class: 'btn small ghost', href: '#/following' }, 'Manage following'), h('a', { class: 'btn small ghost', href: '#/week' }, 'Week in review'), h('a', { class: 'btn small ghost', href: '#/tour' }, 'Take the tour'),
        h('button', { class: 'btn small danger', onclick: async () => { try { await api('/auth/signout', { method: 'POST' }); } catch { /* signed out anyway */ } F.me = null; clearPrivateCaches(); go('#/auth'); } }, 'Sign out')),
      h('div', { class: 'row wrap', style: 'margin-top:.6rem' }, shareChip({ kind: 'user', target: me.user.username.toLowerCase(), path: `/u/${me.user.username}`, title: `${me.user.displayName} (@${me.user.username}) on Feedessa`, text: `Follow @${me.user.username} on Feedessa` }, { label: 'Share my profile', aria: 'Share my profile' }), shareInviteChip(), typeof invitesShareChip === 'function' ? invitesShareChip() : null),
      reachCard(),
      typeof invitesCard === 'function' ? invitesCard() : null,
      tabs, content);
    content.style.marginTop = '.8rem';
    if (tab === 'interests') {
      content.append(h('div', { class: 'row wrap' }, me.interests.length ? me.interests.map((c) => h('a', { class: 'chip accent', href: '#/cat/' + c.slug }, c.name)) : h('span', { class: 'muted' }, 'No interests picked yet — add them in Feed Control.')),
        h('p', { class: 'small' }, h('a', { href: '#/control' }, 'Add or remove interests in Feed Control →')),
        sectionHead('I post in'), h('div', { class: 'row wrap' }, me.postsIn.length ? me.postsIn.map((c) => h('span', { class: 'chip' }, c.name)) : h('span', { class: 'muted small' }, 'Nothing yet — posting in a category adds it.')));
    } else if (tab === 'following') {
      const f = await api('/following');
      content.append(sectionHead('Followed creators & publishers'), ([...f.creators, ...f.publishers].length ? listOrEmpty([...f.creators, ...f.publishers].map(userItem), '') : richEmpty({ compact: true, art: 'people', title: 'No creators followed yet', body: 'Creators and publishers you follow appear here. Their posts — and only theirs — join your feed.', actions: [{ label: 'Discover', href: '#/discover' }] })), h('a', { class: 'btn ghost block', style: 'margin-top:.8rem', href: '#/following' }, 'Manage everything I follow'));
    } else if (tab === 'saved') {
      // Saved articles from public sources sit above saved posts (both private).
      api('/saved-items').then((r) => { if (r.items.length) content.prepend(h('div', { class: 'src-saved' }, sectionHead(`Saved from sources (${r.items.length})`), r.items.map((it) => itemCard(it, { onRemove: (card) => card.remove() })), sectionHead('Saved posts'))); }).catch(() => {});
      await pagedList(content, (c) => api('/saved' + (c ? '?cursor=' + encodeURIComponent(c) : '')), (p) => postCard(p, { onRemove: () => {} }),
        richEmpty({ art: 'bookmark', title: 'Nothing saved yet', body: 'Tap Save on any post to keep it here — your private shelf of things worth coming back to. Saving never changes your feed.', actions: [{ label: 'Go to my feed', href: '#/' }, { label: 'Discover', href: '#/discover', kind: 'ghost' }] }));
    } else if (tab === 'gallery') {
      const g = await api(`/users/${me.user.username}?captures=1`);
      content.append(h('p', { class: 'small muted' }, 'Everything you capture lands here — your living gallery.'));
      content.append(g.posts.length ? galleryGrid(g.posts) : richEmpty({ art: 'gallery', title: 'No captures yet', body: 'Tap the glowing Capture button on any screen to take or upload a photo or video. Subject, place and category are suggested for you — and you can change them.', peek: peekGallery(), actions: [{ label: 'Capture something', onclick: () => openCapture() }] }));
    } else {
      d.posts.forEach((p) => content.append(postCard(p)));
      if (!d.posts.length) content.append(richEmpty({ art: 'profile', title: 'You haven’t posted yet', body: 'Your posts and captures live here, and reach people who follow you, the subject or the category you tag.', actions: [{ label: 'Write a post', href: '#/compose' }, { label: 'Capture', onclick: () => openCapture(), kind: 'ghost' }] }));
    }
  } catch (e) { view.replaceChildren(errBox(e)); }
}
function editProfile() {
  const me = F.me;
  const dn = h('input', { id: 'e-dn', value: me.user.displayName, maxlength: '50' });
  const bio = h('textarea', { id: 'e-bio', maxlength: '280', style: 'min-height:70px' }, me.user.bio || '');
  let type = me.user.accountType;
  const err = h('div');
  const m = modal('Edit profile', h('div', {}, h('label', { for: 'e-dn' }, 'Display name'), dn, h('label', { for: 'e-bio' }, 'Bio'), bio,
    h('label', {}, 'Account type'),
    h('label', { class: 'row', style: 'font-weight:400' }, h('input', { type: 'radio', name: 'et', checked: type === 'person', onchange: () => (type = 'person') }), ' Person / creator'),
    h('label', { class: 'row', style: 'font-weight:400' }, h('input', { type: 'radio', name: 'et', checked: type === 'publisher', onchange: () => (type = 'publisher') }), ' Publisher'),
    err,
    h('button', { class: 'btn accent block', style: 'margin-top:1rem', onclick: async (e) => { e.target.disabled = true; try { await api('/me', { method: 'PUT', body: { displayName: dn.value, bio: bio.value, accountType: type } }); m.close(); toast('Profile saved'); render(); } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; } } }, 'Save')));
}
async function userPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'profile');
  try {
    const d = await api('/users/' + encodeURIComponent(params.username));
    if (d.user.isMe) return go('#/profile');
    const u = d.user;
    let tab = 'posts';
    const content = h('div');
    const draw = async () => {
      content.replaceChildren(loading());
      if (tab === 'gallery') {
        const g = await api(`/users/${u.username}?captures=1`);
        content.replaceChildren(g.posts.length ? galleryGrid(g.posts) : richEmpty({ compact: true, art: 'gallery', title: 'No captures yet', body: 'Their captures will appear here.' }));
      } else {
        const holder = h('div'); content.replaceChildren(holder);
        await pagedList(holder, (b) => api(`/users/${u.username}` + (b ? '?before=' + b : '')), (p) => postCard(p), richEmpty({ compact: true, art: 'feed', title: 'No posts yet', body: 'Follow them and their posts will join your feed the moment they write one.' }));
      }
    };
    const tabs = h('div', { class: 'tabs' });
    const drawTabs = () => tabs.replaceChildren(...[['posts', 'Posts'], ['gallery', 'Gallery']].map(([k, l]) => h('button', { class: tab === k ? 'active' : '', onclick: () => { tab = k; drawTabs(); draw(); } }, l)));
    drawTabs();
    view.replaceChildren(
      h('div', { class: 'row gap' }, h('div', { class: 'avatar' + (u.accountType === 'publisher' ? ' pub' : ''), style: 'width:64px;height:64px;font-size:1.8rem' }, initial(u.displayName)),
        h('div', { class: 'grow' }, h('h1', { style: 'margin:0' }, u.displayName, typeof founderBadge === 'function' ? founderBadge(u) : null), h('div', { class: 'muted' }, '@' + u.username + (u.accountType === 'publisher' ? ' · Publisher' : '')))),
      u.bio && h('p', {}, u.bio),
      h('div', { class: 'row wrap' }, d.postsIn.map((c) => h('a', { class: 'chip', href: '#/cat/' + c.slug }, c.name))),
      h('div', { class: 'row card', style: 'margin:.8rem 0' }, h('div', { class: 'stat' }, h('b', {}, String(d.stats.posts)), h('span', {}, 'posts')), h('div', { class: 'stat' }, h('b', {}, String(d.stats.captures)), h('span', {}, 'captures')), h('div', { class: 'stat' }, h('b', {}, String(d.stats.followers)), h('span', {}, 'followers'))),
      h('div', { class: 'row wrap' }, followBtn('user', u.id, u.following, { onchange: (on) => { u.following = on; toast('Updated your feed sources'); } }), shareChip({ kind: 'user', target: u.username.toLowerCase(), path: `/u/${u.username}`, title: `${u.displayName} (@${u.username}) on Feedessa`, text: `Follow @${u.username} on Feedessa` }), typeof messageBtn === 'function' ? messageBtn(u) : null,
        typeof moreButton === 'function' ? moreButton('Profile options', () => userMenuItems({ ...u, relationship: d.relationship || {} }, { onChange: () => render() })) : null),
      d.relationship && (d.relationship.blocked || d.relationship.muted) ? h('p', { class: 'small muted' }, d.relationship.blocked ? 'You blocked this account. Their posts and comments are hidden from you.' : 'You muted this account. Their posts and comments stay out of your feed.') : null,
      tabs, content);
    content.style.marginTop = '.8rem';
    draw();
  } catch (e) { view.replaceChildren(errBox(e)); }
}
async function postPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'profile');
  try {
    const r = await api('/posts/' + params.id);
    view.replaceChildren(h('p', { class: 'small' }, h('button', { class: 'link', onclick: () => history.back() }, '← Back')), postCard(r.post));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ===== Center thread (Stage 5) =====
async function centerPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'home');
  try {
    const [d, panel] = await Promise.all([api('/centers/' + params.id), placePanel(params.id)]);
    const crumbs = d.center.chain.map((c, i) => (i === d.center.chain.length - 1 ? h('b', {}, c.name) : h('a', { href: '#/center/' + c.id }, c.name)));
    const sep = []; crumbs.forEach((c, i) => { if (i) sep.push(' › '); sep.push(c); });
    view.replaceChildren(h('p', { class: 'small' }, h('a', { href: '#/' }, '← Home')),
      h('div', { class: 'small muted' }, 'Expanding thread'), h('h1', {}, d.center.chain[d.center.chain.length - 1].name),
      d.center.chain.length > 1 && h('p', { class: 'muted' }, 'Part of ', sep.slice(0, -2)),
      h('div', { class: 'row', style: 'margin:.6rem 0' }, followBtn('center', d.center.id, !!d.center.following, { label: 'Follow this place' }), shareChip({ kind: 'place', target: d.center.id, path: `/s/place/${d.center.id}`, title: d.center.chain[d.center.chain.length - 1].name, text: `${d.center.chain[d.center.chain.length - 1].name} on Feedessa` })),
      panel,
      h('p', { class: 'small muted' }, 'Following a place or attraction puts its posts in your feed — only after you tap Follow.'),
      h('div', { class: 'card small' }, h('b', {}, plural(d.total, 'capture/post')), ' around this center from you and the sources you follow. Every new capture of it widens this thread.',
        d.notFollowed > 0 && h('div', { class: 'muted', style: 'margin-top:.3rem' }, `${plural(d.notFollowed, 'more item')} here come from people, subjects or categories you don’t follow, so they stay out of your thread.`)),
      d.children.length > 0 && [sectionHead('Inside this center'), h('div', { class: 'row wrap' }, d.children.map((c) => h('a', { class: 'chip accent', href: '#/center/' + c.id }, `${c.name} (${c.n})`)))],
      h('h3', { style: 'margin-top:1rem' }, 'Thread'));
    let firstUsed = false;
    await pagedList(view, async (b) => { if (!b && !firstUsed) { firstUsed = true; return d; } return api(`/centers/${params.id}?before=${b}`); }, (p) => postCard(p, { nested: true }), richEmpty({ art: 'center', title: 'Nothing from your followed sources here yet', body: 'A center is a main attraction plus the whole it belongs to. Every capture of it joins one growing thread — but only captures from you and the sources you follow show up here.', peek: peekCenter(), actions: [{ label: 'Capture this place', onclick: () => openCapture() }, { label: 'Find who to follow', href: '#/discover', kind: 'ghost' }] }));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ===== Feed Control (Stage 3) =====
async function controlPage() {
  const view = h('div', {}, loading());
  shell(view, 'profile');
  try {
    const nearP = typeof nearbyControl === 'function' ? api('/daily/nearby').catch(() => null) : null;
    let c = await api('/control');
    const near = nearP ? await nearP : null;
    const paint = async () => {
      const upd = async (patch) => { try { c = await api('/control', { method: 'PUT', body: patch }); toast('Saved'); } catch (e) { toast(e.message); paint(); } };
      const interestSet = new Set(c.interests.map((i) => i.id));
      const interestsBox = h('div', { class: 'row wrap' }, c.categories.map((cat) => h('button', { type: 'button', class: 'chip' + (interestSet.has(cat.id) ? ' on' : ''), 'aria-pressed': String(interestSet.has(cat.id)), onclick: async () => {
        interestSet.has(cat.id) ? interestSet.delete(cat.id) : interestSet.add(cat.id);
        try { await api('/me', { method: 'PUT', body: { interests: [...interestSet] } }); c = await api('/control'); toast('Interests updated'); } catch (e) { toast(e.message); }
        paint();
      } }, cat.name)));
      // hide a topic
      const hideType = h('select', { id: 'ht', 'aria-label': 'Topic to hide' }, h('option', { value: '' }, 'Choose a topic to hide…'));
      const [subs] = await Promise.all([api('/subjects')]);
      const gCat = h('optgroup', { label: 'Whole categories' }, c.categories.map((x) => h('option', { value: 'category:' + x.id }, x.name)));
      const gSub = h('optgroup', { label: 'Subjects' }, subs.subjects.map((x) => h('option', { value: 'subject:' + x.id }, `${x.name} (${x.categoryName})`)));
      hideType.append(gCat); if (subs.subjects.length) hideType.append(gSub);
      const hiddenList = c.hidden.length ? h('div', { class: 'list' }, c.hidden.map((t) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', { class: 't' }, t.name), h('div', { class: 's' }, t.type === 'category' ? 'Whole category' : 'Subject · ' + t.categoryName)),
        h('button', { class: 'btn small ghost', onclick: async () => { try { c = await api('/control/hide', { method: 'DELETE', body: { type: t.type, id: t.id } }); toast('Topic is visible again'); paint(); } catch (e) { toast(e.message); } } }, 'Show again')))) : h('p', { class: 'small muted' }, 'You aren’t hiding anything.');
      const reset = (scope, label, warn) => h('button', { class: 'btn danger block', style: 'margin-top:.5rem', onclick: async () => { if (!confirm(warn)) return; try { await api('/control/reset', { method: 'POST', body: { scope } }); toast('Reset: ' + label); await refreshMe(); c = await api('/control'); paint(); } catch (e) { toast(e.message); } } }, label);
      view.replaceChildren(
        h('p', { class: 'small' }, h('a', { href: '#/profile' }, '← Profile')), h('h1', {}, 'Feed Control'),
        h('p', { class: 'muted' }, 'Every control here is yours, visible, and reversible. Your feed is always newest-first and only from what you follow — these controls just decide what you want to see of it.'),
        sectionHead('Your interests'), h('p', { class: 'small muted' }, 'Interests guide where you browse for creators and subjects. They never add posts to your feed by themselves.'), interestsBox,
        sectionHead('What appears in your feed'), h('div', { class: 'card' },
          h('b', {}, 'Sources'),
          switchRow('My own posts', 'Show what I post in my own feed', c.sources.own, (v) => upd({ sources: { own: v } })),
          switchRow('Creators & publishers I follow', null, c.sources.users, (v) => upd({ sources: { users: v } })),
          switchRow('Subjects I follow', null, c.sources.subjects, (v) => upd({ sources: { subjects: v } })),
          switchRow('Communities I follow', null, c.sources.communities, (v) => upd({ sources: { communities: v } })),
          switchRow('Whole categories I follow', 'Posts anyone tags to a category you follow', c.sources.categories, (v) => upd({ sources: { categories: v } })),
          switchRow('Places & attractions I follow', 'Posts at a place or exhibit you follow (and those inside it)', c.sources.centers !== false, (v) => upd({ sources: { centers: v } })),
          switchRow('Public sources I follow', 'Articles, videos and episodes from the outlets, writers, channels and podcasts you follow', c.sources.feeds !== false, (v) => upd({ sources: { feeds: v } })),
          (c.followedSources || []).length > 0 && h('div', { class: 'list src-followed', style: 'margin-top:.4rem' }, c.followedSources.map((x) => {
            const el = h('div', { class: 'item' }, h('div', { class: 'grow' }, h('a', { class: 't', href: '#/source/' + x.id }, x.name), h('div', { class: 's' }, 'Public source')),
              h('button', { class: 'btn small danger', onclick: async (e) => { e.target.disabled = true; try { await api('/follows', { method: 'DELETE', body: { type: 'source', id: x.id } }); el.remove(); toast('Unfollowed ' + x.name); } catch (er) { toast(er.message); e.target.disabled = false; } } }, 'Unfollow'));
            return el;
          }))),
        h('div', { class: 'card', style: 'margin-top:.6rem' }, h('b', {}, 'Post types'),
          switchRow('Text', null, c.types.text, (v) => upd({ types: { text: v } })), switchRow('Photos', null, c.types.image, (v) => upd({ types: { image: v } })),
          switchRow('Videos', null, c.types.video, (v) => upd({ types: { video: v } })), switchRow('Links', null, c.types.link, (v) => upd({ types: { link: v } }))),
        sectionHead('Hidden topics'), h('p', { class: 'small muted' }, 'Posts tagged with a hidden subject or category stay out of your feed, even from people you follow. (Your own posts always show.)'),
        h('div', { class: 'row' }, hideType, h('button', { class: 'btn small', onclick: async () => { if (!hideType.value) return; const [type, id] = hideType.value.split(':'); try { c = await api('/control/hide', { method: 'POST', body: { type, id: Number(id) } }); toast('Topic hidden'); paint(); } catch (e) { toast(e.message); } } }, 'Hide')),
        h('div', { style: 'margin-top:.6rem' }, hiddenList),
        sectionHead('Your searches (private)'), h('p', { class: 'small muted' }, 'Becka uses your searches to suggest things to follow. They are only visible to you, and you can turn this off or clear them at any time.'),
        h('div', { class: 'card' }, switchRow('Save my searches for Becka', 'Off: new searches are not recorded. Existing ones stay until you clear them.', c.recordSearches !== false, (v) => upd({ recordSearches: v }))),
        (c.searches && c.searches.length) ? h('div', { class: 'list', style: 'margin-top:.6rem' }, c.searches.map((q) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', { class: 't' }, '“' + q.query + '”'), h('div', { class: 's' }, (q.count > 1 ? q.count + ' times · ' : '') + 'last ' + timeAgo(q.lastAt))),
          h('button', { class: 'btn small ghost', onclick: async () => { try { await api('/searches/' + q.id, { method: 'DELETE' }); c = await api('/control'); toast('Search removed'); paint(); } catch (e) { toast(e.message); } } }, 'Remove'))),
          h('button', { class: 'btn danger block', style: 'margin-top:.6rem', onclick: async () => { if (!confirm('Clear all of your saved searches? Becka will no longer use them.')) return; try { await api('/searches', { method: 'DELETE' }); c = await api('/control'); toast('Search history cleared'); paint(); } catch (e) { toast(e.message); } } }, 'Clear all searches'))
        : h('p', { class: 'small muted' }, 'No searches saved yet.'),
        sectionHead('Notifications'), h('div', { class: 'card' },
          switchRow('Likes on my posts', 'In-app notification', c.notifications.like, (v) => upd({ notifications: { like: v } })),
          switchRow('Comments on my posts', 'In-app notification', c.notifications.comment, (v) => upd({ notifications: { comment: v } })),
          switchRow('New followers', 'In-app notification', c.notifications.follow, (v) => upd({ notifications: { follow: v } }))),
        near ? h('div', { style: 'margin-top:.6rem' }, nearbyControl(near)) : null,
        sectionHead('Reset personalization'), h('div', { class: 'card' },
          h('p', { class: 'small muted', style: 'margin-top:0' }, 'Start over, your way. Nothing is reset unless you confirm.'),
          reset('controls', 'Reset controls (sources, post types, hidden topics, notification choices)', 'Reset your Feed Control settings, hidden topics, notification choices and Becka dismissals? Your follows stay.'),
          reset('interests', 'Clear my interests', 'Clear all your picked interests? Your follows stay.'),
          reset('all', 'Reset everything, including everything I follow', 'This clears your interests, controls AND everything you follow. Your feed will be empty. Continue?')));
    };
    await paint();
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ===== Notifications =====
async function notificationsPage() {
  const view = h('div', {}, loading());
  shell(view, 'profile');
  try {
    const { notifications } = await api('/notifications');
    const text = (n) => ({ like: 'liked your post', comment: 'commented on your post', follow: 'started following you', nearby: 'posted near you' }[n.type] || '');
    view.replaceChildren(h('h1', {}, 'Notifications'), h('p', { class: 'small' }, h('a', { href: '#/control' }, 'Choose which notifications you get →')),
      notifications.length ? h('div', { class: 'list' }, notifications.map((n) => h('div', { class: 'item', style: n.read ? '' : 'border-color:var(--accent);background:var(--plum-tint)' },
        h('div', { class: 'avatar' }, initial(n.actor.displayName)),
        h('div', { class: 'grow' }, h('a', { class: 't', href: '#/u/' + n.actor.username }, n.actor.displayName), ' ' + text(n), n.detail && h('div', { class: 's' }, n.detail), n.snippet && h('div', { class: 's' }, '“' + n.snippet + '”'), h('div', { class: 's' }, timeAgo(n.createdAt)))
        , n.postId && h('a', { class: 'btn small ghost', href: '#/post/' + n.postId }, 'View'))))
        : richEmpty({ art: 'bell', title: 'Nothing yet', body: 'You’ll see likes, comments, new followers and (if you turn it on) posts near you here — only the kinds you switch on in Feed Control. No nudges, no “you might like”.', actions: [{ label: 'Choose notifications', href: '#/control', kind: 'ghost' }] }));
    await api('/notifications/read', { method: 'POST' });
    F.me.unread = 0; $('#bell-badge')?.classList.add('hidden');
  } catch (e) { view.replaceChildren(errBox(e)); }
}

function aboutPage() {
  const body = [h('h1', {}, 'About Feedessa'), h('p', { class: 'tagline' }, 'Your Interests. Your Feed.'),
    h('p', {}, 'Feedessa is a personal feed built only from what you choose to follow. There is no algorithm deciding what you see, no trending pile, and no fake activity. Your feed is newest-first, from creators, publishers, subjects, communities and categories you follow — and nothing else.'),
    h('div', { class: 'card' }, h('b', {}, 'Our promises'), h('ul', {}, h('li', {}, 'Nothing enters your feed unless you follow its source.'), h('li', {}, 'Every control — interests, hidden topics, sources, notifications — is yours and reversible.'), h('li', {}, 'Becka, your helper, only proposes. She changes nothing without your tap.'), h('li', {}, 'Everything you capture feeds the feed — only for people who follow you, the subject or the category.'), h('li', {}, 'Photo locations are stripped from uploads; coordinates are only saved if you choose.'))),
    h('p', { class: 'center' }, h('a', { class: 'btn ghost', href: '#/tour' }, 'Take the guided tour')), h('p', { class: 'center muted small', style: 'margin-top:1.4rem' }, h('span', { class: 'eona' }, eonaFace(), 'Powered by Eona OS')), h('p', { class: 'center muted small copyright' }, `© ${new Date().getFullYear()} Viresa Labs. All rights reserved.`)];
  if (F.me && F.me.onboarded) shell(h('div', {}, body), 'profile'); else mount(h('div', { class: 'shell' }, h('header', { class: 'topbar' }, h('a', { class: 'brand', href: '#/' }, brandMark(), h('span', { class: 'brand-name' }, 'Feedessa'))), h('main', {}, body, h('a', { class: 'btn', href: '#/' }, 'Back'))));
}
