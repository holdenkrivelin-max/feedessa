'use strict';
// ---- shared UI components ----
// Brand images are not fingerprinted when referenced from JS; bump BRAND_REV whenever public/brand/ is regenerated.
const BRAND_REV = 'graphite1';
const brandUrl = (p) => `${p}?r=${BRAND_REV}`;
function brandMark() {
  const img = h('img', { class: 'mark', src: brandUrl('/brand/icon-192.png'), srcset: `${brandUrl('/brand/icon-192.png')} 192w, ${brandUrl('/brand/logo-mark.png')} 512w`, sizes: '34px', width: '34', height: '34', alt: '' });
  img.addEventListener('error', () => img.replaceWith(h('span', { class: 'mark-fallback', 'aria-hidden': 'true' }, 'F')), { once: true });
  return img;
}
function fullLogo() {
  const box = h('div', { class: 'logo-panel' });
  const img = h('img', { src: brandUrl('/brand/logo-full.png'), srcset: `${brandUrl('/brand/logo-full.png')} 800w, ${brandUrl('/brand/logo-full@2x.webp')} 1200w`, sizes: '(max-width: 440px) 90vw, 400px', width: '800', height: '987', alt: 'Feedessa — Your Interests. Your Feed.' });
  const pic = h('picture', {},
    h('source', { type: 'image/webp', srcset: `${brandUrl('/brand/logo-full.webp')} 800w, ${brandUrl('/brand/logo-full@2x.webp')} 1200w`, sizes: '(max-width: 440px) 90vw, 400px' }),
    img);
  img.addEventListener('error', () => pic.replaceWith(h('div', { class: 'wordmark' }, 'FEEDESSA')), { once: true });
  box.append(pic);
  return box;
}
function eonaFooter() {
  return h('footer', { class: 'footer' },
    h('div', {}, h('span', { class: 'eona' }, eonaFace(), 'Powered by Eona OS')),
    h('div', { class: 'copyright' }, `© ${new Date().getFullYear()} Viresa Labs. All rights reserved.`),
    h('div', { style: 'margin-top:.3rem' }, h('a', { href: '#/about' }, 'About Feedessa'), ' · ', h('a', { href: '#/tour' }, 'Tour'), ' · ', h('a', { href: '/conduct' }, 'Code of Conduct'), ' · ', h('a', { href: '/safety' }, 'Safety')));
}

// Layout for signed-in, onboarded screens. Capture button lives in the bottom bar on every one of them.
function shell(content, active) {
  const tab = (href, name, label, key) => h('a', { class: 'tab' + (active === key ? ' active' : ''), href }, icon(name), label);
  const beckaBtn = h('button', { class: 'iconbtn hx-iconbtn', 'aria-label': 'Becka, people to follow', title: 'Becka — people', onclick: () => openHelper('becka') }, helperAvatar('becka', 30), h('span', { class: 'badge hidden', id: 'becka-badge' }));
  const beckBtn = h('button', { class: 'iconbtn hx-iconbtn', 'aria-label': 'Beck, topics and places', title: 'Beck — topics & places', onclick: () => openHelper('beck') }, helperAvatar('beck', 30));
  const bell = h('a', { class: 'iconbtn', href: '#/notifications', 'aria-label': 'Notifications' }, icon('bell'), h('span', { class: 'badge' + (F.me.unread ? '' : ' hidden'), id: 'bell-badge' }, String(F.me.unread || '')));
  bell.querySelector('svg').style.cssText = 'width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.8';
  const plus = h('a', { class: 'iconbtn', href: '#/compose', 'aria-label': 'Write a post', title: 'Write a post' }, icon('plus'));
  plus.querySelector('svg').style.cssText = 'width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:2';
  const msgTab = tab('#/messages', 'messages', 'Messages', 'messages');
  msgTab.append(h('span', { class: 'badge hidden', id: 'msg-badge', 'aria-label': 'unread messages' }));
  const search = h('a', { class: 'iconbtn' + (active === 'search' ? ' on' : ''), href: '#/search', 'aria-label': 'Search', title: 'Search' }, icon('search'));
  search.querySelector('svg').style.cssText = 'width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.9';
  const nav = h('nav', { class: 'bottomnav', 'aria-label': 'Main' },
    tab('#/', 'home', 'Home', 'home'), tab('#/discover', 'discover', 'Discover', 'discover'),
    h('button', { class: 'capture-btn', 'aria-label': 'Capture', onclick: () => openCapture() }, icon('camera'), h('span', { class: 'capture-label' }, 'Capture')),
    msgTab, tab('#/profile', 'user', 'Profile', 'profile'));
  const root = h('div', { class: 'shell' },
    h('header', { class: 'topbar' }, h('a', { class: 'brand', href: '#/' }, brandMark(), h('span', { class: 'brand-name' }, 'Feedessa')), search, plus, beckaBtn, beckBtn, bell),
    h('main', { id: 'view' }, content), eonaFooter(), nav);
  mount(root);
  refreshBeckaBadge();
  if (typeof socAfterShell === 'function') socAfterShell();
  return root;
}
function mount(node) { const app = $('#app'); app.replaceChildren(node); }

async function refreshBeckaBadge() {
  try {
    const { total } = await api('/becka/count'); // cached server-side; refreshed by a background job
    const b = $('#becka-badge');
    if (b && total !== null) { b.textContent = String(Math.min(total, 9) + (total > 9 ? '+' : '')); b.classList.toggle('hidden', !total); }
  } catch { /* ignore */ }
}
async function refreshMe() { F.me = await api('/me'); return F.me; }
// For public screens (landing, tour, about): learn who is signed in without bouncing a signed-out visitor to #/auth.
async function peekMe() { try { F.me = await api('/me', { quiet401: true }); } catch { F.me = null; } return F.me; }

function loading() { return h('p', { class: 'center muted' }, h('span', { class: 'spin' }), ' Loading…'); }
// Skeleton post cards: the layout appears instantly, content fills in.
function skeletonPosts(n = 3) {
  return h('div', { class: 'skeletons', 'aria-busy': 'true', 'aria-label': 'Loading posts' }, Array.from({ length: n }, () => h('div', { class: 'post skel' },
    h('div', { class: 'head' }, h('div', { class: 'avatar sk' }), h('div', { class: 'grow' }, h('div', { class: 'sk line w40' }), h('div', { class: 'sk line w25' }))),
    h('div', { class: 'sk line w90' }), h('div', { class: 'sk line w70' }), h('div', { class: 'sk block' }))));
}

function switchRow(label, desc, checked, onchange) {
  const input = h('input', { type: 'checkbox', checked, 'aria-label': label, onchange: (e) => onchange(e.target.checked, e.target) });
  return h('div', { class: 'switch' }, h('div', { class: 'lbl' }, h('b', {}, label), desc && h('span', {}, desc)), h('label', { class: 'tg', style: 'margin:0' }, input, h('i')));
}

// Follow / unfollow button. Following NEVER happens implicitly — only through this tap.
function followBtn(type, id, following, { label = 'Follow', onchange } = {}) {
  let state = following;
  const b = h('button', { class: 'btn small' });
  const paint = () => { b.textContent = state ? 'Following ✓' : label; b.className = 'btn small ' + (state ? 'ghost' : 'accent'); b.setAttribute('aria-pressed', String(state)); };
  paint();
  let busy = false;
  b.addEventListener('click', async () => {
    if (busy) return; // one request at a time; the UI flips instantly (optimistic)
    busy = true;
    const was = state;
    state = !state; paint();
    try {
      await api('/follows', { method: was ? 'DELETE' : 'POST', body: { type, id } });
      if (onchange) onchange(state);
    } catch (e) { state = was; paint(); toast(e.message); }
    busy = false;
  });
  return b;
}

function userItem(u) {
  return h('div', { class: 'item' },
    h('div', { class: 'avatar' + (u.accountType === 'publisher' ? ' pub' : '') }, initial(u.displayName)),
    h('div', { class: 'grow' }, h('a', { class: 't', href: '#/u/' + u.username }, u.displayName), h('div', { class: 's' }, '@' + u.username + (u.accountType === 'publisher' ? ' · Publisher' : ''), u.bio ? ' — ' + u.bio.slice(0, 80) : '')),
    u.isMe ? h('span', { class: 'chip' }, 'You') : followBtn('user', u.id, u.following));
}
function subjectItem(s, { showCat = false } = {}) {
  return h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('div', { class: 't' }, s.name), h('div', { class: 's' }, (showCat ? s.categoryName + ' · ' : '') + plural(s.followers, 'follower'))),
    followBtn('subject', s.id, s.following));
}
function communityItem(c, { showCat = false } = {}) {
  return h('div', { class: 'item' },
    h('div', { class: 'grow' }, h('a', { class: 't', href: '#/c/' + c.id }, c.name), h('div', { class: 's' }, (showCat ? c.categoryName + ' · ' : '') + plural(c.followers, 'follower'), c.description ? ' — ' + c.description.slice(0, 80) : '')),
    followBtn('community', c.id, c.following));
}
const sectionHead = (title, extra) => h('div', { class: 'section-h' }, h('h3', { style: 'margin:0' }, title), extra);
function listOrEmpty(items, emptyText) { return items.length ? h('div', { class: 'list' }, items) : h('div', { class: 'empty small' }, emptyText); }

function modal(title, content, { onclose } = {}) {
  const opener = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    ov.remove(); document.removeEventListener('keydown', onKey, true);
    if (!document.querySelector('.overlay')) document.body.style.overflow = '';
    if (onclose) onclose();
    if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true }); // focus goes back where it was
  };
  // Escape closes the top-most sheet; Tab stays inside it (aria-modal).
  const onKey = (e) => {
    const top = [...document.querySelectorAll('.overlay')].pop();
    if (top !== ov) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') {
      const f = [...ov.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !ov.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !ov.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    }
  };
  const xBtn = h('button', { class: 'x', 'aria-label': 'Close', onclick: close }, '×');
  const ov = h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, onclick: (e) => { if (e.target === ov) close(); } },
    h('div', { class: 'sheet' }, h('div', { class: 'sh' }, h('h2', { style: 'margin:0' }, title), xBtn), content));
  document.body.append(ov);
  document.body.style.overflow = 'hidden';
  document.addEventListener('keydown', onKey, true);
  xBtn.focus({ preventScroll: true });
  return { close, el: ov };
}


function postPermalink(p) { return `${location.origin}/p/${p.id}`; }
function sharePost(p) {
  const url = postPermalink(p);
  const title = 'Feedessa';
  const text = `A post by ${p.author.displayName} on Feedessa`;
  const fallback = () => {
    let m;
    const copy = h('button', { class: 'btn block', type: 'button' }, 'Copy link');
    copy.addEventListener('click', async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(url);
        else throw new Error('no clipboard');
        toast('Link copied');
        m.close();
      } catch {
        const inp = h('input', { value: url, readonly: true, 'aria-label': 'Post link' });
        copy.replaceWith(inp);
        inp.focus(); inp.select();
        try { document.execCommand('copy'); toast('Link copied'); m.close(); } catch { toast('Copy the link above'); }
      }
    });
    const sms = h('a', { class: 'btn block ghost', href: 'sms:&body=' + encodeURIComponent(text + ' ' + url) }, 'Text it');
    const mail = h('a', { class: 'btn block ghost', href: 'mailto:?subject=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(text + '\n' + url) }, 'Email');
    m = modal('Share', h('div', { class: 'share-sheet' }, copy, sms, mail));
  };
  if (navigator.share) {
    navigator.share({ title, text, url }).catch((e) => { if (e && e.name === 'AbortError') return; fallback(); });
    return;
  }
  fallback();
}

// ---------- post card ----------
// Images: AVIF/WebP variants with srcset when the background job has made them, the original otherwise.
// Signed storage URLs (media.direct) skip a redirect hop. Lazy-loaded, async-decoded, with intrinsic size
// to avoid layout shift.
const src = (m) => (m && (m.direct || m.url));
function mediaEl(p, { nested = false } = {}) {
  if (!p.media) return null;
  const m = p.media;
  const alt = p.body ? p.body.slice(0, 100) : 'Post image';
  if (m.type.startsWith('image/')) {
    const size = m.width && m.height ? { width: String(m.width), height: String(m.height) } : {};
    const sizes = nested ? '(max-width: 640px) 80vw, 480px' : '(max-width: 640px) 100vw, 640px';
    const img = h('img', { class: 'media', src: src(m), alt, loading: 'lazy', decoding: 'async', ...size });
    const v = m.variants;
    if (!v) return img;
    const webp = [v.thumb && `${src(v.thumb)} ${v.thumb.w}w`, v.display && `${src(v.display)} ${v.display.w}w`].filter(Boolean).join(', ');
    return h('picture', { class: 'media-pic' },
      v.avif && h('source', { type: 'image/avif', srcset: `${src(v.avif)} ${v.avif.w}w`, sizes }),
      webp && h('source', { type: 'image/webp', srcset: webp, sizes }),
      img);
  }
  return h('video', { class: 'media', src: src(m), controls: true, preload: 'none', playsinline: true });
}
function postCard(p, { onRemove, nested = false } = {}) {
  const card = h('article', { class: 'post', 'data-post': p.id });
  card._post = p; // live counters (live.js) update the same object the buttons use
  const a = p.author;
  card.append(h('div', { class: 'head' },
    h('div', { class: 'avatar' + (a.accountType === 'publisher' ? ' pub' : '') }, initial(a.displayName)),
    h('div', { class: 'grow' }, h('a', { href: '#/u/' + a.username }, a.displayName), h('div', { class: 'small muted' }, '@' + a.username + (a.accountType === 'publisher' ? ' · Publisher' : '') + ' · ' + timeAgo(p.createdAt) + (p.isCapture ? ' · Capture' : ''))),
    !p.own && typeof moreButton === 'function' ? moreButton('Post options', () => [
      { label: 'Report post', danger: true, run: () => openReport({ type: 'post', id: p.id, user: a, name: a.displayName }) },
      ...userMenuItems(a, { onChange: () => { if (a.relationship && (a.relationship.muted || a.relationship.blocked)) card.remove(); } }).slice(1),
    ]) : null));
  if (p.why && p.why.length) card.append(h('div', { class: 'why' }, 'Why you see this: ' + p.why.join(' · ')));
  if (p.placePost) card.append(h('div', { class: 'ff-placepost small' }, h('span', { class: 'chip accent' }, p.placePost.kind === 'offer' ? 'Offer' : 'Update'), ' from ', p.center ? h('a', { href: '#/center/' + p.center.id }, p.center.name) : 'a place you follow'));
  if (p.body) card.append(h('div', { class: 'body' }, p.body));
  if (p.link) card.append(h('a', { class: 'linkcard', href: p.link, target: '_blank', rel: 'noopener noreferrer nofollow' }, h('b', {}, domainOf(p.link)), h('span', {}, p.link.length > 90 ? p.link.slice(0, 90) + '…' : p.link)));
  const m = mediaEl(p, { nested }); if (m) card.append(m);
  if (p.productTag && typeof productTagBlock === 'function') card.append(productTagBlock(p));
  const tags = h('div', { class: 'tags' }, h('a', { class: 'chip accent', href: '#/cat/' + p.category.slug }, p.category.name));
  if (p.subject) tags.append(h('span', { class: 'chip' }, '# ' + p.subject.name));
  if (p.community) tags.append(h('a', { class: 'chip', href: '#/c/' + p.community.id }, '◎ ' + p.community.name));
  if (p.place) tags.append(h('span', { class: 'chip place' }, '📍 ' + p.place.name));
  card.append(tags);
  if (p.center) card.append(centerBox(p, nested));

  const likeBtn = h('button', { 'aria-pressed': String(p.liked), title: 'Like', 'aria-label': 'Like' }, icon('heart'), h('span', { class: 'n-likes' }, String(p.likes)));
  const paintLike = () => { likeBtn.classList.toggle('on', p.liked); likeBtn.setAttribute('aria-pressed', String(p.liked)); likeBtn.lastChild.textContent = String(p.likes); };
  paintLike();
  let likeBusy = false;
  likeBtn.addEventListener('click', async () => {
    if (likeBusy) return;
    likeBusy = true;
    const before = { liked: p.liked, likes: p.likes };
    p.liked = !p.liked; p.likes = Math.max(0, p.likes + (p.liked ? 1 : -1)); paintLike(); // optimistic
    try {
      const r = await api(`/posts/${p.id}/like`, { method: before.liked ? 'DELETE' : 'POST' });
      p.liked = r.liked; p.likes = r.likes; paintLike(); // reconcile with the server's exact counter
    } catch (e) { p.liked = before.liked; p.likes = before.likes; paintLike(); toast(e.message); }
    likeBusy = false;
  });
  const cBtn = h('button', { title: 'Comments', 'aria-label': 'Comments', 'aria-expanded': 'false' }, icon('chat'), h('span', { class: 'n-comments' }, String(p.comments)));
  const saveBtn = h('button', { 'aria-pressed': String(p.saved) }, icon('bookmark'), h('span', {}, p.saved ? 'Saved' : 'Save'));
  saveBtn.classList.toggle('on', p.saved);
  const paintSave = () => { saveBtn.classList.toggle('on', p.saved); saveBtn.setAttribute('aria-pressed', String(p.saved)); saveBtn.lastChild.textContent = p.saved ? 'Saved' : 'Save'; };
  let saveBusy = false;
  saveBtn.addEventListener('click', async () => {
    if (saveBusy) return;
    saveBusy = true;
    const was = p.saved;
    p.saved = !was; paintSave(); // optimistic
    try {
      await api(`/posts/${p.id}/save`, { method: was ? 'DELETE' : 'POST' });
      toast(p.saved ? 'Saved to your profile' : 'Removed from saved');
      if (!p.saved && onRemove && location.hash === '#/profile/saved') { card.remove(); }
    } catch (e) { p.saved = was; paintSave(); toast(e.message); }
    saveBusy = false;
  });
  const shareBtn = h('button', { type: 'button', 'aria-label': 'Share' }, icon('share'), h('span', {}, 'Share'));
  shareBtn.addEventListener('click', () => sharePost(p));
  const moreBtn = h('button', { type: 'button', class: 'ff-more', 'aria-label': 'Feed the Feed: everything related to this post', title: 'Feed the Feed' }, h('span', { 'aria-hidden': 'true' }, '✦'), h('span', {}, 'Related'));
  moreBtn.addEventListener('click', () => postMenu(p));
  const acts = h('div', { class: 'actions' }, likeBtn, cBtn, saveBtn, shareBtn, moreBtn);
  if (p.own) acts.append(h('button', { 'aria-label': 'Delete post', onclick: async () => {
    if (!confirm('Delete this post? This cannot be undone.')) return;
    try { await api('/posts/' + p.id, { method: 'DELETE' }); card.remove(); toast('Post deleted'); if (onRemove) onRemove(p); } catch (e) { toast(e.message); }
  } }, 'Delete'));
  card.append(acts);

  let cBox = null;
  cBtn.addEventListener('click', async () => {
    if (cBox) { cBox.remove(); cBox = null; cBtn.setAttribute('aria-expanded', 'false'); return; }
    cBtn.setAttribute('aria-expanded', 'true');
    cBox = h('div', { class: 'comments' }, loading());
    card.append(cBox);
    const listEl = h('div');
    const input = h('input', { type: 'text', placeholder: 'Add a comment…', maxlength: '1000', 'aria-label': 'Add a comment' });
    const errEl = h('div');
    const form = h('form', { class: 'row', style: 'margin-top:.5rem', onsubmit: async (e) => {
      e.preventDefault(); errEl.replaceChildren();
      const text = input.value.trim();
      if (!text) return;
      // Optimistic: show it right away (dimmed), confirm or roll back when the server answers.
      const pending = commentEl({ id: 0, body: text, createdAt: new Date().toISOString(), own: false, author: { username: F.me.user.username, displayName: F.me.user.displayName } }, p, cBtn);
      pending.classList.add('pending');
      listEl.querySelector('[data-empty]')?.remove(); listEl.append(pending); input.value = '';
      p.comments++; cBtn.lastChild.textContent = String(p.comments);
      try {
        const r = await api(`/posts/${p.id}/comments`, { method: 'POST', body: { body: text } });
        pending.replaceWith(commentEl(r.comment, p, cBtn));
      } catch (er) {
        pending.remove(); p.comments = Math.max(0, p.comments - 1); cBtn.lastChild.textContent = String(p.comments);
        if (!input.value) input.value = text;
        errEl.replaceChildren(errBox(er));
      }
    } }, input, h('button', { class: 'btn small accent', type: 'submit' }, 'Post'));
    const more = h('button', { class: 'link small hidden', type: 'button' }, 'Show more comments');
    let after = null;
    const loadComments = async () => {
      const r = await api(`/posts/${p.id}/comments` + (after ? '?after=' + after : ''));
      r.comments.forEach((c) => listEl.append(commentEl(c, p, cBtn)));
      after = r.next; more.classList.toggle('hidden', !after);
      return r;
    };
    more.addEventListener('click', async () => { more.disabled = true; try { await loadComments(); } catch (er) { errEl.replaceChildren(errBox(er)); } more.disabled = false; });
    try {
      const r = await loadComments();
      if (!r.comments.length) listEl.append(h('p', { class: 'small muted', 'data-empty': '1' }, 'No comments yet.'));
      cBox.replaceChildren(listEl, more, errEl, form);
    } catch (er) { cBox.replaceChildren(errBox(er)); }
  });
  return card;
}
function commentEl(c, p, cBtn) {
  const el = h('div', { class: 'comment' }, h('b', {}, c.author.displayName), ' ', h('span', { class: 'muted small' }, '@' + c.author.username + ' · ' + timeAgo(c.createdAt)), h('div', {}, c.body));
  if (c.own) el.append(h('button', { class: 'link small', onclick: async () => {
    try { await api('/comments/' + c.id, { method: 'DELETE' }); el.remove(); p.comments = Math.max(0, p.comments - 1); cBtn.lastChild.textContent = String(p.comments); } catch (e) { toast(e.message); }
  } }, 'delete'));
  else if (c.id && c.author && c.author.id && typeof moreButton === 'function') el.append(moreButton('Comment options', () => [
    { label: 'Report comment', danger: true, run: () => openReport({ type: 'comment', id: c.id, user: c.author, name: c.author.displayName }) },
    ...userMenuItems(c.author, { onChange: () => { if (c.author.relationship && (c.author.relationship.muted || c.author.relationship.blocked)) el.remove(); } }).slice(1),
  ]));
  return el;
}

// The "center": main attraction + the whole it belongs to, with the expanding related thread.
function centerBox(p, nested) {
  const c = p.center;
  const box = h('div', { class: 'center-box' });
  box.append(h('div', { class: 'small muted' }, 'Main attraction'),
    h('div', { class: 'crumbs' }, h('a', { href: '#/center/' + c.id }, c.chain[c.chain.length - 1]), c.chain.length > 1 ? ' — part of ' + c.chain.slice(0, -1).reverse().join(' › ') : ''));
  if (!nested && c.related !== undefined) {
    const where = c.scope ? c.scope.name : c.chain[0];
    if (c.related > 0) {
      const holder = h('div');
      const btn = h('button', { class: 'btn small ghost', style: 'margin-top:.4rem', 'aria-expanded': 'false' }, `${plural(c.related, 'related capture')} at ${where} ▾`);
      let open = false;
      btn.addEventListener('click', async () => {
        open = !open; btn.setAttribute('aria-expanded', String(open));
        btn.textContent = `${plural(c.related, 'related capture')} at ${where} ${open ? '▴' : '▾'}`;
        if (!open) return holder.replaceChildren();
        holder.replaceChildren(loading());
        try {
          const r = await api(`/posts/${p.id}/related`);
          holder.replaceChildren(h('div', { class: 'related' },
            h('p', { class: 'small muted', style: 'margin:.2rem' }, 'Only from you and the sources you follow.'),
            r.posts.map((x) => postCard(x, { nested: true })),
            h('a', { class: 'btn small accent', href: '#/center/' + (r.scope ? r.scope.id : c.id) }, 'Open the full thread →')));
        } catch (e) { holder.replaceChildren(errBox(e)); }
      });
      box.append(btn, holder);
    } else box.append(h('div', { class: 'small muted', style: 'margin-top:.3rem' }, `No related captures at ${where} from your followed sources yet. `, h('a', { href: '#/center/' + c.id }, 'Open thread')));
  }
  return box;
}

// Generic paged list: infinite scroll (IntersectionObserver on a sentinel) with a "Load more" button as the
// accessible fallback. Off-screen cards are skipped by the browser's renderer via CSS content-visibility,
// which keeps long sessions smooth without a heavyweight virtual list.
function pagedList(container, fetchPage, renderItem, emptyEl) {
  let next = null; let first = true; let busy = false;
  const more = h('button', { class: 'btn ghost block hidden', onclick: () => load() }, 'Load more');
  const wrap = h('div', { class: 'plist' });
  const sentinel = h('div', { class: 'sentinel', 'aria-hidden': 'true' });
  container.append(wrap, more, sentinel);
  let io = null;
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting) && next && !busy) load(); }, { rootMargin: '800px 0px' });
    io.observe(sentinel);
  }
  async function load() {
    if (busy) return;
    if (!sentinel.isConnected) { if (io) io.disconnect(); return; }
    busy = true; more.disabled = true;
    const sk = first ? null : skeletonPosts(1);
    if (sk) wrap.append(sk);
    try {
      const r = await fetchPage(next);
      if (first && !r.posts.length && emptyEl) wrap.append(emptyEl);
      first = false;
      r.posts.forEach((p) => wrap.append(renderItem(p)));
      next = r.next; more.classList.toggle('hidden', !next);
      if (!next && io) io.disconnect();
      return r;
    } catch (e) { wrap.append(errBox(e)); }
    finally { if (sk) sk.remove(); busy = false; more.disabled = false; }
  }
  return load();
}
