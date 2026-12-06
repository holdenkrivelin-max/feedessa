'use strict';
// ---- Messages: iMessage-style DMs + group chats. Realtime via SSE, polling fallback. ----
// No innerHTML with user data anywhere (h() builds text nodes).
Object.assign(ICONS, {
  messages: '<path d="M12 4c4.97 0 9 3.36 9 7.5S16.97 19 12 19c-1 0-1.97-.13-2.87-.38L4 20l1.5-3.6C4.55 15.08 3 13.4 3 11.5 3 7.36 7.03 4 12 4z"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  send: '<path d="M12 19V6M6 11l6-6 6 6"/>',
  photo: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  compose: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  group: '<circle cx="9" cy="9" r="3.2"/><circle cx="17" cy="10" r="2.5"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M15 15.2c3.2-.4 6 1.4 6 4.8"/>',
  mute: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l4 6M21 9l-4 6"/>',
});
const TAPBACKS = [['heart', '❤️', 'Heart'], ['like', '👍', 'Thumbs up'], ['dislike', '👎', 'Thumbs down'], ['haha', '😂', 'Haha'], ['emphasis', '‼️', 'Emphasize'], ['question', '❓', 'Question']];
const TB = Object.fromEntries(TAPBACKS.map(([k, e]) => [k, e]));
const ET = 'America/New_York';

// ---------- realtime ----------
const SOC = { es: null, listeners: new Set(), sseOk: false, timer: null, badgeAt: 0, counts: null };
function socEmit(type, data) { for (const fn of [...SOC.listeners]) { try { fn(type, data); } catch (e) { console.warn(e); } } }
// Listen while `node` is on screen; stops by itself once the view is gone.
function socLive(node, fn) {
  const wrapped = (type, data) => { if (!document.body.contains(node)) { SOC.listeners.delete(wrapped); return; } fn(type, data); };
  SOC.listeners.add(wrapped);
}
function socConnect() {
  if (!F.me) return;
  if (!SOC.timer) SOC.timer = setInterval(() => { if (!F.me) return; if (!SOC.sseOk) { refreshMessagesBadge(); socEmit('poll', {}); } }, 5000);
  if (SOC.es || !window.EventSource) return;
  const es = new EventSource('/api/messages/stream');
  SOC.es = es;
  es.addEventListener('hello', () => { SOC.sseOk = true; });
  for (const t of ['message', 'typing', 'receipt', 'reaction', 'conversation']) {
    es.addEventListener(t, (e) => {
      let d; try { d = JSON.parse(e.data); } catch { return; }
      socEmit(t, d);
      if (t === 'message' || t === 'conversation') refreshMessagesBadge(true);
    });
  }
  es.onerror = () => { SOC.sseOk = false; if (es.readyState === 2) { SOC.es = null; setTimeout(socConnect, 8000); } };
}
function socDisconnect() { if (SOC.es) { SOC.es.close(); SOC.es = null; } SOC.sseOk = false; if (SOC.timer) { clearInterval(SOC.timer); SOC.timer = null; } SOC.counts = null; }
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#/auth')) socDisconnect(); });

function paintMessagesBadge() {
  const b = $('#msg-badge'); const r = SOC.counts;
  if (!b || !r) return;
  const n = r.unread + r.requests;
  b.textContent = n > 99 ? '99+' : String(n); b.classList.toggle('hidden', !n);
}
async function refreshMessagesBadge(force) {
  if (!force && Date.now() - SOC.badgeAt < 1500) return paintMessagesBadge();
  SOC.badgeAt = Date.now();
  try {
    SOC.counts = await api('/messages/unread');
    paintMessagesBadge();
    socEmit('counts', SOC.counts);
  } catch { /* ignore */ }
}
// Called by shell() after every signed-in screen renders.
function socAfterShell() { paintMessagesBadge(); socConnect(); refreshMessagesBadge(); }

// ---------- formatting ----------
const fmt = (d, o) => d.toLocaleString(undefined, o);
const sameDay = (a, b) => a.toDateString() === b.toDateString();
function msgTimeHeader(iso) {
  const d = new Date(iso); const now = new Date();
  const t = fmt(d, { hour: 'numeric', minute: '2-digit' });
  if (sameDay(d, now)) return ['Today', t];
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return ['Yesterday', t];
  if (now - d < 6 * 864e5) return [fmt(d, { weekday: 'long' }), t];
  return [fmt(d, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }), t];
}
function listTime(iso) {
  const d = new Date(iso); const now = new Date();
  if (sameDay(d, now)) return fmt(d, { hour: 'numeric', minute: '2-digit' });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  if (now - d < 6 * 864e5) return fmt(d, { weekday: 'long' });
  return fmt(d, { month: 'numeric', day: 'numeric', year: '2-digit' });
}
function convAvatar(c, size = 48) {
  const style = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.46)}px`;
  if (c.photo) return h('img', { class: 'cav', src: c.photo, alt: '', style, loading: 'lazy' });
  if (c.kind === 'group') return h('div', { class: 'cav group', style }, c.emoji || initial(c.title));
  const o = c.other || {};
  return h('div', { class: 'cav' + (o.accountType === 'publisher' ? ' pub' : ''), style }, initial(o.displayName || c.title));
}
function svgIcon(name, cls) { const s = icon(name); if (cls) s.setAttribute('class', cls); return s; }

// ---------- Messages tab: conversation list ----------
async function messagesPage(params) {
  const box = params.query.box === 'requests' ? 'requests' : 'inbox';
  const view = h('div', { class: 'msgs' }, loading());
  shell(view, 'messages');
  const list = h('div', { class: 'convlist' });
  const seg = h('div', { class: 'segtabs', role: 'tablist' });
  const paintSeg = (counts) => seg.replaceChildren(
    h('a', { role: 'tab', class: box === 'inbox' ? 'on' : '', href: '#/messages', 'aria-selected': String(box === 'inbox') }, 'Chats'),
    h('a', { role: 'tab', class: box === 'requests' ? 'on' : '', href: '#/messages?box=requests', 'aria-selected': String(box === 'requests') }, 'Requests', counts && counts.requests ? h('span', { class: 'pill' }, String(counts.requests)) : null));
  paintSeg();
  view.replaceChildren(
    h('div', { class: 'spread', style: 'margin-bottom:.4rem' }, h('h1', { style: 'margin:0' }, 'Messages'),
      h('div', { class: 'row', style: 'gap:.4rem' },
        h('a', { class: 'roundbtn', href: '#/messages/new-group', 'aria-label': 'New group', title: 'New group' }, svgIcon('group')),
        h('a', { class: 'roundbtn accent', href: '#/messages/new', 'aria-label': 'New message', title: 'New message' }, svgIcon('compose')))),
    seg,
    h('a', { class: 'weekly-banner', href: '#/weekly' }, h('b', {}, 'This week on Feedessa'), h('span', {}, 'Predict what’s in · Vote Best of the Week →')),
    list);
  let busy = false; let again = false;
  async function load() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const r = await api('/messages/conversations' + (box === 'requests' ? '?box=requests' : ''));
      paintSeg(r.counts);
      if (!r.conversations.length) list.replaceChildren(box === 'requests' ? emptyRequests() : emptyInbox());
      else list.replaceChildren(...r.conversations.map(convRow));
    } catch (e) { list.replaceChildren(errBox(e)); }
    busy = false;
    if (again) { again = false; load(); }
  }
  socLive(view, (t) => { if (['message', 'receipt', 'conversation', 'poll'].includes(t)) load(); });
  load();
}
function convRow(c) {
  const last = c.last;
  let snippet = last ? last.text : (c.kind === 'group' ? 'No messages yet' : '');
  if (last && c.kind === 'group' && !last.own && last.kind !== 'system' && last.sender) snippet = `${last.sender.split(' ')[0]}: ${snippet}`;
  if (last && last.own && last.kind !== 'system') snippet = 'You: ' + snippet;
  return h('a', { class: 'conv' + (c.unread ? ' unread' : ''), href: '#/messages/' + c.id },
    h('span', { class: 'udot', 'aria-hidden': 'true' }),
    convAvatar(c),
    h('div', { class: 'grow' },
      h('div', { class: 'spread' }, h('b', { class: 'ct' }, c.title, c.muted ? h('span', { class: 'mutedicon', title: 'Muted', 'aria-label': 'Muted' }, ' 🔕') : null),
        h('span', { class: 'cw' }, c.streak && typeof streakChip === 'function' ? streakChip(c.streak, { label: 'day chat streak' }) : null, last ? listTime(last.at) : '')),
      h('div', { class: 'spread' }, h('span', { class: 'cs' }, c.other && c.other.blocked ? 'Blocked' : snippet),
        c.unread ? h('span', { class: 'ucount', 'aria-label': `${c.unread} unread` }, c.unread > 99 ? '99+' : String(c.unread)) : null)));
}
function emptyInbox() {
  return h('div', { class: 'empty social-empty' },
    h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '💬'),
    h('h3', {}, 'Talk with the people you follow'),
    h('p', {}, 'Message any creator, chef, friend or company you follow. If they don’t follow you back, your message waits in their Requests until they accept.'),
    h('p', {}, 'Start a group around a topic, like a supper club for Food or a watch party for Sports.'),
    h('div', { class: 'row wrap', style: 'justify-content:center' }, h('a', { class: 'btn accent', href: '#/messages/new' }, 'New message'), h('a', { class: 'btn ghost', href: '#/messages/new-group' }, 'New group')));
}
function emptyRequests() {
  return h('div', { class: 'empty social-empty' },
    h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '📨'),
    h('h3', {}, 'No message requests'),
    h('p', {}, 'When someone you don’t follow messages you, it waits here. They won’t know you’ve read it until you accept or reply.'));
}

// ---------- start a DM ----------
async function openDm(userId, username) {
  try {
    const r = await api('/messages/dm', { method: 'POST', body: { userId } });
    go('#/messages/' + r.conversation.id);
  } catch (e) { toast(e.message || `Follow @${username} to message them.`); }
}
// "Message" button for profiles.
function messageBtn(u) {
  return h('button', { class: 'btn small ghost', onclick: () => openDm(u.id, u.username), title: u.following ? 'Send a message' : `Follow @${u.username} to message them` }, svgIcon('messages', 'btnicon'), 'Message');
}

// ---------- new message / contacts ----------
async function newMessagePage() {
  const view = h('div', {});
  shell(view, 'messages');
  const results = h('div', { class: 'list' }, loading());
  const input = h('input', { type: 'search', placeholder: 'Search people you follow', 'aria-label': 'Search people', autocomplete: 'off' });
  view.append(h('p', { class: 'small' }, h('a', { href: '#/messages' }, '← Messages')), h('h1', {}, 'New message'),
    h('p', { class: 'small muted' }, 'You can message anyone you follow. People who follow you can be added to groups.'), input, h('div', { style: 'height:.6rem' }), results);
  let tmr;
  const load = async () => {
    try {
      const r = await api('/messages/contacts?q=' + encodeURIComponent(input.value.trim()));
      if (!r.contacts.length) {
        results.replaceChildren(input.value.trim() ? h('div', { class: 'empty small' }, 'No one you follow matches that.') : h('div', { class: 'empty social-empty' },
          h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '👋'), h('h3', {}, 'Follow someone to message them'),
          h('p', {}, 'Messages are only for people you choose to follow, so there’s no spam from strangers.'), h('a', { class: 'btn accent', href: '#/discover' }, 'Find creators in Discover')));
        return;
      }
      results.replaceChildren(...r.contacts.map((u) => h('div', { class: 'item' },
        h('div', { class: 'avatar' + (u.accountType === 'publisher' ? ' pub' : '') }, initial(u.displayName)),
        h('div', { class: 'grow' }, h('div', { class: 't' }, u.displayName), h('div', { class: 's' }, '@' + u.username + (u.iFollow && u.followsMe ? ' · You follow each other' : u.iFollow ? ' · You follow them' : ' · Follows you'))),
        u.canMessage ? h('button', { class: 'btn small accent', onclick: () => openDm(u.id, u.username) }, 'Message') : followBtn('user', u.id, false, { label: 'Follow to message', onchange: (on) => on && load() }))));
    } catch (e) { results.replaceChildren(errBox(e)); }
  };
  input.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(load, 250); });
  load();
}

const GROUP_EMOJI = ['💬', '🍞', '🍜', '⚽', '🎬', '💡', '✈️', '👗', '📰', '🎨', '🌿', '⭐'];
async function newGroupPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'messages');
  try {
    const [cats, contacts] = await Promise.all([api('/categories'), api('/messages/contacts')]);
    let emoji = GROUP_EMOJI[0];
    const picked = new Set();
    const name = h('input', { id: 'g-name', maxlength: '60', placeholder: 'e.g. Sunday Supper Club', autocomplete: 'off' });
    const custom = h('input', { id: 'g-emoji', maxlength: '8', placeholder: 'or type one', style: 'width:7rem', 'aria-label': 'Custom emoji' });
    const emojiRow = h('div', { class: 'emojirow', role: 'radiogroup', 'aria-label': 'Group emoji' });
    const paintEmoji = () => emojiRow.replaceChildren(...GROUP_EMOJI.map((e) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(e === emoji), class: 'emo' + (e === emoji ? ' on' : ''), onclick: () => { emoji = e; custom.value = ''; paintEmoji(); } }, e)));
    paintEmoji();
    custom.addEventListener('input', () => { if (custom.value.trim()) { emoji = custom.value.trim(); paintEmoji(); } });
    const topic = h('select', { id: 'g-topic' }, h('option', { value: '' }, 'No topic'), cats.categories.map((c) => h('option', { value: c.id, selected: params.query.topic === c.slug }, c.name)));
    const pubInput = h('input', { type: 'checkbox', id: 'g-public', checked: !!params.query.topic });
    const pubRow = h('label', { class: 'checkrow' }, pubInput, h('span', {}, h('b', {}, 'Public on the topic page'), h('br'), h('span', { class: 'small muted' }, 'Anyone can find it on the topic page and choose to join. They only see messages from after they join.')));
    const syncPub = () => { pubRow.classList.toggle('hidden', !topic.value); if (!topic.value) pubInput.checked = false; };
    topic.addEventListener('change', syncPub); syncPub();
    const people = h('div', { class: 'list' }, contacts.contacts.length ? contacts.contacts.map((u) => h('label', { class: 'item checkitem' },
      h('input', { type: 'checkbox', 'aria-label': 'Add ' + u.displayName, onchange: (e) => (e.target.checked ? picked.add(u.id) : picked.delete(u.id)) }),
      h('div', { class: 'avatar' }, initial(u.displayName)),
      h('div', { class: 'grow' }, h('div', { class: 't' }, u.displayName), h('div', { class: 's' }, '@' + u.username + (u.iFollow ? '' : ' · follows you'))))) : h('div', { class: 'empty small' }, 'Follow people, or get followed, to add them to groups. You can still make a public topic group and let people join.'));
    const err = h('div');
    const create = h('button', { class: 'btn accent block', type: 'submit' }, 'Create group');
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.replaceChildren(); create.disabled = true;
      try {
        const r = await api('/messages/groups', { method: 'POST', body: { name: name.value, emoji, topicId: topic.value ? Number(topic.value) : null, isPublic: pubInput.checked, memberIds: [...picked] } });
        go('#/messages/' + r.conversation.id);
      } catch (ex) { err.replaceChildren(errBox(ex)); create.disabled = false; }
    } },
      h('label', { for: 'g-name' }, 'Group name'), name,
      h('label', {}, 'Group emoji'), emojiRow, custom,
      h('label', { for: 'g-topic' }, 'Topic (optional)'), topic, pubRow,
      h('label', {}, 'Add people'), people, err, h('div', { style: 'height:.8rem' }), create);
    view.replaceChildren(h('p', { class: 'small' }, h('a', { href: '#/messages' }, '← Messages')), h('h1', {}, 'New group'),
      h('p', { class: 'small muted' }, 'Groups look and work like your other chats. You’re the admin.'), form);
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ---------- conversation thread ----------
async function threadPage(params) {
  const id = Number(params.id);
  const view = h('div', { class: 'chat' });
  const root = shell(view, 'messages');
  root.classList.add('chat-mode');
  const S = { conv: null, msgs: new Map(), hasMore: false, typing: new Map(), replyTo: null, file: null, oldestLoaded: null, lastTypingSent: 0 };
  const header = h('div', { class: 'chathead' });
  const thread = h('div', { class: 'chatthread', 'aria-live': 'polite' });
  const banner = h('div');
  const replyBar = h('div', { class: 'replybar hidden' });
  const fileBar = h('div', { class: 'replybar hidden' });
  const ta = h('textarea', { rows: '1', placeholder: 'iMessage', 'aria-label': 'Message', maxlength: '2000', id: 'composer' });
  const fileInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm,video/quicktime', class: 'hidden', 'aria-label': 'Attach a photo or video' });
  const sendBtn = h('button', { class: 'sendbtn', 'aria-label': 'Send', disabled: true }, svgIcon('send'));
  const photoBtn = h('button', { class: 'photobtn', type: 'button', 'aria-label': 'Add a photo or video', onclick: () => fileInput.click() }, svgIcon('photo'));
  const composer = h('form', { class: 'composer', onsubmit: (e) => { e.preventDefault(); send(); } }, photoBtn, fileInput, h('div', { class: 'tawrap' }, ta), sendBtn);
  const dock = h('div', { class: 'dock' }, banner, replyBar, fileBar, composer);
  const more = h('button', { class: 'link hidden', style: 'display:block;margin:0 auto .4rem', onclick: () => loadOlder() }, 'Load earlier messages');
  view.replaceChildren(header, more, thread, dock);
  thread.append(loading());

  const nearBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
  const toBottom = () => window.scrollTo(0, document.documentElement.scrollHeight);
  const canCompose = () => S.conv && S.conv.canSend;
  const syncSend = () => { sendBtn.disabled = !canCompose() || (!ta.value.trim() && !S.file); };
  ta.addEventListener('input', () => {
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; syncSend();
    if (S.conv && S.conv.me && S.conv.me.status === 'active' && ta.value.trim() && Date.now() - S.lastTypingSent > 3000) { S.lastTypingSent = Date.now(); api(`/messages/c/${id}/typing`, { method: 'POST', body: { on: true } }).catch(() => {}); }
  });
  ta.addEventListener('blur', () => { if (S.lastTypingSent && S.conv && S.conv.me.status === 'active') { S.lastTypingSent = 0; api(`/messages/c/${id}/typing`, { method: 'POST', body: { on: false } }).catch(() => {}); } });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) { e.preventDefault(); send(); } });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0]; if (!f) return;
    S.file = f;
    const url = URL.createObjectURL(f);
    fileBar.replaceChildren(f.type.startsWith('image/') ? h('img', { src: url, alt: 'Selected photo', class: 'thumb' }) : h('span', {}, '🎬'), h('span', { class: 'grow small' }, f.name),
      h('button', { type: 'button', class: 'x', 'aria-label': 'Remove attachment', onclick: () => { S.file = null; fileInput.value = ''; fileBar.classList.add('hidden'); syncSend(); } }, '×'));
    fileBar.classList.remove('hidden'); syncSend();
  });
  function setReply(m) {
    S.replyTo = m;
    if (!m) { replyBar.classList.add('hidden'); return; }
    replyBar.replaceChildren(h('div', { class: 'grow small' }, h('b', {}, 'Replying to ' + (m.own ? 'yourself' : (m.sender ? m.sender.displayName : ''))), h('div', { class: 'muted clamp' }, m.media ? (m.body || 'Photo') : m.body)),
      h('button', { type: 'button', class: 'x', 'aria-label': 'Cancel reply', onclick: () => setReply(null) }, '×'));
    replyBar.classList.remove('hidden'); ta.focus();
  }

  function paintHeader() {
    const c = S.conv;
    const sub = c.kind === 'group' ? `${c.members.length} ${c.members.length === 1 ? 'person' : 'people'}${c.topic ? ' · ' + c.topic.name : ''}` : (c.other ? '@' + c.other.username : '');
    header.replaceChildren(
      h('a', { class: 'hbtn', href: '#/messages', 'aria-label': 'Back to Messages' }, svgIcon('back'), h('span', { class: 'hb-badge hidden', id: 'chat-back-badge' })),
      h('button', { class: 'who', onclick: () => openDetails(), 'aria-label': 'Conversation details' }, convAvatar({ ...c, title: c.title }, 38), h('span', { class: 'wt' }, h('b', {}, c.title), h('small', {}, sub))),
      h('button', { class: 'hbtn', 'aria-label': 'Capture', title: 'Capture', onclick: () => openCapture() }, svgIcon('camera')),
      h('button', { class: 'hbtn', 'aria-label': 'Details', onclick: () => openDetails() }, svgIcon('info')));
    if (typeof topicPromptStrip === 'function') topicPromptStrip(header, c);
  }
  function paintBanner() {
    const c = S.conv;
    banner.replaceChildren();
    if (c.kind === 'dm' && c.blockedByMe) banner.append(h('div', { class: 'chatnote' }, `You blocked ${c.title}. Neither of you can send messages.`, h('button', { class: 'btn small ghost', onclick: async () => { await api('/blocks/' + c.other.id, { method: 'DELETE' }); refreshConv(); } }, 'Unblock')));
    else if (c.kind === 'dm' && c.blockedMe) banner.append(h('div', { class: 'chatnote' }, 'You can’t reply to this conversation.'));
    else if (c.me && c.me.status === 'request') {
      banner.append(h('div', { class: 'chatnote request' },
        h('div', {}, h('b', {}, `${c.title} wants to message you.`), h('br'), h('span', { class: 'small' }, c.iFollow ? '' : 'You don’t follow them. ', 'They won’t know you’ve seen this unless you accept or reply.')),
        h('div', { class: 'row wrap', style: 'margin-top:.5rem' },
          h('button', { class: 'btn small accent', onclick: async () => { const r = await api(`/messages/c/${id}/accept`, { method: 'POST' }); S.conv = r.conversation; paintAll(); markRead(); toast('Accepted'); } }, 'Accept'),
          h('button', { class: 'btn small ghost', onclick: async () => { await api(`/messages/c/${id}/decline`, { method: 'POST' }); toast('Request deleted'); go('#/messages?box=requests'); } }, 'Delete'),
          h('button', { class: 'btn small danger', onclick: () => blockFlow(c.other, () => go('#/messages?box=requests')) }, 'Block'))));
    } else if (c.kind === 'group' && c.me && c.me.status !== 'active') banner.append(h('div', { class: 'chatnote' }, 'You’re no longer in this group.'));
    composer.classList.toggle('disabled', !canCompose());
    ta.disabled = !canCompose(); photoBtn.disabled = !canCompose();
    ta.placeholder = canCompose() ? (c.kind === 'group' ? 'Message ' + ([...(c.title || '')].length > 20 ? [...c.title].slice(0, 19).join('').trim() + '…' : c.title) : 'iMessage') : 'Messaging is off'; // one line: long group names used to wrap and clip
    syncSend();
  }
  function paintAll() { paintHeader(); paintBanner(); paintThread(); }

  // Receipt text under your last message.
  function receiptFor(m) {
    const others = S.conv.members.filter((x) => !x.isMe);
    if (!others.length) return '';
    if (S.conv.kind === 'dm') {
      const o = others[0];
      if (o.status === 'request') return 'Delivered quietly · waiting in their Requests';
      if (o.lastRead >= m.id) { const d = new Date(o.lastReadAt || m.createdAt); return 'Read ' + (sameDay(d, new Date()) ? fmt(d, { hour: 'numeric', minute: '2-digit' }) : fmt(d, { month: 'short', day: 'numeric' })); }
      if (o.lastDelivered >= m.id) return 'Delivered';
      return 'Sent';
    }
    const read = others.filter((o) => o.lastRead >= m.id).length;
    if (read === others.length) return 'Read by everyone';
    if (read) return `Read by ${read} of ${others.length}`;
    return others.some((o) => o.lastDelivered >= m.id) ? 'Delivered' : 'Sent';
  }

  function paintThread() {
    const keepBottom = nearBottom() || !thread.dataset.painted;
    const arr = [...S.msgs.values()].sort((a, b) => a.id - b.id);
    const nodes = [];
    if (!arr.length) {
      nodes.push(h('div', { class: 'chat-empty' }, convAvatar(S.conv, 72), h('h3', {}, S.conv.title),
        h('p', { class: 'small muted' }, S.conv.kind === 'group' ? 'Say hello to the group. New members only see messages from after they join.' : (S.conv.other && !S.conv.followsMe ? `${S.conv.title} doesn’t follow you, so your first message goes to their Requests.` : 'Say hello. Tap and hold a message to react or reply.'))));
    }
    const lastOwn = [...arr].reverse().find((m) => m.own && m.kind !== 'system');
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i]; const prev = arr[i - 1]; const next = arr[i + 1];
      const gapPrev = !prev || new Date(m.createdAt) - new Date(prev.createdAt) > 15 * 60e3;
      if (gapPrev) { const [d, t] = msgTimeHeader(m.createdAt); nodes.push(h('div', { class: 'tsep' }, h('b', {}, d), ' ' + t)); }
      if (m.kind === 'system') { nodes.push(h('div', { class: 'sysmsg' }, m.body)); continue; }
      const sameAsPrev = prev && !gapPrev && prev.kind !== 'system' && prev.own === m.own && (prev.sender && prev.sender.id) === (m.sender && m.sender.id) && new Date(m.createdAt) - new Date(prev.createdAt) < 120e3;
      const nextGap = !next || new Date(next.createdAt) - new Date(m.createdAt) > 15 * 60e3;
      const lastOfRun = !next || nextGap || next.kind === 'system' || next.own !== m.own || (next.sender && next.sender.id) !== (m.sender && m.sender.id) || new Date(next.createdAt) - new Date(m.createdAt) >= 120e3;
      const showName = S.conv.kind === 'group' && !m.own && !sameAsPrev;
      const b = bubble(m, { tail: lastOfRun });
      const row = h('div', { class: 'mrow' + (m.own ? ' own' : '') + (sameAsPrev ? ' cont' : '') + (m.reactions.length ? ' hasreact' : ''), 'data-mid': m.id },
        S.conv.kind === 'group' && !m.own ? h('div', { class: 'mini-av' + (lastOfRun ? '' : ' ghost') }, lastOfRun ? initial(m.sender && m.sender.displayName) : '') : null,
        h('div', { class: 'bcol' }, showName ? h('div', { class: 'sname' }, m.sender ? m.sender.displayName : '') : null, b,
          m.replyCount ? h('button', { class: 'replies', onclick: () => openReplies(m) }, `${m.replyCount} ${m.replyCount === 1 ? 'Reply' : 'Replies'}`) : null));
      nodes.push(row);
      if (lastOwn && m.id === lastOwn.id) nodes.push(h('div', { class: 'receipt', 'data-testid': 'receipt' }, receiptFor(m)));
    }
    for (const [, v] of S.typing) nodes.push(h('div', { class: 'mrow typing-row' }, h('div', { class: 'bcol' }, S.conv.kind === 'group' ? h('div', { class: 'sname' }, v.name) : null, h('div', { class: 'bubble tail typing', 'aria-label': v.name + ' is typing' }, h('i'), h('i'), h('i')))));
    thread.replaceChildren(...nodes);
    thread.dataset.painted = '1';
    more.classList.toggle('hidden', !S.hasMore);
    if (keepBottom) requestAnimationFrame(toBottom);
  }
  function bubble(m, { tail } = {}) {
    const kids = [];
    if (m.replyTo && m.replyTo.text !== undefined) kids.push(h('button', { class: 'quote', type: 'button', onclick: (e) => { e.stopPropagation(); jumpTo(m.replyTo.id); } }, h('b', {}, m.replyTo.own ? 'You' : m.replyTo.sender), h('span', { class: 'clamp' }, m.replyTo.text)));
    if (m.media) kids.push(m.media.type.startsWith('image/') ? h('img', { class: 'bmedia', src: m.media.url, alt: m.body ? m.body.slice(0, 80) : 'Photo', loading: 'lazy' }) : h('video', { class: 'bmedia', src: m.media.url, controls: true, playsinline: true, preload: 'metadata' }));
    if (m.body) kids.push(h('span', { class: 'btext' }, m.body));
    const mediaOnly = m.media && !m.body && !m.replyTo;
    const el = h('div', { class: 'bubble' + (tail && !mediaOnly ? ' tail' : '') + (mediaOnly ? ' media-only' : ''), tabindex: '0', role: 'button', 'aria-label': (m.own ? 'You' : (m.sender ? m.sender.displayName : '')) + ': ' + (m.body || 'Photo') + '. Open actions.' }, kids);
    if (m.reactions.length) {
      const kinds = [...new Set(m.reactions.map((r) => r.kind))];
      el.append(h('button', { class: 'tb' + (m.reactions.some((r) => r.mine) ? ' mine' : ''), type: 'button', 'aria-label': 'Reactions: ' + m.reactions.map((r) => `${r.name} ${r.kind}`).join(', '), onclick: (e) => { e.stopPropagation(); showReactions(m); } },
        kinds.map((k) => TB[k]).join(''), m.reactions.length > 1 ? h('small', {}, String(m.reactions.length)) : null));
    }
    const open = () => openActions(m);
    el.addEventListener('click', (e) => { if (e.target.closest('video')) return; open(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); open(); });
    return el;
  }
  function jumpTo(mid) {
    const row = thread.querySelector(`[data-mid="${Number(mid)}"]`);
    if (row) { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); row.classList.add('flash'); setTimeout(() => row.classList.remove('flash'), 1200); }
    else toast('That message is further back.');
  }
  function openActions(m) {
    const active = S.conv.me && S.conv.me.status === 'active' && S.conv.canSend;
    const mine = m.reactions.find((r) => r.mine);
    const bar = h('div', { class: 'tapbar', role: 'group', 'aria-label': 'Tapback' }, TAPBACKS.map(([k, e, label]) => h('button', { class: 'tapopt' + (mine && mine.kind === k ? ' on' : ''), 'aria-label': label, 'aria-pressed': String(!!(mine && mine.kind === k)), disabled: !active, onclick: async () => {
      sheet.close();
      try { if (mine && mine.kind === k) await api(`/messages/m/${m.id}/react`, { method: 'DELETE' }); else await api(`/messages/m/${m.id}/react`, { method: 'POST', body: { kind: k } }); await loadLatest(); } catch (ex) { toast(ex.message); }
    } }, e)));
    const preview = h('div', { class: 'mrow' + (m.own ? ' own' : ''), style: 'margin:.4rem 0 .8rem' }, h('div', { class: 'bcol' }, h('div', { class: 'bubble tail' + (m.own ? '' : '') }, m.media ? '📷 ' : '', m.body || (m.media ? 'Photo' : ''))));
    const act = (label, fn, cls = '') => h('button', { class: 'actrow ' + cls, onclick: () => { sheet.close(); fn(); } }, label);
    const content = h('div', { class: 'chatsheet' }, preview, bar, !active ? h('p', { class: 'small muted' }, 'Accept the request to react or reply.') : null,
      h('div', { class: 'actlist' },
        active ? act('Reply', () => setReply(m)) : null,
        m.body ? act('Copy', () => { navigator.clipboard && navigator.clipboard.writeText(m.body).then(() => toast('Copied'), () => toast('Couldn’t copy')); }) : null,
        m.replyCount ? act(`View ${m.replyCount === 1 ? 'reply' : 'replies'}`, () => openReplies(m)) : null,
        act('Delete for me', async () => { try { await api(`/messages/m/${m.id}`, { method: 'DELETE' }); S.msgs.delete(m.id); paintThread(); toast('Deleted for you. Others still have it.'); } catch (ex) { toast(ex.message); } }, 'danger'),
        !m.own && m.sender ? act('Report message', () => reportFlow({ messageId: m.id, userId: m.sender.id, name: m.sender.displayName }), 'danger') : null));
    const sheet = modal(m.own ? 'Your message' : (m.sender ? m.sender.displayName : 'Message'), content);
  }
  function showReactions(m) {
    modal('Reactions', h('div', { class: 'list' }, m.reactions.map((r) => h('div', { class: 'item' }, h('span', { style: 'font-size:1.4rem' }, TB[r.kind]), h('div', { class: 'grow t' }, r.mine ? 'You' : r.name)))));
  }
  async function openReplies(m) {
    const body = h('div', {}, loading());
    modal('Thread', body);
    try {
      const r = await api(`/messages/c/${id}/messages?thread=${m.id}`);
      body.replaceChildren(h('div', { class: 'chatthread mini' }, r.messages.map((x) => h('div', { class: 'mrow' + (x.own ? ' own' : '') }, h('div', { class: 'bcol' }, !x.own ? h('div', { class: 'sname' }, x.sender ? x.sender.displayName : '') : null, h('div', { class: 'bubble tail' }, x.media ? '📷 ' : '', x.body || (x.media ? 'Photo' : '')), h('div', { class: 'tiny muted' }, listTime(x.createdAt)))))),
        S.conv.canSend ? h('button', { class: 'btn small accent', onclick: () => { document.querySelector('.overlay .x').click(); setReply(m); } }, 'Reply') : null);
    } catch (e) { body.replaceChildren(errBox(e)); }
  }

  // ---------- data ----------
  async function refreshConv() {
    const r = await api('/messages/c/' + id);
    S.conv = r.conversation;
    for (const t of r.typing || []) S.typing.set(t.id, { name: t.name, until: Date.now() + 6000 });
    paintHeader(); paintBanner();
  }
  let loadBusy = false; let loadAgain = false;
  async function loadLatest() {
    if (loadBusy) { loadAgain = true; return; }
    loadBusy = true;
    try {
      const r = await api(`/messages/c/${id}/messages`);
      const ids = new Set(r.messages.map((m) => m.id));
      const minId = r.messages.length ? r.messages[0].id : Infinity;
      for (const k of [...S.msgs.keys()]) if (k >= minId && !ids.has(k)) S.msgs.delete(k);
      for (const m of r.messages) S.msgs.set(m.id, m);
      if (S.oldestLoaded === null) S.hasMore = r.hasMore;
      S.typing.clear();
      for (const t of r.typing || []) S.typing.set(t.id, { name: t.name, until: Date.now() + 6000 });
      paintThread();
      markRead();
    } catch (e) { if (!S.msgs.size) thread.replaceChildren(errBox(e)); }
    loadBusy = false;
    if (loadAgain) { loadAgain = false; loadLatest(); }
  }
  async function loadOlder() {
    const oldest = Math.min(...S.msgs.keys());
    more.disabled = true;
    try {
      const prevH = document.documentElement.scrollHeight;
      const r = await api(`/messages/c/${id}/messages?before=${oldest}`);
      for (const m of r.messages) S.msgs.set(m.id, m);
      S.oldestLoaded = oldest; S.hasMore = r.hasMore;
      paintThread();
      window.scrollTo(0, document.documentElement.scrollHeight - prevH + window.scrollY);
    } catch (e) { toast(e.message); }
    more.disabled = false;
  }
  let readSent = 0;
  async function markRead() {
    if (document.hidden || !S.conv || !S.conv.me || S.conv.me.status !== 'active' || !S.msgs.size) return;
    const max = Math.max(...S.msgs.keys());
    if (max <= readSent) return;
    readSent = max;
    try { await api(`/messages/c/${id}/read`, { method: 'POST', body: { upTo: max } }); refreshMessagesBadge(true); } catch { /* ignore */ }
  }
  const onVis = () => { if (!document.body.contains(view)) return document.removeEventListener('visibilitychange', onVis); if (!document.hidden) loadLatest(); };
  document.addEventListener('visibilitychange', onVis);

  async function send() {
    if (!canCompose()) return;
    const body = ta.value.trim();
    if (!body && !S.file) return;
    sendBtn.disabled = true;
    try {
      let r;
      if (S.file) {
        const f = new FormData(); f.set('body', body); f.set('media', S.file); if (S.replyTo) f.set('replyTo', S.replyTo.id);
        r = await api(`/messages/c/${id}/messages`, { method: 'POST', form: f });
      } else r = await api(`/messages/c/${id}/messages`, { method: 'POST', body: { body, replyTo: S.replyTo ? S.replyTo.id : undefined } });
      ta.value = ''; ta.style.height = 'auto'; S.lastTypingSent = 0;
      S.file = null; fileInput.value = ''; fileBar.classList.add('hidden'); setReply(null);
      if (S.conv.me.status === 'request') await refreshConv();
      await loadLatest(); toBottom();
      void r;
    } catch (e) { toast(e.message); }
    syncSend();
  }

  // ---------- details sheet ----------
  async function openDetails() {
    const c = S.conv;
    const body = h('div', { class: 'details' });
    const sheet = modal(c.kind === 'group' ? 'Group details' : 'Details', body);
    const muteRow = switchRow('Hide alerts', 'Muted chats don’t count toward your Messages badge.', !!(c.me && c.me.muted), async (on, el) => {
      try { await api(`/messages/c/${id}/mute`, { method: 'POST', body: { muted: on } }); S.conv.me.muted = on; refreshMessagesBadge(true); toast(on ? 'Muted' : 'Unmuted'); } catch (e) { el.checked = !on; toast(e.message); }
    });
    if (c.kind === 'dm') {
      const o = c.other;
      body.append(h('div', { class: 'center' }, convAvatar(c, 72), h('h2', { style: 'margin:.4rem 0 0' }, c.title), o && h('a', { href: '#/u/' + o.username, onclick: () => sheet.close() }, '@' + o.username),
        h('p', { class: 'small muted' }, c.iFollow && c.followsMe ? 'You follow each other' : c.iFollow ? 'You follow them · they don’t follow you' : c.followsMe ? 'They follow you' : 'You don’t follow each other')),
      h('div', { class: 'card', style: 'margin:.6rem 0' }, muteRow),
      h('div', { class: 'actlist' },
        o && (c.blockedByMe ? h('button', { class: 'actrow', onclick: async () => { await api('/blocks/' + o.id, { method: 'DELETE' }); sheet.close(); await refreshConv(); toast('Unblocked'); } }, `Unblock ${c.title}`)
          : h('button', { class: 'actrow danger', onclick: () => { sheet.close(); blockFlow(o, refreshConv); } }, `Block ${c.title}`)),
        o && h('button', { class: 'actrow danger', onclick: () => { sheet.close(); reportFlow({ userId: o.id, conversationId: id, name: c.title }); } }, 'Report'),
        h('button', { class: 'actrow danger', onclick: async () => { if (!confirm('Delete this conversation for you? The other person keeps their copy.')) return; await api('/messages/c/' + id, { method: 'DELETE' }); sheet.close(); go('#/messages'); } }, 'Delete conversation')));
      return;
    }
    const admin = c.me && c.me.role === 'admin';
    const top = h('div', { class: 'center' }, convAvatar(c, 72), h('h2', { style: 'margin:.4rem 0 0' }, c.title),
      c.topic ? h('a', { class: 'chip accent', href: '#/cat/' + c.topic.categorySlug, onclick: () => sheet.close() }, c.topic.name) : null,
      h('p', { class: 'small muted' }, c.isPublic ? 'Public: listed on its topic page; anyone can choose to join.' : 'Private: only people added by members.'));
    body.append(top);
    if (admin) {
      const name = h('input', { value: c.name || '', maxlength: '60', 'aria-label': 'Group name', placeholder: 'Group name' });
      const emo = h('input', { value: c.emoji || '', maxlength: '8', 'aria-label': 'Group emoji', placeholder: '💬', style: 'width:5rem' });
      const cats = (await api('/categories')).categories;
      const topic = h('select', { 'aria-label': 'Topic' }, h('option', { value: '' }, 'No topic'), cats.map((x) => h('option', { value: x.id, selected: c.topic && (c.topic.id === x.id) }, x.name)), c.topic && c.topic.kind === 'subject' ? h('option', { value: c.topic.id, selected: true }, c.topic.name) : null);
      const pub = h('input', { type: 'checkbox', checked: c.isPublic });
      const photo = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/gif,image/webp', class: 'hidden', 'aria-label': 'Group photo' });
      photo.addEventListener('change', async () => { if (!photo.files[0]) return; const f = new FormData(); f.set('media', photo.files[0]); try { const r = await api(`/messages/groups/${id}/photo`, { method: 'POST', form: f }); S.conv = r.conversation; sheet.close(); paintAll(); toast('Group photo updated'); } catch (e) { toast(e.message); } });
      body.append(h('div', { class: 'card', style: 'margin:.6rem 0' },
        h('div', { class: 'row' }, emo, name), h('div', { style: 'height:.5rem' }), topic,
        h('label', { class: 'checkrow' }, pub, h('span', {}, 'Public on the topic page')),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn small accent', onclick: async () => { try { const r = await api('/messages/groups/' + id, { method: 'PATCH', body: { name: name.value, emoji: emo.value, topicId: topic.value ? Number(topic.value) : null, isPublic: pub.checked } }); S.conv = r.conversation; sheet.close(); await loadLatest(); paintAll(); toast('Saved'); } catch (e) { toast(e.message); } } }, 'Save'),
          h('button', { class: 'btn small ghost', onclick: () => photo.click() }, 'Change photo'), photo)));
    }
    body.append(h('div', { class: 'card', style: 'margin:.6rem 0' }, muteRow));
    const members = h('div', { class: 'list' }, c.members.map((m) => h('div', { class: 'item' },
      h('div', { class: 'avatar' }, initial(m.displayName)),
      h('div', { class: 'grow' }, m.isMe ? h('div', { class: 't' }, 'You') : h('a', { class: 't', href: '#/u/' + m.username, onclick: () => sheet.close() }, m.displayName), h('div', { class: 's' }, '@' + m.username + (m.role === 'admin' ? ' · Admin' : ''))),
      admin && !m.isMe ? h('button', { class: 'btn small danger', onclick: async () => { if (!confirm(`Remove ${m.displayName} from the group?`)) return; try { const r = await api(`/messages/groups/${id}/members/${m.id}`, { method: 'DELETE' }); S.conv = r.conversation; sheet.close(); await loadLatest(); paintAll(); } catch (e) { toast(e.message); } } }, 'Remove') : null)));
    body.append(sectionHead(`${c.members.length} ${c.members.length === 1 ? 'person' : 'people'}`, c.me && c.me.status === 'active' ? h('button', { class: 'btn small accent', onclick: () => { sheet.close(); addPeople(); } }, '+ Add people') : null), members,
      h('div', { class: 'actlist', style: 'margin-top:1rem' },
        h('button', { class: 'actrow danger', onclick: () => { sheet.close(); reportFlow({ conversationId: id, name: c.title }); } }, 'Report group'),
        c.me && c.me.status === 'active' ? h('button', { class: 'actrow danger', onclick: async () => { if (!confirm('Leave this group?')) return; await api(`/messages/groups/${id}/leave`, { method: 'POST' }); sheet.close(); toast('You left the group'); go('#/messages'); } }, 'Leave group') : null));
  }
  async function addPeople() {
    const body = h('div', {}, loading());
    const sheet = modal('Add people', body);
    try {
      const r = await api('/messages/contacts');
      const inGroup = new Set(S.conv.members.map((m) => m.id));
      const cands = r.contacts.filter((u) => !inGroup.has(u.id));
      const picked = new Set();
      if (!cands.length) { body.replaceChildren(h('div', { class: 'empty small' }, 'Everyone you follow (or who follows you) is already here.')); return; }
      body.replaceChildren(h('p', { class: 'small muted' }, 'People you follow or who follow you. They’ll only see messages from after they join.'),
        h('div', { class: 'list' }, cands.map((u) => h('label', { class: 'item checkitem' }, h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? picked.add(u.id) : picked.delete(u.id)) }), h('div', { class: 'avatar' }, initial(u.displayName)), h('div', { class: 'grow' }, h('div', { class: 't' }, u.displayName), h('div', { class: 's' }, '@' + u.username))))),
        h('div', { style: 'height:.7rem' }),
        h('button', { class: 'btn accent block', onclick: async () => { if (!picked.size) return toast('Pick at least one person'); try { const x = await api(`/messages/groups/${id}/members`, { method: 'POST', body: { userIds: [...picked] } }); S.conv = x.conversation; sheet.close(); await loadLatest(); paintAll(); } catch (e) { toast(e.message); } } }, 'Add'));
    } catch (e) { body.replaceChildren(errBox(e)); }
  }

  // ---------- realtime hookup ----------
  socLive(view, (type, d) => {
    if (type === 'poll') { loadLatest(); refreshConv().catch(() => {}); return; }
    if (!d || d.conversationId !== id) {
      if (type === 'message') { const b = $('#chat-back-badge'); if (b) b.classList.remove('hidden'); }
      return;
    }
    if (type === 'message') { if (d.from && S.typing.has(d.from)) S.typing.delete(d.from); loadLatest(); refreshConv().catch(() => {}); }
    else if (type === 'reaction') loadLatest();
    else if (type === 'receipt') refreshConv().then(paintThread).catch(() => {});
    else if (type === 'conversation') { if (d.left) { toast('You were removed from this group.'); refreshConv().then(paintThread).catch(() => go('#/messages')); } }
    else if (type === 'typing') {
      if (d.on) S.typing.set(d.user.id, { name: d.user.name, until: Date.now() + 6000 }); else S.typing.delete(d.user.id);
      paintThread();
    }
  });
  const typingSweep = setInterval(() => {
    if (!document.body.contains(view)) return clearInterval(typingSweep);
    let changed = false; for (const [k, v] of S.typing) if (v.until < Date.now()) { S.typing.delete(k); changed = true; }
    if (changed) paintThread();
  }, 1500);

  try { await refreshConv(); await loadLatest(); toBottom(); }
  catch (e) { view.replaceChildren(h('p', { class: 'small' }, h('a', { href: '#/messages' }, '← Messages')), errBox(e)); }
}

// ---------- block / report ----------
function blockFlow(user, done) {
  if (!user) return;
  const body = h('div', {},
    h('p', {}, `Block ${user.displayName}? Neither of you will be able to message the other, and you won’t see their messages in groups. They aren’t told.`),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn danger', onclick: async () => { try { await api('/blocks', { method: 'POST', body: { userId: user.id } }); m.close(); toast(`Blocked ${user.displayName}`); if (done) done(); } catch (e) { toast(e.message); } } }, 'Block'),
      h('button', { class: 'btn ghost', onclick: () => m.close() }, 'Cancel')));
  const m = modal('Block', body);
}
function reportFlow({ messageId, userId, conversationId, name }) {
  const reasons = ['Spam', 'Harassment or bullying', 'Hate or violence', 'Scam or fraud', 'Nudity or sexual content', 'Something else'];
  let reason = reasons[0];
  const extra = h('textarea', { placeholder: 'Anything else we should know? (optional)', maxlength: '400', 'aria-label': 'Details' });
  const blk = h('input', { type: 'checkbox', checked: !!userId });
  const body = h('div', {},
    h('p', { class: 'small muted' }, messageId ? 'We’ll review this message. A copy is kept for review even if it’s deleted.' : `Tell us what’s wrong with ${name}.`),
    h('div', { class: 'list' }, reasons.map((r, i) => h('label', { class: 'item checkitem' }, h('input', { type: 'radio', name: 'rr', checked: i === 0, onchange: () => (reason = r) }), h('span', {}, r)))),
    h('div', { style: 'height:.5rem' }), extra,
    userId ? h('label', { class: 'checkrow' }, blk, h('span', {}, `Also block ${name}`)) : null,
    h('button', { class: 'btn danger block', onclick: async () => {
      try { await api('/reports', { method: 'POST', body: { messageId, userId, conversationId, reason: reason + (extra.value.trim() ? ': ' + extra.value.trim() : ''), block: !!(userId && blk.checked) } }); m.close(); toast('Thanks. We’ll take a look.'); if (userId && blk.checked) render(); } catch (e) { toast(e.message); }
    } }, 'Send report'));
  const m = modal('Report', body);
}

// ---------- topic page entry points ----------
function topicSocialBar(cat) {
  const groups = h('div', { id: 'topic-groups' }, loading());
  const box = h('div', { class: 'topicbar card' },
    h('div', { class: 'row wrap', style: 'gap:.4rem' },
      h('button', { class: 'btn small ghost', onclick: () => groups.scrollIntoView({ behavior: 'smooth' }) }, h('span', { class: 'emo-tint', 'aria-hidden': 'true' }, '💬'), ' Groups'),
      h('a', { class: 'btn small accent', href: '#/poll/' + cat.slug }, h('span', { class: 'emo-tint', 'aria-hidden': 'true' }, '🏆'), ' This week’s poll'),
      h('a', { class: 'btn small ghost', href: '#/predict?topic=' + cat.slug }, h('span', { class: 'emo-tint', 'aria-hidden': 'true' }, '📈'), ' Predict')),
    h('div', { class: 'small muted', style: 'margin-top:.4rem' }, 'Talk about it, vote on the best of the week, or predict whether it’s in. None of this changes your feed.'));
  (async () => {
    try {
      const r = await api('/messages/groups/public?category=' + encodeURIComponent(cat.slug));
      groups.replaceChildren(sectionHead('Public groups', h('a', { class: 'small', href: '#/messages/new-group?topic=' + cat.slug }, '+ Start one')),
        r.groups.length ? h('div', { class: 'list' }, r.groups.map((g) => h('div', { class: 'item' },
          g.photo ? h('img', { class: 'cav', src: g.photo, alt: '', style: 'width:40px;height:40px' }) : h('div', { class: 'cav group', style: 'width:40px;height:40px;font-size:18px' }, g.emoji || initial(g.name)),
          h('div', { class: 'grow' }, h('div', { class: 't' }, g.name), h('div', { class: 's' }, `${g.members} ${g.members === 1 ? 'member' : 'members'} · ${g.topic}`)),
          g.joined ? h('a', { class: 'btn small ghost', href: '#/messages/' + g.id }, 'Open') : h('button', { class: 'btn small accent', onclick: async () => { try { await api(`/messages/groups/${g.id}/join`, { method: 'POST' }); go('#/messages/' + g.id); } catch (e) { toast(e.message); } } }, 'Join'))))
          : h('div', { class: 'empty small' }, `No public groups for ${cat.name} yet. Start one and people who care about it can choose to join.`));
    } catch (e) { groups.replaceChildren(errBox(e)); }
  })();
  return [box, groups];
}
