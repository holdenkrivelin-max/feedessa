'use strict';
// ---- Auth, onboarding, feed, compose ----

// ===== Auth (landing) =====
function authPage(params) {
  const q = (params && params.query) || {};
  let mode = q.join === 'signin' ? 'signin' : 'signup';
  const errSlot = h('div');
  const panel = h('div', { class: 'card' });
  function draw() {
    errSlot.replaceChildren();
    const tabs = h('div', { class: 'tabs', role: 'tablist' },
      h('button', { class: mode === 'signin' ? 'active' : '', role: 'tab', 'aria-selected': String(mode === 'signin'), onclick: () => { mode = 'signin'; draw(); } }, 'Sign in'),
      h('button', { class: mode === 'signup' ? 'active' : '', role: 'tab', 'aria-selected': String(mode === 'signup'), onclick: () => { mode = 'signup'; draw(); } }, 'Create account'));
    const f = (id, label, type, attrs = {}) => [h('label', { for: id }, label), h('input', { id, name: id, type, required: true, ...attrs })];
    const agree = mode === 'signup' ? conductAgree() : null;
    if (mode === 'signup') fetchSignupToken();
    const form = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); errSlot.replaceChildren();
      const v = (id) => form.querySelector('#' + id).value;
      if (mode === 'signup' && !agree.checked()) { errSlot.replaceChildren(errBox(new Error('Please read and agree to the Code of Conduct to create an account.'))); form.querySelector('#agree-conduct').focus(); return; }
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        const r = mode === 'signin'
          ? await api('/auth/signin', { method: 'POST', body: { identifier: v('identifier'), password: v('password') } })
          : await api('/auth/signup', { method: 'POST', body: { username: v('username'), email: v('email'), displayName: v('displayName'), password: v('password'), acceptConduct: true, inviteCode: form.querySelector('#inviteCode') ? v('inviteCode') : undefined, website: v('website'), formToken: signupToken || (await fetchSignupToken()) } });
        if (r.mfaRequired) return secondStepPanel(r, panel, () => draw());
        await refreshMe();
        liveStart();
        go(r.onboarded ? '#/' : '#/onboarding');
      } catch (er) { errSlot.replaceChildren(errBox(er)); btn.disabled = false; if (mode === 'signup' && /expired|automated/.test(er.message)) fetchSignupToken(); }
    } },
      mode === 'signin'
        ? [f('identifier', 'Username or email', 'text', { autocomplete: 'username webauthn', autocapitalize: 'none' }), f('password', 'Password', 'password', { autocomplete: 'current-password' })]
        : [f('username', 'Username', 'text', { autocomplete: 'username', autocapitalize: 'none', minlength: '3', maxlength: '20', pattern: '[A-Za-z0-9_]+' }),
           h('div', { class: 'small muted' }, '3–20 letters, numbers or underscores'),
           f('displayName', 'Display name (optional)', 'text', { required: false, maxlength: '50' }),
           f('email', 'Email', 'email', { autocomplete: 'email' }),
           f('password', 'Password', 'password', { autocomplete: 'new-password', minlength: '8' }),
           typeof inviteCodeField === 'function' ? inviteCodeField() : null,
           honeypot(), agree],
      h('button', { class: 'btn accent block', type: 'submit', style: 'margin-top:1.1rem' }, mode === 'signin' ? 'Sign in' : 'Create my account'),
      mode === 'signin' && passkeysSupported() ? h('button', { class: 'btn ghost block', type: 'button', style: 'margin-top:.5rem', onclick: async () => { errSlot.replaceChildren(); try { const r = await passkeySignIn(); await refreshMe(); liveStart(); go(r.onboarded ? '#/' : '#/onboarding'); } catch (er) { errSlot.replaceChildren(errBox(er)); } } }, 'Sign in with a passkey') : null);
    if (mode === 'signup') { const pw = form.querySelector('#password'); pw.after(passwordMeter(pw, () => [form.querySelector('#username').value, form.querySelector('#email').value.split('@')[0]])); pw.nextElementSibling.nextElementSibling?.classList.contains('small') && pw.nextElementSibling.nextElementSibling.remove(); }
    // "Invited by @name" when this visit came through someone's shared ?ref= link (signed cookie, set by the server).
    const invited = h('div');
    api('/share/ref', { quiet401: true }).then((r) => { if (r && r.referrer) invited.replaceChildren(h('div', { class: 'ref-banner', 'data-ref-banner': r.referrer.username }, 'Invited by ', h('b', {}, r.referrer.displayName), ' (@' + r.referrer.username + ')')); }).catch(() => {});
    panel.replaceChildren(invited, tabs, form, errSlot, typeof inviteSignupFooter === 'function' ? inviteSignupFooter(mode) : null);
  }
  draw();
  // The landing story + illustrated previews live in landing.js; the real form (above) stays here.
  mountLanding(panel, { setMode: (m) => { mode = m; draw(); }, join: q.join });
}

// ===== Onboarding =====
// The three onboarding steps (welcome + interests, creator profile, follow suggestions) live in onboarding.js.

// Category blocks: whole-category follow (explicit), creators, publishers, subjects, communities (+ create).
async function categoryBlocks(slug, { onboarding = false } = {}) {
  const d = await api('/categories/' + slug);
  const root = h('div');
  const catName = d.category.name;
  const lookupErr = h('div');
  const lookupInput = h('input', { type: 'text', placeholder: '@username', 'aria-label': 'Find a creator by username' });
  const lookupRes = h('div');
  root.append(
    h('div', { class: 'card' },
      h('div', { class: 'spread' }, h('div', {}, h('b', {}, 'Follow the whole category'), h('div', { class: 'small muted' }, 'Shows every post anyone tags “' + catName + '” in your feed — a broad firehose of your own choosing. Off by default.')), followBtn('category', d.category.id, d.category.following))),
    (!d.creators.length && !d.publishers.length)
      ? [sectionHead('Creators & publishers'), richEmpty({ compact: true, art: 'people', title: 'No creators here yet', body: 'Feedessa is brand new and has no pre-made accounts. Invite friends — or post here yourself and others can find and follow you.' })]
      : [sectionHead('Creators'), listOrEmpty(d.creators.map(userItem), 'No creators have said they post here yet.'),
        sectionHead('Publishers'), listOrEmpty(d.publishers.map(userItem), 'No publishers here yet.')],
    sectionHead('Subjects', h('button', { class: 'link', onclick: () => createDialog('subject', d.category.slug, () => refreshBlocks()) }, '+ New subject')),
    listOrEmpty(d.subjects.map((s) => subjectItem(s)), 'No subjects yet — create the first one.'),
    sectionHead('Communities', h('button', { class: 'link', onclick: () => createDialog('community', d.category.slug, () => refreshBlocks()) }, '+ New community')),
    listOrEmpty(d.communities.map((c) => communityItem(c)), 'No communities yet — start one.'),
    sectionHead('Find a creator by username'),
    h('form', { class: 'row', onsubmit: async (e) => {
      e.preventDefault(); lookupErr.replaceChildren(); lookupRes.replaceChildren();
      try { const r = await api('/users/lookup?username=' + encodeURIComponent(lookupInput.value.trim())); lookupRes.replaceChildren(userItem(r.user)); } catch (er) { lookupErr.replaceChildren(errBox(er)); }
    } }, lookupInput, h('button', { class: 'btn small', type: 'submit' }, 'Find')), lookupErr, lookupRes);
  async function refreshBlocks() { const fresh = await categoryBlocks(slug, { onboarding }); root.replaceWith(fresh); }
  return root;
}
function createDialog(kind, categorySlug, done) {
  const name = h('input', { id: 'nm', maxlength: '60', placeholder: kind === 'subject' ? 'e.g. Impressionism' : 'e.g. Home Bakers' });
  const desc = h('textarea', { id: 'ds', maxlength: '280', style: 'min-height:70px', placeholder: 'What is this community about?' });
  const err = h('div');
  const m = modal(kind === 'subject' ? 'New subject' : 'New community', h('div', {},
    h('p', { class: 'small muted' }, kind === 'subject' ? 'Subjects are topics inside a category that people can follow.' : 'Communities are open spaces inside a category. Following one is how its posts reach your feed.'),
    h('label', { for: 'nm' }, 'Name'), name, kind === 'community' && [h('label', { for: 'ds' }, 'Description (optional)'), desc], err,
    h('button', { class: 'btn accent block', style: 'margin-top:1rem', onclick: async (e) => {
      e.target.disabled = true;
      try { await api(kind === 'subject' ? '/subjects' : '/communities', { method: 'POST', body: { categorySlug, name: name.value, description: desc.value } }); m.close(); toast('Created'); done && done(); } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; }
    } }, 'Create')));
  setTimeout(() => name.focus(), 50);
}

// ===== Home feed =====
async function feedPage(opts = {}) {
  // soft: refresh in place (after a follow/unfollow, or new posts while you're at the top) - no skeleton, keep scroll
  const soft = !!(opts.soft && document.querySelector('#view > .feed-root'));
  const view = h('div', { class: 'feed-root' }, soft ? null : skeletonPosts(3));
  if (!soft) shell(view, 'home');
  try {
    // The daily brief loads alongside the first page; the feed never waits on it or fails because of it.
    const briefP = typeof fetchBrief === 'function' ? fetchBrief().catch(() => null) : Promise.resolve(null);
    const first = await api('/feed');
    const brief = await briefP;
    if (!soft && !view.isConnected) return;
    if (soft && (location.hash || '#/') !== '#/') return;
    const fc = first.followCounts || {};
    const totalFollows = Object.values(fc).reduce((a, b) => a + b, 0);
    const summary = h('div', { class: 'card small', style: 'margin-bottom:.9rem' },
      h('div', { class: 'spread' }, h('div', {}, h('b', {}, 'Your feed'), ' · newest first, only what you follow'),
        h('span', { class: 'row', style: 'gap:.4rem' }, shareInviteChip({ cls: 'chip', label: 'Invite', aria: 'Invite friends to Feedessa' }), h('a', { href: '#/control', class: 'chip' }, 'Feed Control'))),
      h('div', { class: 'muted', style: 'margin-top:.3rem' }, totalFollows
        ? `Following ${plural(fc.user || 0, 'creator/publisher', 'creators/publishers')}, ${plural(fc.subject || 0, 'subject')}, ${plural(fc.community || 0, 'community', 'communities')}, ${plural(fc.category || 0, 'whole category', 'whole categories')}, ${plural(fc.center || 0, 'place or attraction', 'places or attractions')}${fc.source ? `, ${plural(fc.source, 'public source')}${first.sourcesInFeed === false ? ' (turned off in Feed Control)' : ''}` : ''}. `
        : 'You aren’t following anything yet. '),
      first.filteredOut > 0 && h('div', { style: 'margin-top:.3rem' }, `${plural(first.filteredOut, 'post')} from followed sources ${first.filteredOut === 1 ? 'is' : 'are'} hidden by your Feed Control. `, h('a', { href: '#/control' }, 'Review')));
    // New posts: live (SSE) or polled. At the top of the feed they slot in on their own (newest first, still only
    // what you follow); further down you get a "new posts" pill so the page never jumps under your thumb.
    let top = first.posts.length ? first.posts[0].id : 0;
    const newestItem = (first.entries || []).filter((e) => e.type === 'item').map((e) => e.publishedAt).sort().pop() || new Date().toISOString();
    const pill = h('button', { class: 'newpill hidden', onclick: () => { window.scrollTo({ top: 0, behavior: 'smooth' }); feedPage({ soft: true }); } });
    let checking = false;
    const check = async () => {
      if (checking || !pill.isConnected) return;
      checking = true;
      try {
        const u = await api('/feed/updates?after=' + (top || 1) + '&since=' + encodeURIComponent(newestItem));
        if (u.count > 0 && window.scrollY < 140 && !document.querySelector('.sheet, .modal, .fm-confirm')) { checking = false; return feedPage({ soft: true }); }
        if (u.count > 0) { pill.textContent = `${u.capped ? u.count + '+' : u.count} new ${u.count === 1 ? 'post' : 'posts'} · show`; pill.classList.remove('hidden'); }
      } catch { /* quiet */ }
      checking = false;
    };
    const offs = [onLive('post', check), onLive('tick', check)];
    const gone = new MutationObserver(() => { if (!pill.isConnected) { offs.forEach((f) => f()); gone.disconnect(); } });
    gone.observe(document.getElementById('app'), { childList: true });
    view.replaceChildren(pill, installCard(), brief ? briefCard(brief) : null, summary, helperStrip({ context: 'feed' }), typeof beckStrip === 'function' ? beckStrip() : null);
    const empty = await emptyFeed(totalFollows, first.filteredOut);
    view._off = () => { offs.forEach((f) => f()); gone.disconnect(); };
    if (soft) { const old = document.querySelector('#view > .feed-root'); if (!old) return; if (old._off) old._off(); const y = window.scrollY; old.replaceWith(view); window.scrollTo(0, y); }
    // reuse the first page, then page onward (never the same post or item twice)
    let firstUsed = false;
    const seen = new Set();
    // Posts and items from followed public sources, merged newest first by the server (keyset cursor).
    const page = (r) => ({ posts: r.entries || r.posts, next: r.entries ? r.cursor : r.next });
    await pagedList(view, async (cursor) => { if (!firstUsed) { firstUsed = true; return page(first); } return page(await api('/feed?cursor=' + encodeURIComponent(cursor))); },
      withCaughtUp((e) => { const k = (e.type === 'item' ? 'i' : 'p') + e.id; if (seen.has(k)) return document.createDocumentFragment(); seen.add(k); return e.type === 'item' ? itemCard(e) : postCard(e); }, brief), empty);
  } catch (e) { view.replaceChildren(errBox(e)); }
}
async function emptyFeed(totalFollows, filtered) {
  if (totalFollows > 0) {
    return richEmpty({ art: filtered ? 'sliders' : 'feed', title: filtered ? 'Everything is filtered out' : 'Nothing here yet',
      body: filtered ? 'Your Feed Control is hiding all posts from your followed sources.' : 'The sources you follow haven’t posted yet. New posts will appear here, newest first. Nothing else will ever fill this space.',
      peek: filtered ? null : miniPeekFeed(),
      actions: [{ label: filtered ? 'Open Feed Control' : 'Find more to follow', href: filtered ? '#/control' : '#/discover' }, { label: 'Write a post', href: '#/compose', kind: 'ghost' }] });
  }
  const { categories } = await api('/categories');
  return h('div', {},
    richEmpty({ art: 'feed', title: 'Your feed is empty — honestly',
      body: 'Feedessa shows only what you follow: no suggestions injected, no trending, no filler. A blank feed is the feature — you fill it, on purpose.',
      steps: ['Pick a category below and open it', 'Tap Follow on creators, subjects or places', 'Come back — their posts appear here, newest first'],
      peek: miniPeekFeed(),
      actions: [{ label: 'Discover things to follow', href: '#/discover' }, TOUR_LINK] }),
    h('h3', { class: 'rhead' }, 'Start with an interest'),
    h('div', { class: 'catgrid' }, categories.map((c) => h('a', { class: 'catcard' + (c.picked ? ' on' : ''), href: '#/cat/' + c.slug }, c.name, h('span', { class: 'meta' }, `${plural(c.creators, 'creator')} · ${plural(c.subjects, 'subject')}`)))));
}

// ===== Compose =====
async function composePage() {
  const view = h('div', {}, loading());
  shell(view, 'home');
  try {
    const { categories } = await api('/categories');
    const body = h('textarea', { id: 'pb', maxlength: '2000', placeholder: 'What’s on your mind?' });
    let mode = 'text';
    const attach = h('div');
    const fileIn = h('input', { type: 'file', id: 'pf' });
    const linkIn = h('input', { type: 'url', id: 'pl', placeholder: 'https://…' });
    const modeTabs = h('div', { class: 'tabs' });
    const drawMode = () => {
      modeTabs.replaceChildren(...[['text', 'Text'], ['image', 'Photo'], ['video', 'Video'], ['link', 'Link']].map(([k, l]) => h('button', { type: 'button', class: mode === k ? 'active' : '', onclick: () => { mode = k; drawMode(); } }, l)));
      fileIn.value = ''; fileIn.accept = mode === 'image' ? 'image/jpeg,image/png,image/gif,image/webp' : 'video/mp4,video/webm,video/quicktime';
      attach.replaceChildren(mode === 'image' || mode === 'video' ? [h('label', { for: 'pf' }, mode === 'image' ? 'Choose a photo (up to 10 MB)' : 'Choose a video (MP4, WebM, MOV · up to 50 MB)'), fileIn] : mode === 'link' ? [h('label', { for: 'pl' }, 'Link URL'), linkIn] : null);
    };
    drawMode();
    const cat = h('select', { id: 'pc' }, h('option', { value: '' }, 'Choose a category…'), categories.map((c) => h('option', { value: c.slug }, c.name)));
    const sub = h('select', { id: 'ps', disabled: true }, h('option', { value: '' }, 'No subject'));
    const com = h('select', { id: 'pco', disabled: true }, h('option', { value: '' }, 'No community'));
    cat.addEventListener('change', async () => {
      sub.replaceChildren(h('option', { value: '' }, 'No subject')); com.replaceChildren(h('option', { value: '' }, 'No community'));
      sub.disabled = com.disabled = !cat.value; if (!cat.value) return;
      try {
        const d = await api('/categories/' + cat.value);
        d.subjects.forEach((s) => sub.append(h('option', { value: s.id }, s.name)));
        d.communities.forEach((c) => com.append(h('option', { value: c.id }, c.name)));
      } catch { /* ignore */ }
    });
    const centerUi = centerFields({});
    const err = h('div');
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.replaceChildren();
      const fd = new FormData();
      fd.set('body', body.value); fd.set('category', cat.value);
      if (sub.value) fd.set('subject', sub.value);
      if (com.value) fd.set('community', com.value);
      if (mode === 'link') fd.set('link', linkIn.value);
      if ((mode === 'image' || mode === 'video') && fileIn.files[0]) fd.set('media', fileIn.files[0]);
      else if (mode === 'image' || mode === 'video') return err.replaceChildren(errBox(new Error('Choose a file to upload.')));
      const c = centerUi.value(); if (c) fd.set('center', JSON.stringify(c));
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true; btn.textContent = 'Posting…';
      try { await api('/posts', { method: 'POST', form: fd }); toast('Posted'); go('#/'); } catch (er) { err.replaceChildren(errBox(er)); btn.disabled = false; btn.textContent = 'Post'; }
    } },
      h('h1', {}, 'New post'),
      h('p', { class: 'small muted' }, 'Your post goes to your own feed and to the feeds of people who follow you, the subject, the community or the category you tag.'),
      modeTabs, h('label', { for: 'pb' }, 'Text'), body, attach,
      h('label', { for: 'pc' }, 'Category (required)'), cat, h('label', { for: 'ps' }, 'Subject (optional)'), sub, h('label', { for: 'pco' }, 'Community (optional)'), com,
      centerUi.el, err,
      h('button', { class: 'btn accent block', type: 'submit', style: 'margin-top:1.1rem' }, 'Post'));
    view.replaceChildren(form);
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// Center fields (Stage 5): main attraction + the whole it belongs to (+ optional larger whole), with autocomplete.
let centerSeq = 0;
function centerFields(init, { source } = {}) {
  const sq = ++centerSeq; const DL = 'centers-dl-' + sq;
  const mk = (key, label, ph, v) => { const id = `${key}-${sq}`; return { id, label, ph, el: h('input', { id, list: DL, maxlength: '80', placeholder: ph, value: v || '', autocomplete: 'off' }) }; };
  const att = mk('c-att', 'Main attraction', 'e.g. Starry Night · a dish · a film · a product', init.attraction);
  const whole = mk('c-whole', 'Part of (the whole)', 'e.g. exhibit · restaurant · theater · store', init.whole);
  const larger = mk('c-larger', 'Larger whole (optional)', 'e.g. the museum', init.larger);
  const dl = h('datalist', { id: DL });
  let t;
  const suggest = (inp) => inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
    if (inp.value.trim().length < 2) return;
    try { const r = await api('/centers/search?q=' + encodeURIComponent(inp.value.trim())); dl.replaceChildren(...r.centers.map((c) => h('option', { value: c.name }, c.chain.join(' › ')))); } catch { /* ignore */ }
  }, 250); });
  [att, whole, larger].forEach((f) => suggest(f.el));
  const open = !!(init.attraction || init.whole);
  const el = h('details', { class: 'card', style: 'margin-top:1rem', open },
    h('summary', { style: 'font-weight:700;color:var(--text);cursor:pointer;min-height:36px' }, 'Main attraction & expansion (optional)', source && h('span', { class: 'src' }, ' · suggested from ' + source)),
    h('p', { class: 'small muted' }, 'Name the specific thing at the center of this post and the whole it belongs to. Posts with the same center join one growing thread, shown only to people who follow you, the subject or the category.'),
    h('label', { for: att.id }, att.label), att.el, h('label', { for: whole.id }, whole.label), whole.el, h('label', { for: larger.id }, larger.label), larger.el, dl);
  return {
    el,
    set(v) { att.el.value = v.attraction || ''; whole.el.value = v.whole || ''; larger.el.value = v.larger || ''; if (v.attraction || v.whole) el.open = true; },
    value() { const v = { attraction: att.el.value.trim(), whole: whole.el.value.trim(), larger: larger.el.value.trim() }; return v.attraction || v.whole || v.larger ? v : null; },
  };
}
