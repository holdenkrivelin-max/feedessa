// Bug sweep: every API route with no session, with junk/empty/oversized inputs, plus concurrency on likes,
// follows, saves and deletes. The rule under test: never a 5xx, never a leak past auth, counters always equal
// the rows they count. Own throwaway Postgres + server; synthetic users exist only in that temp DB.
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-sweep-test-'));
let PORT;
let BASE;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipSeq = 1;
class Client {
  constructor() { this.cookie = ''; this.ip = `10.9.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`; }
  async req(method, url, body, { rawBody, headers } = {}) {
    const h = { 'x-forwarded-for': this.ip, ...(headers || {}) };
    if (this.cookie) h.cookie = this.cookie;
    let b;
    if (rawBody !== undefined) { h['content-type'] = h['content-type'] || 'application/json'; b = rawBody; } else if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc && /fsid=/.test(sc)) this.cookie = sc.split(';')[0];
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
    return { status: r.status, body: j, text };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b); } del(u, b) { return this.req('DELETE', u, b); } put(u, b) { return this.req('PUT', u, b); }
}
async function user(name) {
  const c = new Client();
  const r = await c.post('/api/auth/signup', { acceptConduct: true, username: name, email: name + '@example.invalid', password: 'password-' + name });
  assert.equal(r.status, 200, name + ' signup ' + r.text);
  c.id = r.body.user.id;
  return c;
}

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  const env = harness.cleanEnv({ PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', VISION_API_KEY: '', BECKA_AI_API_KEY: '', SOURCES_FETCH_DISABLED: '1', SESSION_SECRET: 'sweep-secret-sweep-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_KEY: '', SUPABASE_BUCKET: '',
    TRUST_PROXY: '1', LOG_LEVEL: 'error', RATE_LIMIT_DISABLED: '1' });
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.log = ''; srv.stdout.on('data', (d) => (srv.log += d)); srv.stderr.on('data', (d) => (srv.log += d));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* wait */ } await sleep(100); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  const q1 = async (sql, v) => (await pool.query(sql, v)).rows[0];
  try {
    const A = await user('sweep_a'); const B = await user('sweep_b');
    const crowd = []; for (let i = 0; i < 20; i++) crowd.push(await user('sweep_c' + i));
    const cat = (await A.get('/api/categories')).body.categories[0];
    const post = (await B.post('/api/posts', { body: 'sweep post', category: cat.slug })).body.post;
    assert.ok(post && post.id, 'seed post');
    const subj = (await B.post('/api/subjects', { categorySlug: cat.slug, name: 'Sweep subject' })).body.subject;
    const comm = (await B.post('/api/communities', { categorySlug: cat.slug, name: 'Sweep club', description: 'x' })).body.community;
    await A.post(`/api/posts/${post.id}/comments`, { body: 'hello' });

    // Every route in the app, with a real id where it takes one.
    const P = post.id;
    const routes = [
      ['GET', '/api/me'], ['PUT', '/api/me'], ['GET', '/api/control'], ['PUT', '/api/control'], ['POST', '/api/control/hide'], ['DELETE', '/api/control/hide'],
      ['POST', '/api/control/reset'], ['GET', '/api/notifications'], ['POST', '/api/notifications/read'], ['GET', '/api/searches'], ['DELETE', '/api/searches/1'], ['DELETE', '/api/searches'],
      ['GET', '/api/feed'], ['GET', '/api/feed/updates?after=1'], ['POST', '/api/posts'], ['DELETE', `/api/posts/${P}`], ['GET', `/api/posts/${P}`],
      ['POST', `/api/posts/${P}/like`], ['DELETE', `/api/posts/${P}/like`], ['POST', `/api/posts/${P}/save`], ['DELETE', `/api/posts/${P}/save`], ['GET', '/api/saved'],
      ['GET', `/api/posts/${P}/comments`], ['POST', `/api/posts/${P}/comments`], ['DELETE', '/api/comments/1'], ['GET', '/api/centers/search?q=ab'], ['GET', '/api/centers/1'],
      ['GET', `/api/posts/${P}/related`], ['PUT', `/api/posts/${P}/center`], ['POST', '/api/captures'], ['POST', '/api/captures/1/suggest'], ['POST', '/api/captures/1/locate'],
      ['POST', '/api/captures/1/publish'], ['DELETE', '/api/captures/1'], ['GET', '/api/categories'], ['GET', `/api/categories/${cat.slug}`], ['GET', '/api/discover'],
      ['POST', '/api/subjects'], ['GET', '/api/subjects'], ['POST', '/api/communities'], ['GET', `/api/communities/${comm.id}`], ['GET', '/api/users/lookup?username=sweep_b'],
      ['GET', '/api/users/sweep_b'], ['POST', '/api/follows'], ['DELETE', '/api/follows'], ['GET', '/api/following'], ['GET', '/api/search?q=sweep'],
      ['GET', '/api/predictions'], ['POST', '/api/predictions'], ['GET', '/api/predictions/leaderboard'], ['GET', '/api/polls'], ['GET', '/api/polls/best-of-the-week'], ['GET', '/api/polls/best-of-the-week/candidates'],
      ['POST', '/api/polls/best-of-the-week/nominate'], ['POST', '/api/polls/best-of-the-week/vote'], ['GET', '/api/polls/best-of-the-week/archive'],
      ['GET', '/api/messages/unread'], ['GET', '/api/messages/conversations'], ['GET', '/api/messages/contacts'], ['POST', '/api/messages/dm'], ['GET', '/api/messages/c/1'], ['GET', '/api/messages/c/1/messages'],
      ['POST', '/api/messages/c/1/messages'], ['POST', '/api/messages/c/1/read'], ['POST', '/api/messages/c/1/typing'], ['POST', '/api/messages/c/1/accept'], ['POST', '/api/messages/c/1/decline'],
      ['DELETE', '/api/messages/c/1'], ['POST', '/api/messages/c/1/mute'], ['POST', '/api/messages/m/1/react'], ['DELETE', '/api/messages/m/1/react'], ['DELETE', '/api/messages/m/1'],
      ['POST', '/api/messages/groups'], ['PATCH', '/api/messages/groups/1'], ['POST', '/api/messages/groups/1/members'], ['DELETE', '/api/messages/groups/1/members/2'], ['POST', '/api/messages/groups/1/leave'],
      ['GET', '/api/messages/groups/public'], ['POST', '/api/messages/groups/1/join'], ['GET', '/api/blocks'], ['POST', '/api/blocks'], ['DELETE', '/api/blocks/2'], ['POST', '/api/reports'],
      ['GET', '/api/becka'], ['GET', '/api/becka/count'], ['POST', '/api/becka/dismiss'], ['POST', '/api/becka/forget'], ['POST', '/api/becka/ask'], ['GET', '/api/live'], ['GET', '/uploads/abc.jpg'],
    ];
    console.log('Auth: every route without a session');
    await t(`all ${routes.length} private routes answer 401 without a session (and with a forged one)`, async () => {
      const anon = new Client(); const forged = new Client(); forged.cookie = 'fsid=s%3A' + 'a'.repeat(64) + '.forged';
      for (const [m, u] of routes) {
        for (const c of [anon, forged]) {
          const r = await c.req(m, u, m === 'GET' ? undefined : {});
          assert.equal(r.status, 401, `${m} ${u} -> ${r.status} ${r.text.slice(0, 80)}`);
        }
      }
      for (const u of ['/api/stream', '/api/messages/stream']) { const s = await fetch(BASE + u, { headers: { 'x-forwarded-for': '10.9.250.1' } }); assert.equal(s.status, 401, u); await s.body?.cancel(); }
    });

    console.log('Junk input on every route');
    const idJunk = ['abc', '0', '-1', '1.5', '1e3', '99999999999', '%00', '%27%20OR%201%3D1--', 'null', '[]', ' 1', '0x10'];
    const valJunk = [null, true, 0, -1, 1.5, 2147483648, 1e308, '', ' ', 'x'.repeat(5000), [], ['a'], {}, { $ne: 1 }, [[[[[]]]]], '\u0000', '<script>x</script>'];
    const fields = ['type', 'id', 'category', 'name', 'categorySlug', 'description', 'body', 'kind', 'linkUrl', 'subjectId', 'communityId', 'displayName', 'bio', 'interests', 'postsIn', 'onboarded',
      'accountType', 'username', 'email', 'password', 'identifier', 'key', 'question', 'scope', 'types', 'sources', 'notifications', 'recordSearches', 'centerName', 'parentName',
      'centerId', 'lat', 'lng', 'placeName', 'place', 'center', 'tags', 'caption', 'text', 'q'];
    await t('no route 5xxs on junk ids, junk query strings or junk JSON bodies', async () => {
      const fails = [];
      const check = (m, u, r) => { if (r.status >= 500) fails.push(`${m} ${u} -> ${r.status} ${r.text.slice(0, 100)}`); };
      for (const [m, u] of routes) {
        // ids in the path
        if (/\/\d+(\/|$|\?)/.test(u)) for (const j of idJunk) { const uu = u.replace(/\/\d+(?=\/|$|\?)/, '/' + j); check(m, uu, await A.req(m, uu, m === 'GET' ? undefined : {})); }
        // query strings
        for (const j of ['', 'abc', '-5', '1e9', 'x'.repeat(3000), '%E0%A4%A', '[object Object]']) {
          for (const k of ['before', 'after', 'cursor', 'q', 'username', 'category', 'captures']) {
            const uu = u + (u.includes('?') ? '&' : '?') + k + '=' + j;
            check(m, uu, await A.req(m, uu));
          }
          const arr = u + (u.includes('?') ? '&' : '?') + 'before=1&before=2&q[x]=1';
          check(m, arr, await A.req(m, arr));
        }
        if (m === 'GET') continue;
        // bodies: empty, wrong JSON shapes, then every field set to every junk value
        for (const raw of ['', 'null', '[]', '"str"', '123', '{', '{"a":', '{"__proto__":{"admin":true}}', '{"constructor":{"prototype":{"x":1}}}']) check(m, u + ' raw=' + raw, await A.req(m, u, undefined, { rawBody: raw }));
        check(m, u + ' form', await A.req(m, u, undefined, { rawBody: 'a=1&b=2', headers: { 'content-type': 'application/x-www-form-urlencoded' } }));
        check(m, u + ' text', await A.req(m, u, undefined, { rawBody: 'hello', headers: { 'content-type': 'text/plain' } }));
        for (const v of valJunk) check(m, u + ' all=' + JSON.stringify(v).slice(0, 20), await A.req(m, u, Object.fromEntries(fields.map((f) => [f, v]))));
        for (const f of fields) for (const v of [null, {}, [], 1.5, 'x'.repeat(3000)]) {
          // keep the rest of the body valid-looking so deeper code paths run
          const body = { type: 'user', id: B.id, kind: 'text', body: 'ok body', categorySlug: cat.slug, name: 'Okay name', key: 'k', question: 'what?', scope: 'all', [f]: v };
          check(m, `${u} ${f}=${JSON.stringify(v).slice(0, 20)}`, await A.req(m, u, body));
        }
      }
      // the fuzzing above must not have broken the session or the server
      assert.equal((await A.get('/api/me')).status, 200);
      const uniq = [...new Set(fails.map((f) => f.replace(/\?.*? /, " ").replace(/ -> 500.*/, "")))];
      assert.deepEqual(fails, [], `${fails.length} failures, distinct:\n` + uniq.join("\n"));
    });
    await t('junk uploads (corrupt image, empty file, wrong field, two files, fake mime) are 4xx, never 5xx, and leave no temp files', async () => {
      const form = (parts) => { const f = new FormData(); f.set('body', 'upload junk'); f.set('category', cat.slug); for (const [k, v, n, type] of parts) f.append(k, new Blob([v], { type }), n); return f; };
      const cases = [
        [['media', Buffer.from('not really a jpeg'), 'x.jpg', 'image/jpeg']],
        [['media', Buffer.alloc(0), 'empty.png', 'image/png']],
        [['photo', Buffer.from('x'), 'x.jpg', 'image/jpeg']],
        [['media', Buffer.from('a'), 'a.jpg', 'image/jpeg'], ['media', Buffer.from('b'), 'b.jpg', 'image/jpeg']],
        [['media', Buffer.from('MZ\x90\x00'), 'evil.exe', 'application/x-msdownload']],
        [['media', Buffer.from('<svg onload=alert(1)>'), 'x.svg', 'image/svg+xml']],
        [['media', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]), 'trunc.jpg', 'image/jpeg']],
      ];
      for (const url of ['/api/posts', '/api/captures']) {
        for (const parts of cases) {
          const r = await fetch(BASE + url, { method: 'POST', headers: { cookie: A.cookie, 'x-forwarded-for': A.ip }, body: form(parts) });
          const txt = await r.text();
          assert.ok(r.status >= 400 && r.status < 500, `${url} ${parts.map((p) => p[2]).join('+')} -> ${r.status} ${txt.slice(0, 120)}`);
        }
      }
      await sleep(300);
      const left = fs.existsSync(TMP + '/tmpup') ? fs.readdirSync(TMP + '/tmpup') : [];
      assert.deepEqual(left, [], 'temp upload files left behind: ' + left.join(','));
    });
    await t('error responses never leak stack traces or SQL', async () => {
      const r = await A.req('POST', '/api/posts', undefined, { rawBody: '{"kind":' });
      assert.equal(r.status, 400); assert.ok(!/at \w+ \(|SELECT|INSERT|node_modules/.test(r.text), r.text);
    });
    await t('cross-user writes are refused (delete/edit someone else\'s post, comment, draft)', async () => {
      assert.equal((await A.del(`/api/posts/${P}`)).status, 404);
      assert.equal((await A.put(`/api/posts/${P}/center`, { name: 'Hijack' })).status >= 400, true);
      const bc = (await B.post(`/api/posts/${P}/comments`, { body: 'mine' })).body.comment;
      assert.equal((await A.del('/api/comments/' + bc.id)).status, 404);
      assert.ok((await q1('SELECT 1 AS x FROM comments WHERE id = $1', [bc.id])), 'comment survives');
      assert.ok((await q1('SELECT 1 AS x FROM posts WHERE id = $1', [P])), 'post survives');
    });
    await t('empty states: brand-new account gets empty pages, not errors', async () => {
      const N = await user('sweep_new');
      for (const u of ['/api/feed', '/api/saved', '/api/notifications', '/api/following', '/api/searches', '/api/becka', '/api/becka/count', '/api/feed/updates?after=1']) {
        const r = await N.get(u); assert.equal(r.status, 200, u + ' ' + r.text.slice(0, 100));
      }
      const f = (await N.get('/api/feed')).body; assert.deepEqual(f.posts, []); assert.equal(f.next, null);
      assert.deepEqual((await N.get('/api/saved')).body.posts, []);
    });

    console.log('Concurrency');
    await t('20 users like one post at once -> like_count 20; 10 unlike at once -> 10', async () => {
      const p = (await B.post('/api/posts', { body: 'like race', category: cat.slug })).body.post;
      const rs = await Promise.all(crowd.map((c) => c.post(`/api/posts/${p.id}/like`)));
      assert.ok(rs.every((r) => r.status === 200));
      assert.equal((await q1('SELECT like_count FROM posts WHERE id = $1', [p.id])).like_count, 20);
      await Promise.all(crowd.slice(0, 10).map((c) => c.del(`/api/posts/${p.id}/like`)));
      const row = await q1('SELECT like_count, (SELECT COUNT(*)::int FROM likes WHERE post_id = $1) AS n FROM posts WHERE id = $1', [p.id]);
      assert.equal(row.like_count, 10); assert.equal(row.n, 10);
      assert.equal((await q1("SELECT COUNT(*)::int AS n FROM notifications WHERE post_id = $1 AND type = 'like'", [p.id])).n, 20, 'one notification per liker');
    });
    await t('one user hammering like/unlike in parallel leaves counter == rows', async () => {
      const p = (await B.post('/api/posts', { body: 'flip race', category: cat.slug })).body.post;
      await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? A.del(`/api/posts/${p.id}/like`) : A.post(`/api/posts/${p.id}/like`))));
      const row = await q1('SELECT like_count, (SELECT COUNT(*)::int FROM likes WHERE post_id = $1) AS n FROM posts WHERE id = $1', [p.id]);
      assert.equal(row.like_count, row.n); assert.ok(row.n === 0 || row.n === 1);
      assert.ok((await q1("SELECT COUNT(*)::int AS n FROM notifications WHERE post_id = $1 AND type = 'like'", [p.id])).n <= 1, 'like notifications deduped');
    });
    await t('20 parallel follows of one creator -> 1 follow row, 1 notification; parallel follow/unfollow stays consistent', async () => {
      const C = await user('sweep_followee');
      const rs = await Promise.all(Array.from({ length: 20 }, () => A.post('/api/follows', { type: 'user', id: C.id })));
      assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join(','));
      assert.equal((await q1("SELECT COUNT(*)::int AS n FROM follows WHERE user_id = $1 AND target_type='user' AND target_id = $2", [A.id, C.id])).n, 1);
      assert.equal((await q1("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND type='follow' AND actor_id = $2", [C.id, A.id])).n, 1);
      await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? A.del('/api/follows', { type: 'user', id: C.id }) : A.post('/api/follows', { type: 'user', id: C.id }))));
      const n = (await q1("SELECT COUNT(*)::int AS n FROM follows WHERE user_id = $1 AND target_type='user' AND target_id = $2", [A.id, C.id])).n;
      assert.ok(n === 0 || n === 1);
      const prof = (await B.get('/api/users/sweep_followee')).body; assert.equal(prof.stats.followers, n);
      await Promise.all([A.post('/api/follows', { type: 'subject', id: subj.id }), A.post('/api/follows', { type: 'subject', id: subj.id }), A.post('/api/follows', { type: 'community', id: comm.id }), A.post('/api/follows', { type: 'community', id: comm.id })]);
      assert.equal((await q1("SELECT COUNT(*)::int AS n FROM follows WHERE user_id = $1 AND target_type IN ('subject','community')", [A.id])).n, 2);
    });
    await t('follow limit holds under parallel requests', async () => {
      const L = await user('sweep_limit');
      // fill to limit-3 directly, then fire 12 parallel follows at distinct targets: at most 3 may land
      const limit = 2000;
      await pool.query(`INSERT INTO follows (user_id, target_type, target_id) SELECT $1, 'center', g FROM generate_series(1000000, 1000000 + $2 - 1) g`, [L.id, limit - 3]);
      const targets = crowd.slice(0, 12).map((c) => c.id);
      const rs = await Promise.all(targets.map((id) => L.post('/api/follows', { type: 'user', id })));
      const ok = rs.filter((r) => r.status === 200).length;
      const total = (await q1('SELECT COUNT(*)::int AS n FROM follows WHERE user_id = $1', [L.id])).n;
      assert.ok(total <= limit, `total ${total} > ${limit}`); assert.equal(ok, 3); assert.ok(rs.every((r) => r.status === 200 || r.status === 409));
      await pool.query("DELETE FROM follows WHERE user_id = $1 AND target_type = 'center'", [L.id]);
    });
    await t('parallel save/unsave and comment deletes keep counters exact', async () => {
      await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? A.del(`/api/posts/${P}/save`) : A.post(`/api/posts/${P}/save`))));
      const s = (await q1('SELECT COUNT(*)::int AS n FROM saved_posts WHERE user_id = $1 AND post_id = $2', [A.id, P])).n; assert.ok(s === 0 || s === 1);
      const c2 = (await A.post(`/api/posts/${P}/comments`, { body: 'to be deleted' })).body.comment;
      const rs = await Promise.all(Array.from({ length: 8 }, () => A.del('/api/comments/' + c2.id)));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join(','));
      const row = await q1('SELECT comment_count, (SELECT COUNT(*)::int FROM comments WHERE post_id = $1) AS n FROM posts WHERE id = $1', [P]);
      assert.equal(row.comment_count, row.n);
    });
    await t('parallel deletes of one post: exactly one succeeds', async () => {
      const p = (await B.post('/api/posts', { body: 'delete race', category: cat.slug })).body.post;
      const rs = await Promise.all(Array.from({ length: 8 }, () => B.del('/api/posts/' + p.id)));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join(','));
      assert.ok(rs.every((r) => r.status === 200 || r.status === 404));
    });
    await t('liking/commenting on a post that is being deleted never 500s', async () => {
      const p = (await B.post('/api/posts', { body: 'vanishing', category: cat.slug })).body.post;
      await A.post('/api/follows', { type: 'user', id: B.id });
      const rs = await Promise.all([B.del('/api/posts/' + p.id), ...crowd.slice(0, 6).map((c) => c.post(`/api/posts/${p.id}/like`)), A.post(`/api/posts/${p.id}/comments`, { body: 'quick' }), A.post(`/api/posts/${p.id}/save`)]);
      assert.ok(rs.every((r) => r.status < 500), rs.map((r) => r.status + ' ' + (r.body && r.body.error || '')).join(' | '));
    });
    await t('parallel signups with the same username -> one account', async () => {
      const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => new Client().post('/api/auth/signup', { acceptConduct: true, username: 'sweep_dupe', email: `dupe${i}@example.invalid`, password: 'password123' })));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join(','));
      assert.ok(rs.every((r) => r.status === 200 || r.status === 409), rs.map((r) => r.status + ' ' + r.text.slice(0, 60)).join(' | '));
    });
    await t('parallel creates of the same subject/community -> one row, others 409', async () => {
      const rs = await Promise.all(crowd.slice(0, 6).map((c) => c.post('/api/subjects', { categorySlug: cat.slug, name: 'Race subject' })));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join(','));
      assert.ok(rs.every((r) => r.status === 200 || r.status === 409));
      const rc = await Promise.all(crowd.slice(0, 6).map((c) => c.post('/api/communities', { categorySlug: cat.slug, name: 'Race club' })));
      assert.equal(rc.filter((r) => r.status === 200).length, 1); assert.ok(rc.every((r) => r.status === 200 || r.status === 409));
    });
    assert.ok(!/TypeError|ReferenceError|unhandled/i.test(srv.log), 'server log has no crashes:\n' + srv.log.slice(-2000));
  } catch (e) {
    results.fail++; console.log('  ✗ harness', e && e.stack);
  } finally {
    if (results.fail) { const f = path.join(os.tmpdir(), 'feedessa-sweep-server.log'); fs.writeFileSync(f, srv.log); console.log('  server log saved to ' + f); }
    await pool.end().catch(() => {});
    srv.kill('SIGTERM'); await sleep(800);
    devpg.stop(TMP + '/pg'); fs.rmSync(TMP, { recursive: true, force: true });
    console.log(`${results.pass} passed, ${results.fail} failed`);
    process.exit(results.fail ? 1 : 0);
  }
})();
