'use strict';
// ---- Landing (signed-out front door) and the built-in guided tour ----

const FEATURES = [
  ['discover', 'Follow-built feed', 'Home shows only creators, publishers, subjects, places and categories you follow. Newest first.'],
  ['feed', 'Why you see this', 'Every post says why it’s there. No hidden ranking, nothing injected.'],
  ['search', 'Discover & Search', 'Explore freely. Finding something never adds it to your feed.'],
  ['people', 'Following manager', 'Everything that can reach your feed, in one list. Unfollow with a tap.'],
  ['sliders', 'Feed Control', 'Turn sources, post types and topics on or off — and see what’s hidden.'],
  ['becka', 'Becka, a helper that only proposes', 'She learns from what you like and tells you why. She changes nothing without your tap.'],
  ['camera', 'Capture, auto-tagged', 'Snap it; subject, place and category are suggested and adjustable by you.'],
  ['center', 'Expansion threads', 'Captures of the same attraction grow one thread — still only from sources you follow.'],
  ['bookmark', 'Saves & gallery', 'Keep what matters. Everything you capture builds a living gallery.'],
];

function revealOnScroll(root) {
  const els = root.querySelectorAll('.rv');
  if (prefersReduced() || !('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
  els.forEach((e) => io.observe(e));
  setTimeout(() => els.forEach((e) => e.classList.add('in')), 6000); // never leave content hidden
}

// panel = the real sign-in / create-account card built in pages.js; ctl.setMode switches its tab.
function mountLanding(panel, ctl) {
  const toJoin = (mode) => { if (ctl && ctl.setMode) ctl.setMode(mode); const j = $('#join'); if (j) { j.scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'start' }); setTimeout(() => { const f = j.querySelector('input'); if (f) f.focus({ preventScroll: true }); }, prefersReduced() ? 0 : 500); } };
  const sect = (id, kicker, title, intro, ...kids) => h('section', { class: 'lp-sec', id }, h('div', { class: 'lp-wrap' }, h('div', { class: 'lp-head rv' }, h('span', { class: 'kicker' }, kicker), h('h2', {}, title), intro && h('p', { class: 'lp-intro' }, intro)), kids));
  const problems = [['They choose for you', 'Posts are ranked by what keeps you scrolling — not by what you asked for.'], ['They fill every gap', 'Suggested, trending, sponsored. Space you never asked to fill gets filled anyway.'], ['They hide the rules', 'You can’t see why something showed up, or switch it off.']];
  const rows = [['Who decides what you see', 'A ranking model', 'You — by following'], ['Order', 'Whatever holds you longest', 'Newest first'], ['Filler and suggestions', 'Injected into the feed', 'Never. Only proposals, in Becka'], ['Can you see why a post is there?', 'No', 'Every post says why'], ['Your controls', 'Buried, partial', 'One screen, all reversible']];
  const root = h('div', { class: 'landing lp' },
    h('header', { class: 'lp-top' }, h('div', { class: 'lp-wrap row' },
      h('a', { class: 'brand', href: '#/auth', 'aria-label': 'Feedessa home' }, brandMark(), h('span', { class: 'brand-name' }, 'Feedessa')),
      h('nav', { class: 'lp-nav', 'aria-label': 'Landing' }, h('a', { href: '#/tour', class: 'lp-link' }, 'Tour'), h('button', { type: 'button', class: 'btn small ghost-l', onclick: () => toJoin('signin') }, 'Log in'), h('button', { type: 'button', class: 'btn small accent', onclick: () => toJoin('signup') }, 'Start my feed')))),
    h('main', { id: 'lp-main' },
      h('section', { class: 'lp-hero' }, h('div', { class: 'lp-wrap lp-hero-grid' },
        h('div', { class: 'lp-copy' },
          h('span', { class: 'kicker rise', style: '--i:0' }, 'A follow-built feed · never algorithmic'),
          typeof inviteLandingBlock === 'function' ? inviteLandingBlock('top') : null,
          h('h1', { class: 'lp-h1 rise', style: '--i:1' }, 'The only feed that shows what ', h('em', {}, 'you'), ' chose.'),
          h('p', { class: 'tagline lp-tag rise', style: '--i:2' }, 'Your Interests. Your Feed.'),
          h('p', { class: 'lp-lead rise', style: '--i:3' }, 'Every other feed decides for you. Feedessa shows only the creators, subjects and places you follow — newest first, no ranking, no filler.'),
          h('div', { class: 'lp-cta rise', style: '--i:4' }, h('button', { type: 'button', class: 'btn accent lg', onclick: () => toJoin('signup') }, 'Start my feed'), h('a', { class: 'btn ghost-l lg', href: '#/tour' }, 'Take the 60-second tour')),
          h('ul', { class: 'lp-pills rise', style: '--i:5' }, ['No algorithm', 'No filler', 'No fake activity'].map((t) => h('li', {}, h('i', { 'aria-hidden': 'true' }, '✓'), t)))),
        h('div', { class: 'lp-visual rise', style: '--i:3' }, gateArt(), h('p', { class: 'cap-art' }, 'Illustration: only what you follow gets through.')))),
      sect('why', 'Why it exists', 'Algorithmic feeds hijack your attention.', 'The feed you open every day was built to keep you in it. Feedessa was built to give you back the choice.',
        h('div', { class: 'lp-cards' }, problems.map(([t, b], i) => h('div', { class: 'lp-card rv', style: `--d:${i * 70}ms` }, h('span', { class: 'num', 'aria-hidden': 'true' }, String(i + 1)), h('h3', {}, t), h('p', {}, b)))),
        h('div', { class: 'lp-table rv', role: 'table', 'aria-label': 'A typical feed compared with Feedessa' },
          h('div', { class: 'tr th', role: 'row' }, h('span', { role: 'columnheader' }, ''), h('span', { role: 'columnheader' }, 'A typical feed'), h('span', { role: 'columnheader', class: 'us' }, 'Feedessa')),
          rows.map(([a, b, c]) => h('div', { class: 'tr', role: 'row' }, h('span', { role: 'rowheader', class: 'q' }, a), h('span', { role: 'cell', class: 'them' }, b), h('span', { role: 'cell', class: 'us' }, c))))),
      sect('try', 'The promise', 'Only what you follow.', 'Try it right here. These six sources are samples, clearly labelled — follow some, then flip to a typical feed and see the difference.', h('div', { class: 'rv' }, followDemo())),
      sect('features', 'What’s inside', 'One calm app. Every control yours.', null,
        h('div', { class: 'lp-feats' }, FEATURES.map(([a, t, b], i) => h('div', { class: 'feat rv', style: `--d:${(i % 3) * 70}ms` }, art(a, { compact: true }), h('h3', {}, t), h('p', {}, b))))),
      sect('how', 'How it works', 'Three steps. Zero surprises.', null,
        h('ol', { class: 'lp-steps' }, [['Pick your interests', 'Choose from ten categories. They guide where you browse — they never fill your feed.'], ['Follow what you want', 'Creators, publishers, subjects, communities, places. Only what you tap Follow on gets in.'], ['Read your feed', 'Newest first, each post says why it’s there. Adjust anything, any time.']].map(([t, b], i) => h('li', { class: 'rv', style: `--d:${i * 80}ms` }, h('b', {}, t), h('span', {}, b))))),
      h('section', { class: 'lp-sec lp-honest' }, h('div', { class: 'lp-wrap rv' }, h('div', { class: 'honest' }, art('profile', { compact: true }), h('div', {}, h('h2', {}, 'Honest from day one.'), h('p', {}, 'Feedessa is brand new and starts empty on purpose. There are no seeded users and no made-up posts — anything you see on this page is labelled ', h('b', {}, 'Preview'), '. When you join, you’ll see only what’s real: your interests, and whatever you choose to follow.'))))),
      h('section', { class: 'lp-sec', id: 'join' }, h('div', { class: 'lp-wrap lp-join' },
        h('div', { class: 'lp-head rv' }, h('span', { class: 'kicker' }, 'Ready when you are'), h('h2', {}, 'Start your feed.'), h('p', { class: 'lp-intro' }, 'Free to join. It takes under a minute to pick your interests, and you can take the tour any time from your profile.'), h('a', { class: 'btn ghost-l', href: '#/tour' }, 'Or take the tour first')),
        h('div', { class: 'lp-formcard rv' }, panel)))),
    h('footer', { class: 'lp-foot' }, h('div', { class: 'lp-wrap' }, h('p', {}, h('span', { class: 'eona' }, eonaFace(), 'Powered by Eona OS')), h('p', { class: 'lp-flinks' }, h('a', { href: '#/about' }, 'About Feedessa'), h('a', { href: '#/tour' }, 'Take the tour'), h('a', { href: '/conduct' }, 'Code of Conduct'), h('a', { href: '/safety' }, 'Safety')), h('p', { class: 'copyright' }, `© ${new Date().getFullYear()} Viresa Labs. All rights reserved.`))));
  mount(root);
  revealOnScroll(root);
  if (ctl && ctl.join) setTimeout(() => toJoin(ctl.join), 80);
}

// ===================== Guided tour =====================
function tourSteps() {
  const demoFollow = () => followDemo({ compact: true });
  return [
    { art: 'feed', kicker: 'The problem', title: 'Feeds got hijacked.', body: 'Most feeds rank, inject and hide. You scroll what a model picked to keep you there. Feedessa starts from the opposite rule.',
      preview: () => pv(h('div', { class: 'vs' }, h('div', { class: 'vs-col them' }, h('b', {}, 'A typical feed'), h('ul', {}, ['Ranked by engagement', 'Suggested & sponsored filler', 'Hidden rules'].map((t) => h('li', {}, h('i', { 'aria-hidden': 'true' }, '×'), t)))), h('div', { class: 'vs-col us' }, h('b', {}, 'Feedessa'), h('ul', {}, ['Only what you follow', 'Newest first', 'Every post says why'].map((t) => h('li', {}, h('i', { 'aria-hidden': 'true' }, '✓'), t)))))) },
    { art: 'discover', kicker: 'Interests', title: 'Pick what matters to you.', body: 'Ten categories. Choosing them only tells Feedessa where to show you creators and subjects to browse — it never fills your feed.',
      preview: () => { const on = new Set([2, 3]); const grid = h('div', { class: 'catgrid pv-cats' }); const draw = () => grid.replaceChildren(...CAT10.map((c, i) => h('button', { type: 'button', class: 'catcard' + (on.has(i) ? ' on' : ''), 'aria-pressed': String(on.has(i)), onclick: () => { on.has(i) ? on.delete(i) : on.add(i); draw(); } }, c, on.has(i) && h('span', { class: 'tick' }, '✓')))); draw(); return pv(grid, { note: 'Tap to try it. In the app, your picks are saved to your account.' }); } },
    { art: 'people', kicker: 'Follow', title: 'Follow creators, subjects, places.', body: 'This is the only way anything reaches your home feed. Try it: follow a few sample sources and watch the feed fill — and nothing else.', preview: demoFollow },
    { art: 'feed', kicker: 'Home', title: 'Your feed. Newest first.', body: 'No ranking. Each post tells you exactly why you’re seeing it, and you can like, comment and save.',
      preview: () => pv([mpost({ role: 'A chef', text: 'The duck confit, plated.', tag: 'Food and hospitality', ago: '1h', kind: 'plate', why: 'Why you see this: you follow a chef · category Food and hospitality' }), mpost({ role: 'A museum', text: 'A new wing opens on Saturday.', tag: 'Travel and experiences', ago: '3h', kind: 'wing', why: 'Why you see this: you follow a museum' })], { note: 'Tap Like or Save — previews never touch your account.' }) },
    { art: 'search', kicker: 'Discover & Search', title: 'Explore freely. Nothing sneaks in.', body: 'Discover and Search help you find things to follow. Finding something never adds it to your feed — only a Follow tap does.',
      preview: () => pv(h('div', { class: 'pv-search' }, h('div', { class: 'fake-input' }, icon('search'), h('span', {}, 'ramen')), h('div', { class: 'note' }, 'Search finds things; it never adds them to your feed.'), ['Subject · Ramen & noodles', 'Community · Late-night eats', 'Place · A sample ramen bar'].map((t, i) => { const b = h('button', { type: 'button', class: 'btn small accent', 'aria-pressed': 'false' }, 'Follow'); b.addEventListener('click', () => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'Following ✓' : 'Follow'; b.className = 'btn small ' + (on ? 'ghost' : 'accent'); }); return h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', { class: 't' }, t.split(' · ')[1]), h('div', { class: 's' }, t.split(' · ')[0] + ' · sample')), b); }))) },
    { art: 'bookmark', kicker: 'Following & Profile', title: 'Everything you follow, in one list.', body: 'Unfollow with a tap. Your profile keeps your saves and bookmarks, your captures gallery and your posts.',
      preview: () => { const rows = ['A baker', 'A subject: Sourdough', 'A place: A sample museum']; const list = h('div', { class: 'list' }); const draw = () => list.replaceChildren(...(rows.length ? rows.map((r) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', { class: 't' }, r), h('div', { class: 's' }, 'Sample · 3 posts')), h('button', { type: 'button', class: 'btn small danger', onclick: () => { rows.splice(rows.indexOf(r), 1); draw(); } }, 'Unfollow'))) : [h('div', { class: 'demo-empty' }, h('b', {}, 'Unfollowed everything.'), h('span', {}, 'Your feed would be empty again — that’s the control you have.'), h('button', { type: 'button', class: 'btn small ghost', onclick: () => { rows.push('A baker', 'A subject: Sourdough', 'A place: A sample museum'); draw(); } }, 'Reset preview'))])); draw(); return pv(list); } },
    { art: 'sliders', kicker: 'Feed Control', title: 'Every control is yours.', body: 'Switch sources and post types, hide topics, see exactly how many posts your settings are hiding, and reset anything.',
      preview: () => { const st = { photos: true, videos: true, links: false }; const hidden = h('div', { class: 'note' }); const box = h('div', { class: 'card' }); const draw = () => { const n = (st.photos ? 0 : 3) + (st.videos ? 0 : 1) + (st.links ? 0 : 2); box.replaceChildren(h('b', {}, 'Post types'), ...[['photos', 'Photos'], ['videos', 'Videos'], ['links', 'Links']].map(([k, l]) => switchRow(l, null, st[k], (v) => { st[k] = v; draw(); }))); hidden.textContent = n ? `${plural(n, 'post')} from followed sources ${n === 1 ? 'is' : 'are'} hidden by your Feed Control — and we tell you.` : 'Nothing is hidden. Your feed shows everything you follow.'; }; draw(); return pv([box, hidden], { note: 'Toggle them — the count is a sample, not real data.' }); } },
    { art: 'becka', kicker: 'Becka', title: 'A helper that only proposes.', body: 'Becka learns from your interests, searches and likes, always tells you why, and never changes anything on her own. You decide.',
      preview: () => { let changed = 0; const status = h('div', { class: 'becka-status' }); const wrap = h('div'); const card = (kind, title, reason) => { const c = h('div', { class: 'sugg' }, h('span', { class: 'chip', style: 'margin-bottom:.3rem' }, kind), h('div', {}, h('b', {}, title)), h('p', {}, reason)); const ok = h('button', { type: 'button', class: 'btn small accent' }, 'Follow'); const no = h('button', { type: 'button', class: 'btn small ghost' }, 'Dismiss'); ok.addEventListener('click', () => { changed++; c.replaceChildren(h('p', { class: 'small' }, '✓ Done — only because you tapped.')); upd(); }); no.addEventListener('click', () => { c.remove(); upd(); }); c.append(h('div', { class: 'row wrap' }, ok, no)); return c; }; const upd = () => { status.replaceChildren(h('b', {}, 'Things Becka changed on her own: 0'), h('span', { class: 'small muted' }, changed ? ` · things you chose to follow: ${changed}` : '')); }; wrap.append(card('Subject', 'Sourdough Baking', 'Because you searched “sourdough” and liked 2 bread posts.'), card('Place', 'A sample museum', 'Because you captured two exhibits there.')); upd(); return pv([h('div', { class: 'row', style: 'margin-bottom:.6rem' }, h('div', { class: 'becka-av' }, 'B'), h('div', {}, h('b', {}, 'Hi, I’m Becka.'), h('div', { class: 'small muted' }, 'I only suggest, from what I know you like.'))), wrap, status], { note: 'Try Follow or Dismiss. Nothing is saved — it’s a preview.' }); } },
    { art: 'camera', kicker: 'Capture', title: 'Capture it. We tag it. You adjust.', body: 'A Capture button sits on every screen. Snap a photo or video and Feedessa suggests the subject, place and category — all editable before you post.',
      preview: () => { const tags = [{ k: 'Subject', v: 'Duck confit', src: 'from your note' }, { k: 'Place', v: 'A sample restaurant', src: 'from the photo’s location' }, { k: 'Category', v: 'Food and hospitality', src: 'recognised in the photo' }]; const box = h('div', { class: 'tagrow' }); const draw = () => box.replaceChildren(...tags.map((t, i) => h('button', { type: 'button', class: 'tagchip', onclick: () => { t.edited = !t.edited; draw(); }, 'aria-pressed': String(!!t.edited) }, h('small', {}, t.k), h('b', {}, t.edited ? t.v + ' (edited by you)' : t.v), h('em', {}, t.edited ? 'you changed this' : t.src)))); draw(); return pv([h('div', { class: 'viewfinder', 'aria-hidden': 'true' }, thumb('plate'), h('i', {}), h('i', {}), h('i', {}), h('i', {})), box], { note: 'Tap a tag to mark it adjusted. Location is stripped from saved files.' }); } },
    { art: 'center', kicker: 'Expansion', title: 'Every capture widens the thread.', body: 'Name a main attraction and the whole it belongs to. Captures of the same attraction join one growing thread — still only from sources you follow.',
      preview: () => { const items = ['First capture of the exhibit', 'Another angle, later that day']; const list = h('ul', { class: 'thread' }); const draw = () => list.replaceChildren(...items.map((t) => h('li', {}, h('i', { 'aria-hidden': 'true' }), t))); draw(); const add = h('button', { type: 'button', class: 'btn small accent', onclick: () => { if (items.length < 6) items.push('Another capture joins the thread (' + (items.length + 1) + ')'); draw(); } }, 'Add a capture'); return pv(h('div', { class: 'peek-center' }, h('div', { class: 'rings', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('div', { class: 'crumbs' }, 'Main attraction ', h('b', {}, 'A sample exhibit'), h('span', { class: 'muted' }, ' — part of A sample museum › A sample city')), list, add), { note: 'The thread only includes people, subjects and categories you follow.' }); } },
  ];
}

async function tourPage(params) {
  if (!F.me) await peekMe();
  const steps = tourSteps(); const total = steps.length + 1; // last = call to action
  let n = Math.max(1, Math.min(total, Number(params.query.step || 1)));
  const signedIn = !!(F.me && F.me.onboarded);
  const close = () => go(signedIn ? '#/profile' : '#/auth');
  const goStep = (i) => go('#/tour?step=' + i);
  const s = steps[n - 1];
  const dots = h('ol', { class: 'tour-dots', 'aria-label': `Step ${n} of ${total}` }, Array.from({ length: total }, (_, i) => h('li', {}, h('button', { type: 'button', class: i + 1 === n ? 'on' : i + 1 < n ? 'done' : '', 'aria-label': `Go to step ${i + 1}`, 'aria-current': i + 1 === n ? 'step' : null, onclick: () => goStep(i + 1) }))));
  let stage;
  if (s) {
    stage = h('div', { class: 'tour-step', key: n }, art(s.art, { compact: true }), h('span', { class: 'kicker' }, s.kicker), h('h1', { tabindex: '-1', id: 'tour-title' }, s.title), h('p', { class: 'tour-body' }, s.body), s.preview());
  } else {
    stage = h('div', { class: 'tour-step tour-end' }, h('div', { class: 'logo-sm' }, brandMark()), h('span', { class: 'kicker' }, 'That’s Feedessa'), h('h1', { tabindex: '-1', id: 'tour-title' }, 'Your interests. Your feed.'),
      h('p', { class: 'tour-body' }, 'Everything you just saw was a labelled preview — no real people, no real posts. In the real app you start with an empty feed and add only what you choose.'),
      h('div', { class: 'ractions' }, signedIn
        ? [h('a', { class: 'btn accent lg', href: '#/' }, 'Back to my feed'), h('a', { class: 'btn ghost lg', href: '#/profile' }, 'Back to profile')]
        : [h('a', { class: 'btn accent lg', href: '#/auth?join=signup' }, 'Start my feed'), h('a', { class: 'btn ghost lg', href: '#/auth?join=signin' }, 'I already have an account')]));
  }
  const prev = h('button', { type: 'button', class: 'btn ghost', disabled: n === 1, onclick: () => goStep(n - 1) }, 'Back');
  const next = n < total ? h('button', { type: 'button', class: 'btn accent grow', onclick: () => goStep(n + 1) }, n === total - 1 ? 'Finish' : 'Next') : null;
  const root = h('div', { class: 'tour' },
    h('header', { class: 'tour-top' }, h('div', { class: 'tour-wrap row' }, h('a', { class: 'brand', href: signedIn ? '#/' : '#/auth' }, brandMark(), h('span', { class: 'brand-name' }, 'Feedessa')), h('span', { class: 'tour-count' }, `${n} / ${total}`), h('button', { type: 'button', class: 'btn small ghost-l', onclick: close }, signedIn ? 'Close' : 'Skip'))),
    h('div', { class: 'tour-wrap' }, dots),
    h('main', { class: 'tour-wrap tour-main' }, stage),
    h('footer', { class: 'tour-bar' }, h('div', { class: 'tour-wrap row' }, prev, next || h('span', { class: 'grow' }))));
  mount(root);
  const t = $('#tour-title'); if (t) t.focus({ preventScroll: true });
  // keyboard + swipe
  const onKey = (e) => { if (!$('.tour')) return document.removeEventListener('keydown', onKey); if (e.target.closest && e.target.closest('input,textarea,select')) return; if (e.key === 'ArrowRight' && n < total) goStep(n + 1); else if (e.key === 'ArrowLeft' && n > 1) goStep(n - 1); else if (e.key === 'Escape') close(); };
  if (window.__tourKey) document.removeEventListener('keydown', window.__tourKey);
  window.__tourKey = onKey; document.addEventListener('keydown', onKey);
  let x0 = null, y0 = 0;
  const main = $('.tour-main');
  main.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  main.addEventListener('touchend', (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; const dy = e.changedTouches[0].clientY - y0; x0 = null; if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.8) { if (dx < 0 && n < total) goStep(n + 1); else if (dx > 0 && n > 1) goStep(n - 1); } }, { passive: true });
}
