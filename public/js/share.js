'use strict';
// ---- Share: the ONE component behind every Share button in the app ----
// feShare(spec) opens the phone's share sheet (or Feedessa's own: copy, text, email, X, WhatsApp) for a public preview
// page. Every link carries ?ref=<your username>, so when someone opens it and joins you are credited ("Your reach" on
// Profile). The preview pages (/s/...) show only what is already public, with a Feedessa card and a Join button.
//
//   spec = { kind, path|url, target?, title, text }
//     kind: post | user | topic | category | community | place | source | item | tag | product | ftf | week | becka | beck | app | feed
//     path: a public path on this site, e.g. '/p/12' or '/s/topic/food/coffee'
//
// shareChip(spec)      -> a Share button (icon + label) wired to feShare
// shareButtons(spec)   -> the row of channel buttons (also used by the picks flow)
// sharePicks('becka')  -> choose which of Becka's / Beck's picks to put on a frozen public page, then share it

const SHARE_KIND_OF = [
  [/^\/p\/\d+/, 'post'], [/^\/u\//, 'user'], [/^\/s\/topic\//, 'topic'], [/^\/s\/cat\//, 'category'], [/^\/s\/c\//, 'community'],
  [/^\/s\/(place|osm)/, 'place'], [/^\/s\/source\//, 'source'], [/^\/s\/becka\//, 'becka'], [/^\/s\/beck\//, 'beck'], [/^\/s\/person\//, 'user'],
  [/^\/t\//, 'tag'], [/^\/product\//, 'product'], [/^\/ff/, 'ftf'], [/^\/w\//, 'week'],
];
function shareKindOf(p) { const path = String(p || '').replace(/^https?:\/\/[^/]+/, ''); const m = SHARE_KIND_OF.find(([re]) => re.test(path)); return m ? m[1] : 'app'; }

// The public link for a path, with this person's ?ref= added (same-origin links only).
function shareUrl(pathOrUrl) {
  let u;
  try { u = new URL(pathOrUrl, location.origin); } catch { return location.origin; }
  if (u.origin === location.origin && F.me && F.me.user) u.searchParams.set('ref', F.me.user.username);
  return u.toString();
}
function shareLog(kind, target, channel) {
  if (!F.me) return;
  api('/share/event', { method: 'POST', body: { kind, target: String(target == null ? '' : target), channel } }).catch(() => {});
}

function shareButtons(spec, { onDone } = {}) {
  const url = shareUrl(spec.url || spec.path);
  const kind = spec.kind || shareKindOf(spec.url || spec.path);
  const target = spec.target == null ? '' : spec.target;
  const title = spec.title || 'Feedessa';
  const text = spec.text || title;
  const done = (ch, msg) => { shareLog(kind, target, ch); if (msg) toast(msg); if (onDone) onDone(ch); };
  const box = h('div', { class: 'share-sheet', 'data-share-url': url });
  if (navigator.share) {
    box.append(h('button', { class: 'btn accent block', type: 'button', 'data-share': 'native', onclick: async () => {
      try { await navigator.share({ title, text, url }); done('native'); } catch (e) { if (e && e.name !== 'AbortError') toast('Sharing isn’t available here — copy the link instead.'); }
    } }, icon('share'), ' Share…'));
  }
  const copy = h('button', { class: 'btn block' + (navigator.share ? ' ghost' : ''), type: 'button', 'data-share': 'copy' }, 'Copy link');
  copy.addEventListener('click', async () => {
    try {
      if (!(navigator.clipboard && navigator.clipboard.writeText)) throw new Error('no clipboard');
      await navigator.clipboard.writeText(url); done('copy', 'Link copied');
    } catch {
      const inp = h('input', { value: url, readonly: true, 'aria-label': 'Link to share' });
      copy.replaceWith(inp); inp.focus(); inp.select();
      try { document.execCommand('copy'); done('copy', 'Link copied'); } catch { toast('Copy the link above'); }
    }
  });
  const e = encodeURIComponent;
  box.append(copy,
    h('a', { class: 'btn block ghost', 'data-share': 'sms', href: 'sms:&body=' + e(text + ' ' + url), onclick: () => done('sms') }, 'Text it (iMessage)'),
    h('a', { class: 'btn block ghost', 'data-share': 'email', href: 'mailto:?subject=' + e(title) + '&body=' + e(text + '\n' + url), onclick: () => done('email') }, 'Email'),
    h('a', { class: 'btn block ghost', 'data-share': 'x', href: 'https://x.com/intent/post?text=' + e(text) + '&url=' + e(url), target: '_blank', rel: 'noopener noreferrer', onclick: () => done('x') }, 'Post on X'),
    h('a', { class: 'btn block ghost', 'data-share': 'whatsapp', href: 'https://wa.me/?text=' + e(text + ' ' + url), target: '_blank', rel: 'noopener noreferrer', onclick: () => done('whatsapp') }, 'WhatsApp'));
  return box;
}

function shareSheet(spec, heading = 'Share') {
  let m;
  const url = shareUrl(spec.url || spec.path);
  m = modal(heading, h('div', {},
    h('div', { class: 'share-preview' }, h('b', {}, spec.title || 'Feedessa'), spec.text && spec.text !== spec.title ? h('div', { class: 'small muted' }, spec.text) : null, h('div', { class: 'small muted share-url' }, url.replace(/^https?:\/\//, ''))),
    shareButtons(spec, { onDone: () => m && m.close() }),
    h('p', { class: 'small muted', style: 'margin:.6rem 0 0' }, 'People who open it see a Feedessa preview and can join. Your username is on the link, so you’ll see how many join in Profile → Your reach.')));
  return m;
}

// Share right now: the native sheet when the device has one (called straight from the tap, so it is allowed), else ours.
function feShare(spec) {
  const url = shareUrl(spec.url || spec.path);
  const kind = spec.kind || shareKindOf(spec.url || spec.path);
  const target = spec.target == null ? '' : spec.target;
  const title = spec.title || 'Feedessa';
  if (navigator.share) {
    navigator.share({ title, text: spec.text || title, url })
      .then(() => shareLog(kind, target, 'native'))
      .catch((e) => { if (e && e.name !== 'AbortError') shareSheet(spec); });
    return;
  }
  shareSheet(spec);
}

function shareChip(spec, { label = 'Share', cls = 'btn small ghost', aria } = {}) {
  return h('button', { class: cls + ' fe-share', type: 'button', 'data-share-kind': spec.kind || shareKindOf(spec.url || spec.path), 'aria-label': aria || `Share ${spec.title || ''}`.trim(), onclick: () => feShare(spec) }, icon('share'), label ? h('span', {}, ' ' + label) : null);
}

// The app itself ("Invite friends").
const inviteSpec = () => ({ kind: 'app', path: '/s/join', title: 'Join me on Feedessa', text: 'Feedessa: Your Interests. Your Feed. A feed you build yourself — only what you follow.' });
const shareInviteChip = (opts = {}) => shareChip(inviteSpec(), { label: 'Invite friends', aria: 'Invite friends to Feedessa', ...opts });

// Becka / Beck picks: pick what goes on the page, the server freezes it behind a link, then share that link.
function sharePicks(who) {
  const name = who === 'beck' ? 'Beck' : 'Becka';
  const body = h('div', {}, loading());
  const m = modal(`Share ${name}’s picks`, body);
  (async () => {
    try {
      const r = await api('/share/picks/' + who);
      if (!r.items.length) { body.replaceChildren(h('p', {}, `${name} has no picks to share yet — follow a few things and ask ${name} again.`)); return; }
      const boxes = r.items.map((i) => ({ i, cb: h('input', { type: 'checkbox', checked: true, 'data-pick': i.key, 'aria-label': i.name }) }));
      const err = h('div');
      const go2 = h('button', { class: 'btn accent block', type: 'button', 'data-share': 'create' }, 'Create share link');
      go2.addEventListener('click', async () => {
        const keys = boxes.filter((b) => b.cb.checked).map((b) => b.i.key);
        if (!keys.length) { err.replaceChildren(errBox(new Error('Choose at least one pick.'))); return; }
        go2.disabled = true; err.replaceChildren();
        try {
          const s = await api('/share/picks/' + who, { method: 'POST', body: { keys } });
          const spec = { kind: who, path: s.url, target: s.url.split('/').pop().slice(0, 6), title: `${name}’s picks for ${F.me.user.displayName}`, text: `${name}’s picks on Feedessa: ${who === 'beck' ? 'topics and places' : 'people and sources'} worth following.` };
          body.replaceChildren(h('p', { class: 'small' }, `Your page is ready with ${s.items} pick${s.items === 1 ? '' : 's'}. It’s frozen: later changes won’t alter it, and you can stop sharing it any time from Profile → Your reach.`),
            h('div', { class: 'share-preview' }, h('b', {}, spec.title), h('div', { class: 'small muted share-url' }, shareUrl(spec.path).replace(/^https?:\/\//, ''))),
            shareButtons(spec, { onDone: () => {} }),
            h('a', { class: 'btn small ghost block', style: 'margin-top:.5rem', href: spec.path, target: '_blank', rel: 'noopener' }, 'Preview the page'));
        } catch (e2) { go2.disabled = false; err.replaceChildren(errBox(e2)); }
      });
      body.replaceChildren(
        h('p', { class: 'small' }, `Choose what goes on the page. Only names and roles are shared — never why ${name} picked them, and never anything about your activity.`),
        h('div', { class: 'share-picks' }, boxes.map(({ i, cb }) => h('label', { class: 'share-pick' }, cb, h('span', {}, h('b', {}, i.name), h('small', {}, (i.handle ? i.handle + ' · ' : '') + i.role))))),
        err, go2);
    } catch (e) { body.replaceChildren(errBox(e)); }
  })();
  return m;
}
const picksChip = (who, opts = {}) => h('button', { class: 'btn small ghost fe-share', type: 'button', 'data-share-kind': who, onclick: () => sharePicks(who) }, icon('share'), h('span', {}, ' ' + (opts.label || 'Share my picks')));

// What a Becka / Beck proposal card shares, or null when there is nothing public to share (tidy-ups, reminders, friends).
function proposalSharePath(s) {
  const a = s.accept || {};
  if (s.kind === 'topic' && s.topic) return { kind: 'topic', path: `/s/topic/${s.topic.key}`, title: s.topic.name, text: `${s.topic.name} on Feedessa — ${s.topic.categoryName}` };
  if (s.kind === 'place' && s.share) return { kind: 'place', path: s.share, title: s.place ? s.place.name : 'A place', text: `${s.place ? s.place.name : 'A place'} — found with Beck on Feedessa` };
  if (s.kind === 'source' && s.source) return { kind: 'source', path: `/s/source/${s.source.id}`, title: s.source.name, text: `${s.source.name} — a public source on Feedessa` };
  if ((s.kind === 'creator' || s.kind === 'publisher') && a.type === 'user') return { kind: 'user', path: `/s/person/${a.id}`, target: a.id, title: (s.title || '').replace(/^Follow\s+|\?$/g, '') || 'Someone on Feedessa', text: 'Worth following on Feedessa' };
  if (s.kind === 'community' && a.type === 'community') return { kind: 'community', path: `/s/c/${a.id}`, target: a.id, title: (s.title || '').replace(/^Follow the community “|”\?$/g, '') || 'A community', text: 'A community on Feedessa' };
  if (s.kind === 'center' && a.type === 'center') return { kind: 'place', path: `/s/place/${a.id}`, target: a.id, title: (s.title || '').replace(/^Follow “|”\?$/g, '') || 'A place', text: 'A place on Feedessa' };
  if (s.kind === 'subject' && a.type === 'subject') return { kind: 'topic', path: `/s/subject/${a.id}`, target: a.id, title: (s.title || '').replace(/^Follow the subject “|”\?$/g, '') || 'A topic', text: 'A topic on Feedessa' };
  return null;
}

// Profile → "Your reach": what your shared links did, and your frozen picks pages.
function reachCard() {
  const box = h('section', { class: 'card share-reach', 'aria-label': 'Your reach' }, h('h3', { style: 'margin:0 0 .4rem' }, 'Your reach'), loading());
  const n = (x) => String(x || 0);
  (async () => {
    try {
      const s = await api('/share/stats');
      const stat = (v, l) => h('div', { class: 'reach-stat' }, h('b', { 'data-reach': l.toLowerCase() }, n(v)), h('span', {}, l));
      const kinds = s.byKind.slice(0, 5).map((k) => h('li', {}, h('b', {}, k.kind), ` · ${k.shared} shared · ${k.opened} opened · ${k.joined} joined`));
      box.replaceChildren(h('h3', { style: 'margin:0 0 .4rem' }, 'Your reach'),
        h('div', { class: 'reach-stats' }, stat(s.shared, 'Shared'), stat(s.opened, 'Opened'), stat(s.joined, 'Joined')),
        h('p', { class: 'small muted' }, 'Every link you share carries your username. “Opened” counts people (not link previews); “Joined” counts accounts created after opening it.'),
        kinds.length ? h('ul', { class: 'small reach-kinds' }, kinds) : null,
        s.snapshots.length ? h('div', {}, h('h4', { style: 'margin:.8rem 0 .3rem' }, 'Pages you’re sharing'),
          s.snapshots.map((x) => h('div', { class: 'row spread small', style: 'margin:.2rem 0' }, h('a', { href: x.url, target: '_blank', rel: 'noopener' }, `${x.kind === 'beck' ? 'Beck' : 'Becka'}’s picks · ${x.items} item${x.items === 1 ? '' : 's'}`),
            h('button', { class: 'btn small ghost', type: 'button', onclick: async (ev) => { ev.target.disabled = true; try { await api('/share/snapshot/' + x.token, { method: 'DELETE' }); toast('Stopped sharing — that link no longer works'); box.replaceWith(reachCard()); } catch (er) { toast(er.message); ev.target.disabled = false; } } }, 'Stop sharing')))) : null,
        h('div', { class: 'row wrap', style: 'margin-top:.6rem' }, shareInviteChip({ cls: 'btn small accent' }), picksChip('becka', { label: 'Share Becka’s picks' }), picksChip('beck', { label: 'Share Beck’s picks' })));
    } catch (e) { box.replaceChildren(h('h3', {}, 'Your reach'), errBox(e)); }
  })();
  return box;
}
