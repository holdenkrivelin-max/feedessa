'use strict';
// ---- Invites: invite codes, the waitlist, "Founding member" badges ----
// Counts shown here come from the server and are real (codes that exist, people who joined through a link).

let inviteStatusCache = null;
async function inviteStatus() {
  if (!inviteStatusCache) inviteStatusCache = api('/invites/status', { quiet401: true }).catch(() => ({ inviteOnly: true }));
  return inviteStatusCache;
}
// A code carried by the link: /?invite=CODE#/auth or #/auth?invite=CODE
function linkedInviteCode(q) {
  const fromSearch = new URLSearchParams(location.search).get('invite');
  const hq = location.hash.includes('?') ? new URLSearchParams(location.hash.slice(location.hash.indexOf('?') + 1)).get('invite') : '';
  const c = (q && q.invite) || fromSearch || hq || '';
  return String(c).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
}
function linkedWaitlistRef(q) {
  const hq = location.hash.includes('?') ? new URLSearchParams(location.hash.slice(location.hash.indexOf('?') + 1)).get('wl') : '';
  return String((q && q.wl) || new URLSearchParams(location.search).get('wl') || hq || '').slice(0, 64);
}

// ---------- sign-up form ----------
function inviteCodeField() {
  const box = h('div', { class: 'inv-field', hidden: true });
  const input = h('input', { id: 'inviteCode', name: 'inviteCode', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '16', placeholder: 'FEED-XXXX-XX' });
  const pre = linkedInviteCode(null);
  if (pre) input.value = pre;
  box.append(h('label', { for: 'inviteCode' }, 'Invite code'), input,
    h('div', { class: 'small muted' }, pre ? 'Filled in from your invite link.' : 'Feedessa is invite only. ', pre ? null : h('a', { href: '#/waitlist' }, 'No code? Join the waitlist')));
  inviteStatus().then((s) => { box.hidden = !s.inviteOnly; input.required = !!s.inviteOnly; });
  return box;
}
function inviteSignupFooter(mode) {
  const box = h('div', { class: 'inv-foot small', hidden: true });
  if (mode !== 'signup') return box;
  inviteStatus().then((s) => {
    if (!s.inviteOnly) return;
    box.hidden = false;
    box.replaceChildren(h('span', { class: 'inv-pill' }, 'Invite only'), ' ', h('a', { href: '#/waitlist' }, 'Join the waitlist'));
  });
  return box;
}

// ---------- landing ----------
function inviteLandingBlock() {
  const box = h('div', { class: 'inv-landing rise', style: '--i:2', hidden: true });
  inviteStatus().then((s) => {
    if (!s.inviteOnly) return;
    box.hidden = false;
    box.replaceChildren(
      h('span', { class: 'inv-pill' }, 'Invite only'),
      h('a', { class: 'btn small', href: '#/auth?join=signup', onclick: () => setTimeout(() => { const i = $('#inviteCode'); if (i) { i.scrollIntoView({ block: 'center' }); i.focus(); } }, 300) }, 'Have a code?'),
      h('a', { class: 'btn small ghost', href: '#/waitlist' }, 'Join the waitlist'));
  });
  return box;
}

// ---------- founding member badge ----------
function founderBadge(u) {
  if (!u || !u.founderNo) return null;
  return h('span', { class: 'founder-badge', title: `Founding member #${u.founderNo}`, 'aria-label': `Founding member number ${u.founderNo}` }, `Founding member #${u.founderNo}`);
}

// ---------- copy helper ----------
async function copyText(text, btn, okMsg = 'Copied') {
  try {
    if (!(navigator.clipboard && navigator.clipboard.writeText)) throw new Error('no clipboard');
    await navigator.clipboard.writeText(text); toast(okMsg);
  } catch {
    const inp = h('input', { value: text, readonly: true, 'aria-label': 'Text to copy' });
    btn.replaceWith(inp); inp.focus(); inp.select();
    try { document.execCommand('copy'); toast(okMsg); } catch { toast('Copy the text above'); }
  }
}

// ---------- Profile → Invites card ----------
function invitesCard() {
  const box = h('section', { class: 'card inv-card', 'aria-label': 'Invites' }, h('h3', { style: 'margin:0 0 .4rem' }, 'Invites'), loading());
  const draw = async () => {
    let d;
    try { d = await api('/invites'); } catch (e) { return box.replaceChildren(h('h3', {}, 'Invites'), errBox(e)); }
    const statusWord = { unused: 'Unused', sent: 'Sent', redeemed: 'Redeemed' };
    const row = (c) => {
      const label = c.status === 'redeemed' ? `Redeemed by @${c.redeemedBy || 'someone'}` : statusWord[c.status];
      const copy = h('button', { class: 'btn small', type: 'button' }, 'Copy');
      copy.addEventListener('click', async () => { await copyText(c.url, copy, 'Invite link copied'); markSent(c); });
      const share = h('button', { class: 'btn small ghost', type: 'button' }, 'Share');
      share.addEventListener('click', () => { markSent(c); shareSheet({ kind: 'app', url: c.url, title: `@${F.me.user.username} invited you to Feedessa — Your Interests. Your Feed.`, text: `Your invite code: ${c.code}` }, 'Share your invite'); });
      return h('li', { class: 'inv-row', 'data-status': c.status },
        h('code', { class: 'inv-code' }, c.code),
        h('span', { class: 'inv-status chip' }, label),
        c.status === 'redeemed' ? null : h('span', { class: 'inv-act' }, copy, share));
    };
    const markSent = (c) => { if (c.status === 'unused') api('/invites/' + c.id + '/sent', { method: 'POST' }).then(() => draw()).catch(() => {}); };
    const earned = d.invited.length ? h('ul', { class: 'small inv-invited' }, d.invited.map((i) => h('li', {}, `@${i.username} · ${i.rewarded ? 'earned you a code' : `${i.activeDays} of ${d.earnRule.days} active days`}`))) : null;
    box.replaceChildren(
      h('div', { class: 'spread' }, h('h3', { style: 'margin:0' }, 'Invites'), h('span', { class: 'chip' }, d.unlimited ? 'Unlimited (admin)' : `${d.available} left`)),
      h('p', { class: 'small muted', style: 'margin:.4rem 0' }, `Each code works once. You earn another code when someone you invited posts or checks in on ${d.earnRule.days} separate days within their first ${d.earnRule.window} days.`),
      d.codes.length ? h('ul', { class: 'inv-list' }, d.codes.map(row)) : h('p', { class: 'small' }, 'No codes yet.'),
      earned ? h('div', {}, h('b', { class: 'small' }, 'People you invited'), earned) : null,
      d.unlimited ? adminMint() : null);
  };
  draw();
  return box;
}
function adminMint() {
  const who = h('input', { type: 'text', placeholder: '@username (blank = you)', 'aria-label': 'Member to give codes to', autocapitalize: 'none' });
  const n = h('input', { type: 'number', min: '1', max: '50', value: '3', 'aria-label': 'How many codes', style: 'width:5rem' });
  const out = h('div', { class: 'small' });
  return h('form', { class: 'inv-admin', onsubmit: async (e) => {
    e.preventDefault(); out.replaceChildren();
    try { const r = await api('/admin/invites/grant', { method: 'POST', body: { count: Number(n.value), username: who.value } }); out.replaceChildren('Created: ' + r.codes.join(', ')); } catch (er) { out.replaceChildren(errBox(er)); }
  } }, h('b', { class: 'small' }, 'Admin: grant codes'), h('div', { class: 'row wrap' }, who, n, h('button', { class: 'btn small accent', type: 'submit' }, 'Grant')), out,
  h('p', { class: 'small', style: 'margin:.4rem 0 0' }, h('a', { href: '#/admin/waitlist' }, 'Open the waitlist →')));
}

// ---------- share sheet: "I have N invites" ----------
function invitesShareChip() {
  const btn = h('button', { class: 'btn small ghost fe-share', type: 'button', 'data-share-kind': 'invite' }, icon('share'), h('span', {}, ' I have … invites'));
  const label = btn.querySelector('span');
  let d = null;
  api('/invites').then((r) => { d = r; label.textContent = r.available ? ` I have ${r.available} invite${r.available === 1 ? '' : 's'}` : ' Invite via waitlist'; }).catch(() => { label.textContent = ' Invites'; });
  btn.addEventListener('click', async () => {
    try {
      d = await api('/invites');
      const code = d.codes.find((c) => c.status === 'unused') || d.codes.find((c) => c.status === 'sent');
      const me = '@' + F.me.user.username;
      if (code) shareSheet({ kind: 'app', url: code.url, title: `${me} invited you to Feedessa — Your Interests. Your Feed.`, text: `Your invite code: ${code.code}` }, `I have ${d.available} invite${d.available === 1 ? '' : 's'}`);
      else shareSheet({ kind: 'app', url: d.waitlistUrl, title: 'Join the Feedessa waitlist', text: 'Feedessa is invite only. Join the waitlist: Your Interests. Your Feed.' }, 'No invites left');
    } catch (e) { toast(e.message); }
  });
  return btn;
}

// ---------- waitlist ----------
function waitlistPage(params) {
  const q = (params && params.query) || {};
  const view = h('div', { class: 'wl-page' });
  const token = String(q.t || '');
  const ref = linkedWaitlistRef(q);
  const top = h('header', { class: 'lp-top' }, h('div', { class: 'lp-wrap row' }, h('a', { class: 'brand', href: '#/auth', 'aria-label': 'Feedessa home' }, brandMark(), h('span', { class: 'brand-name' }, 'Feedessa'))));
  const foot = h('footer', { class: 'lp-foot' }, h('div', { class: 'lp-wrap' }, h('p', {}, h('span', { class: 'eona' }, eonaFace(), 'Powered by Eona OS')), h('p', { class: 'copyright' }, `© ${new Date().getFullYear()} Viresa Labs. All rights reserved.`)));
  const body = h('main', { class: 'lp-wrap wl-main' });
  view.append(top, body, foot);
  mount(view);

  const statusView = async (t) => {
    let s;
    try { s = await api('/waitlist/status?t=' + encodeURIComponent(t)); } catch (e) { return body.replaceChildren(h('h1', {}, 'Waitlist'), errBox(e), h('p', {}, h('a', { href: '#/waitlist' }, 'Join the waitlist'))); }
    const link = location.origin + s.shareUrl;
    const copy = h('button', { class: 'btn small', type: 'button' }, 'Copy my waitlist link');
    copy.addEventListener('click', () => copyText(link, copy, 'Waitlist link copied'));
    if (s.released) {
      body.replaceChildren(
        h('p', { class: 'kicker' }, 'You’re in'),
        h('h1', {}, `Welcome, @${s.username}`),
        s.codeUsed ? h('p', {}, 'Your invite code has been used to create your account. ', h('a', { href: '#/auth?join=signin' }, 'Sign in'))
          : h('div', { class: 'card' }, h('p', { style: 'margin:0 0 .4rem' }, 'Your invite code:'), h('code', { class: 'inv-code big' }, s.code || ''),
            h('p', { class: 'permalink-cta' }, h('a', { class: 'btn accent block', href: '#/auth?join=signup&invite=' + encodeURIComponent(s.code || '') }, 'Create my account'))),
        h('p', { class: 'small muted' }, 'Keep this private link: it’s how you check your place and see your code. We can’t email it to you.'));
      return;
    }
    body.replaceChildren(
      h('p', { class: 'kicker' }, 'Waitlist'),
      h('h1', { class: 'wl-pos' }, `You’re #${s.position}`),
      h('p', {}, `${s.total} ${s.total === 1 ? 'person is' : 'people are'} waiting. Your place is counted from real sign-ups to the waitlist.`),
      h('div', { class: 'card' },
        h('b', {}, 'Move up by sharing your waitlist link'),
        h('p', { class: 'small muted' }, `Each person who joins the waitlist through your link moves you up. So far: ${s.referrals}.`),
        h('div', { class: 'small muted wl-link' }, link), copy),
      h('p', { class: 'small muted' }, 'Save this private link to check your place later. When you’re released, your invite code will appear here. We don’t send email yet.'));
  };

  if (token) return statusView(token);

  const err = h('div');
  const f = (id, label, type, attrs = {}) => [h('label', { for: id }, label), h('input', { id, name: id, type, required: true, ...attrs })];
  const form = h('form', { class: 'card', novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren();
    const v = (id) => form.querySelector('#' + id).value;
    try {
      const r = await api('/waitlist', { method: 'POST', body: { email: v('wl-email'), username: v('wl-username'), website: v('website'), ref: ref || undefined } });
      history.replaceState(null, '', '#/waitlist?t=' + encodeURIComponent(r.token));
      statusView(r.token);
    } catch (er) { err.replaceChildren(errBox(er)); }
  } },
    f('wl-username', 'Username you’d like', 'text', { autocapitalize: 'none', maxlength: '20' }),
    f('wl-email', 'Email', 'email', { autocomplete: 'email' }),
    honeypot(), err,
    h('button', { class: 'btn accent block', type: 'submit', style: 'margin-top:1rem' }, 'Join the waitlist'));
  body.replaceChildren(
    h('p', { class: 'kicker' }, 'Invite only'),
    h('h1', {}, 'Join the waitlist'),
    h('p', { class: 'tagline' }, 'Your Interests. Your Feed.'),
    h('p', {}, 'Feedessa is invite only. Join the waitlist and we’ll give you a private link to check your place. Already have a code? ', h('a', { href: '#/auth?join=signup' }, 'Use it here'), '.'),
    form);
}
route('/waitlist', waitlistPage);

// ---------- admin: waitlist ----------
async function adminWaitlistPage() {
  const view = h('div', { class: 'wl-admin' }, loading());
  shell(view, 'profile');
  const draw = async () => {
    let d;
    try { d = await api('/admin/waitlist'); } catch (e) { return view.replaceChildren(h('h1', {}, 'Waitlist'), errBox(e)); }
    const n = h('input', { type: 'number', min: '1', max: '500', value: '10', 'aria-label': 'How many to release', style: 'width:5rem' });
    const picked = new Set();
    const rows = d.rows.map((r) => {
      const cb = r.released ? null : h('input', { type: 'checkbox', 'aria-label': 'Select @' + r.username, onchange: (e) => { if (e.target.checked) picked.add(r.id); else picked.delete(r.id); } });
      return h('tr', {}, h('td', { class: 'wl-cb' }, cb), h('td', { 'data-label': 'Place' }, r.released ? '—' : '#' + r.position), h('td', { 'data-label': 'Username' }, '@' + r.username), h('td', { class: 'small', 'data-label': 'Email' }, r.email), h('td', { 'data-label': 'Links joined' }, String(r.referrals)),
        h('td', { class: 'small', 'data-label': 'Status' }, r.released ? (r.joined ? 'Joined' : 'Released' + (r.code ? ' · ' + r.code : '')) : 'Waiting'));
    });
    const release = async (body) => { try { const r = await api('/admin/waitlist/release', { method: 'POST', body }); toast(`Released ${r.released}`); draw(); } catch (e) { toast(e.message); } };
    view.replaceChildren(
      h('h1', {}, 'Waitlist'),
      h('p', {}, `${d.waiting} waiting · ${d.released} released`),
      h('p', { class: 'small muted' }, 'Email isn’t set up, so released people see their code when they open their private waitlist link. Nothing is emailed.'),
      h('div', { class: 'row wrap card' }, h('label', {}, 'Release the next ', n), h('button', { class: 'btn small accent', type: 'button', onclick: () => release({ next: Number(n.value) }) }, 'Release next'),
        h('button', { class: 'btn small', type: 'button', onclick: () => (picked.size ? release({ ids: [...picked] }) : toast('Tick the people to release')) }, 'Release selected')),
      h('div', { class: 'wl-tablewrap' }, h('table', { class: 'wl-table' }, h('thead', {}, h('tr', {}, ['', 'Place', 'Username', 'Email', 'Links joined', 'Status'].map((t) => h('th', {}, t)))), h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: '6' }, 'Nobody is on the waitlist.'))))));
  };
  draw();
}
route('/admin/waitlist', (p) => needAuth(() => adminWaitlistPage())(p));
