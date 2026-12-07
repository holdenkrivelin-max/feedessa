'use strict';
// ---- Onboarding: welcome + 10 interest tiles, creator profile, follow suggestions ----
// Same API calls and ids as before; this file only changes how it looks, moves and reads.

const CAT_ICON = {
  technology: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  business: '<path d="M3 21h18"/><rect x="5" y="12" width="3.2" height="9"/><rect x="10.4" y="7" width="3.2" height="14"/><rect x="15.8" y="3" width="3.2" height="18"/>',
  food: '<path d="M3 17h18"/><path d="M5 17a7 7 0 0114 0"/><path d="M12 10V8"/><circle cx="12" cy="6.8" r="1.2"/><path d="M3 20.5h18"/>',
  entertainment: '<path d="M9 18V6l11-2.5V16"/><circle cx="6.5" cy="18" r="2.6"/><circle cx="17.5" cy="16" r="2.6"/>',
  sports: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18M5.6 5.6c3.2 3.2 3.2 9.6 0 12.8M18.4 5.6c-3.2 3.2-3.2 9.6 0 12.8"/>',
  travel: '<path d="M21 3L10.5 13.5"/><path d="M21 3l-6.5 18-3.8-8.2L2.5 9z"/>',
  fashion: '<path d="M12 8V6.5a2.2 2.2 0 10-2.2-2.2"/><path d="M12 8L3.2 15.4A1.6 1.6 0 004.2 18.5h15.6a1.6 1.6 0 001-3.1z"/>',
  news: '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  education: '<path d="M9 18.2h6M10 21h4"/><path d="M12 3a6 6 0 00-3.6 10.8c.6.5 1.1 1.2 1.1 2h5c0-.8.5-1.5 1.1-2A6 6 0 0012 3z"/>',
  lifestyle: '<path d="M4 9h13v5a5 5 0 01-5 5H9a5 5 0 01-5-5z"/><path d="M17 10h2a2 2 0 010 4h-2"/><path d="M8 3v3M12 3v3"/>',
};
const CAT_BLURB = {
  technology: 'Gadgets, AI & startups', business: 'Founders, markets & money', food: 'Restaurants, recipes & drinks', entertainment: 'Music, film, art & nightlife', sports: 'Teams, training & wellness',
  travel: 'Places, trips & hidden gems', fashion: 'Style, beauty & trends', news: 'What’s happening now', education: 'Learning, design & making', lifestyle: 'Home, hobbies & daily life',
};
function catIcon(slug) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'cat-ic');
  s.innerHTML = CAT_ICON[slug] || CAT_ICON.lifestyle; // static strings only
  return s;
}
const CHECK_SVG = () => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<path d="M5 12.5l4.5 4.5L19 7.5"/>'; return s; };

// Progress: three labelled steps joined by a line that fills as you go.
function obProgress(n) {
  const labels = ['Interests', 'You', 'Follow', 'Avatar'];
  return h('ol', { class: 'ob-prog', 'aria-label': `Step ${n} of 4: ${labels[n - 1]}` }, labels.map((l, i) => {
    const st = i + 1 < n ? 'done' : i + 1 === n ? 'on' : '';
    return h('li', { class: 'ob-st ' + st, 'aria-current': i + 1 === n ? 'step' : null },
      h('span', { class: 'ob-dot' }, i + 1 < n ? CHECK_SVG() : String(i + 1)), h('span', { class: 'ob-lbl' }, l), i < 3 && h('i', { class: 'ob-line', 'aria-hidden': 'true' }));
  }));
}
const obBar = (...kids) => h('div', { class: 'ob-bar' }, h('div', { class: 'ob-bar-in' }, kids));

function celebrate() {
  const ov = h('div', { class: 'ob-done', role: 'status' }, h('div', { class: 'ob-done-in' }, h('div', { class: 'ob-done-mark' }, brandMark()), h('h2', {}, 'Your feed is ready'), h('p', {}, 'Empty on purpose. Now fill it with only what you choose.'), h('div', { class: 'ob-spark', 'aria-hidden': 'true' }, Array.from({ length: 14 }, (_, i) => h('i', { style: `--a:${i * (360 / 14)}deg;--d:${(i % 4) * 40}ms` })))));
  document.body.append(ov);
  return new Promise((res) => setTimeout(() => { ov.remove(); res(); }, prefersReduced() ? 120 : 1100));
}

async function onboardingPage(params) {
  const step = Math.max(1, Math.min(4, Number(params.query.step || 1)));
  mount(h('div', { class: 'shell ob' }, h('header', { class: 'topbar' }, h('div', { class: 'brand' }, brandMark(), h('span', { class: 'brand-name' }, 'Feedessa'))), h('main', { class: 'ob-main' }, loading())));
  const main = $('main');
  try {
    const cats = (await api('/categories')).categories;
    if (step === 1) {
      const picked = new Set(cats.filter((c) => c.picked).map((c) => c.id));
      const err = h('div');
      const count = h('div', { class: 'ob-count', 'aria-live': 'polite' });
      const hint = (n) => (n === 0 ? 'Tap anything that sparks your interest' : n < 3 ? 'Nice start — pick as many as you like' : n < 6 ? 'Great mix! Discovery will be well tuned for you' : 'Wide taste — we love it');
      const cont = h('button', { class: 'btn accent grow lg', type: 'button' }, 'Continue');
      const paintCount = () => { count.replaceChildren(h('b', {}, `${picked.size} of ${cats.length}`), ' ', h('span', {}, hint(picked.size))); count.classList.toggle('some', picked.size > 0); };
      const tiles = cats.map((c, i) => {
        const on = picked.has(c.id);
        const t = h('button', { class: 'cat-tile' + (on ? ' on' : ''), 'aria-pressed': String(on), type: 'button', style: `--i:${i}` },
          h('span', { class: 'ct-ic' }, catIcon(c.slug)), h('span', { class: 'ct-txt' }, h('span', { class: 'ct-name' }, c.name), h('span', { class: 'ct-desc' }, CAT_BLURB[c.slug] || '')), h('span', { class: 'ct-check' }, CHECK_SVG()));
        t.addEventListener('click', () => {
          const now = !picked.has(c.id); now ? picked.add(c.id) : picked.delete(c.id);
          t.classList.toggle('on', now); t.setAttribute('aria-pressed', String(now));
          t.classList.remove('just'); void t.offsetWidth; if (now) t.classList.add('just');
          if (now && navigator.vibrate) { try { navigator.vibrate(8); } catch { /* ignore */ } }
          paintCount(); err.replaceChildren();
        });
        return t;
      });
      paintCount();
      cont.addEventListener('click', async () => {
        if (!picked.size) { err.replaceChildren(errBox(new Error('Pick at least one interest to continue.'))); return; }
        cont.disabled = true;
        try { await api('/me', { method: 'PUT', body: { interests: [...picked] } }); go('#/onboarding?step=2'); } catch (er) { err.replaceChildren(errBox(er)); cont.disabled = false; }
      });
      main.replaceChildren(obProgress(1),
        h('section', { class: 'ob-hero' }, h('div', { class: 'ob-hero-mark' }, brandMark()), h('h1', {}, `Welcome, ${F.me.user.displayName}`), h('p', { class: 'tagline' }, 'Your Interests. Your Feed.'),
          h('p', { class: 'ob-lead' }, 'Let’s tune your Feedessa. Choose what you love — it takes about 20 seconds.')),
        h('div', { class: 'ob-promise' }, h('i', { 'aria-hidden': 'true' }, '✓'), h('span', {}, 'Picking only helps you ', h('b', {}, 'find'), ' creators and subjects to follow. ', h('b', {}, 'It never fills your feed.'), ' Your feed shows only what you choose to follow.')),
        h('h2', { class: 'ob-h2' }, 'What are you into?'), count,
        h('div', { class: 'cat-tiles' }, tiles), err,
        obBar(cont));
    } else if (step === 2) {
      const me = F.me;
      const posts = new Set(me.postsIn.map((c) => c.id));
      const err = h('div');
      const dn = h('input', { id: 'dn', value: me.user.displayName, maxlength: '50' });
      const bio = h('textarea', { id: 'bio', maxlength: '160', placeholder: 'A line about you (optional)', style: 'min-height:70px' }, me.user.bio || '');
      let type = me.user.accountType;
      const av = h('div', { class: 'ob-av' }, initial(me.user.displayName)); const avName = h('b', {}, me.user.displayName);
      dn.addEventListener('input', () => { av.textContent = initial(dn.value || me.user.username); avName.textContent = dn.value || me.user.username; av.classList.remove('bump'); void av.offsetWidth; av.classList.add('bump'); });
      const typeCard = (val, title, sub) => { const inp = h('input', { type: 'radio', name: 'atype', checked: type === val, onchange: () => (type = val) }); return h('label', { class: 'ob-type' }, inp, h('span', { class: 'ob-type-in' }, h('b', {}, title), h('small', {}, sub))); };
      const grid = h('div', { class: 'row wrap ob-postsin' }, cats.map((c) => {
        const b = h('button', { type: 'button', class: 'chip ob-chip' + (posts.has(c.id) ? ' on' : ''), 'aria-pressed': String(posts.has(c.id)) }, catIcon(c.slug), c.name);
        b.addEventListener('click', () => { const now = !posts.has(c.id); now ? posts.add(c.id) : posts.delete(c.id); b.classList.toggle('on', now); b.setAttribute('aria-pressed', String(now)); });
        return b;
      }));
      const cont = h('button', { class: 'btn accent grow lg', type: 'button', onclick: async (e) => {
        e.target.disabled = true;
        try { await api('/me', { method: 'PUT', body: { displayName: dn.value, bio: bio.value, accountType: type, postsIn: [...posts] } }); go('#/onboarding?step=3'); } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; }
      } }, 'Continue');
      main.replaceChildren(obProgress(2),
        h('section', { class: 'ob-hero ob-hero-sm' }, h('h1', {}, 'Your creator profile'), h('p', { class: 'ob-lead' }, 'Optional, and you can change it any time. If you post, tell people which categories you post in so they can find you there.')),
        h('div', { class: 'ob-card ob-me' }, av, h('div', {}, avName, h('div', { class: 'small muted' }, '@' + me.user.username))),
        h('label', { for: 'dn' }, 'Display name'), dn, h('label', { for: 'bio' }, 'Bio'), bio,
        h('label', {}, 'Account type'), h('div', { class: 'ob-types' }, typeCard('person', 'I’m a person / creator', 'Share your own posts and captures'), typeCard('publisher', 'I’m a publisher', 'News outlet, brand, venue…')),
        h('label', {}, 'I post in (optional)'), grid, err,
        obBar(h('button', { class: 'btn ghost lg', type: 'button', onclick: () => go('#/onboarding?step=1') }, 'Back'), cont));
    } else if (step === 3) {
      const mine = cats.filter((c) => c.picked);
      let cur = mine[0] || cats[0];
      const body = h('div');
      const tabs = h('div', { class: 'tabs ob-tabs', role: 'tablist' });
      const drawTabs = () => tabs.replaceChildren(...(mine.length ? mine : cats).map((c) => h('button', { class: c.id === cur.id ? 'active' : '', role: 'tab', 'aria-selected': String(c.id === cur.id), onclick: () => { cur = c; drawTabs(); drawBody(); } }, catIcon(c.slug), c.name.split(' and ')[0])));
      let suggest = null; // real public sources per picked interest (suggestions only; nothing auto-follows)
      async function drawBody() {
        body.replaceChildren(loading());
        try {
          if (!suggest) suggest = await api('/sources/suggest').catch(() => ({ groups: [] }));
          const g = suggest.groups.find((x) => x.category === cur.slug);
          const srcBlock = g && g.sources.length ? h('section', { class: 'src-section' }, h('div', { class: 'src-h' }, h('h2', {}, `Real sources for ${g.name.split(' and ')[0]}`), h('span', { class: 'small muted' }, 'public feeds')),
            h('div', { class: 'src-row', role: 'list' }, g.sources.map((x) => h('div', { role: 'listitem' }, sourceTile(x)))),
            h('p', { class: 'small' }, h('a', { href: '#/cat/' + cur.slug }, `More ${g.name.split(' and ')[0]} sources →`))) : null;
          body.replaceChildren(srcBlock, await categoryBlocks(cur.slug, { onboarding: true }));
        } catch (e) { body.replaceChildren(errBox(e)); }
      }
      drawTabs(); drawBody();
      const fin = h('button', { class: 'btn accent grow lg', type: 'button', onclick: () => go('#/onboarding?step=4') }, 'Continue');
      main.replaceChildren(obProgress(3),
        h('section', { class: 'ob-hero ob-hero-sm' }, h('h1', {}, 'Follow what you want to see'),
          h('p', { class: 'ob-lead' }, 'Find creators, publishers, subjects and communities inside your interests. ', h('b', {}, 'Only what you tap Follow on will appear in your feed.'), ' Nothing is followed for you.')),
        h('div', { class: 'ob-promise soft' }, h('i', { 'aria-hidden': 'true' }, '★'), h('span', {}, 'No pre-made accounts or posts. The sources listed are real outlets, writers, channels and podcasts with public feeds — follow one and its new posts reach your feed. If a people list is empty, you can be the first.')),
        tabs, body,
        obBar(h('button', { class: 'btn ghost lg', type: 'button', onclick: () => go('#/onboarding?step=2') }, 'Back'), fin));
    } else {
      // Step 4 (optional): choose an avatar. Skipping keeps the coloured initial.
      const finish = async () => { try { await api('/me', { method: 'PUT', body: { onboarded: true } }); await refreshMe(); await celebrate(); go('#/'); } catch (er) { toast(er.message); } };
      const ed = await profileEditor({ onboarding: true, onDone: finish });
      main.replaceChildren(obProgress(4),
        h('section', { class: 'ob-hero ob-hero-sm' }, h('h1', {}, 'Choose your avatar'), h('p', { class: 'ob-lead' }, 'Optional. Upload a photo, pick a drawn avatar, or keep your coloured initial. You can change it any time in Edit profile.')),
        ed,
        obBar(h('button', { class: 'btn ghost lg', type: 'button', onclick: () => go('#/onboarding?step=3') }, 'Back'), h('button', { class: 'btn lg', type: 'button', onclick: finish }, 'Skip for now')));
    }
  } catch (e) { main.replaceChildren(errBox(e)); }
}
