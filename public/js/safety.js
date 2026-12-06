'use strict';
// ---- Trust & safety client: Code of Conduct at signup + one-time accept prompt, password meter,
// second sign-in step + passkeys, ⋯ menus with Report / Mute / Block, outbound-link interstitial,
// Security & privacy settings, appeals, and the admin-only moderation queue. ----
const SAFETY = { reasons: null, conductVersion: null, promptShown: false };
const copyrightLine = () => `© ${new Date().getFullYear()} Viresa Labs. All rights reserved.`;

async function safetyReasons() {
  if (!SAFETY.reasons) { const r = await api('/safety/reasons'); SAFETY.reasons = r.reasons; SAFETY.rules = r.rules; SAFETY.conductVersion = r.conductVersion; }
  return SAFETY;
}

// ---------- signup: conduct agreement, honeypot, form token, password meter ----------
function conductAgree() {
  const box = h('input', { type: 'checkbox', id: 'agree-conduct', required: true });
  const el = h('div', { class: 'conduct-agree' },
    h('div', { class: 'conduct-sum' }, h('b', {}, 'Our Code of Conduct, in short'),
      h('ul', {}, h('li', {}, 'Say what you think — we moderate conduct, never viewpoints.'), h('li', {}, 'No fake accounts, impersonation, scams or spam.'), h('li', {}, 'No harassment, threats, doxxing or illegal content.'))),
    h('label', { class: 'checkrow', for: 'agree-conduct' }, box, h('span', {}, 'I agree to the ', h('a', { href: '/conduct', target: '_blank', rel: 'noopener' }, 'Code of Conduct'), '.')));
  el.checked = () => box.checked;
  return el;
}
function honeypot() {
  // Off-screen, not focusable, ignored by screen readers. People never fill it; form-filling bots do.
  return h('div', { class: 'hp', 'aria-hidden': 'true' }, h('label', { for: 'website' }, 'Website'), h('input', { id: 'website', name: 'website', type: 'text', tabindex: '-1', autocomplete: 'off' }));
}
let signupToken = null;
async function fetchSignupToken() { try { signupToken = (await api('/auth/form')).token; } catch { signupToken = null; } return signupToken; }

// Same scoring rules as the server (src/safety/passwords.js); the breach check runs on the server.
function scorePassword(pw, hints = []) {
  const s = String(pw || ''); const lower = s.toLowerCase();
  if (!s) return { score: 0, label: '' };
  const common = ['password', 'password1', 'password123', '123456', '12345678', '123456789', 'qwerty', 'qwerty123', 'abc123', 'iloveyou', 'letmein', 'welcome', 'admin', 'monkey', 'dragon', 'football', 'sunshine', 'princess', 'passw0rd', 'feedessa'];
  if (common.includes(lower) || hints.some((x) => x && x.length >= 3 && lower.includes(x.toLowerCase()))) return { score: 0, label: 'Too easy to guess' };
  let classes = 0; if (/[a-z]/.test(s)) classes++; if (/[A-Z]/.test(s)) classes++; if (/\d/.test(s)) classes++; if (/[^A-Za-z0-9]/.test(s)) classes++;
  let score = 0; if (s.length >= 8) score++; if (s.length >= 12) score++; if (s.length >= 16) score++; if (classes >= 3) score++;
  if (new Set(s).size < Math.min(6, s.length / 2) || /(.)\1{3,}/.test(s) || /^(?:0123|1234|abcd|qwer)/i.test(s)) score = Math.max(0, score - 2);
  score = Math.min(4, score);
  return { score, label: ['Very weak', 'Weak', 'Okay', 'Strong', 'Very strong'][score] };
}
function passwordMeter(input, hintsFn = () => []) {
  const bar = h('div', { class: 'pw-bar' }, h('i'));
  const txt = h('span', { class: 'small muted' }, 'At least 8 characters. A short phrase is great.');
  const el = h('div', { class: 'pw-meter', 'aria-live': 'polite' }, bar, txt);
  let timer = null; let seq = 0;
  const paint = () => {
    const r = scorePassword(input.value, hintsFn());
    el.dataset.score = input.value ? String(r.score) : '';
    txt.textContent = input.value ? (input.value.length < 8 ? 'Too short — at least 8 characters.' : `Strength: ${r.label}`) : 'At least 8 characters. A short phrase is great.';
    clearTimeout(timer);
    if (input.value.length >= 8) {
      const mine = ++seq;
      timer = setTimeout(async () => {
        try {
          const c = await api('/auth/password-check', { method: 'POST', body: { password: input.value } });
          if (mine !== seq) return;
          if (c.breached) { el.dataset.score = '0'; txt.textContent = `Found in ${c.breachCount.toLocaleString()} data breaches — please choose another.`; }
        } catch { /* fail open */ }
      }, 600);
    }
  };
  input.addEventListener('input', paint);
  return el;
}

// ---------- sign-in: second step + passkeys ----------
let webauthnLoading = null;
function loadWebAuthn() {
  if (window.SimpleWebAuthnBrowser) return Promise.resolve(window.SimpleWebAuthnBrowser);
  webauthnLoading = webauthnLoading || new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = '/vendor/simplewebauthn-browser.js'; s.async = true;
    s.onload = () => resolve(window.SimpleWebAuthnBrowser); s.onerror = () => { webauthnLoading = null; reject(new Error('Couldn’t load passkey support.')); };
    document.head.append(s);
  });
  return webauthnLoading;
}
const passkeysSupported = () => !!(window.PublicKeyCredential && navigator.credentials);
async function passkeySignIn() {
  const W = await loadWebAuthn();
  const opts = await api('/auth/passkey/options', { method: 'POST' });
  let response;
  try { response = await W.startAuthentication({ optionsJSON: opts }); } catch (e) { throw new Error(e && e.name === 'NotAllowedError' ? 'Passkey sign-in was cancelled.' : (e.message || 'Passkey sign-in failed.')); }
  return api('/auth/passkey/verify', { method: 'POST', body: { response } });
}
async function afterSignedIn(r) { await refreshMe(); liveStart(); go(r.onboarded ? '#/' : '#/onboarding'); }

function secondStepPanel(r, panel, back) {
  const err = h('div');
  const code = h('input', { id: 'mfa-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '20', placeholder: '123 456', required: true });
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren(); const b = form.querySelector('button[type=submit]'); b.disabled = true;
    try { await afterSignedIn(await api('/auth/mfa', { method: 'POST', body: { code: code.value } })); } catch (er) { err.replaceChildren(errBox(er)); b.disabled = false; code.select(); }
  } },
    h('h2', { style: 'margin:.2rem 0' }, 'Two-step verification'),
    h('p', { class: 'small muted' }, 'Enter the 6-digit code from your authenticator app. Lost your phone? Enter one of your recovery codes instead.'),
    h('label', { for: 'mfa-code' }, 'Code'), code,
    h('button', { class: 'btn accent block', type: 'submit', style: 'margin-top:1rem' }, 'Verify'),
    r.methods.includes('passkey') && passkeysSupported() ? h('button', { class: 'btn ghost block', type: 'button', style: 'margin-top:.5rem', onclick: async () => { err.replaceChildren(); try { await afterSignedIn(await passkeySignIn()); } catch (er) { err.replaceChildren(errBox(er)); } } }, 'Use a passkey instead') : null,
    h('p', { class: 'center small' }, h('button', { class: 'link', type: 'button', onclick: back }, '← Back to sign in')), err);
  panel.replaceChildren(form);
  setTimeout(() => code.focus(), 30);
}

// ---------- one-time Code of Conduct prompt for existing accounts ----------
async function maybeConductPrompt() {
  if (!F.me || !F.me.conduct || !F.me.conduct.needsAccept || SAFETY.promptShown) return;
  SAFETY.promptShown = true;
  let d; try { d = await api('/conduct'); } catch { return; }
  const err = h('div');
  const m = modal('Our Code of Conduct', h('div', { class: 'conduct-prompt' },
    h('p', {}, F.me.conduct.acceptedVersion ? 'We updated the Code of Conduct. Please take a look and agree to keep using Feedessa.' : 'Feedessa now has a Code of Conduct. It’s short — please read it and agree to keep posting.'),
    h('ul', { class: 'doc-list' }, d.summary.map((s) => h('li', {}, s))),
    h('p', { class: 'small' }, h('a', { href: '/conduct', target: '_blank', rel: 'noopener' }, 'Read the full rules'), ' · ', h('a', { href: '/safety', target: '_blank', rel: 'noopener' }, 'How safety works')),
    err,
    h('button', { class: 'btn accent block', onclick: async (e) => { e.target.disabled = true; try { await api('/conduct/accept', { method: 'POST', body: { version: d.version } }); F.me.conduct.needsAccept = false; m.close(); toast('Thanks — you’re all set.'); } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; } } }, 'I agree'),
    h('p', { class: 'small muted center', style: 'margin-top:.6rem' }, 'You can keep reading your feed either way; posting needs agreement.')));
  return m;
}

// ---------- ⋯ menus, report, mute, block ----------
function moreButton(label, items) {
  const b = h('button', { type: 'button', class: 'more-btn', 'aria-label': label, 'aria-haspopup': 'dialog', title: 'More' }, h('span', { 'aria-hidden': 'true' }, '⋯'));
  b.addEventListener('click', () => {
    const list = items().filter(Boolean);
    const sheet = modal(label, h('div', { class: 'actlist' }, list.map((it) => h('button', { class: 'actrow' + (it.danger ? ' danger' : ''), onclick: () => { sheet.close(); it.run(); } }, it.label))));
  });
  return b;
}
function userMenuItems(user, { onChange } = {}) {
  if (!user || !F.me || user.id === F.me.user.id) return [];
  const rel = user.relationship || {};
  return [
    { label: `Report ${user.displayName || '@' + user.username}`, danger: true, run: () => openReport({ type: 'user', id: user.id, user }) },
    { label: rel.muted ? `Unmute ${user.displayName}` : `Mute ${user.displayName}`, run: () => toggleMute(user, !rel.muted, onChange) },
    { label: rel.blocked ? `Unblock ${user.displayName}` : `Block ${user.displayName}`, danger: !rel.blocked, run: () => (rel.blocked ? toggleBlock(user, false, onChange) : confirmBlock(user, onChange)) },
  ];
}
async function toggleMute(user, on, done) {
  try {
    await api(on ? '/mutes' : '/mutes/' + user.id, { method: on ? 'POST' : 'DELETE', body: on ? { userId: user.id } : undefined });
    user.relationship = { ...(user.relationship || {}), muted: on };
    toast(on ? `Muted ${user.displayName}. Their posts and comments won’t show in your feed. They aren’t told.` : `Unmuted ${user.displayName}`);
    if (done) done();
  } catch (e) { toast(e.message); }
}
async function toggleBlock(user, on, done) {
  try {
    await api(on ? '/blocks' : '/blocks/' + user.id, { method: on ? 'POST' : 'DELETE', body: on ? { userId: user.id } : undefined });
    user.relationship = { ...(user.relationship || {}), blocked: on };
    toast(on ? `Blocked ${user.displayName}` : `Unblocked ${user.displayName}`);
    if (done) done();
  } catch (e) { toast(e.message); }
}
function confirmBlock(user, done) {
  const m = modal('Block ' + user.displayName + '?', h('div', {},
    h('p', {}, 'Neither of you will be able to message the other, and you won’t see each other’s posts or comments. They aren’t told, and you can unblock any time.'),
    h('div', { class: 'row wrap' }, h('button', { class: 'btn danger', onclick: async () => { m.close(); await toggleBlock(user, true, done); } }, 'Block'), h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancel'))));
}
const TYPE_WORD = { post: 'post', comment: 'comment', user: 'account', message: 'message', group: 'group', answer: 'answer', source_item: 'item' };
async function openReport({ type, id, user, name, onDone }) {
  const s = await safetyReasons().catch(() => null);
  if (!s) return toast('Couldn’t open the report form. Try again.');
  let category = null;
  const err = h('div');
  const details = h('textarea', { id: 'rep-details', maxlength: '1000', placeholder: 'Anything that helps a reviewer understand (optional)' });
  const send = h('button', { class: 'btn accent block', disabled: true, type: 'submit' }, 'Send report');
  const who = user && user.id && (!F.me || user.id !== F.me.user.id) ? user : null;
  const blk = h('input', { type: 'checkbox', id: 'rep-block' });
  const mute = h('input', { type: 'checkbox', id: 'rep-mute' });
  const urgent = h('p', { class: 'small rep-urgent', hidden: true }, 'If a child is in immediate danger, call 911. You can also report to NCMEC at ', h('a', { href: 'https://report.cybertip.org/', target: '_blank', rel: 'noopener noreferrer' }, 'report.cybertip.org'), '.');
  const form = h('form', { class: 'report-form', onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren(); send.disabled = true;
    try {
      const r = await api('/reports', { method: 'POST', body: { targetType: type, targetId: id, category, details: details.value, block: blk.checked, mute: mute.checked } });
      m.close(); toast(r.message || 'Thanks — a person will review this.');
      if (onDone) onDone(r); else if (r.blocked || r.muted) render();
    } catch (er) { err.replaceChildren(errBox(er)); send.disabled = false; }
  } },
    h('p', { class: 'small muted' }, `What’s wrong with this ${TYPE_WORD[type] || 'item'}${name ? ' from ' + name : ''}? Reports are private; the person is never told who reported them.`),
    h('fieldset', { class: 'rep-reasons' }, h('legend', { class: 'sr-only' }, 'Reason'),
      s.reasons.map((r) => h('label', { class: 'rep-reason' }, h('input', { type: 'radio', name: 'rep-cat', value: r.key, onchange: () => { category = r.key; send.disabled = false; urgent.hidden = r.key !== 'csam'; } }), h('span', {}, r.label)))),
    urgent,
    h('label', { for: 'rep-details' }, 'Details'), details,
    who ? h('div', { class: 'rep-also' }, h('label', { class: 'checkrow', for: 'rep-block' }, blk, h('span', {}, `Also block ${who.displayName || '@' + who.username}`)), h('label', { class: 'checkrow', for: 'rep-mute' }, mute, h('span', {}, `Mute ${who.displayName || '@' + who.username}`))) : null,
    h('p', { class: 'small muted' }, 'Disagreeing with an opinion isn’t a violation — you can always mute or block instead. ', h('a', { href: '/conduct', target: '_blank', rel: 'noopener' }, 'See the rules')),
    err, send);
  const m = modal('Report', form);
}
// Automatic refusals can be disputed: a moderator reviews it.
function disputeButton(e) {
  return h('button', { type: 'button', class: 'link small', onclick: async (ev) => {
    ev.target.disabled = true;
    try { const r = await api('/safety/false-positive', { method: 'POST', body: { code: e.data.safety.code, text: e.message } }); toast(r.message); ev.target.textContent = 'Sent for review'; } catch (er) { toast(er.message); ev.target.disabled = false; }
  } }, 'Tell us we got this wrong');
}

// ---------- outbound link interstitial ----------
document.addEventListener('click', async (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.button !== 0 || !F.me) return;
  let u; try { u = new URL(a.getAttribute('href'), location.href); } catch { return; }
  if (u.origin === location.origin || !/^https?:$/.test(u.protocol)) return;
  if (a.dataset.trusted === '1') return;
  e.preventDefault();
  let v = { level: 'ok', findings: [], host: u.hostname };
  try { v = await api('/safety/link?url=' + encodeURIComponent(u.href)); } catch { /* still show the destination */ }
  const go2 = h('a', { class: 'btn ' + (v.level === 'ok' ? 'accent' : 'danger'), href: u.href, target: '_blank', rel: 'noopener noreferrer nofollow', 'data-trusted': '1', onclick: () => setTimeout(() => m.close(), 50) }, v.level === 'ok' ? 'Continue' : 'Open anyway');
  const m = modal(v.level === 'ok' ? 'You’re leaving Feedessa' : 'Be careful with this link', h('div', { class: 'leave' },
    h('p', { class: 'small muted' }, 'This link goes to'), h('p', { class: 'leave-host' }, v.host || u.hostname, v.https === false ? h('span', { class: 'chip', style: 'margin-left:.4rem' }, 'not encrypted') : null),
    h('p', { class: 'small leave-url' }, u.href.length > 140 ? u.href.slice(0, 140) + '…' : u.href),
    v.findings.length ? h('ul', { class: 'leave-warn' }, v.findings.map((f) => h('li', {}, f))) : h('p', { class: 'small muted' }, 'No warning signs found. Only enter passwords or payment details on sites you trust.'),
    h('div', { class: 'row wrap', style: 'margin-top:.8rem' }, go2, h('button', { class: 'btn ghost', onclick: () => m.close() }, v.level === 'ok' ? 'Stay here' : 'Go back'))));
}, true);

// ---------- Security & privacy ----------
function askPassword(title, why) {
  return new Promise((resolve) => {
    const pw = h('input', { type: 'password', id: 'reauth-pw', autocomplete: 'current-password', required: true });
    let done = false;
    const m = modal(title, h('form', { onsubmit: (e) => { e.preventDefault(); done = true; m.close(); resolve(pw.value); } },
      h('p', { class: 'small muted' }, why || 'For your security, confirm it’s you.'), h('label', { for: 'reauth-pw' }, 'Current password'), pw,
      h('button', { class: 'btn accent block', type: 'submit', style: 'margin-top:1rem' }, 'Confirm')), { onclose: () => { if (!done) resolve(null); } });
    setTimeout(() => pw.focus(), 30);
  });
}
function codesBox(codes) {
  const text = codes.join('\n');
  return h('div', { class: 'codes' },
    h('p', {}, h('b', {}, 'Save these recovery codes now.'), ' Each works once if you lose your phone. They won’t be shown again.'),
    h('ol', { class: 'codes-list' }, codes.map((c) => h('li', {}, h('code', {}, c)))),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn small', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select and copy the codes manually.'); } } }, 'Copy'),
      h('a', { class: 'btn small ghost', href: 'data:text/plain;charset=utf-8,' + encodeURIComponent('Feedessa recovery codes\n\n' + text + '\n'), download: 'feedessa-recovery-codes.txt' }, 'Download')));
}

async function securityPage() {
  const view = h('div', { class: 'security-page' }, loading());
  shell(view, 'profile');
  const draw = async () => {
    let d, me, mutes, blocks;
    try { [d, me, mutes, blocks] = await Promise.all([api('/security'), api('/safety/me'), api('/mutes'), api('/blocks')]); } catch (e) { return view.replaceChildren(errBox(e)); }
    const sec = (title, ...kids) => h('section', { class: 'card sec-card' }, h('h2', {}, title), ...kids);

    // Standing + decisions + appeals
    const standing = me.standing === 'good' ? null : h('div', { class: 'standing-banner', role: 'status' },
      h('b', {}, me.standing === 'banned' ? 'This account is banned.' : `This account is suspended until ${new Date(me.suspendedUntil).toLocaleString()}.`),
      ' You can still read, change security settings and appeal below.');
    const decisions = me.actions.length ? h('div', { class: 'list' }, me.actions.map((a) => h('div', { class: 'item decision' },
      h('div', { class: 'grow' },
        h('b', {}, { remove: 'Content removed', warn: 'Warning', suspend: `Suspended ${a.suspendDays} day${a.suspendDays === 1 ? '' : 's'}`, ban: 'Account banned' }[a.action] || a.action),
        h('div', { class: 'small muted' }, `${a.ruleTitle} · ${timeAgo(a.createdAt)}`), h('div', { class: 'small' }, a.reason),
        a.appeal ? h('div', { class: 'small' }, h('span', { class: 'chip' }, { open: 'Appeal pending', upheld: 'Appeal reviewed: decision stands', overturned: 'Appeal accepted' }[a.appeal.status]), a.appeal.note ? ' ' + a.appeal.note : '') : null),
      a.canAppeal ? h('button', { class: 'btn small', onclick: () => appealFlow(a, draw) }, 'Appeal') : null))) : h('p', { class: 'small muted' }, 'No moderation decisions on your account. Nice.');

    const notices = me.notices.length ? h('div', { class: 'list' }, me.notices.slice(0, 15).map((n) => h('div', { class: 'item notice' + (n.read ? '' : ' unread') }, h('div', { class: 'grow' }, h('b', {}, n.title), h('div', { class: 'small muted' }, timeAgo(n.createdAt)), n.body && h('div', { class: 'small' }, n.body))))) : h('p', { class: 'small muted' }, 'No security or safety alerts yet.');
    if (me.unread) api('/safety/notices/read', { method: 'POST' }).then(() => { if (F.me && F.me.safety) F.me.safety.unread = 0; }).catch(() => {});

    // Two-step
    const two = d.twoStep.enabled
      ? h('div', {}, h('p', {}, h('span', { class: 'chip accent' }, 'On'), ` since ${new Date(d.twoStep.since).toLocaleDateString()} · ${plural(d.twoStep.recoveryCodesLeft, 'recovery code')} left`),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn small', onclick: async () => { const pw = await askPassword('New recovery codes', 'This replaces your old codes.'); if (pw === null) return; try { const r = await api('/security/recovery-codes', { method: 'POST', body: { password: pw } }); modal('Recovery codes', codesBox(r.recoveryCodes), { onclose: draw }); } catch (e) { toast(e.message); } } }, 'New recovery codes'),
          h('button', { class: 'btn small danger', onclick: async () => { const pw = await askPassword('Turn off two-step verification?', 'Your account will only be protected by your password.'); if (pw === null) return; try { await api('/security/totp/disable', { method: 'POST', body: { password: pw } }); toast('Two-step verification is off'); draw(); } catch (e) { toast(e.message); } } }, 'Turn off')))
      : h('div', {}, h('p', { class: 'small muted' }, 'Add a 6-digit code from an authenticator app (Google Authenticator, 1Password, Authy, Apple Passwords…) to every sign-in. Even someone with your password can’t get in.'),
        h('button', { class: 'btn accent', onclick: () => totpSetup(draw) }, 'Set up two-step verification'));

    // Passkeys
    const pks = h('div', {},
      d.passkeys.length ? h('div', { class: 'list' }, d.passkeys.map((p) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('b', {}, p.name), h('div', { class: 'small muted' }, `Added ${new Date(p.createdAt).toLocaleDateString()}${p.synced ? ' · synced' : ''}${p.lastUsedAt ? ' · last used ' + timeAgo(p.lastUsedAt) : ''}`)),
        h('button', { class: 'btn small ghost', 'aria-label': 'Remove passkey ' + p.name, onclick: async () => { const pw = await askPassword('Remove passkey?'); if (pw === null) return; try { await api('/security/passkeys/' + p.id, { method: 'DELETE', body: { password: pw } }); toast('Passkey removed'); draw(); } catch (e) { toast(e.message); } } }, 'Remove')))) : h('p', { class: 'small muted' }, 'Sign in with Face ID, Touch ID, Windows Hello or a security key — nothing to type, and it can’t be phished.'),
      passkeysSupported() ? h('button', { class: 'btn' + (d.passkeys.length ? ' small' : ''), style: 'margin-top:.5rem', onclick: () => addPasskey(draw) }, 'Add a passkey') : h('p', { class: 'small muted' }, 'This browser doesn’t support passkeys.'));

    // Sessions
    const others = d.sessions.filter((s) => !s.current).length;
    const sessions = h('div', {},
      h('div', { class: 'list' }, d.sessions.map((s) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('b', {}, s.device), s.current ? h('span', { class: 'chip accent', style: 'margin-left:.4rem' }, 'This device') : null,
        h('div', { class: 'small muted' }, `Active ${timeAgo(s.lastSeenAt)} · signed in ${new Date(s.createdAt).toLocaleDateString()}${s.network ? ' · network ' + s.network : ''}`)),
        s.current ? null : h('button', { class: 'btn small ghost', 'aria-label': 'Sign out ' + s.device, onclick: async () => { try { await api('/security/sessions/' + s.id, { method: 'DELETE' }); toast('Signed out that device'); draw(); } catch (e) { toast(e.message); } } }, 'Sign out')))),
      others ? h('button', { class: 'btn small danger', style: 'margin-top:.6rem', onclick: async () => { try { const r = await api('/security/sessions/signout-others', { method: 'POST' }); toast(`Signed out ${plural(r.signedOut, 'other device')}`); draw(); } catch (e) { toast(e.message); } } }, 'Sign out everywhere else') : null);

    // Password
    const cur = h('input', { type: 'password', id: 'pw-cur', autocomplete: 'current-password' });
    const nxt = h('input', { type: 'password', id: 'pw-new', autocomplete: 'new-password', minlength: '8' });
    const pwErr = h('div');
    const pwForm = h('form', { class: 'pw-form', onsubmit: async (e) => {
      e.preventDefault(); pwErr.replaceChildren();
      try { const r = await api('/security/password', { method: 'POST', body: { password: cur.value, newPassword: nxt.value } }); toast(`Password changed${r.signedOut ? ' · other devices signed out' : ''}`); draw(); } catch (er) { pwErr.replaceChildren(errBox(er)); }
    } }, h('label', { for: 'pw-cur' }, 'Current password'), cur, h('label', { for: 'pw-new' }, 'New password'), nxt, passwordMeter(nxt, () => [F.me.user.username]), pwErr,
      h('button', { class: 'btn small', type: 'submit', style: 'margin-top:.6rem' }, 'Change password'),
      d.passwordChangedAt ? h('p', { class: 'small muted' }, 'Last changed ' + new Date(d.passwordChangedAt).toLocaleDateString()) : null);

    const people = h('div', {},
      h('h3', {}, 'Blocked'), blocks.blocked.length ? h('div', { class: 'list' }, blocks.blocked.map((u) => h('div', { class: 'item' }, h('a', { class: 'grow', href: '#/u/' + u.username }, u.displayName, h('span', { class: 'small muted' }, ' @' + u.username)), h('button', { class: 'btn small ghost', onclick: () => toggleBlock(u, false, draw) }, 'Unblock')))) : h('p', { class: 'small muted' }, 'Nobody.'),
      h('h3', {}, 'Muted'), mutes.muted.length ? h('div', { class: 'list' }, mutes.muted.map((u) => h('div', { class: 'item' }, h('a', { class: 'grow', href: '#/u/' + u.username }, u.displayName, h('span', { class: 'small muted' }, ' @' + u.username)), h('button', { class: 'btn small ghost', onclick: () => toggleMute(u, false, draw) }, 'Unmute')))) : h('p', { class: 'small muted' }, 'Nobody.'));

    view.replaceChildren(
      h('p', { class: 'small' }, h('a', { href: '#/profile' }, '← Profile')),
      h('h1', {}, 'Security & privacy'),
      h('p', { class: 'muted' }, 'Lock down your account, see where you’re signed in, and manage who you’ve blocked or muted.'),
      standing,
      F.me && F.me.safety && F.me.safety.role === 'admin' ? h('a', { class: 'btn small ghost', href: '#/moderation', style: 'margin:.4rem 0' }, 'Open the moderation queue') : null,
      sec('Alerts', notices),
      sec('Two-step verification', two),
      sec('Passkeys', pks),
      sec('Where you’re signed in', sessions),
      sec('Password', pwForm),
      sec('Blocked & muted', people),
      sec('Decisions & appeals', decisions),
      sec('Code of Conduct', h('p', { class: 'small' }, d.conduct.acceptedAt ? `You agreed to version ${d.conduct.version} on ${new Date(d.conduct.acceptedAt).toLocaleDateString()}.` : 'You haven’t agreed to the current version yet.'),
        h('p', { class: 'small' }, h('a', { href: '/conduct', target: '_blank', rel: 'noopener' }, 'Code of Conduct'), ' · ', h('a', { href: '/safety', target: '_blank', rel: 'noopener' }, 'How safety works'))));
  };
  await draw();
}
async function totpSetup(done) {
  const pw = await askPassword('Set up two-step verification'); if (pw === null) return;
  let s; try { s = await api('/security/totp/setup', { method: 'POST', body: { password: pw } }); } catch (e) { return toast(e.message); }
  const code = h('input', { id: 'totp-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', placeholder: '123456' });
  const err = h('div');
  const body = h('div', { class: 'totp-setup' },
    h('ol', { class: 'steps small' }, h('li', {}, 'Open your authenticator app and add an account.'), h('li', {}, 'Scan this code, or type the key.'), h('li', {}, 'Enter the 6-digit code it shows.')),
    h('img', { class: 'qr', src: s.qr, width: '200', height: '200', alt: 'QR code to add Feedessa to your authenticator app' }),
    h('p', { class: 'small' }, 'Key: ', h('code', { class: 'secret' }, s.secret)),
    h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.replaceChildren();
      try { const r = await api('/security/totp/enable', { method: 'POST', body: { code: code.value } }); body.replaceChildren(h('p', {}, h('span', { class: 'chip accent' }, 'On'), ' Two-step verification is on.'), codesBox(r.recoveryCodes), h('button', { class: 'btn accent block', onclick: () => m.close() }, 'I saved my codes')); } catch (er) { err.replaceChildren(errBox(er)); }
    } }, h('label', { for: 'totp-code' }, '6-digit code'), code, err, h('button', { class: 'btn accent block', type: 'submit', style: 'margin-top:.8rem' }, 'Turn on')));
  const m = modal('Two-step verification', body, { onclose: done });
  setTimeout(() => code.focus(), 30);
}
async function addPasskey(done) {
  const pw = await askPassword('Add a passkey'); if (pw === null) return;
  try {
    const W = await loadWebAuthn();
    const opts = await api('/security/passkeys/options', { method: 'POST', body: { password: pw } });
    let response;
    try { response = await W.startRegistration({ optionsJSON: opts }); } catch (e) { throw new Error(e && e.name === 'NotAllowedError' ? 'Passkey setup was cancelled.' : (e.message || 'Passkey setup failed.')); }
    await api('/security/passkeys', { method: 'POST', body: { response } });
    toast('Passkey added'); done();
  } catch (e) { toast(e.message); }
}
function appealFlow(a, done) {
  const t = h('textarea', { id: 'appeal-body', maxlength: '2000', placeholder: 'Explain why you think this decision was wrong.' });
  const err = h('div');
  const m = modal('Appeal this decision', h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.replaceChildren();
    try { const r = await api('/safety/appeals', { method: 'POST', body: { actionId: a.id, body: t.value } }); m.close(); toast(r.message); done(); } catch (er) { err.replaceChildren(errBox(er)); }
  } }, h('p', { class: 'small muted' }, `Rule: ${a.ruleTitle}. Reason given: ${a.reason}`), h('p', { class: 'small' }, 'You can appeal each decision once. A moderator reviews it and you’ll get a notice with the outcome.'),
    h('label', { for: 'appeal-body' }, 'Your appeal'), t, err, h('button', { class: 'btn accent block', type: 'submit', style: 'margin-top:.8rem' }, 'Send appeal')));
}

// ---------- moderation queue (admins only; the server enforces it) ----------
const ACTION_LABEL = { dismiss: 'Dismiss — no violation', remove: 'Remove content', warn: 'Warn', suspend: 'Suspend', ban: 'Ban' };
async function moderationPage() {
  const view = h('div', { class: 'mod-page' }, loading());
  shell(view, 'profile');
  const draw = async () => {
    let q;
    try { q = await api('/admin/queue'); } catch (e) { return view.replaceChildren(h('h1', {}, 'Moderation'), errBox(e)); }
    const item = (it) => {
      const card = h('article', { class: 'card mod-item' + (it.urgent ? ' urgent' : '') });
      const cats = [...new Set(it.reports.map((r) => r.category))];
      const pv = it.preview || {};
      card.append(
        h('div', { class: 'row wrap', style: 'gap:.35rem' }, it.urgent ? h('span', { class: 'chip danger-chip' }, 'Urgent: minor safety') : null, h('span', { class: 'chip' }, TYPE_WORD[it.targetType] || it.targetType), cats.map((c) => h('span', { class: 'chip accent' }, c)), it.automatic ? h('span', { class: 'chip' }, 'automatic') : h('span', { class: 'chip' }, plural(it.reports.length, 'report'))),
        it.targetUser ? h('p', { class: 'small', style: 'margin:.4rem 0' }, h('b', {}, it.targetUser.displayName), ` @${it.targetUser.username} · joined ${timeAgo(it.targetUser.createdAt)} · ${plural(it.targetUser.priorActions, 'prior action')}${it.targetUser.standing !== 'good' ? ' · ' + it.targetUser.standing : ''}`) : null,
        h('blockquote', { class: 'mod-preview' }, pv.text || h('i', {}, '(no text)'), pv.link ? h('div', { class: 'small' }, pv.link) : null, pv.media ? h('div', { class: 'small muted' }, 'Has media') : null, !it.exists ? h('div', { class: 'small muted' }, 'Already deleted by its author.') : null),
        h('ul', { class: 'small mod-reports' }, it.reports.map((r) => h('li', {}, `${r.automatic ? 'Automatic' : '@' + (r.reporter || 'someone')} · ${r.category}${r.details ? ': ' + r.details : ''} · ${timeAgo(r.createdAt)}`))));
      const action = h('select', { 'aria-label': 'Action' }, Object.entries(ACTION_LABEL).map(([k, l]) => h('option', { value: k }, l)));
      const rule = h('select', { 'aria-label': 'Rule' }, h('option', { value: '' }, 'Rule broken…'), q.rules.map((r) => h('option', { value: r.key }, r.title)));
      const days = h('input', { type: 'number', min: '1', max: '365', value: '7', 'aria-label': 'Suspension days', class: 'days', hidden: true });
      const reason = h('textarea', { 'aria-label': 'Reason shown to the person', placeholder: 'Reason (shown to the person, kept in the audit log)', maxlength: '1000' });
      action.addEventListener('change', () => { days.hidden = action.value !== 'suspend'; rule.disabled = action.value === 'dismiss'; });
      const err = h('div');
      card.append(h('form', { class: 'mod-act', onsubmit: async (e) => {
        e.preventDefault(); err.replaceChildren();
        try { await api(`/admin/reports/${it.reports[0].id}/action`, { method: 'POST', body: { action: action.value, rule: rule.value, reason: reason.value, days: Number(days.value) } }); toast('Done · logged'); draw(); } catch (er) { err.replaceChildren(errBox(er)); }
      } }, h('div', { class: 'row wrap' }, action, rule, days), reason, err, h('button', { class: 'btn small accent', type: 'submit' }, 'Apply')));
      return card;
    };
    const appeal = (a) => {
      const note = h('textarea', { 'aria-label': 'Note to the person', placeholder: 'Note shown to the person', maxlength: '1000' });
      const err = h('div');
      const decide = async (decision) => { err.replaceChildren(); try { await api(`/admin/appeals/${a.id}/decide`, { method: 'POST', body: { decision, note: note.value } }); toast('Appeal decided'); draw(); } catch (er) { err.replaceChildren(errBox(er)); } };
      return h('article', { class: 'card mod-item' },
        h('div', { class: 'row wrap', style: 'gap:.35rem' }, h('span', { class: 'chip accent' }, 'Appeal'), h('span', { class: 'chip' }, ACTION_LABEL[a.action.action] || a.action.action), h('span', { class: 'chip' }, a.action.ruleTitle)),
        h('p', { class: 'small' }, `@${a.user} · ${timeAgo(a.createdAt)} · original reason: ${a.action.reason}${a.action.moderator ? ' (by @' + a.action.moderator + ')' : ''}`),
        h('blockquote', { class: 'mod-preview' }, a.body), note, err,
        h('div', { class: 'row wrap' }, h('button', { class: 'btn small accent', onclick: () => decide('overturned') }, 'Overturn & restore'), h('button', { class: 'btn small ghost', onclick: () => decide('upheld') }, 'Uphold')));
    };
    view.replaceChildren(
      h('p', { class: 'small' }, h('a', { href: '#/security' }, '← Security & privacy')),
      h('h1', {}, 'Moderation queue'),
      h('p', { class: 'small muted' }, 'Moderate conduct, never viewpoints. Every action needs a Code of Conduct rule and a written reason; the person is notified and can appeal once. Everything is audit-logged.'),
      h('p', { class: 'small' }, h('a', { href: '#/admin/claims' }, 'Place claims from business owners →')),
      h('h2', {}, `Reports (${q.items.length})`),
      q.items.length ? q.items.map(item) : h('p', { class: 'empty small' }, 'Nothing waiting. The queue is clear.'),
      h('h2', {}, `Appeals (${q.appeals.length})`),
      q.appeals.length ? q.appeals.map(appeal) : h('p', { class: 'empty small' }, 'No open appeals.'),
      h('details', { class: 'card', style: 'margin-top:1rem' }, h('summary', {}, 'Audit log'), h('div', { id: 'audit' }, loading())));
    view.querySelector('details').addEventListener('toggle', async (e) => {
      if (!e.target.open) return;
      try { const a = await api('/admin/audit'); $('#audit').replaceChildren(a.entries.length ? h('ul', { class: 'small audit' }, a.entries.map((x) => h('li', {}, `${new Date(x.createdAt).toLocaleString()} · ${x.event} · ${x.actor ? '@' + x.actor : 'system'}${x.subject ? ' → @' + x.subject : ''}${x.detail ? ' · ' + x.detail : ''}`))) : h('p', { class: 'small muted' }, 'Empty.')); } catch (er) { $('#audit').replaceChildren(errBox(er)); }
    }, { once: false });
  };
  await draw();
}
