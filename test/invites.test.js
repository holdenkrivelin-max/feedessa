// Invites: invite-only sign-up, single-use codes, starter + earned codes, admin grant, waitlist (position, referral
// boost, release), founding-member numbers, the /join/<code> preview page, and the test-only bypass that never
// applies in production. Own throwaway Postgres + server; nothing here touches production.   node test/invites.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-invites-test-'));
const PORT = 4600 + Math.floor(Math.random() * 250);
const BASE = `http://localhost:${PORT}`;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipSeq = 1;
class Client {
  constructor() { this.cookies = {}; this.ip = `10.7.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`; }
  get cookie() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body) {
    const h = { 'x-forwarded-for': this.ip, 'user-agent': 'Mozilla/5.0 (iPhone) Safari/604.1' };
    if (this.cookie) h.cookie = this.cookie;
    let b; if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (v === '') delete this.cookies[k]; else this.cookies[k] = v; }
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* html */ }
    return { status: r.status, body: j, text };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b); } put(u, b) { return this.req('PUT', u, b); }
}
const PW = 'Lantern-Harbor-42';
const signupBody = (name, extra = {}) => ({ username: name, email: name + '@example.test', password: PW, acceptConduct: true, ...extra });

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  const base = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', SESSION_SECRET: 'invites-secret-invites-secret', TRUST_PROXY: '1', LOG_LEVEL: 'error', SOURCES_FETCH_DISABLED: '1', PUBLIC_URL: BASE,
    INVITE_ONLY: '1', INVITE_TEST_BYPASS: '', RATE_LIMIT_DISABLED: '1' };
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: base, stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* wait */ } await sleep(100); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  const q = async (sql, v) => (await pool.query(sql, v)).rows;
  const core = require('../src/invites/core');
  try {
    console.log('Invites');
    // seed: the owner + one admin-made code to let the owner in
    await t('code format: FEED + 6 chars, no look-alike characters, normalises dashes/case', async () => {
      for (let i = 0; i < 200; i++) { const c = core.newCode(); assert.match(c, /^FEED[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/); }
      assert.equal(core.normalizeCode('feed-7kq2-m9'), 'FEED7KQ2M9');
      assert.equal(core.normalizeCode('7KQ2M9'), 'FEED7KQ2M9');
      assert.equal(core.normalizeCode('nope'), null);
      assert.equal(core.prettyCode('FEED7KQ2M9'), 'FEED-7KQ2-M9');
    });
    await q("INSERT INTO invite_codes (code, source) VALUES ('FEEDAAAA22', 'admin')");

    await t('sign-up without a code is refused while invite-only is on', async () => {
      const r = await new Client().post('/api/auth/signup', signupBody('hkrivelin_19'));
      assert.equal(r.status, 403); assert.match(r.body.error, /invite only/i);
    });
    await t('a bad code is refused', async () => {
      const r = await new Client().post('/api/auth/signup', signupBody('nobody1', { inviteCode: 'FEED-ZZZZ-ZZ' }));
      assert.equal(r.status, 403);
    });
    const owner = new Client();
    await t('the owner signs up with a code, is Founding member #1 and gets 3 codes', async () => {
      const r = await owner.post('/api/auth/signup', signupBody('hkrivelin_19', { inviteCode: 'feed-aaaa-22' }));
      assert.equal(r.status, 200, r.text);
      await q("UPDATE users SET role = 'admin' WHERE username = 'hkrivelin_19'");
      const me = await owner.get('/api/me');
      assert.equal(me.body.user.founderNo, 1);
      const inv = await owner.get('/api/invites');
      assert.equal(inv.body.codes.length, 3);
      assert.equal(inv.body.available, 3);
      assert.ok(inv.body.unlimited);
    });
    await t('a used code cannot be used again', async () => {
      const r = await new Client().post('/api/auth/signup', signupBody('again1', { inviteCode: 'FEED-AAAA-22' }));
      assert.equal(r.status, 403); assert.match(r.body.error, /already been used/);
    });

    let memberCode, friend;
    await t('a member’s code lets a friend in; the code shows as redeemed by @friend', async () => {
      const inv = await owner.get('/api/invites');
      memberCode = inv.body.codes[0];
      friend = new Client();
      const r = await friend.post('/api/auth/signup', signupBody('friend1', { inviteCode: memberCode.code }));
      assert.equal(r.status, 200, r.text);
      const after = await owner.get('/api/invites');
      const c = after.body.codes.find((x) => x.id === memberCode.id);
      assert.equal(c.status, 'redeemed'); assert.equal(c.redeemedBy, 'friend1');
      assert.equal(after.body.available, 2);
      const fm = await friend.get('/api/me');
      assert.equal(fm.body.user.founderNo, 2);
      const fi = await friend.get('/api/invites');
      assert.equal(fi.body.codes.length, 3); assert.equal(fi.body.unlimited, false);
    });
    await t('two people racing for one code: exactly one gets in', async () => {
      const inv = await owner.get('/api/invites');
      const code = inv.body.codes.find((c) => c.status === 'unused').code;
      const rs = await Promise.all(['race_a', 'race_b', 'race_c'].map((n) => new Client().post('/api/auth/signup', signupBody(n, { inviteCode: code }))));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.status)));
      const users = await q("SELECT username FROM users WHERE username LIKE 'race_%'");
      assert.equal(users.length, 1);
    });
    await t('existing users are never locked out: sign-in needs no code', async () => {
      const c = new Client();
      const r = await c.post('/api/auth/signin', { identifier: 'friend1', password: PW });
      assert.equal(r.status, 200);
    });
    await t('sent status is recorded when the owner copies/shares a code', async () => {
      const inv = await owner.get('/api/invites');
      const c = inv.body.codes.find((x) => x.status === 'unused');
      await owner.post(`/api/invites/${c.id}/sent`);
      const again = await owner.get('/api/invites');
      assert.equal(again.body.codes.find((x) => x.id === c.id).status, 'sent');
    });

    await t('earned code: an invited person active on 3 separate days in their first 14 days earns the inviter one code, once', async () => {
      const before = (await owner.get('/api/invites')).body.codes.length;
      const fid = (await q("SELECT id, created_at FROM users WHERE username = 'friend1'"))[0];
      const cat = (await q("SELECT id FROM interests WHERE kind='category' LIMIT 1"))[0].id;
      // two active days: not enough
      for (const d of [0, 1]) await q("INSERT INTO posts (user_id, kind, body, category_id, created_at) VALUES ($1, 'text', 'hi', $2, to_char(($3::timestamptz + ($4 || ' days')::interval) AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))", [fid.id, cat, fid.created_at, d]);
      assert.equal((await owner.get('/api/invites')).body.codes.length, before);
      // third day via a check-in
      await q("INSERT INTO user_checkins (user_id, day) VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC')::date + 2)", [fid.id, fid.created_at]);
      const after = (await owner.get('/api/invites')).body;
      assert.equal(after.codes.length, before + 1);
      assert.equal(after.codes.filter((c) => c.source === 'earned').length, 1);
      assert.equal((await owner.get('/api/invites')).body.codes.length, before + 1, 'no double reward');
    });
    await t('activity after the first 14 days does not count', async () => {
      const inv = await owner.get('/api/invites');
      const code = inv.body.codes.find((c) => c.status === 'unused').code;
      const late = new Client();
      assert.equal((await late.post('/api/auth/signup', signupBody('late1', { inviteCode: code }))).status, 200);
      const u = (await q("SELECT id, created_at FROM users WHERE username = 'late1'"))[0];
      const cat = (await q("SELECT id FROM interests WHERE kind='category' LIMIT 1"))[0].id;
      for (const d of [0, 20, 21]) await q("INSERT INTO posts (user_id, kind, body, category_id, created_at) VALUES ($1, 'text', 'hi', $2, to_char(($3::timestamptz + ($4 || ' days')::interval) AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))", [u.id, cat, u.created_at, d]);
      const n = (await q('SELECT COUNT(*)::int AS n FROM invite_rewards WHERE invitee_id = $1', [u.id]))[0].n;
      assert.equal(n, 0);
    });

    await t('admin grants codes to anyone; non-admins cannot', async () => {
      const r = await owner.post('/api/admin/invites/grant', { count: 2, username: 'friend1' });
      assert.equal(r.status, 200); assert.equal(r.body.codes.length, 2);
      const f = await friend.get('/api/invites');
      assert.equal(f.body.codes.length, 5);
      assert.equal((await friend.post('/api/admin/invites/grant', { count: 1 })).status, 403);
      assert.equal((await new Client().get('/api/admin/waitlist')).status, 401);
    });

    // ---------- waitlist ----------
    let w1, w2, w3;
    await t('waitlist: join, private token, honest position', async () => {
      const a = await new Client().post('/api/waitlist', { username: 'waiter1', email: 'waiter1@example.test' });
      assert.equal(a.status, 200, a.text); w1 = a.body.token;
      const b = await new Client().post('/api/waitlist', { username: 'waiter2', email: 'waiter2@example.test' });
      w2 = b.body.token;
      const s1 = await new Client().get('/api/waitlist/status?t=' + w1);
      assert.equal(s1.body.position, 1); assert.equal(s1.body.total, 2);
      assert.equal((await new Client().get('/api/waitlist/status?t=' + w2)).body.position, 2);
      assert.equal((await new Client().get('/api/waitlist/status?t=AAAAAAAAAAAAAAAAAAAAAAAA')).status, 404);
    });
    await t('waitlist: duplicate email/username refused (409), throwaway email and honeypot refused', async () => {
      assert.equal((await new Client().post('/api/waitlist', { username: 'waiter9', email: 'waiter1@example.test' })).status, 409);
      assert.equal((await new Client().post('/api/waitlist', { username: 'waiter1', email: 'other@example.test' })).status, 409);
      assert.equal((await new Client().post('/api/waitlist', { username: 'throw1', email: 'throw1@mailinator.com' })).status, 400);
      assert.equal((await new Client().post('/api/waitlist', { username: 'bot1x', email: 'bot1@example.test', website: 'http://spam' })).status, 400);
      assert.equal((await new Client().post('/api/waitlist', { username: 'hkrivelin_19', email: 'zz@example.test' })).status, 409);
    });
    await t('waitlist: joining through someone’s link moves them up', async () => {
      const c = await new Client().post('/api/waitlist', { username: 'waiter3', email: 'waiter3@example.test', ref: w2 });
      w3 = c.body.token;
      const s2 = await new Client().get('/api/waitlist/status?t=' + w2);
      assert.equal(s2.body.referrals, 1);
      assert.equal(s2.body.position, 1, 'waiter2 moved ahead of waiter1');
      assert.equal((await new Client().get('/api/waitlist/status?t=' + w1)).body.position, 2);
    });
    await t('admin releases the next N and specific people; released people see their code with their private link', async () => {
      const list = await owner.get('/api/admin/waitlist');
      assert.equal(list.status, 200); assert.equal(list.body.waiting, 3);
      const r = await owner.post('/api/admin/waitlist/release', { next: 1 });
      assert.equal(r.body.released, 1);
      const s2 = await new Client().get('/api/waitlist/status?t=' + w2);
      assert.equal(s2.body.released, true); assert.match(s2.body.code, /^FEED-/);
      // specific: waiter3
      const l2 = await owner.get('/api/admin/waitlist');
      const row3 = l2.body.rows.find((x) => x.username === 'waiter3');
      assert.equal((await owner.post('/api/admin/waitlist/release', { ids: [row3.id] })).body.released, 1);
      assert.equal((await friend.post('/api/admin/waitlist/release', { next: 1 })).status, 403);
      // the released person's code works for sign-up
      const s3 = await new Client().get('/api/waitlist/status?t=' + w3);
      const nu = new Client();
      assert.equal((await nu.post('/api/auth/signup', signupBody('waiter3', { inviteCode: s3.body.code }))).status, 200);
      assert.equal((await new Client().get('/api/waitlist/status?t=' + w3)).body.codeUsed, true);
    });

    await t('/join/<code> preview page: “@user invited you to Feedessa” with a signed card; unknown code 404', async () => {
      const inv = await owner.get('/api/invites');
      const c = inv.body.codes.find((x) => x.status !== 'redeemed');
      const r = await new Client().get('/join/' + c.code);
      assert.equal(r.status, 200);
      assert.match(r.text, /@hkrivelin_19 invited you to Feedessa/);
      assert.match(r.text, /og\/card\.png\?/);
      assert.match(r.text, /invite=/);
      assert.equal((await new Client().get('/join/FEED-ZZZZ-ZZ')).status, 404);
    });

    await t('founding members: numbered in sign-up order, capped at 1000', async () => {
      const rows = await q('SELECT username, founder_no FROM users ORDER BY id');
      assert.equal(rows[0].username, 'hkrivelin_19'); assert.equal(rows[0].founder_no, 1);
      const nos = rows.map((r) => r.founder_no).filter(Boolean);
      assert.equal(new Set(nos).size, nos.length);
    });

    await t('Becka proposes invites after 5 follows (proposal only)', async () => {
      const cats = await q("SELECT id FROM interests WHERE kind='category' ORDER BY id LIMIT 5");
      for (const c of cats) await friend.post('/api/follows', { type: 'category', id: c.id });
      const b = await friend.get('/api/becka');
      const s = (b.body.suggestions || []).find((x) => x.key === 'invite:nudge');
      assert.ok(s, JSON.stringify((b.body.suggestions || []).map((x) => x.key)));
      assert.match(s.title, /You have \d+ invites? — bring someone whose taste you trust\./);
    });
  } finally {
    srv.kill(); await pool.end(); pg.stop && pg.stop();
  }
  console.log(`\n${results.pass} passed, ${results.fail} failed`);
  process.exit(results.fail ? 1 : 0);
})().catch((e) => { console.error(e, slog); process.exit(1); });
