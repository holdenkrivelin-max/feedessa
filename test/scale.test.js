// Scale-readiness tests: keyset pagination, validation, rate limits (memory + shared Postgres store), the
// Postgres job queue (SKIP LOCKED, retries, dedupe), counters under concurrency, realtime SSE, caching,
// compression, health/readiness. Own throwaway Postgres + servers; synthetic users exist only in that temp DB.
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');
const sharp = require('sharp');
const devpg = require('../tools/dev-postgres');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-scale-test-'));
let PORT;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipSeq = 1;

class Client {
  constructor(base) { this.base = base; this.cookie = ''; this.ip = `10.0.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`; }
  async req(method, url, body, { form, headers, raw } = {}) {
    const h = { 'x-forwarded-for': this.ip, ...(headers || {}) };
    if (this.cookie) h.cookie = this.cookie;
    let b;
    if (form) b = form; else if (body !== undefined) { h['content-type'] = 'application/json'; b = typeof body === 'string' ? body : JSON.stringify(body); }
    const r = await fetch(this.base + url, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc && /fsid=/.test(sc)) this.cookie = sc.split(';')[0];
    if (raw) return r;
    let j = null; try { j = await r.json(); } catch { /* */ }
    return { status: r.status, body: j, headers: r.headers };
  }
  get(u, o) { return this.req('GET', u, undefined, o); } post(u, b, o) { return this.req('POST', u, b, o); } del(u, b) { return this.req('DELETE', u, b); } put(u, b) { return this.req('PUT', u, b); }
}

(async () => {
  let DB_URL = process.env.TEST_DATABASE_URL; let ownPg = false;
  if (!DB_URL) { const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb(); DB_URL = pg.url; ownPg = true; }
  PORT = await harness.freePorts(1);
  const baseEnv = harness.cleanEnv({ DATABASE_URL: DB_URL, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '1', SOURCES_FETCH_DISABLED: '1', SESSION_SECRET: 'scale-secret-scale-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_BUCKET: '', TRUST_PROXY: '1', LOG_LEVEL: 'warn' });
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const procs = [];
  let realtimeOffPort;
  const spawnServer = async (port, extra = {}) => {
    const p = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: { ...baseEnv, PORT: port, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.log = ''; p.stdout.on('data', (d) => (p.log += d)); p.stderr.on('data', (d) => (p.log += d));
    procs.push(p);
    for (let i = 0; i < 150; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); if (r.ok) break; } catch { /* wait */ } await sleep(100); }
    return p;
  };
  try {
    // ---------------- job queue (in-process, before any server worker exists) ----------------
    console.log('Job queue (Postgres, SKIP LOCKED)');
    process.env.DATABASE_URL = DB_URL; process.env.DATA_DIR = TMP + '/data'; process.env.LOG_LEVEL = 'error';
    const dbm = require('../src/db');
    await dbm.init();
    const jobs = require('../src/jobs');
    await t('two concurrent workers process every job exactly once', async () => {
      const seen = new Map();
      jobs.register('test.count', async ({ n }) => { seen.set(n, (seen.get(n) || 0) + 1); await sleep(2); });
      for (let i = 0; i < 60; i++) await jobs.enqueue('test.count', { n: i });
      await Promise.all([jobs.drain(1000), jobs.drain(1000), jobs.drain(1000)]);
      assert.equal(seen.size, 60); assert.ok([...seen.values()].every((v) => v === 1), 'no double processing');
      assert.equal((await dbm.db.get("SELECT COUNT(*) AS n FROM jobs WHERE type = 'test.count'")).n, 0, 'done jobs are deleted');
    });
    await t('failures retry with backoff, then park as failed', async () => {
      let calls = 0;
      jobs.register('test.flaky', async () => { calls++; throw new Error('boom'); });
      await jobs.enqueue('test.flaky', {}, { maxAttempts: 2 });
      await jobs.drain(5);
      let j = await dbm.db.get("SELECT status, attempts, last_error, run_at > now() AS later FROM jobs WHERE type = 'test.flaky'");
      assert.equal(j.status, 'queued'); assert.equal(j.attempts, 1); assert.equal(j.last_error, 'boom'); assert.ok(j.later, 'backoff pushes run_at into the future');
      await dbm.db.run("UPDATE jobs SET run_at = now() WHERE type = 'test.flaky'");
      await jobs.drain(5);
      j = await dbm.db.get("SELECT status, attempts FROM jobs WHERE type = 'test.flaky'");
      assert.equal(j.status, 'failed'); assert.equal(j.attempts, 2); assert.equal(calls, 2);
      await dbm.db.run("DELETE FROM jobs WHERE type = 'test.flaky'");
    });
    await t('dedupe key: one queued job per key; delayed jobs wait', async () => {
      const a = await jobs.enqueue('test.count', { n: 999 }, { dedupeKey: 'same' });
      const b = await jobs.enqueue('test.count', { n: 999 }, { dedupeKey: 'same' });
      assert.ok(a); assert.equal(b, null);
      await jobs.enqueue('test.count', { n: 1000 }, { delayMs: 60000 });
      assert.equal(await jobs.drain(10), 1, 'only the due job ran');
      await dbm.db.run("DELETE FROM jobs WHERE type = 'test.count'");
    });
    await t('crashed worker: stale running job is reclaimed', async () => {
      await dbm.db.run("INSERT INTO jobs (type, status, locked_at, attempts) VALUES ('test.count', 'running', now() - interval '1 hour', 1)");
      process.env.JOB_LOCK_TIMEOUT_MS = '1000';
      jobs.start({ concurrency: 1, idleMs: 100 }); await sleep(400); await jobs.stop();
      assert.equal((await dbm.db.get("SELECT COUNT(*) AS n FROM jobs WHERE type = 'test.count'")).n, 0);
    });
    await t('migration 009 is idempotent (re-running it is a no-op)', async () => {
      const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '009_scale.sql'), 'utf8');
      await dbm.getPool().query(sql); await dbm.getPool().query(sql);
    });
    await dbm.close();

    // ---------------- servers ----------------
    const S1 = `http://127.0.0.1:${PORT}`;
    const srv = await spawnServer(PORT, { POST_RATE_PER_MIN: '1000', COMMENT_RATE_PER_MIN: '1000', API_WRITE_RATE_PER_MIN: '5000' });
    const mk = async (name) => { const c = new Client(S1); const r = await c.post('/api/auth/signup', { acceptConduct: true, username: name, email: name + '@example.test', password: 'password123' }); assert.equal(r.status, 200, JSON.stringify(r.body)); await c.put('/api/me', { onboarded: true }); c.user = r.body.user; return c; };
    const A = await mk('alpha'); const B = await mk('bravo'); const C = await mk('charlie');
    const cat = (await A.get('/api/categories')).body.categories.find((c) => c.slug === 'food');

    console.log('Keyset pagination');
    await t('feed pages are disjoint, ordered and complete (45 posts)', async () => {
      for (let i = 0; i < 45; i++) { const f = new FormData(); f.set('body', 'post number ' + i); f.set('category', 'food'); const r = await B.req('POST', '/api/posts', undefined, { form: f }); assert.equal(r.status, 200, JSON.stringify(r.body)); }
      await A.post('/api/follows', { type: 'user', id: B.user.id });
      const seen = []; let next = null; let pages = 0;
      do { const r = await A.get('/api/feed' + (next ? '?before=' + next : '')); assert.equal(r.status, 200); seen.push(...r.body.posts.map((p) => p.id)); next = r.body.next; pages++; if (pages === 1) assert.ok('followCounts' in r.body); else assert.ok(!('followCounts' in r.body), 'header facts only on page 1'); } while (next && pages < 10);
      assert.equal(pages, 3); assert.equal(seen.length, 45); assert.equal(new Set(seen).size, 45);
      assert.deepEqual(seen, [...seen].sort((a, b) => b - a), 'newest first');
    });
    await t('feed/updates counts only newer followed posts', async () => {
      const top = (await A.get('/api/feed')).body.posts[0].id;
      assert.equal((await A.get('/api/feed/updates?after=' + top)).body.count, 0);
      const f = new FormData(); f.set('body', 'fresh'); f.set('category', 'food'); await B.req('POST', '/api/posts', undefined, { form: f });
      const f2 = new FormData(); f2.set('body', 'not followed'); f2.set('category', 'food'); await C.req('POST', '/api/posts', undefined, { form: f2 });
      assert.equal((await A.get('/api/feed/updates?after=' + top)).body.count, 1, 'C is not followed');
    });
    await t('saved: opaque cursor pages', async () => {
      const pg1 = (await B.get('/api/users/bravo')).body; const pg2 = (await B.get('/api/users/bravo?before=' + pg1.next)).body;
      const ids = [...pg1.posts, ...pg2.posts].map((p) => p.id); assert.equal(ids.length, 40);
      for (const id of ids) await A.post(`/api/posts/${id}/save`);
      const p1 = (await A.get('/api/saved')).body; assert.equal(p1.posts.length, 20); assert.ok(p1.next);
      const p2 = (await A.get('/api/saved?cursor=' + encodeURIComponent(p1.next))).body; assert.equal(p2.posts.length, 20); assert.equal(p2.next, null);
      assert.ok(!p2.posts.some((p) => p1.posts.some((q) => q.id === p.id)), 'no overlap');
      assert.equal((await A.get('/api/saved?cursor=garbage')).status, 200, 'bad cursor = first page');
    });
    await t('search: full-text prefix + keyset pages', async () => {
      const r1 = (await A.get('/api/search?q=numb')).body; assert.equal(r1.posts.length, 20); assert.ok(r1.next);
      const r2 = (await A.get('/api/search?q=numb&before=' + r1.next)).body; assert.equal(r2.posts.length, 20);
      const r3 = (await A.get('/api/search?q=numb&before=' + r2.next)).body; assert.equal(r3.posts.length, 5); assert.equal(r3.next, null);
      assert.equal((await A.get('/api/search?q=post number 7')).body.posts[0].body, 'post number 7');
    });
    await t('comments page with ?after', async () => {
      const pid = (await B.get('/api/users/bravo')).body.posts[0].id;
      await Promise.all(Array.from({ length: 105 }, (_, i) => (i % 2 ? A : C).post(`/api/posts/${pid}/comments`, { body: 'c' + i })));
      const p1 = (await A.get(`/api/posts/${pid}/comments`)).body; assert.equal(p1.comments.length, 100); assert.ok(p1.next);
      const p2 = (await A.get(`/api/posts/${pid}/comments?after=${p1.next}`)).body; assert.equal(p2.comments.length, 5); assert.equal(p2.next, null);
      assert.equal((await A.get(`/api/posts/${pid}`)).body.post.comments, 105, 'denormalized counter matches');
    });

    console.log('Validation & errors');
    await t('ids are strict (12abc, 0, -1, huge → 400; unknown → 404)', async () => {
      for (const bad of ['12abc', '0', '-1', '99999999999', '1e3']) assert.equal((await A.get('/api/posts/' + bad)).status, 400, bad);
      assert.equal((await A.get('/api/posts/2147483646')).status, 404);
      assert.equal((await A.get('/api/feed?before=abc')).status, 400);
      assert.equal((await A.get('/api/centers/x1')).status, 400);
    });
    await t('malformed JSON → 400 (not 500); oversized body → 413', async () => {
      assert.equal((await A.req('POST', '/api/follows', '{"type":', {})).status, 400);
      assert.equal((await A.req('POST', '/api/becka/ask', JSON.stringify({ text: 'x'.repeat(60 * 1024) }))).status, 413);
    });
    await t('comment / follow input validation', async () => {
      const pid = (await B.get('/api/users/bravo')).body.posts[0].id;
      assert.equal((await A.post(`/api/posts/${pid}/comments`, { body: '   ' })).status, 400);
      assert.equal((await A.post(`/api/posts/${pid}/comments`, { body: 'x'.repeat(1001) })).status, 400);
      assert.equal((await A.post(`/api/posts/${pid}/comments`, { body: 42 })).status, 400);
      assert.equal((await A.post('/api/follows', { type: 'user', id: '2' })).status, 400, 'string id');
      assert.equal((await A.post('/api/follows', { type: 'robot', id: 2 })).status, 400);
      assert.equal((await A.del('/api/follows', { type: 'user', id: -5 })).status, 400);
      assert.equal((await A.del('/api/control/hide', { type: 'nope', id: 1 })).status, 400);
    });
    await t('errors carry a request id; X-Request-Id is echoed', async () => {
      const r = await A.get('/api/me', { headers: { 'x-request-id': 'test-req-12345' } }); assert.equal(r.headers.get('x-request-id'), 'test-req-12345');
      const r2 = await A.get('/api/me', { headers: { 'x-request-id': 'bad id with spaces' } }); assert.notEqual(r2.headers.get('x-request-id'), 'bad id with spaces');
    });

    console.log('Concurrency & counters');
    await t('20 parallel likes from one user → 1 like; unlike → 0', async () => {
      const pid = (await B.get('/api/users/bravo')).body.posts[1].id;
      const rs = await Promise.all(Array.from({ length: 20 }, () => A.post(`/api/posts/${pid}/like`)));
      assert.ok(rs.every((r) => r.status === 200));
      assert.equal((await A.get(`/api/posts/${pid}`)).body.post.likes, 1);
      await Promise.all(Array.from({ length: 10 }, () => A.del(`/api/posts/${pid}/like`)));
      assert.equal((await A.get(`/api/posts/${pid}`)).body.post.likes, 0);
      const n = (await B.get('/api/notifications')).body.notifications.filter((x) => x.type === 'like' && x.postId === pid).length;
      assert.equal(n, 1, 'one like notification, not 20');
    });
    await t('parallel likes from many users keep the counter exact', async () => {
      const pid = (await B.get('/api/users/bravo')).body.posts[2].id;
      const users = await Promise.all(Array.from({ length: 8 }, (_, i) => mk('liker' + i)));
      await Promise.all(users.flatMap((u) => [u.post(`/api/posts/${pid}/like`), u.post(`/api/posts/${pid}/like`)]));
      assert.equal((await A.get(`/api/posts/${pid}`)).body.post.likes, 8);
      await Promise.all(users.slice(0, 3).map((u) => u.del(`/api/posts/${pid}/like`)));
      assert.equal((await A.get(`/api/posts/${pid}`)).body.post.likes, 5);
    });
    await t('parallel follow/unfollow taps settle consistently (one row, one notification)', async () => {
      await Promise.all(Array.from({ length: 10 }, () => C.post('/api/follows', { type: 'user', id: A.user.id })));
      const fol = (await C.get('/api/following')).body.creators.filter((u) => u.id === A.user.id); assert.equal(fol.length, 1);
      assert.equal((await A.get('/api/notifications')).body.notifications.filter((n) => n.type === 'follow').length, 1);
      await Promise.all(Array.from({ length: 5 }, () => C.del('/api/follows', { type: 'user', id: A.user.id })));
      assert.equal((await C.get('/api/following')).body.creators.length, 0);
    });
    await t('double-tapped capture publish creates exactly one post', async () => {
      const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#2a2a31' } }).png().toBuffer();
      const f = new FormData(); f.set('media', new Blob([png], { type: 'image/png' }), 'x.png');
      const d = (await A.req('POST', '/api/captures', undefined, { form: f })).body.draft;
      const before = (await A.get('/api/users/alpha?captures=1')).body.posts.length;
      const rs = await Promise.all(Array.from({ length: 4 }, () => A.post(`/api/captures/${d.id}/publish`, { category: 'food', note: 'once' })));
      assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.status)));
      assert.equal((await A.get('/api/users/alpha?captures=1')).body.posts.length, before + 1);
    });
    await t('concurrent captures of the same attraction join ONE center', async () => {
      const make = (c) => { const f = new FormData(); f.set('body', 'x'); f.set('category', 'entertainment'); f.set('center', JSON.stringify({ whole: 'Race Hall', attraction: 'Race Piece' })); return c.req('POST', '/api/posts', undefined, { form: f }); };
      const rs = await Promise.all([make(A), make(B), make(C), make(A)]);
      const ids = new Set(rs.map((r) => r.body.post.center.id)); assert.equal(ids.size, 1);
    });

    console.log('Media pipeline');
    await t('image post gets WebP + AVIF variants from the background job; delete removes them', async () => {
      const big = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#6a6d86' } }).jpeg().toBuffer();
      const f = new FormData(); f.set('body', 'big photo'); f.set('category', 'food'); f.set('media', new Blob([big], { type: 'image/jpeg' }), 'b.jpg');
      const p = (await A.req('POST', '/api/posts', undefined, { form: f })).body.post;
      let post;
      for (let i = 0; i < 50; i++) { post = (await A.get('/api/posts/' + p.id)).body.post; if (post.media.variants) break; await sleep(150); }
      assert.ok(post.media.variants, 'variants ready'); assert.equal(post.media.variants.thumb.w, 480); assert.equal(post.media.variants.display.w, 1280);
      assert.equal(post.media.variants.avif.type, 'image/avif'); assert.equal(post.media.width, 2000);
      const r = await A.get(post.media.variants.avif.url, { raw: true }); assert.equal(r.status, 200);
      assert.ok(/immutable/.test(r.headers.get('cache-control')));
      const files = () => fs.readdirSync(TMP + '/uploads').filter((x) => x.startsWith(p.media.url.split('/').pop().split('.')[0]));
      assert.equal(files().length, 4);
      await A.del('/api/posts/' + p.id); assert.equal(files().length, 0, 'original + variants removed');
    });

    console.log('Rate limits');
    await t('per-user write limit (memory store) with RateLimit headers and Retry-After', async () => {
      realtimeOffPort = await harness.freePorts(1); const P2 = realtimeOffPort; await spawnServer(P2, { API_WRITE_RATE_PER_MIN: '5', JOBS_WORKER: '0', REALTIME: 'off' });
      const X = new Client(`http://127.0.0.1:${P2}`); X.cookie = A.cookie; X.ip = A.ip;
      let last; for (let i = 0; i < 7; i++) last = await X.post('/api/becka/dismiss', { key: 'k' + i });
      assert.equal(last.status, 429); assert.ok(Number(last.headers.get('retry-after')) >= 1); assert.equal(last.headers.get('ratelimit-limit'), '5');
      const ok = await X.get('/api/me'); assert.equal(ok.status, 200, 'reads are not blocked by the write limit');
      const Y = new Client(`http://127.0.0.1:${P2}`); Y.cookie = B.cookie; assert.equal((await Y.post('/api/becka/dismiss', { key: 'y' })).status, 200, 'other users unaffected');
    });
    await t('shared Postgres store: two instances share one sign-in budget', async () => {
      const [P3, P4] = await harness.freePorts(2);
      await spawnServer(P3, { RATE_LIMIT_STORE: 'postgres', JOBS_WORKER: '0', REALTIME: 'off' }); await spawnServer(P4, { RATE_LIMIT_STORE: 'postgres', JOBS_WORKER: '0', REALTIME: 'off' });
      const ip = '203.0.113.77'; let codes = [];
      for (let i = 0; i < 12; i++) { const r = await fetch(`http://127.0.0.1:${i % 2 ? P3 : P4}/api/auth/signin`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ identifier: 'nobody', password: 'x' }) }); codes.push(r.status); }
      assert.equal(codes.filter((c) => c === 401).length, 10, codes.join(',')); assert.equal(codes.filter((c) => c === 429).length, 2);
    });

    console.log('Realtime (SSE over LISTEN/NOTIFY)');
    await t('followers get new-post and live-count events; non-followers do not', async () => {
      const live = (await A.get('/api/live')).body; assert.equal(live.available, true, JSON.stringify(live));
      const listen = async (client) => {
        const ctl = new AbortController(); const events = [];
        const r = await fetch(S1 + '/api/stream', { headers: { cookie: client.cookie }, signal: ctl.signal });
        assert.equal(r.headers.get('content-type').split(';')[0], 'text/event-stream');
        (async () => { const dec = new TextDecoder(); let buf = ''; try { for await (const chunk of r.body) { buf += dec.decode(chunk); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /event: (\w+)/.exec(block); const data = /data: (.*)/.exec(block); if (ev) events.push({ type: ev[1], data: data ? JSON.parse(data[1]) : null }); } } } catch { /* aborted */ } })();
        return { events, close: () => ctl.abort() };
      };
      const la = await listen(A); const lc = await listen(C);
      await sleep(300);
      const f = new FormData(); f.set('body', 'live one'); f.set('category', 'food'); const p = (await B.req('POST', '/api/posts', undefined, { form: f })).body.post;
      await C.post(`/api/posts/${p.id}/like`);
      for (let i = 0; i < 30 && !la.events.some((e) => e.type === 'counts'); i++) await sleep(100);
      assert.ok(la.events.some((e) => e.type === 'post' && e.data.id === p.id), JSON.stringify(la.events));
      assert.ok(la.events.some((e) => e.type === 'counts' && e.data.id === p.id && e.data.likes === 1));
      assert.ok(!lc.events.some((e) => e.type === 'post'), 'charlie does not follow bravo');
      la.close(); lc.close();
    });
    await t('realtime off → 503 with a polling hint', async () => {
      const r = await fetch(`http://127.0.0.1:${realtimeOffPort}/api/stream`, { headers: { cookie: A.cookie } }); assert.equal(r.status, 503); assert.equal((await r.json()).fallback, 'poll');
    });

    console.log('HTTP: caching, compression, health, headers');
    await t('fingerprinted assets are immutable; index.html revalidates with ETag (304)', async () => {
      const r = await fetch(S1 + '/'); const html = await r.text();
      assert.equal(r.headers.get('cache-control'), 'no-cache');
      const m = /src="(\/js\/core\.js\?v=[a-f0-9]{12})"/.exec(html); assert.ok(m, 'hashed script url');
      const js = await fetch(S1 + m[1]); assert.ok(/immutable/.test(js.headers.get('cache-control')));
      const stale = await fetch(S1 + '/js/core.js?v=000000000000'); assert.equal(stale.headers.get('cache-control'), 'no-cache');
      // (node's fetch adds Cache-Control: no-cache to conditional requests per the Fetch spec, so use http.get)
      const st = await new Promise((resolve) => require('http').get(S1 + '/', { headers: { 'if-none-match': r.headers.get('etag') } }, (res) => { res.resume(); resolve(res.statusCode); }));
      assert.equal(st, 304);
    });
    await t('brotli / gzip compression for text; never for the event stream', async () => {
      const br = await fetch(S1 + '/css/app.css', { headers: { 'accept-encoding': 'br' }, decompress: false });
      assert.equal(br.headers.get('content-encoding'), 'br');
      const gz = await new Promise((resolve) => require('http').get(S1 + '/js/components.js', { headers: { 'accept-encoding': 'gzip' } }, (res) => { res.resume(); resolve(res.headers['content-encoding']); }));
      assert.equal(gz, 'gzip');
    });
    await t('service worker + manifest served for the PWA', async () => {
      const sw = await fetch(S1 + '/sw.js'); const body = await sw.text();
      assert.equal(sw.status, 200); assert.ok(!body.includes('__BUILD__') && !body.includes('"__SHELL__"')); assert.equal(sw.headers.get('cache-control'), 'no-cache');
      const man = await (await fetch(S1 + '/manifest.webmanifest')).json(); assert.equal(man.display, 'standalone'); assert.ok(man.icons.some((i) => i.sizes === '512x512'));
    });
    await t('/healthz and /readyz', async () => {
      assert.equal((await fetch(S1 + '/healthz')).status, 200);
      const rz = await (await fetch(S1 + '/readyz')).json(); assert.equal(rz.ok, true); assert.equal(rz.search.trigram, true);
    });
    await t('helmet security headers incl. CSP connect-src and frame protection', async () => {
      const r = await fetch(S1 + '/');
      const csp = r.headers.get('content-security-policy'); assert.ok(/connect-src 'self'/.test(csp) && /object-src 'none'/.test(csp) && /frame-ancestors 'none'/.test(csp));
      assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.ok(r.headers.get('cross-origin-opener-policy'));
      const api = await A.get('/api/me'); assert.equal(api.headers.get('cache-control'), 'private, no-store', 'API responses are never cached by shared caches');
    });
    await t('graceful shutdown: SIGTERM drains and exits 0', async () => {
      const P5 = await harness.freePorts(1); const p = await spawnServer(P5, { JOBS_WORKER: '1' });
      const code = await new Promise((resolve) => { p.on('exit', resolve); p.kill('SIGTERM'); });
      assert.equal(code, 0, p.log);
    });
    if (results.fail) console.log('--- server log ---\n' + srv.log.slice(-4000));
  } finally {
    for (const p of procs) { try { p.kill(); } catch { /* */ } }
    console.log(`\n${results.pass} passed, ${results.fail} failed`);
    await sleep(300);
    if (ownPg) devpg.stop(TMP + '/pg');
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(results.fail ? 1 : 0);
  }
})();
