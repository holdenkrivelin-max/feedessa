'use strict';
// ---- Auth, onboarding, feed, compose ----

// ===== Auth (landing) =====
function authPage() {
  let mode = 'signin';
  const errSlot = h('div');
  const panel = h('div', { class: 'card' });
  function draw() {
    errSlot.replaceChildren();
    const tabs = h('div', { class: 'tabs', role: 'tablist' },
      h('button', { class: mode === 'signin' ? 'active' : '', role: 'tab', 'aria-selected': String(mode === 'signin'), onclick: () => { mode = 'signin'; draw(); } }, 'Sign in'),
      h('button', { class: mode === 'signup' ? 'active' : '', role: 'tab', 'aria-selected': String(mode === 'signup'), onclick: () => { mode = 'signup'; draw(); } }, 'Create account'));
    const f = (id, label, type, attrs = {}) => [h('label', { for: id }, label), h('input', { id, name: id, type, required: true, ...attrs })];
    const form = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); errSlot.replaceChildren();
      const v = (id) => form.querySelector('#' + id).value;
      const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        const r = mode === 'signin'
          ? await api('/auth/signin', { method: 'POST', body: { identifier: v('identifier'), password: v('password') } })
          : await api('/auth/signup', { method: 'POST', body: { username: v('username'), email: v('email'), displayName: v('displayName'), password: v('password') } });
        await refreshMe();
        liveStart();
        go(r.onboarded ? '#/' : '#/onboarding');
      } catch (er) { errSlot.replaceChildren(errBox(er)); btn.disabled = false; }
    } },
      mode === 'signin'
        ? [f('identifier', 'Username or email', 'text', { autocomplete: 'username', autocapitalize: 'none' }), f('password', 'Password', 'password', { autocomplete: 'current-password' })]
        : [f('username', 'Username', 'text', { autocomplete: 'username', autocapitalize: 'none', minlength: '3', maxlength: '20', pattern: '[A-Za-z0-9_]+' }),
           h('div', { class: 'small muted' }, '3–20 letters, numbers or underscores'),
           f('displayName', 'Display name (optional)', 'text', { required: false, maxlength: '50' }),
           f('email', 'Email', 'email', { autocomplete: 'email' }),
           f('password', 'Password', 'password', { autocomplete: 'new-password', minlength: '8' }),
           h('div', { class: 'small muted' }, 'At least 8 characters')],
      h('button', { class: 'btn gold block', type: 'submit', style: 'margin-top:1.1rem' }, mode === 'signin' ? 'Sign in' : 'Create my account'));
    panel.replaceChildren(tabs, form, errSlot);
  }
  draw();
  mount(h('div', { class: 'landing' }, h('div', { class: 'inner' },
    fullLogo(),
    h('h1', { class: 'tagline', style: 'color:var(--gold);font-size:1.2rem;font-weight:400' }, 'Your Interests. Your Feed. Nothing Else.'),
    panel,
    h('p', { class: 'center small', style: 'color:#b9c7bd;margin-top:1.2rem' }, 'A feed built only from what you follow. No algorithm. No trending pile. No fake activity.'),
    h('p', { class: 'center small', style: 'color:#8aa08f' }, h('span', { class: 'eona' }, eonaFace(), 'Powered by Eona OS')))));
}

// ===== Onboarding =====
async function onboardingPage(params) {
  const step = Number(params.query.step || 1);
  mount(h('div', { class: 'shell' }, h('header', { class: 'topbar' }, h('div', { class: 'brand' }, brandMark(), h('span', { class: 'brand-name' }, 'Feedessa'))), h('main', {}, loading())));
  const main = $('main');
  const stepsBar = (n) => h('div', { class: 'steps', 'aria-label': `Step ${n} of 3` }, [1, 2, 3].map((i) => h('i', { class: i <= n ? 'on' : '' })));
  try {
    const cats = (await api('/categories')).categories;
    if (step === 1) {
      const picked = new Set(cats.filter((c) => c.picked).map((c) => c.id));
      const err = h('div');
      const grid = h('div', { class: 'catgrid' });
      const draw = () => grid.replaceChildren(...cats.map((c) => {
        const on = picked.has(c.id);
        return h('button', { class: 'catcard' + (on ? ' on' : ''), 'aria-pressed': String(on), type: 'button', onclick: () => { on ? picked.delete(c.id) : picked.add(c.id); draw(); } }, c.name, on && h('span', { class: 'tick' }, '✓'));
      }));
      draw();
      main.replaceChildren(stepsBar(1), h('h1', {}, `Welcome, ${F.me.user.displayName}`), h('p', { class: 'tagline' }, 'Your Interests. Your Feed. Nothing Else.'),
        h('p', {}, 'Pick the interests that matter to you. Picking only tells Feedessa where to show you creators and subjects to browse — ', h('b', {}, 'it never fills your feed.'), ' Your feed shows only what you choose to follow.'),
        grid, err,
        h('button', { class: 'btn gold block', style: 'margin-top:1rem', onclick: async (e) => {
          if (!picked.size) { err.replaceChildren(errBox(new Error('Pick at least one interest to continue.'))); return; }
          e.target.disabled = true;
          try { await api('/me', { method: 'PUT', body: { interests: [...picked] } }); go('#/onboarding?step=2'); } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; }
        } }, 'Continue'));
    } else if (step === 2) {
      const me = F.me;
      const posts = new Set(me.postsIn.map((c) => c.id));
      const err = h('div');
      const dn = h('input', { id: 'dn', value: me.user.displayName, maxlength: '50' });
      const bio = h('textarea', { id: 'bio', maxlength: '280', placeholder: 'A line about you (optional)', style: 'min-height:70px' }, me.user.bio || '');
      let type = me.user.accountType;
      const typeBox = h('div');
      const drawType = () => typeBox.replaceChildren(
        h('label', { class: 'row', style: 'font-weight:400;margin:.4rem 0' }, h('input', { type: 'radio', name: 'atype', checked: type === 'person', onchange: () => (type = 'person') }), ' I’m a person / creator'),
        h('label', { class: 'row', style: 'font-weight:400;margin:.4rem 0' }, h('input', { type: 'radio', name: 'atype', checked: type === 'publisher', onchange: () => (type = 'publisher') }), ' I’m a publisher (news outlet, brand, venue…)'));
      drawType();
      const grid = h('div', { class: 'row wrap' });
      const draw = () => grid.replaceChildren(...cats.map((c) => h('button', { type: 'button', class: 'chip' + (posts.has(c.id) ? ' on' : ''), 'aria-pressed': String(posts.has(c.id)), onclick: () => { posts.has(c.id) ? posts.delete(c.id) : posts.add(c.id); draw(); } }, c.name)));
      draw();
      main.replaceChildren(stepsBar(2), h('h1', {}, 'Your creator profile'), h('p', {}, 'Optional. If you post, tell people which categories you post in so they can find and follow you there.'),
        h('label', { for: 'dn' }, 'Display name'), dn, h('label', { for: 'bio' }, 'Bio'), bio, h('label', {}, 'Account type'), typeBox,
        h('label', {}, 'I post in (optional)'), grid, err,
        h('div', { class: 'row', style: 'margin-top:1.2rem' },
          h('button', { class: 'btn ghost', onclick: () => go('#/onboarding?step=1') }, 'Back'),
          h('button', { class: 'btn gold grow', onclick: async (e) => {
            e.target.disabled = true;
            try { await api('/me', { method: 'PUT', body: { displayName: dn.value, bio: bio.value, accountType: type, postsIn: [...posts] } }); go('#/onboarding?step=3'); } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; }
          } }, 'Continue')));
    } else {
      const mine = cats.filter((c) => c.picked);
      let cur = mine[0] || cats[0];
      const body = h('div');
      const tabs = h('div', { class: 'tabs' });
      const drawTabs = () => tabs.replaceChildren(...(mine.length ? mine : cats).map((c) => h('button', { class: c.id === cur.id ? 'active' : '', onclick: () => { cur = c; drawTabs(); drawBody(); } }, c.name.split(' and ')[0])));
      async function drawBody() { body.replaceChildren(loading()); try { body.replaceChildren(await categoryBlocks(cur.slug, { onboarding: true })); } catch (e) { body.replaceChildren(errBox(e)); } }
      drawTabs(); drawBody();
      main.replaceChildren(stepsBar(3), h('h1', {}, 'Follow what you want to see'),
        h('p', {}, 'Find creators, publishers, subjects and communities inside your interests. ', h('b', {}, 'Only what you tap Follow on will appear in your feed.'), ' Nothing is followed for you.'),
        h('div', { class: 'note' }, 'Fresh app, fresh start: Feedessa has no pre-made accounts or posts. If a list is empty, you can be the first — create a subject or community, or invite friends to join and post.'),
        tabs, body,
        h('div', { class: 'row', style: 'margin-top:1.2rem' },
          h('button', { class: 'btn ghost', onclick: () => go('#/onboarding?step=2') }, 'Back'),
          h('button', { class: 'btn gold grow', onclick: async (e) => { e.target.disabled = true; try { await api('/me', { method: 'PUT', body: { onboarded: true } }); await refreshMe(); go('#/'); } catch (er) { toast(er.message); e.target.disabled = false; } } }, 'Go to my feed')));
    }
  } catch (e) { main.replaceChildren(errBox(e)); }
}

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
    sectionHead('Creators'), listOrEmpty(d.creators.map(userItem), 'No creators have said they post here yet. Invite people — or post here yourself and others can find you.'),
    sectionHead('Publishers'), listOrEmpty(d.publishers.map(userItem), 'No publishers here yet.'),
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
    h('button', { class: 'btn gold block', style: 'margin-top:1rem', onclick: async (e) => {
      e.target.disabled = true;
      try { await api(kind === 'subject' ? '/subjects' : '/communities', { method: 'POST', body: { categorySlug, name: name.value, description: desc.value } }); m.close(); toast('Created'); done && done(); } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; }
    } }, 'Create')));
  setTimeout(() => name.focus(), 50);
}

// ===== Home feed =====
async function feedPage() {
  const view = h('div', {}, skeletonPosts(3));
  shell(view, 'home');
  try {
    const first = await api('/feed');
    if (!view.isConnected) return;
    const fc = first.followCounts || {};
    const totalFollows = Object.values(fc).reduce((a, b) => a + b, 0);
    const summary = h('div', { class: 'card small', style: 'margin-bottom:.9rem' },
      h('div', { class: 'spread' }, h('div', {}, h('b', {}, 'Your feed'), ' · newest first, only what you follow'),
        h('a', { href: '#/control', class: 'chip' }, 'Feed Control')),
      h('div', { class: 'muted', style: 'margin-top:.3rem' }, totalFollows
        ? `Following ${plural(fc.user || 0, 'creator/publisher')}, ${plural(fc.subject || 0, 'subject')}, ${plural(fc.community || 0, 'community', 'communities')}, ${plural(fc.category || 0, 'whole category', 'whole categories')}, ${plural(fc.center || 0, 'place or attraction')}. `
        : 'You aren’t following anything yet. '),
      first.filteredOut > 0 && h('div', { style: 'margin-top:.3rem' }, `${plural(first.filteredOut, 'post')} from followed sources ${first.filteredOut === 1 ? 'is' : 'are'} hidden by your Feed Control. `, h('a', { href: '#/control' }, 'Review')));
    // "New posts" pill: live (SSE) or polled. Never auto-inserts; you choose when to look.
    let top = first.posts.length ? first.posts[0].id : 0;
    const pill = h('button', { class: 'newpill hidden', onclick: () => { window.scrollTo({ top: 0, behavior: 'smooth' }); render(); } });
    let checking = false;
    const check = async () => {
      if (checking || !pill.isConnected) return;
      checking = true;
      try {
        const u = await api('/feed/updates?after=' + (top || 1));
        if (u.count > 0) { pill.textContent = `${u.capped ? u.count + '+' : u.count} new ${u.count === 1 ? 'post' : 'posts'} · show`; pill.classList.remove('hidden'); }
      } catch { /* quiet */ }
      checking = false;
    };
    const offs = [onLive('post', check), onLive('tick', check)];
    const gone = new MutationObserver(() => { if (!pill.isConnected) { offs.forEach((f) => f()); gone.disconnect(); } });
    gone.observe(document.getElementById('app'), { childList: true });
    view.replaceChildren(pill, installCard(), summary);
    const empty = await emptyFeed(totalFollows, first.filteredOut);
    // reuse the first page, then page onward
    let firstUsed = false;
    await pagedList(view, async (before) => { if (!firstUsed) { firstUsed = true; return first; } return api('/feed?before=' + before); }, (p) => postCard(p), empty);
  } catch (e) { view.replaceChildren(errBox(e)); }
}
async function emptyFeed(totalFollows, filtered) {
  if (totalFollows > 0) {
    return h('div', { class: 'empty' }, h('h3', {}, filtered ? 'Everything is filtered out' : 'Nothing here yet'),
      h('p', {}, filtered ? 'Your Feed Control is hiding all posts from your followed sources.' : 'The sources you follow haven’t posted yet. New posts will appear here, newest first. Nothing else will ever fill this space.'),
      h('div', { class: 'row wrap', style: 'justify-content:center' }, h('a', { class: 'btn gold', href: filtered ? '#/control' : '#/discover' }, filtered ? 'Open Feed Control' : 'Find more to follow'), h('a', { class: 'btn ghost', href: '#/compose' }, 'Write a post')));
  }
  const { categories } = await api('/categories');
  return h('div', {},
    h('div', { class: 'empty' }, h('h3', {}, 'Your feed is empty — honestly'),
      h('p', {}, 'Feedessa shows only what you follow: no suggestions injected, no trending, no filler. Pick a category below to find creators and subjects to follow.')),
    h('div', { class: 'catgrid', style: 'margin-top:.9rem' }, categories.map((c) => h('a', { class: 'catcard' + (c.picked ? ' on' : ''), href: '#/cat/' + c.slug }, c.name, h('span', { class: 'meta' }, `${plural(c.creators, 'creator')} · ${plural(c.subjects, 'subject')}`)))));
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
      h('button', { class: 'btn gold block', type: 'submit', style: 'margin-top:1.1rem' }, 'Post'));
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
    h('summary', { style: 'font-weight:700;color:var(--green);cursor:pointer;min-height:36px' }, 'Main attraction & expansion (optional)', source && h('span', { class: 'src' }, ' · suggested from ' + source)),
    h('p', { class: 'small muted' }, 'Name the specific thing at the center of this post and the whole it belongs to. Posts with the same center join one growing thread, shown only to people who follow you, the subject or the category.'),
    h('label', { for: att.id }, att.label), att.el, h('label', { for: whole.id }, whole.label), whole.el, h('label', { for: larger.id }, larger.label), larger.el, dl);
  return {
    el,
    set(v) { att.el.value = v.attraction || ''; whole.el.value = v.whole || ''; larger.el.value = v.larger || ''; if (v.attraction || v.whole) el.open = true; },
    value() { const v = { attraction: att.el.value.trim(), whole: whole.el.value.trim(), larger: larger.el.value.trim() }; return v.attraction || v.whole || v.larger ? v : null; },
  };
}
