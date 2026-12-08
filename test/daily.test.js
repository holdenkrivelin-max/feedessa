// Daily habits: brief + caught-up point, streaks (personal + chat, time-zone aware), today's prompt,
// live daily standings, opt-in "near you" alerts, week in review (+ public permalink and image).
// Own throwaway Postgres + server; every user here exists only in that temp DB.
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-daily-test-'));
let PORT;
let BASE;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipSeq = 1;
class Client {
  constructor() { this.cookie = ''; this.ip = `10.7.0.${ipSeq++}`; }
  async req(method, url, body) {
    const h = { 'x-forwarded-for': this.ip };
    if (this.cookie) h.cookie = this.cookie;
    let b; if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc && /fsid=/.test(sc)) this.cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    if (ct.startsWith('image/')) return { status: r.status, type: ct, bytes: Buffer.from(await r.arrayBuffer()) };
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
    return { status: r.status, body: j, text, type: ct };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b === undefined ? {} : b); } del(u, b) { return this.req('DELETE', u, b); } put(u, b) { return this.req('PUT', u, b); }
}
const ok = (r, msg) => { assert.ok(r.status >= 200 && r.status < 300, (msg || '') + ' ' + r.status + ' ' + (r.text || '')); return r.body; };
const code = (r, c, msg) => assert.equal(r.status, c, (msg || '') + ' ' + (r.text || ''));
async function user(name) {
  const c = new Client();
  const r = await c.post('/api/auth/signup', { acceptConduct: true, username: name, email: name + '@example.invalid', password: 'password-' + name });
  assert.equal(r.status, 200, name + ' signup ' + r.text);
  c.id = r.body.user.id;
  await c.put('/api/me', { onboarded: true, interests: [3] }); // food first
  return c;
}

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  const env = harness.cleanEnv({ PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', VISION_API_KEY: '', BECKA_AI_API_KEY: '', SESSION_SECRET: 'daily-secret-daily-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_KEY: '', SUPABASE_BUCKET: '',
    TRUST_PROXY: '1', LOG_LEVEL: 'error', RATE_LIMIT_DISABLED: '1', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', JOB_POLL_MS: '200' });
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.log = ''; srv.stdout.on('data', (d) => (srv.log += d)); srv.stderr.on('data', (d) => (srv.log += d));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* wait */ } await sleep(100); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  const q = async (sql, v) => (await pool.query(sql, v)).rows;
  try {
    const anon = new Client();
    console.log('Auth');
    await t('every daily route needs a session', async () => {
      for (const [m, u] of [['GET', '/api/daily/brief'], ['POST', '/api/daily/tz'], ['GET', '/api/daily/streaks'], ['GET', '/api/prompts/food'], ['POST', '/api/prompts/food/answers'],
        ['DELETE', '/api/prompts/answers/1'], ['POST', '/api/prompts/answers/1/report'], ['GET', '/api/predictions/daily'], ['GET', '/api/daily/nearby'], ['PUT', '/api/daily/nearby'],
        ['POST', '/api/daily/location'], ['POST', '/api/push/subscribe'], ['DELETE', '/api/push/subscribe'], ['GET', '/api/daily/week'], ['POST', '/api/daily/week/share'],
        ['DELETE', '/api/daily/week/share'], ['GET', '/api/daily/week/image']]) code(await anon.req(m, u, m === 'GET' ? undefined : {}), 401, m + ' ' + u);
    });

    console.log('Live predictions (empty)');
    const A = await user('dana'); const B = await user('ben'); const C = await user('cyd');
    await t('no real activity yet: standings say so instead of showing numbers', async () => {
      const d = ok(await A.get('/api/predictions/daily'));
      assert.equal(d.hasData, false); assert.deepEqual(d.standings, []); assert.equal(d.total, 0);
      assert.ok(d.week.days.length >= 1 && d.week.days[0] === d.week.current);
    });

    console.log('Brief');
    await t('first visit: honest empty brief, check-in counts, browser time zone stored', async () => {
      const b = ok(await A.get('/api/daily/brief?tz=America/Los_Angeles'));
      assert.equal(b.firstVisit, true); assert.equal(b.total, 0); assert.deepEqual(b.groups, []);
      assert.equal(b.tz, 'America/Los_Angeles');
      assert.equal(b.streak.current, 1); assert.equal(b.streak.checkedInToday, true);
      assert.ok(b.prompt && b.prompt.category.slug === 'food' && b.prompt.text.length > 10);
      code(await A.post('/api/daily/tz', { tz: 'Mars/Olympus' }), 400);
      code(await A.post('/api/daily/tz', { tz: "x'; drop table users;--" }), 400);
      ok(await A.post('/api/daily/tz', { tz: 'America/New_York' }));
      assert.equal(ok(await A.get('/api/daily/brief')).tz, 'America/New_York');
    });
    let p1, p2, old;
    await t('since you were last here: only followed sources, newest first, counts per source', async () => {
      ok(await A.post('/api/follows', { type: 'user', id: B.id }));
      old = ok(await B.post('/api/posts', { body: 'old post before the last visit', category: 'food' })).post;
      await q("UPDATE posts SET created_at = to_char((now() - interval '3 hours') AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE id = $1", [old.id]);
      await q("UPDATE user_daily SET last_active_at = now() - interval '2 hours' WHERE user_id = $1", [A.id]);
      p1 = ok(await B.post('/api/posts', { body: 'Fresh sourdough today', category: 'food' })).post;
      p2 = ok(await B.post('/api/posts', { body: 'Second loaf', category: 'food' })).post;
      ok(await C.post('/api/posts', { body: 'not followed by dana', category: 'food' }));
      ok(await A.post('/api/posts', { body: 'my own post is not news to me', category: 'food' }));
      const b = ok(await A.get('/api/daily/brief'));
      assert.equal(b.firstVisit, false);
      assert.equal(b.total, 2, JSON.stringify(b));
      assert.equal(b.groups.length, 1); assert.equal(b.groups[0].type, 'person'); assert.equal(b.groups[0].count, 2); assert.equal(b.groups[0].name, 'ben');
      assert.deepEqual(b.newest.map((n) => n.id), [p2.id, p1.id], 'newest first');
      assert.ok(new Date(b.since) < new Date(p1.createdAt) && new Date(b.since) > new Date(Date.now() - 2.9 * 3600e3), 'caught-up point sits between old and new');
      // reloading within the same visit keeps the same caught-up point
      const again = ok(await A.get('/api/daily/brief'));
      assert.equal(again.since, b.since); assert.equal(again.total, 2);
    });
    await t('Feed Control applies to the brief (hidden topics drop out)', async () => {
      const cat = (await q("SELECT id FROM interests WHERE kind='category' AND slug='food'"))[0];
      ok(await A.post('/api/control/hide', { type: 'category', id: cat.id }));
      assert.equal(ok(await A.get('/api/daily/brief')).total, 0);
      ok(await A.del('/api/control/hide', { type: 'category', id: cat.id }));
    });

    await t('followed public sources show up in the brief (sources feature)', async () => {
      const src = (await q("INSERT INTO sources (slug, name, homepage, feed_url, active, next_fetch_at) VALUES ('daily-test-src','Test Kitchen Journal','https://example.test','https://example.test/feed.xml', true, now() + interval '1 day') RETURNING id"))[0];
      await q("INSERT INTO source_items (source_id, guid, url, title, published_at) VALUES ($1,'g-new','https://example.test/new','A new piece', now() - interval '5 minutes'), ($1,'g-old','https://example.test/old','An older piece', now() - interval '5 hours')", [src.id]);
      ok(await A.post('/api/follows', { type: 'source', id: src.id }));
      const b = ok(await A.get('/api/daily/brief'));
      const g = b.groups.find((x) => x.type === 'source');
      assert.ok(g && g.count === 1 && g.name === 'Test Kitchen Journal', JSON.stringify(b.groups));
      assert.equal(b.items, 1); assert.ok(b.newest.some((n) => n.kind === 'item' && n.title === 'A new piece'));
      ok(await A.del('/api/follows', { type: 'source', id: src.id }));
      await q('DELETE FROM sources WHERE id = $1', [src.id]);
    });

    console.log('Streaks');
    await t('personal streak counts consecutive local days; a gap restarts it', async () => {
      await q("INSERT INTO user_checkins (user_id, day) SELECT $1, (now() AT TIME ZONE 'America/New_York')::date - g FROM generate_series(1,3) g ON CONFLICT DO NOTHING", [A.id]);
      await q("INSERT INTO user_checkins (user_id, day) SELECT $1, (now() AT TIME ZONE 'America/New_York')::date - g FROM generate_series(6,11) g ON CONFLICT DO NOTHING", [A.id]);
      const s = ok(await A.get('/api/daily/streaks'));
      assert.equal(s.personal.current, 4); assert.equal(s.personal.best, 6); assert.equal(s.personal.checkedInToday, true);
      // only yesterday and before: still alive (today isn't over)
      await q("INSERT INTO user_checkins (user_id, day) SELECT $1, (now() AT TIME ZONE 'America/New_York')::date - g FROM generate_series(1,2) g ON CONFLICT DO NOTHING", [C.id]);
      const c = ok(await C.get('/api/daily/streaks'));
      assert.equal(c.personal.current, 2); assert.equal(c.personal.checkedInToday, false);
    });
    await t('chat streak: both people messaging on consecutive days', async () => {
      const dm = ok(await A.post('/api/messages/dm', { userId: B.id })).conversation;
      ok(await A.post(`/api/messages/c/${dm.id}/messages`, { body: 'hi ben' }));
      ok(await B.post(`/api/messages/c/${dm.id}/messages`, { body: 'hi dana' }));
      let s = ok(await A.get('/api/daily/streaks'));
      assert.equal(s.conversations[dm.id], undefined, 'one day is not a streak yet');
      await q("INSERT INTO messages (conversation_id, user_id, body, created_at) VALUES ($1,$2,'y1', to_char((now() - interval '1 day') AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')), ($1,$3,'y2', to_char((now() - interval '1 day') AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))", [dm.id, A.id, B.id]);
      s = ok(await A.get('/api/daily/streaks'));
      assert.equal(s.conversations[dm.id].days, 2); assert.equal(s.conversations[dm.id].today, true);
      const inbox = ok(await A.get('/api/messages/conversations'));
      assert.equal(inbox.conversations.find((c) => c.id === dm.id).streak, 2);
      // one person talking to themselves doesn't count
      await q("INSERT INTO messages (conversation_id, user_id, body, created_at) VALUES ($1,$2,'solo', to_char((now() - interval '2 day') AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))", [dm.id, A.id]);
      assert.equal(ok(await A.get('/api/daily/streaks')).conversations[dm.id].days, 2);
    });

    console.log('Today’s prompt');
    let ansC;
    await t('one real question per topic per day; unknown topic is a 404', async () => {
      const r = ok(await A.get('/api/prompts/food'));
      assert.ok(r.prompt.text.endsWith('?')); assert.match(r.prompt.key, /^food-\d+$/); assert.equal(r.total, 0);
      assert.equal(r.mine, null); assert.deepEqual(r.followed, []); assert.deepEqual(r.everyone, []);
      code(await A.get('/api/prompts/nope'), 404);
      const tech = ok(await A.get('/api/prompts/technology'));
      assert.notEqual(tech.prompt.text, r.prompt.text);
    });
    await t('validation: empty, too long, stale prompt key', async () => {
      code(await A.post('/api/prompts/food/answers', { body: '   ' }), 400);
      code(await A.post('/api/prompts/food/answers', { body: 'x'.repeat(501) }), 400);
      code(await A.post('/api/prompts/food/answers', { body: 'ok', key: 'food-999' }), 409);
      code(await A.post('/api/prompts/food/answers', { body: 12 }), 400);
    });
    await t('answers: people you follow first, then everyone, newest first; answering again edits', async () => {
      ansC = ok(await C.post('/api/prompts/food/answers', { body: 'Cy says: the corner bakery' })).mine;
      ok(await B.post('/api/prompts/food/answers', { body: 'Ben says: my own loaves' }));
      const D = await user('dee');
      ok(await D.post('/api/prompts/food/answers', { body: 'Dee says: pho' }));
      ok(await A.post('/api/prompts/food/answers', { body: 'first try' }));
      const r = ok(await A.post('/api/prompts/food/answers', { body: 'Dana says: dumplings' }));
      assert.equal(r.mine.body, 'Dana says: dumplings');
      assert.deepEqual(r.followed.map((x) => x.user.username), ['ben']);
      assert.deepEqual(r.everyone.map((x) => x.user.username), ['dee', 'cyd'], 'newest first');
      assert.equal(Number((await q('SELECT COUNT(*) AS n FROM prompt_answers WHERE user_id = $1', [A.id]))[0].n), 1, 'one answer per day');
    });
    await t('report hides it for the reporter; delete-own only', async () => {
      code(await A.post(`/api/prompts/answers/${ansC.id}/report`, { reason: 'spam' }), 200);
      assert.ok(!ok(await A.get('/api/prompts/food')).everyone.some((x) => x.id === ansC.id));
      assert.ok(ok(await B.get('/api/prompts/food')).everyone.some((x) => x.id === ansC.id), 'others still see it');
      assert.equal(Number((await q('SELECT COUNT(*) AS n FROM reports WHERE prompt_answer_id = $1', [ansC.id]))[0].n), 1);
      code(await C.post(`/api/prompts/answers/${ansC.id}/report`, {}), 400, 'not your own');
      code(await A.del(`/api/prompts/answers/${ansC.id}`), 404, 'not yours to delete');
      ok(await C.del(`/api/prompts/answers/${ansC.id}`));
      code(await C.del(`/api/prompts/answers/${ansC.id}`), 404);
    });
    await t('blocks hide answers both ways', async () => {
      const D = { id: (await q("SELECT id FROM users WHERE username = 'dee'"))[0].id };
      await q('INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)', [D.id, A.id]);
      assert.ok(!ok(await A.get('/api/prompts/food')).everyone.some((x) => x.user.username === 'dee'));
      await q('DELETE FROM blocks WHERE blocker_id = $1', [D.id]);
    });

    console.log('Live predictions');
    await t('daily standings move with real activity; your picks card', async () => {
      const w = ok(await A.get('/api/predictions/daily')).week.current;
      const food = (await q("SELECT id FROM interests WHERE slug='food' AND kind='category'"))[0].id;
      await q("INSERT INTO predictions (user_id, week_start, category_id, stake) VALUES ($1, $2, $3, 10)", [A.id, w, food]);
      const d = ok(await A.get('/api/predictions/daily'));
      assert.equal(d.hasData, true);
      const f = d.standings.find((x) => x.slug === 'food');
      assert.equal(f.rank, 1); assert.ok(f.posts >= 4); assert.equal(f.score, 3 * f.follows + 2 * f.posts + f.likes);
      assert.equal(f.series[f.series.length - 1], f.score, 'cumulative series ends at the score');
      assert.equal(d.mine.length, 1); assert.equal(d.mine[0].slug, 'food'); assert.ok(['leading', 'tied'].includes(d.mine[0].status));
    });

    console.log('Near you');
    let museum;
    await t('opt-in, location, and notifications only for followed things nearby', async () => {
      let n = ok(await A.get('/api/daily/nearby'));
      assert.equal(n.on, false, 'off by default'); assert.equal(n.location, null); assert.equal(n.push.available, false, 'no VAPID keys -> no push, cleanly');
      code(await A.put('/api/daily/nearby', { on: 'yes' }), 400);
      code(await A.post('/api/daily/location', {}), 400);
      code(await A.post('/api/daily/location', { lat: 200, lng: 0 }), 400);
      n = ok(await A.post('/api/daily/location', { lat: 40.7128, lng: -74.006, label: 'Downtown' }));
      assert.equal(n.location.name, 'Downtown');
      n = ok(await A.put('/api/daily/nearby', { on: true })); assert.equal(n.on, true);
      assert.equal(ok(await A.get('/api/control')).notifications.nearby, true);
      // C opted in too, same place, but does not follow ben
      ok(await C.post('/api/daily/location', { lat: 40.71, lng: -74.0 })); ok(await C.put('/api/daily/nearby', { on: true }));
      // B: opted in, but is the author
      ok(await B.post('/api/daily/location', { lat: 40.71, lng: -74.0 })); ok(await B.put('/api/daily/nearby', { on: true }));
      museum = ok(await B.post('/api/posts', { body: 'New exhibit opens', category: 'travel', center: { attraction: 'Hall of Tests', whole: 'Test Museum' } })).post;
      // No coordinates on the place: nothing is guessed, no alert.
      await sleep(900);
      assert.equal((await q("SELECT COUNT(*) AS n FROM notifications WHERE type='nearby'"))[0].n, '0');
      await q("UPDATE centers SET lat = 40.73, lng = -73.99 WHERE name = 'Test Museum'");
      await q("INSERT INTO jobs (type, payload) VALUES ('daily.nearby', $1::jsonb), ('daily.nearby', $1::jsonb)", [JSON.stringify({ postId: museum.id })]);
      let rows = [];
      for (let i = 0; i < 40 && !rows.length; i++) { await sleep(200); rows = await q("SELECT * FROM notifications WHERE type = 'nearby'"); }
      await sleep(600);
      rows = await q("SELECT * FROM notifications WHERE type = 'nearby'");
      assert.equal(rows.length, 1, 'once, only for dana'); assert.equal(rows[0].user_id, A.id); assert.equal(rows[0].post_id, museum.id);
      assert.match(rows[0].detail, /^Hall of Tests · (\d+ km|under 1 km) from Downtown$/);
      const list = ok(await A.get('/api/notifications')).notifications;
      assert.equal(list[0].type, 'nearby'); assert.ok(list[0].detail);
      // switched off: no more alerts
      ok(await A.put('/api/daily/nearby', { on: false }));
      const p3 = ok(await B.post('/api/posts', { body: 'Another', category: 'travel', center: { attraction: 'Hall of Tests', whole: 'Test Museum' } })).post;
      await sleep(1200);
      assert.equal((await q("SELECT COUNT(*) AS n FROM notifications WHERE type='nearby' AND post_id = $1", [p3.id]))[0].n, '0');
      code(await A.post('/api/push/subscribe', { subscription: { endpoint: 'https://push.example/x', keys: { p256dh: 'a'.repeat(20), auth: 'b'.repeat(20) } } }), 409);
    });

    console.log('Week in review');
    let share;
    await t('counts what you saved, followed, posted and answered this week', async () => {
      ok(await A.post(`/api/posts/${p1.id}/save`));
      const r = ok(await A.get('/api/daily/week?week=current'));
      assert.equal(r.saved.total, 1); assert.deepEqual(r.saved.topics, ['Food and hospitality']);
      assert.ok(r.followed.total >= 1); assert.equal(r.posted.posts, 1); assert.equal(r.answered.total, 1);
      assert.ok(r.streaks.daysThisWeek >= 1); assert.equal(r.predictions.picks.length, 1); assert.equal(r.predictions.picks[0].result, 'open');
      assert.equal(r.share, null, 'private until shared'); assert.equal(r.inProgress, true);
      code(await A.get('/api/daily/week?week=2099-01-05'), 400);
      code(await A.get('/api/daily/week?week=2026-12-01'), 400, 'not a Monday');
      const prev = ok(await A.get('/api/daily/week?week=previous'));
      assert.equal(prev.saved.total + prev.posted.posts + prev.answered.total, 0, 'last week: only what really happened');
      assert.ok(prev.streaks.daysThisWeek > 0, 'the check-ins from last week count there');
      const Q = await user('quinn');
      assert.equal(ok(await Q.get('/api/daily/week?week=previous')).empty, true, 'a quiet week says so');
    });
    await t('share only the chosen sections; public page + OG image; unshare kills the link', async () => {
      code(await A.post('/api/daily/week/share', { week: 'current', sections: {} }), 400);
      share = ok(await A.post('/api/daily/week/share', { week: 'current', sections: { saved: true, followed: true } }));
      assert.match(share.url, /^\/w\/[A-Za-z0-9_-]{16}$/);
      const pub = await anon.get(share.url);
      assert.equal(pub.status, 200); assert.match(pub.text, /og:image" content="[^"]+\/w\/[A-Za-z0-9_-]{16}\.png"/);
      assert.match(pub.text, /summary_large_image/); assert.match(pub.text, /dana/); assert.match(pub.text, /Saved/);
      assert.ok(!/Answered|Picks|Streak/.test(pub.text), 'unchosen sections stay private');
      assert.ok(!/ben/.test(pub.text), 'people you follow are never named publicly');
      assert.match(pub.text, /Your Interests\. Your Feed\./); assert.match(pub.text, /Powered by Eona OS/);
      const img = await anon.get(share.url + '.png');
      assert.equal(img.status, 200); assert.equal(img.type, 'image/png'); assert.ok(img.bytes.length > 5000);
      const meImg = await A.get('/api/daily/week/image?week=current&sections=saved,posted');
      assert.equal(meImg.type, 'image/png');
      assert.ok(ok(await A.get('/api/daily/week?week=current')).share.url === share.url);
      ok(await A.del('/api/daily/week/share', { week: 'current' }));
      code(await anon.get(share.url), 404); code(await anon.get(share.url + '.png'), 404);
      code(await anon.get('/w/short'), 404);
    });

    console.log('Reset + deletion');
    await t('deleting a user removes their daily rows', async () => {
      const Z = await user('zed');
      ok(await Z.get('/api/daily/brief')); ok(await Z.post('/api/prompts/food/answers', { body: 'bye' }));
      ok(await Z.post('/api/daily/week/share', { week: 'current', sections: { answered: true } }));
      await q('DELETE FROM users WHERE id = $1', [Z.id]);
      for (const tb of ['user_daily', 'user_checkins', 'prompt_answers', 'week_reviews']) assert.equal((await q(`SELECT COUNT(*) AS n FROM ${tb} WHERE user_id = $1`, [Z.id]))[0].n, '0', tb);
    });
    await t('no 5xx in the server log', async () => { assert.ok(!/"status":5\d\d|unhandled_error/.test(srv.log), srv.log.slice(-2000)); });
  } catch (e) { results.fail++; console.log('FATAL', e); }
  finally {
    await pool.end().catch(() => {});
    srv.kill('SIGTERM'); await sleep(400);
    devpg.stop(TMP + "/pg");
    fs.rmSync(TMP, { recursive: true, force: true });
    console.log(`\ndaily: ${results.pass} passed, ${results.fail} failed`);
    if (results.fail) { console.log(srv.log.slice(-3000)); process.exit(1); }
    process.exit(0);
  }
})();
