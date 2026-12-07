// Social layer API tests (messages, groups, blocks, predictions, polls). Run: node test/social.test.js
// Spawns its own server on a throwaway Postgres; all users/messages here exist only in that temp DB.
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sharp = require('sharp');
const { Client: PgClient } = require('pg');
const devpg = require('../tools/dev-postgres');

let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-social-test-'));
let BASE;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e.stack.split('\n').slice(0, 3).join('\n     ')); } }

class Client {
  constructor(name) { this.name = name; this.cookie = ''; }
  async req(method, url, body, { form } = {}) {
    const h = {}; if (this.cookie) h.cookie = this.cookie;
    let b; if (form) b = form; else if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    let j = null; try { j = await r.json(); } catch { /* */ }
    return { status: r.status, body: j };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b === undefined ? {} : b); } put(u, b) { return this.req('PUT', u, b); } patch(u, b) { return this.req('PATCH', u, b); } del(u, b) { return this.req('DELETE', u, b); }
}
const ok = (r, msg) => { assert.ok(r.status === 200, `${msg || ''} expected 200, got ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const code = (r, c, msg) => assert.equal(r.status, c, `${msg || ''} ${JSON.stringify(r.body)}`);
async function signup(c, username) {
  const r = await c.post('/api/auth/signup', { acceptConduct: true, username, email: username + '@example.test', password: 'password123', displayName: username[0].toUpperCase() + username.slice(1) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  ok(await c.put('/api/me', { onboarded: true }));
  return r.body.user;
}
const follow = async (c, id) => ok(await c.post('/api/follows', { type: 'user', id }), 'follow');
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

(async () => {
  let DB_URL = process.env.TEST_DATABASE_URL; let ownPg = false;
  if (!DB_URL) { const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb(); DB_URL = pg.url; ownPg = true; }
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ PORT, DATABASE_URL: DB_URL, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '1', SOURCES_FETCH_DISABLED: '1', SESSION_SECRET: 'test-secret-test-secret', SUPABASE_URL: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  let up = false;
  for (let i = 0; i < 200 && !up; i++) { try { up = (await fetch(BASE + '/healthz')).ok; } catch { /* wait */ } if (!up) await new Promise((r) => setTimeout(r, 150)); }
  if (!up) { console.log('Server did not start:\n' + slog); srv.kill(); if (ownPg) devpg.stop(TMP + '/pg'); process.exit(1); }
  await new Promise((r) => setTimeout(r, 2000)); // let the startup weekly-resolution pass finish first
  const pg = new PgClient({ connectionString: DB_URL }); await pg.connect();
  const q = async (sql, params) => (await pg.query(sql, params)).rows;
  try {
    const A = new Client('ann'), B = new Client('ben'), C = new Client('cat'), D = new Client('dee'), anon = new Client('anon');
    console.log('Access');
    await t('new endpoints require sign-in', async () => {
      for (const u of ['/api/messages/conversations', '/api/messages/unread', '/api/messages/contacts', '/api/messages/c/1', '/api/predictions', '/api/polls', '/api/polls/food', '/api/blocks']) code(await anon.get(u), 401, u);
      code(await anon.post('/api/messages/dm', { userId: 1 }), 401);
      code(await anon.post('/api/predictions', { topic: 'food', stake: 1 }), 401);
    });
    const ua = await signup(A, 'ann'); const ub = await signup(B, 'ben'); const uc = await signup(C, 'cat'); const ud = await signup(D, 'dee');
    await follow(A, ub.id); // ann follows ben; ben does NOT follow ann
    await follow(D, ua.id); // dee follows ann (so ann can add dee to groups, but not DM dee)

    console.log('Direct messages');
    let dm; let m1;
    await t("can't DM someone you don't follow", async () => {
      code(await A.post('/api/messages/dm', { userId: uc.id }), 403);
      code(await C.post('/api/messages/dm', { userId: ua.id }), 403);
      code(await A.post('/api/messages/dm', { userId: ud.id }), 403, 'dee follows ann, but ann does not follow dee');
      code(await A.post('/api/messages/dm', { userId: ua.id }), 400, 'not yourself');
    });
    await t('DM to a non-follower lands in their Message Requests', async () => {
      dm = ok(await A.post('/api/messages/dm', { userId: ub.id })).conversation;
      assert.equal(dm.kind, 'dm'); assert.equal(dm.other.username, 'ben'); assert.equal(dm.canSend, true);
      assert.equal(ok(await A.post('/api/messages/dm', { userId: ub.id })).conversation.id, dm.id, 'one DM per pair');
      m1 = ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'Hi Ben! Loved your bread post.' })).message;
      const inbox = ok(await B.get('/api/messages/conversations'));
      assert.equal(inbox.conversations.length, 0, 'not in the main inbox');
      const reqs = ok(await B.get('/api/messages/conversations?box=requests'));
      assert.equal(reqs.conversations.length, 1); assert.equal(reqs.conversations[0].last.text, 'Hi Ben! Loved your bread post.');
      assert.equal(reqs.counts.requests, 1); assert.equal(reqs.counts.unread, 0, 'requests do not count toward the unread badge');
      assert.equal(ok(await A.get('/api/messages/conversations')).conversations.length, 1, 'sender sees it in their inbox');
    });
    await t('requests do not send read receipts until accepted', async () => {
      ok(await B.post(`/api/messages/c/${dm.id}/read`, {}));
      const c = ok(await A.get(`/api/messages/c/${dm.id}`)).conversation;
      assert.equal(c.members.find((m) => m.username === 'ben').lastRead, 0);
      code(await B.post(`/api/messages/m/${m1.id}/react`, { kind: 'heart' }), 403, 'no tapbacks before accepting');
    });
    await t('outsiders cannot read or post in a conversation', async () => {
      code(await C.get(`/api/messages/c/${dm.id}/messages`), 404);
      code(await C.get(`/api/messages/c/${dm.id}`), 404);
      code(await C.post(`/api/messages/c/${dm.id}/messages`, { body: 'sneaky' }), 404);
      code(await C.post(`/api/messages/m/${m1.id}/react`, { kind: 'heart' }), 404);
      code(await C.del(`/api/messages/m/${m1.id}`), 404);
    });
    await t('the recipient can reply to a request (and replying accepts it)', async () => {
      assert.equal(ok(await B.post('/api/messages/dm', { userId: ua.id })).conversation.id, dm.id, 'ben can open the existing DM even though he does not follow ann');
      ok(await B.post(`/api/messages/c/${dm.id}/messages`, { body: 'Thanks Ann!', replyTo: m1.id }));
      const c = ok(await B.get(`/api/messages/c/${dm.id}`)).conversation;
      assert.equal(c.me.status, 'active');
      assert.equal(ok(await B.get('/api/messages/conversations')).conversations.length, 1);
    });
    await t('delivered and read receipts', async () => {
      const m = ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'Are you baking this weekend?' })).message;
      let ben = ok(await A.get(`/api/messages/c/${dm.id}`)).conversation.members.find((x) => x.username === 'ben');
      assert.ok(ben.lastDelivered < m.id, 'not delivered while ben is away'); assert.ok(ben.lastRead < m.id);
      const u = ok(await B.get('/api/messages/unread')); assert.equal(u.unread, 1);
      ben = ok(await A.get(`/api/messages/c/${dm.id}`)).conversation.members.find((x) => x.username === 'ben');
      assert.ok(ben.lastDelivered >= m.id, 'delivered once ben\'s app checked in'); assert.ok(ben.lastRead < m.id, 'but not read yet');
      const r = ok(await B.post(`/api/messages/c/${dm.id}/read`, { upTo: m.id })); assert.equal(r.unread, 0);
      ben = ok(await A.get(`/api/messages/c/${dm.id}`)).conversation.members.find((x) => x.username === 'ben');
      assert.ok(ben.lastRead >= m.id); assert.ok(ben.lastReadAt);
    });
    await t('tapback reactions: one per person, changeable, removable', async () => {
      code(await B.post(`/api/messages/m/${m1.id}/react`, { kind: 'love' }), 400);
      ok(await B.post(`/api/messages/m/${m1.id}/react`, { kind: 'heart' }));
      ok(await B.post(`/api/messages/m/${m1.id}/react`, { kind: 'haha' }));
      ok(await A.post(`/api/messages/m/${m1.id}/react`, { kind: 'emphasis' }));
      let msgs = ok(await A.get(`/api/messages/c/${dm.id}/messages`)).messages;
      let r = msgs.find((x) => x.id === m1.id).reactions;
      assert.equal(r.length, 2); assert.deepEqual(r.map((x) => x.kind).sort(), ['emphasis', 'haha']);
      ok(await B.del(`/api/messages/m/${m1.id}/react`));
      msgs = ok(await A.get(`/api/messages/c/${dm.id}/messages`)).messages;
      r = msgs.find((x) => x.id === m1.id).reactions; assert.equal(r.length, 1); assert.equal(r[0].kind, 'emphasis');
      for (const k of ['heart', 'like', 'dislike', 'haha', 'emphasis', 'question']) ok(await B.post(`/api/messages/m/${m1.id}/react`, { kind: k }), k);
    });
    await t('reply-to threads stay inside the conversation', async () => {
      const msgs = ok(await A.get(`/api/messages/c/${dm.id}/messages`)).messages;
      const reply = msgs.find((x) => x.body === 'Thanks Ann!');
      assert.equal(reply.replyTo.id, m1.id); assert.equal(reply.replyTo.text, 'Hi Ben! Loved your bread post.');
      assert.equal(msgs.find((x) => x.id === m1.id).replyCount, 1);
      const thread = ok(await A.get(`/api/messages/c/${dm.id}/messages?thread=${m1.id}`)).messages;
      assert.deepEqual(thread.map((x) => x.id).sort((a, b) => a - b), [m1.id, reply.id]);
      // a message id from another conversation can't be used as reply target
      await follow(C, ua.id); await follow(A, uc.id);
      const other = ok(await A.post('/api/messages/dm', { userId: uc.id })).conversation;
      code(await A.post(`/api/messages/c/${other.id}/messages`, { body: 'x', replyTo: m1.id }), 400);
    });
    await t('delete for me hides only for me', async () => {
      const m = ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'oops typo' })).message;
      ok(await A.del(`/api/messages/m/${m.id}`));
      assert.ok(!ok(await A.get(`/api/messages/c/${dm.id}/messages`)).messages.some((x) => x.id === m.id));
      assert.ok(ok(await B.get(`/api/messages/c/${dm.id}/messages`)).messages.some((x) => x.id === m.id));
    });
    await t('validation: empty and too-long messages', async () => {
      code(await A.post(`/api/messages/c/${dm.id}/messages`, { body: '   ' }), 400);
      code(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'x'.repeat(2001) }), 400);
    });
    await t('photo messages go through the upload pipeline', async () => {
      const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#6a6d86' } }).png().toBuffer();
      const f = new FormData(); f.set('body', 'look'); f.set('media', new Blob([png], { type: 'image/png' }), 'x.png');
      const m = ok(await A.req('POST', `/api/messages/c/${dm.id}/messages`, undefined, { form: f })).message;
      assert.equal(m.kind, 'image'); assert.ok(m.media.url.startsWith('/uploads/'));
      const r = await fetch(BASE + m.media.url, { headers: { cookie: B.cookie } }); assert.equal(r.status, 200);
      const bad = new FormData(); bad.set('media', new Blob([Buffer.from('not an image')], { type: 'image/png' }), 'x.png');
      code(await A.req('POST', `/api/messages/c/${dm.id}/messages`, undefined, { form: bad }), 400);
    });
    await t('typing indicator reaches the other person', async () => {
      ok(await A.post(`/api/messages/c/${dm.id}/typing`, { on: true }));
      const r = ok(await B.get(`/api/messages/c/${dm.id}/messages`));
      assert.equal(r.typing.length, 1); assert.equal(r.typing[0].name, 'Ann');
      ok(await A.post(`/api/messages/c/${dm.id}/typing`, { on: false }));
      assert.equal(ok(await B.get(`/api/messages/c/${dm.id}/messages`)).typing.length, 0);
    });
    await t('realtime stream (SSE) pushes new messages', async () => {
      const ctrl = new AbortController();
      const r = await fetch(BASE + '/api/messages/stream', { headers: { cookie: B.cookie }, signal: ctrl.signal });
      assert.equal(r.headers.get('content-type').split(';')[0], 'text/event-stream');
      const reader = r.body.getReader(); let buf = '';
      const got = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) return false; buf += Buffer.from(value).toString(); if (/event: message\ndata: .*"conversationId":/.test(buf)) return true; } })();
      await new Promise((res) => setTimeout(res, 200));
      const m = ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'live!' })).message;
      const yes = await Promise.race([got, new Promise((res) => setTimeout(() => res(false), 4000))]);
      ctrl.abort();
      assert.ok(yes, 'got a message event: ' + buf);
      const ben = ok(await A.get(`/api/messages/c/${dm.id}`)).conversation.members.find((x) => x.username === 'ben');
      assert.ok(ben.lastDelivered >= m.id, 'delivered instantly to an open app');
    });
    await t('mute keeps messages out of the unread badge', async () => {
      ok(await B.post(`/api/messages/c/${dm.id}/mute`, { muted: true }));
      ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'muted msg' }));
      assert.equal(ok(await B.get('/api/messages/unread')).unread, 0);
      const row = ok(await B.get('/api/messages/conversations')).conversations[0]; assert.equal(row.muted, true); assert.ok(row.unread >= 1);
      ok(await B.post(`/api/messages/c/${dm.id}/mute`, { muted: false }));
      assert.ok(ok(await B.get('/api/messages/unread')).unread >= 1);
    });
    await t('blocked users cannot message (either direction) until unblocked', async () => {
      ok(await B.post('/api/blocks', { userId: ua.id }));
      code(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'hello?' }), 403);
      code(await B.post(`/api/messages/c/${dm.id}/messages`, { body: 'hi' }), 403, 'blocker cannot send either');
      code(await A.post('/api/messages/dm', { userId: ub.id }), 403);
      assert.equal(ok(await A.get(`/api/messages/c/${dm.id}`)).conversation.canSend, false);
      assert.ok(ok(await B.get('/api/blocks')).blocked.some((u) => u.username === 'ann'));
      ok(await B.del(`/api/blocks/${ua.id}`));
      ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'back again' }));
    });
    await t('report a message (snapshot kept) and optionally block', async () => {
      const m = ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'report me' })).message;
      code(await B.post('/api/reports', { messageId: m.id }), 400, 'needs a reason');
      code(await C.post('/api/reports', { messageId: m.id, reason: 'spam' }), 404, 'cannot report messages you cannot see');
      code(await B.post('/api/reports', { userId: 999999, reason: 'spam' }), 404, 'unknown user');
      const r = ok(await B.post('/api/reports', { messageId: m.id, reason: 'Spam', block: true })); assert.equal(r.blocked, true);
      const rows = await q('SELECT * FROM reports WHERE message_id = $1', [m.id]); assert.equal(rows[0].message_body, 'report me'); assert.equal(rows[0].target_user_id, ua.id);
      ok(await B.del(`/api/blocks/${ua.id}`));
    });
    await t('decline a request: hidden until a new message arrives', async () => {
      const E = new Client('eve'); const ue = await signup(E, 'eve'); await follow(E, uc.id);
      const c = ok(await E.post('/api/messages/dm', { userId: uc.id })).conversation;
      ok(await E.post(`/api/messages/c/${c.id}/messages`, { body: 'hey cat' }));
      assert.equal(ok(await C.get('/api/messages/conversations?box=requests')).conversations.length, 1);
      ok(await C.post(`/api/messages/c/${c.id}/decline`));
      assert.equal(ok(await C.get('/api/messages/conversations?box=requests')).conversations.length, 0);
      ok(await C.post('/api/blocks', { userId: ue.id }));
      code(await E.post(`/api/messages/c/${c.id}/messages`, { body: 'again' }), 403);
    });

    console.log('Group chats');
    let g;
    await t('create a group only with people you follow or who follow you', async () => {
      const E = (await q("SELECT id FROM users WHERE username='eve'"))[0].id;
      code(await A.post('/api/messages/groups', { name: 'Bakers', memberIds: [ub.id, E] }), 403, 'ann and eve are not connected');
      code(await A.post('/api/messages/groups', { name: 'Bakers', memberIds: [] }), 400);
      code(await A.post('/api/messages/groups', { name: 'Bakers', memberIds: [ub.id], isPublic: true }), 400, 'public needs a topic');
      const food = (await q("SELECT id FROM interests WHERE kind='category' AND slug='food'"))[0].id;
      g = ok(await A.post('/api/messages/groups', { name: 'Bakers', emoji: '🍞', topicId: food, memberIds: [ub.id, ud.id] })).conversation;
      assert.equal(g.kind, 'group'); assert.equal(g.title, 'Bakers'); assert.equal(g.me.role, 'admin'); assert.equal(g.members.length, 3); assert.equal(g.topic.categorySlug, 'food');
    });
    await t('only members see group messages', async () => {
      ok(await B.post(`/api/messages/c/${g.id}/messages`, { body: 'Sourdough starter tips?' }));
      const msgs = ok(await D.get(`/api/messages/c/${g.id}/messages`)).messages;
      assert.ok(msgs.some((m) => m.body === 'Sourdough starter tips?')); assert.ok(msgs.some((m) => m.kind === 'system'));
      code(await C.get(`/api/messages/c/${g.id}/messages`), 404);
      code(await C.post(`/api/messages/c/${g.id}/messages`, { body: 'let me in' }), 404);
      code(await C.post(`/api/messages/groups/${g.id}/join`), 404, 'private groups cannot be joined');
    });
    await t('admin-only removal; removed members lose access; new members start fresh', async () => {
      code(await B.del(`/api/messages/groups/${g.id}/members/${ud.id}`), 403);
      code(await B.patch(`/api/messages/groups/${g.id}`, { name: 'Mine now' }), 403);
      ok(await A.del(`/api/messages/groups/${g.id}/members/${ud.id}`));
      code(await D.get(`/api/messages/c/${g.id}/messages`), 404);
      code(await D.post(`/api/messages/c/${g.id}/messages`, { body: 'still here?' }), 404);
      ok(await A.post(`/api/messages/c/${g.id}/messages`, { body: 'secret before cat joins' }));
      code(await B.post(`/api/messages/groups/${g.id}/members`, { userIds: [uc.id] }), 403, 'ben is not connected to cat');
      ok(await A.post(`/api/messages/groups/${g.id}/members`, { userIds: [uc.id] }));
      const seen = ok(await C.get(`/api/messages/c/${g.id}/messages`)).messages;
      assert.ok(!seen.some((m) => m.body === 'secret before cat joins'), 'no history from before joining');
      assert.ok(seen.some((m) => m.kind === 'system' && /added Cat/.test(m.body)));
    });
    await t('blocked people are filtered out of your group view', async () => {
      ok(await C.post('/api/blocks', { userId: ub.id }));
      ok(await B.post(`/api/messages/c/${g.id}/messages`, { body: 'from ben' }));
      assert.ok(!ok(await C.get(`/api/messages/c/${g.id}/messages`)).messages.some((m) => m.body === 'from ben'));
      ok(await C.del(`/api/blocks/${ub.id}`));
    });
    await t('leaving hands admin to the next member', async () => {
      ok(await A.post(`/api/messages/groups/${g.id}/leave`));
      code(await A.get(`/api/messages/c/${g.id}/messages`), 404);
      const c = ok(await B.get(`/api/messages/c/${g.id}`)).conversation;
      assert.equal(c.members.find((m) => m.username === 'ben').role, 'admin');
      assert.ok(!c.members.some((m) => m.username === 'ann'));
    });
    await t('public topic groups: listed on the topic, join is opt-in', async () => {
      const food = (await q("SELECT id FROM interests WHERE kind='category' AND slug='food'"))[0].id;
      const pub = ok(await A.post('/api/messages/groups', { name: 'Food Talk', emoji: '🍜', topicId: food, isPublic: true, memberIds: [] })).conversation;
      const list = ok(await D.get('/api/messages/groups/public?category=food')).groups;
      assert.ok(list.some((x) => x.id === pub.id && !x.joined));
      assert.equal(ok(await D.get('/api/messages/groups/public?category=travel')).groups.length, 0);
      code(await D.get(`/api/messages/c/${pub.id}/messages`), 404, 'not a member until joining');
      ok(await D.post(`/api/messages/groups/${pub.id}/join`));
      ok(await D.post(`/api/messages/c/${pub.id}/messages`, { body: 'Hello food people' }));
      assert.ok(ok(await D.get('/api/messages/groups/public?category=food')).groups.find((x) => x.id === pub.id).joined);
      ok(await A.patch(`/api/messages/groups/${pub.id}`, { isPublic: false }));
      assert.ok(!ok(await C.get('/api/messages/groups/public?category=food')).groups.some((x) => x.id === pub.id));
    });

    console.log('Predictions (free points)');
    let info;
    await t('weekly allowance; points can never go negative', async () => {
      info = ok(await A.get('/api/predictions'));
      assert.equal(info.balance, 100); assert.equal(info.topics.length, 10); assert.ok(/3 × new follows/.test(info.formula));
      assert.equal(ok(await A.get('/api/predictions')).balance, 100, 'allowance only once per week');
      code(await A.post('/api/predictions', { topic: 'food', stake: 101 }), 400);
      for (const s of [0, -5, 1.5, 'ten', null]) code(await A.post('/api/predictions', { topic: 'food', stake: s }), 400, String(s));
      code(await A.post('/api/predictions', { topic: 'nope', stake: 5 }), 400);
      const rs = await Promise.all([1, 2, 3, 4, 5].map(() => A.post('/api/predictions', { topic: 'food', stake: 40 })));
      const wins = rs.filter((r) => r.status === 200).length;
      assert.equal(wins, 2, 'only two 40-point stakes fit in 100 points, even in parallel');
      const bal = ok(await A.get('/api/predictions')).balance; assert.equal(bal, 20);
      const sum = (await q('SELECT SUM(delta)::int AS s FROM points_ledger WHERE user_id = $1', [ua.id]))[0].s; assert.equal(sum, 20);
      ok(await B.get('/api/predictions')); ok(await B.post('/api/predictions', { topic: 'travel', stake: 50 }));
      ok(await C.get('/api/predictions')); ok(await C.post('/api/predictions', { topic: 'travel', stake: 10 }));
      assert.equal(ok(await A.get('/api/predictions')).topics.find((x) => x.slug === 'food').myStake, 80);
    });
    await t('weekly resolution pays winners 2× from real counts, exactly once', async () => {
      const prev = addDays(info.week.current, -7);
      // Move this test's stakes into last week, and put real activity there: posts + likes in food.
      await q('UPDATE predictions SET week_start = $1', [prev]);
      await q("UPDATE points_ledger SET week_start = $1 WHERE reason = 'stake'", [prev]);
      const f = new FormData(); f.set('body', 'Bread week'); f.set('category', 'food');
      const post = ok(await B.req('POST', '/api/posts', undefined, { form: f })).post;
      ok(await A.post(`/api/posts/${post.id}/like`));
      const inPrev = new Date(new Date(info.week.endsAt).getTime() - 10 * 86400e3).toISOString();
      await q('UPDATE posts SET created_at = $1 WHERE id = $2', [inPrev, post.id]);
      await q('UPDATE likes SET created_at = $1 WHERE post_id = $2', [inPrev, post.id]);
      const r = ok(await A.get('/api/predictions'));
      assert.ok(r.lastResult, 'week resolved on request'); assert.equal(r.lastResult.week, prev);
      const foodId = (await q("SELECT id FROM interests WHERE slug='food' AND kind='category'"))[0].id;
      assert.deepEqual(r.lastResult.winners, [foodId], JSON.stringify({ scores: r.lastResult.scores.filter((s) => s.score), inPrev, prev, week: r.week }));
      const food = r.lastResult.scores.find((s) => s.slug === 'food'); assert.equal(food.posts, 1); assert.equal(food.likes, 1); assert.equal(food.score, 3);
      assert.equal(r.balance, 20 + 160, 'ann staked 80 on food and gets 160 back');
      assert.equal(ok(await B.get('/api/predictions')).balance, 50, 'ben lost his 50 on travel');
      assert.equal(r.lastResult.leaderboard[0].user.username, 'ann'); assert.equal(r.lastResult.leaderboard[0].net, 80);
      // idempotent: resolving again changes nothing
      await q('DELETE FROM points_ledger WHERE id = -1');
      for (let i = 0; i < 3; i++) ok(await C.get('/api/predictions'));
      const payouts = await q("SELECT COUNT(*)::int AS n FROM points_ledger WHERE reason = 'payout'"); assert.equal(payouts[0].n, 2);
      assert.equal((await q('SELECT COUNT(*)::int AS n FROM prediction_weeks'))[0].n, 1);
    });
    await t('a week with no activity at all refunds stakes', async () => {
      const old = addDays(info.week.current, -21);
      const pid = (await q("INSERT INTO predictions (user_id, week_start, category_id, stake) VALUES ($1, $2, (SELECT id FROM interests WHERE slug='news' AND kind='category'), 5) RETURNING id", [ud.id, old]))[0].id;
      await q("INSERT INTO points_ledger (user_id, delta, reason, week_start, ref_id) VALUES ($1, -5, 'stake', $2, $3)", [ud.id, old, pid]);
      const before = ok(await D.get('/api/predictions')).balance;
      const row = (await q('SELECT payout FROM predictions WHERE id = $1', [pid]))[0]; assert.equal(row.payout, 5);
      assert.equal((await q("SELECT COUNT(*)::int AS n FROM points_ledger WHERE ref_id = $1 AND reason = 'refund'", [pid]))[0].n, 1);
      assert.ok(before >= 100);
    });
    await t('there is no way to buy or transfer points', async () => {
      for (const u of ['/api/points', '/api/points/buy', '/api/predictions/buy', '/api/points/transfer']) assert.ok([404, 400].includes((await A.post(u, { amount: 1000 })).status), u);
    });

    console.log('Best of the Week polls');
    let annPost; let nomId;
    await t('nominate real things in the topic; no self-promotion', async () => {
      await follow(B, ua.id);
      const f = new FormData(); f.set('body', 'My best focaccia recipe'); f.set('category', 'food');
      annPost = ok(await A.req('POST', '/api/posts', undefined, { form: f })).post;
      const cands = ok(await B.get('/api/polls/food/candidates')).candidates;
      assert.ok(cands.some((c) => c.type === 'post' && c.id === annPost.id)); assert.ok(cands.some((c) => c.type === 'user' && c.id === ua.id));
      code(await A.post('/api/polls/food/nominate', { type: 'post', id: annPost.id }), 400, 'own post');
      code(await A.post('/api/polls/food/nominate', { type: 'user', id: ua.id }), 400, 'yourself');
      code(await B.post('/api/polls/travel/nominate', { type: 'post', id: annPost.id }), 400, 'post not in that topic');
      code(await B.post('/api/polls/food/nominate', { type: 'post', id: 999999 }), 400);
      nomId = ok(await B.post('/api/polls/food/nominate', { type: 'post', id: annPost.id })).nominationId;
      code(await C.post('/api/polls/food/nominate', { type: 'post', id: annPost.id }), 409, 'already nominated');
    });
    await t('one vote per person per poll; results after voting', async () => {
      let p = ok(await C.get('/api/polls/food'));
      assert.equal(p.showResults, false); assert.equal(p.nominations[0].votes, null); assert.equal(p.totalVotes, null);
      code(await A.post('/api/polls/food/vote', { nominationId: nomId }), 400, 'cannot vote for your own post');
      ok(await C.post('/api/polls/food/vote', { nominationId: nomId }));
      code(await C.post('/api/polls/food/vote', { nominationId: nomId }), 409);
      const both = await Promise.all([D.post('/api/polls/food/vote', { nominationId: nomId }), D.post('/api/polls/food/vote', { nominationId: nomId })]);
      assert.equal(both.filter((r) => r.status === 200).length, 1, 'parallel double vote counted once');
      p = ok(await C.get('/api/polls/food'));
      assert.equal(p.showResults, true); assert.equal(p.myVote, nomId); assert.equal(p.nominations[0].votes, 2); assert.equal(p.totalVotes, 2);
      code(await C.post('/api/polls/travel/vote', { nominationId: nomId }), 404, 'nomination belongs to another poll');
      assert.ok(ok(await C.get('/api/polls')).polls.find((x) => x.slug === 'food').voted);
    });
    await t('nomination limit per person per poll', async () => {
      const subs = [];
      for (const n of ['Focaccia', 'Ramen', 'Tacos', 'Pho']) subs.push(ok(await C.post('/api/subjects', { categorySlug: 'food', name: n })).subject);
      for (const s of subs.slice(0, 3)) ok(await C.post('/api/polls/food/nominate', { type: 'subject', id: s.id }));
      code(await C.post('/api/polls/food/nominate', { type: 'subject', id: subs[3].id }), 400);
    });
    await t('archive shows past winners; Becka only proposes following them', async () => {
      const w = ok(await A.get('/api/predictions')).week.current; const prev = addDays(w, -7);
      await q('UPDATE poll_nominations SET week_start = $1', [prev]); await q('UPDATE poll_votes SET week_start = $1', [prev]);
      const arc = ok(await C.get('/api/polls/food/archive'));
      assert.equal(arc.weeks[0].week, prev); assert.equal(arc.weeks[0].top[0].target.id, annPost.id); assert.equal(arc.weeks[0].top[0].votes, 2);
      const past = ok(await C.get('/api/polls/food?week=' + prev)); assert.equal(past.ended, true); assert.equal(past.showResults, true);
      const F = new Client('fay'); await signup(F, 'fay');
      const before = ok(await F.get('/api/following'));
      const becka = ok(await F.get('/api/becka'));
      const s = becka.suggestions.find((x) => x.key.startsWith('pollwin:'));
      assert.ok(s, 'Becka proposes the poll winner: ' + JSON.stringify(becka.suggestions.map((x) => x.key)));
      assert.equal(s.accept.action, 'follow'); assert.equal(s.accept.id, ua.id); assert.ok(/Best of the Week/.test(s.reason));
      assert.deepEqual(ok(await F.get('/api/following')), before, 'nothing was followed automatically');
      code(await C.post('/api/polls/food/vote', { nominationId: nomId }), 404, 'cannot vote in a past week');
    });
  } finally {
    await pg.end(); srv.kill();
    console.log(`\n${results.pass} passed, ${results.fail} failed`);
    const errs = slog.split('\n').filter((l) => /error|exception/i.test(l));
    if (results.fail || errs.length) console.log('--- server log ---\n' + slog);
    if (ownPg) devpg.stop(TMP + '/pg');
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(results.fail ? 1 : 0);
  }
})();
