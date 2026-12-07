// API-level tests: run with `npm test` (spawns its own server on a temp DB; never touches real data).
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const sharp = require('sharp');
const assert = require('assert');
const { Client: PgClient } = require('pg');
const devpg = require('../tools/dev-postgres');

let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-test-'));
let BASE;
let results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e.message); } }

class Client {
  constructor(name) { this.name = name; this.cookie = ''; }
  async req(method, url, body, { form, headers } = {}) {
    const h = { ...(headers || {}) };
    if (this.cookie) h.cookie = this.cookie;
    let b;
    if (form) b = form; else if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    let j = null; try { j = await r.json(); } catch { /* */ }
    return { status: r.status, body: j, headers: r.headers };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b); } put(u, b) { return this.req('PUT', u, b); } del(u, b) { return this.req('DELETE', u, b); }
}
async function signup(c, username) {
  const r = await c.post('/api/auth/signup', { acceptConduct: true, username, email: username + '@example.test', password: 'password123', displayName: username.toUpperCase() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await c.put('/api/me', { onboarded: true });
  return r.body.user;
}

(async () => {
  // Postgres: DATABASE_URL if provided (e.g. CI), else a throwaway local Postgres.
  let DB_URL = process.env.TEST_DATABASE_URL; let ownPg = false;
  if (!DB_URL) { const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb(); DB_URL = pg.url; ownPg = true; }
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const baseEnv = harness.cleanEnv({ DATABASE_URL: DB_URL, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '1', SOURCES_FETCH_DISABLED: '1', SESSION_SECRET: 'test-secret-test-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_BUCKET: '' });
  const spawnServer = async (port, extra = {}) => {
    const p = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: { ...baseEnv, PORT: port, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.log = ''; p.stdout.on('data', (d) => (p.log += d)); p.stderr.on('data', (d) => (p.log += d));
    for (let i = 0; i < 100; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); if (r.ok) break; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 150)); }
    return p;
  };
  const srv = await spawnServer(PORT);
  const log = () => srv.log;
  try {
    const A = new Client('a'), B = new Client('b'), C = new Client('c'), anon = new Client('anon');
    let dave;
    console.log('Auth & validation');
    await t('unauthenticated API calls are rejected', async () => {
      for (const u of ['/api/me', '/api/feed', '/api/discover', '/api/search?q=ab', '/api/following', '/api/saved', '/api/control', '/api/becka', '/api/notifications', '/api/centers/1', '/api/categories']) assert.equal((await anon.get(u)).status, 401, u);
      assert.equal((await anon.post('/api/posts', {})).status, 401);
      assert.equal((await anon.req('GET', '/uploads/x.jpg')).status, 401);
    });
    await t('signup validation', async () => {
      assert.equal((await anon.post('/api/auth/signup', { acceptConduct: true, username: 'a', email: 'x@y.zz', password: 'password123' })).status, 400);
      assert.equal((await anon.post('/api/auth/signup', { acceptConduct: true, username: 'good_name', email: 'bad', password: 'password123' })).status, 400);
      assert.equal((await anon.post('/api/auth/signup', { acceptConduct: true, username: 'good_name', email: 'g@y.zz', password: 'short' })).status, 400);
    });
    const ua = await signup(A, 'alice'); const ub = await signup(B, 'bob'); const uc = await signup(C, 'carol');
    await t('unique usernames/emails (case-insensitive)', async () => {
      assert.equal((await anon.post('/api/auth/signup', { acceptConduct: true, username: 'ALICE', email: 'other@example.test', password: 'password123' })).status, 409);
      assert.equal((await anon.post('/api/auth/signup', { acceptConduct: true, username: 'alice2', email: 'ALICE@example.test', password: 'password123' })).status, 409);
    });
    await t('password is hashed (bcrypt) in DB', async () => {
      const d = new PgClient({ connectionString: DB_URL }); await d.connect();
      const row = (await d.query('SELECT password_hash FROM users WHERE username=$1', ['alice'])).rows[0]; await d.end();
      assert.ok(/^\$2[aby]\$/.test(row.password_hash)); assert.ok(!row.password_hash.includes('password123'));
    });
    await t('sign-in / sign-out and bad password', async () => {
      const X = new Client('x');
      assert.equal((await X.post('/api/auth/signin', { identifier: 'alice', password: 'nope' })).status, 401);
      assert.equal((await X.post('/api/auth/signin', { identifier: 'ALICE@example.test', password: 'password123' })).status, 200);
      assert.equal((await X.get('/api/me')).status, 200);
      await X.post('/api/auth/signout'); X.cookie = X.cookie; // cookie cleared server-side session removed
    });
    await t('session cookie is HttpOnly + SameSite=Lax + signed', async () => {
      const r = await new Client('y').req('POST', '/api/auth/signin', { identifier: 'alice', password: 'password123' });
      const sc = r.headers.get('set-cookie'); assert.ok(/HttpOnly/i.test(sc) && /SameSite=Lax/i.test(sc) && /fsid=s%3A/.test(sc), sc);
    });
    await t('tampered cookie is rejected', async () => { const X = new Client('z'); X.cookie = 'fsid=s%3Aabc.def'; assert.equal((await X.get('/api/me')).status, 401); });
    await t('cross-site POST blocked (CSRF origin check)', async () => {
      const r = await A.req('POST', '/api/posts/1/like', undefined, { headers: { origin: 'https://evil.example' } }); assert.equal(r.status, 403);
    });
    await t('sign-in rate limit', async () => {
      const X = new Client('rl'); let last;
      for (let i = 0; i < 14; i++) last = await X.post('/api/auth/signin', { identifier: 'nobody', password: 'x' });
      assert.equal(last.status, 429);
    });

    console.log('Interests, follows, feed rules');
    await t('exactly 10 fixed categories, no demo data', async () => {
      const r = await A.get('/api/categories'); assert.equal(r.body.categories.length, 10);
      assert.deepEqual(r.body.categories.map((c) => c.name), ['Technology and innovation', 'Business and entrepreneurship', 'Food and hospitality', 'Entertainment and culture', 'Sports and fitness', 'Travel and experiences', 'Fashion and beauty', 'News and current events', 'Education and creativity', 'Lifestyle and everyday interests']);
      assert.ok(r.body.categories.every((c) => c.subjects === 0 && c.creators === 0 && c.communities === 0));
      const f = await A.get('/api/feed'); assert.equal(f.body.posts.length, 0);
    });
    await t('new user feed is empty', async () => assert.equal((await B.get('/api/feed')).body.posts.length, 0));
    const food = (await A.get('/api/categories')).body.categories.find((c) => c.slug === 'food');
    const tech = (await A.get('/api/categories')).body.categories.find((c) => c.slug === 'technology');
    let subj, comm;
    await t('create subject + community; duplicates rejected', async () => {
      subj = (await B.post('/api/subjects', { categorySlug: 'food', name: 'Sourdough Baking' })).body.subject; assert.ok(subj.id);
      assert.equal((await A.post('/api/subjects', { categorySlug: 'food', name: 'sourdough baking' })).status, 409);
      comm = (await B.post('/api/communities', { categorySlug: 'food', name: 'Home Bakers', description: 'bread' })).body.community; assert.ok(comm.id);
    });
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#8a8da8' } }).png().toBuffer();
    const jpgGps = await sharp({ create: { width: 200, height: 150, channels: 3, background: '#2a2a31' } }).jpeg().withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 46/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '73/1 58/1 0/1' } }).toBuffer();
    const postForm = (fields, file, name = 'p.png', type = 'image/png') => { const f = new FormData(); Object.entries(fields).forEach(([k, v]) => f.set(k, v)); if (file) f.set('media', new Blob([file], { type }), name); return f; };
    let p1, p2;
    await t('post text + image; link; validation', async () => {
      p1 = (await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'hello world', category: 'food', subject: subj.id, community: comm.id }, png) })).body.post;
      assert.equal(p1.kind, 'image'); assert.ok(p1.media.url.startsWith('/uploads/'));
      p2 = (await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'a link', link: 'https://example.com/x', category: 'technology' }) })).body.post; assert.equal(p2.kind, 'link');
      assert.equal((await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'x', link: 'javascript:alert(1)', category: 'food' }) })).status, 400);
      assert.equal((await B.req('POST', '/api/posts', undefined, { form: postForm({ body: '', category: 'food' }) })).status, 400);
      assert.equal((await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'x' }) })).status, 400);
      assert.equal((await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'x', category: 'technology', subject: subj.id }) })).status, 400, 'subject must match category');
      assert.deepEqual(fs.readdirSync(TMP + '/tmpup'), []);
    });
    await t('upload type restrictions (html / exe / fake image)', async () => {
      assert.equal((await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'x', category: 'food' }, Buffer.from('<script>alert(1)</script>'), 'x.html', 'text/html') })).status, 400);
      assert.equal((await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'x', category: 'food' }, Buffer.from('not an image'), 'x.png', 'image/png') })).status, 400);
      assert.deepEqual(fs.readdirSync(TMP + '/uploads').filter((f) => !/_[td]\.(webp|avif)$/.test(f)), [p1.media.url.split('/').pop()], 'rejected uploads are not left on disk (generated _t/_d variants of p1 are expected)');
    });
    await t('upload size limits (video 50MB, image 10MB)', async () => {
      const big = Buffer.alloc(51 * 1024 * 1024); let r = await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'x', category: 'food' }, big, 'v.mp4', 'video/mp4') }); assert.equal(r.status, 400); assert.ok(/too large/i.test(r.body.error));
      const bigImg = Buffer.alloc(11 * 1024 * 1024); r = await B.req('POST', '/api/posts', undefined, { form: postForm({ body: 'x', category: 'food' }, bigImg, 'i.png', 'image/png') }); assert.equal(r.status, 400); assert.ok(/10 MB/.test(r.body.error));
      await new Promise((r) => setTimeout(r, 400)); assert.deepEqual(fs.readdirSync(TMP + '/tmpup'), [], 'temp upload dir is clean');
    });
    await t('FOLLOW RULE: post not in anyone\'s feed until followed', async () => {
      assert.equal((await A.get('/api/feed')).body.posts.length, 0); assert.equal((await C.get('/api/feed')).body.posts.length, 0);
      assert.equal((await B.get('/api/feed')).body.posts.length, 2, 'author sees own posts');
    });
    await t('follow creator → only follower sees', async () => {
      assert.equal((await A.post('/api/follows', { type: 'user', id: ub.id })).status, 200);
      const fa = (await A.get('/api/feed')).body.posts; assert.equal(fa.length, 2); assert.ok(fa[0].id > fa[1].id, 'reverse chronological');
      assert.ok(fa[0].why[0].includes('@bob'));
      assert.equal((await C.get('/api/feed')).body.posts.length, 0);
    });
    await t('follow subject → shows only posts tagged to it', async () => {
      await C.post('/api/follows', { type: 'subject', id: subj.id }); const fc = (await C.get('/api/feed')).body.posts; assert.equal(fc.length, 1); assert.equal(fc[0].id, p1.id);
      await C.del('/api/follows', { type: 'subject', id: subj.id }); assert.equal((await C.get('/api/feed')).body.posts.length, 0);
    });
    await t('follow community / whole category (explicit why)', async () => {
      await C.post('/api/follows', { type: 'community', id: comm.id }); assert.equal((await C.get('/api/feed')).body.posts.length, 1); await C.del('/api/follows', { type: 'community', id: comm.id });
      await C.post('/api/follows', { type: 'category', id: tech.id }); const f = (await C.get('/api/feed')).body.posts; assert.equal(f.length, 1); assert.equal(f[0].id, p2.id); assert.ok(f[0].why[0].includes('whole category')); await C.del('/api/follows', { type: 'category', id: tech.id });
    });
    await t('cannot follow self / invalid targets', async () => {
      assert.equal((await A.post('/api/follows', { type: 'user', id: ua.id })).status, 400); assert.equal((await A.post('/api/follows', { type: 'user', id: 99999 })).status, 404); assert.equal((await A.post('/api/follows', { type: 'bogus', id: 1 })).status, 400);
    });
    await t('like / unlike / comment / save', async () => {
      assert.equal((await A.post(`/api/posts/${p1.id}/like`)).body.likes, 1); await A.post(`/api/posts/${p1.id}/like`); assert.equal((await A.get('/api/feed')).body.posts.find((p) => p.id === p1.id).likes, 1, 'idempotent');
      assert.equal((await A.del(`/api/posts/${p1.id}/like`)).body.likes, 0);
      const c = await A.post(`/api/posts/${p1.id}/comments`, { body: '<img src=x onerror=alert(1)>' }); assert.equal(c.status, 200);
      assert.equal((await A.post(`/api/posts/${p1.id}/comments`, { body: '   ' })).status, 400);
      assert.equal((await A.get(`/api/posts/${p1.id}/comments`)).body.comments.length, 1);
      await A.post(`/api/posts/${p1.id}/save`); assert.equal((await A.get('/api/saved')).body.posts.length, 1); await A.del(`/api/posts/${p1.id}/save`); assert.equal((await A.get('/api/saved')).body.posts.length, 0);
      assert.equal((await A.del(`/api/comments/${c.body.comment.id}`)).status, 200);
    });
    await t('only author can delete a post', async () => { assert.equal((await A.del('/api/posts/' + p2.id)).status, 404); });
    await t('notifications created per prefs', async () => {
      await A.post(`/api/posts/${p1.id}/like`); const n = (await B.get('/api/notifications')).body.notifications; assert.ok(n.some((x) => x.type === 'like') && n.some((x) => x.type === 'follow'));
      await B.put('/api/control', { notifications: { like: false } }); await C.post('/api/follows', { type: 'user', id: ub.id }); await C.post(`/api/posts/${p1.id}/like`);
      assert.equal((await B.get('/api/notifications')).body.notifications.filter((x) => x.type === 'like').length, 1, 'like pref off → no new like notification');
    });

    console.log('Discover / search / following / profile');
    await t('discover lists real users/subjects/communities only', async () => {
      const d = (await C.get('/api/discover?category=food')).body; assert.ok(d.creators.some((u) => u.username === 'bob')); assert.equal(d.subjects.length, 1); assert.equal(d.communities.length, 1);
      assert.equal((await C.get('/api/feed')).body.posts.length, 2, 'discover did not alter feed beyond explicit follows');
    });
    await t('search: interests, topics, creators, content; LIKE wildcards escaped', async () => {
      const r = (await A.get('/api/search?q=sourdough')).body; assert.equal(r.subjects.length, 1);
      assert.ok((await A.get('/api/search?q=hello')).body.posts.length === 1); assert.ok((await A.get('/api/search?q=bob')).body.creators.length === 1);
      assert.ok((await A.get('/api/search?q=food')).body.interests.length === 1); assert.equal((await A.get('/api/search?q=%25%25')).body.posts.length, 0);
      assert.equal((await A.get('/api/search?q=a')).status, 400);
    });
    await t('following manager + profile', async () => {
      const f = (await A.get('/api/following')).body; assert.equal(f.creators.length, 1);
      const pr = (await A.get('/api/users/bob')).body; assert.equal(pr.stats.posts, 2); assert.equal(pr.user.following, true);
    });

    console.log('Feed Control');
    await t('source toggles, post types, hidden topics, reset', async () => {
      await A.put('/api/control', { types: { image: false } }); let f = (await A.get('/api/feed')).body; assert.equal(f.posts.length, 1); assert.equal(f.filteredOut, 1);
      await A.put('/api/control', { types: { image: true }, sources: { users: false } }); assert.equal((await A.get('/api/feed')).body.posts.length, 0);
      await A.put('/api/control', { sources: { users: true } });
      await A.post('/api/control/hide', { type: 'subject', id: subj.id }); f = (await A.get('/api/feed')).body.posts; assert.ok(!f.some((p) => p.id === p1.id));
      await A.del('/api/control/hide', { type: 'subject', id: subj.id }); assert.equal((await A.get('/api/feed')).body.posts.length, 2);
      await A.post('/api/control/hide', { type: 'category', id: tech.id }); assert.equal((await A.get('/api/feed')).body.posts.length, 1);
      const r = await A.post('/api/control/reset', { scope: 'controls' }); assert.equal(r.status, 200); assert.equal(r.body.hidden.length, 0); assert.equal((await A.get('/api/feed')).body.posts.length, 2);
      assert.equal((await A.post('/api/control/reset', { scope: 'x' })).status, 400);
    });

    console.log('Becka');
    await t('Becka suggests only from existing follows and nothing changes untouched', async () => {
      const before = (await A.get('/api/following')).body; const s = (await A.get('/api/becka')).body.suggestions;
      assert.ok(s.every((x) => x.reason && x.accept)); assert.deepEqual((await A.get('/api/following')).body, before);
      assert.ok(s.some((x) => x.kind === 'subject' || x.kind === 'interest'), JSON.stringify(s.map((x) => x.title)));
      const key = s[0].key; await A.post('/api/becka/dismiss', { key }); assert.ok(!(await A.get('/api/becka')).body.suggestions.some((x) => x.key === key));
      dave = new Client('dave'); await signup(dave, 'dave'); assert.equal((await dave.get('/api/becka')).body.suggestions.length, 0, 'no follows → no suggestions');
    });
    await t('search history is private, toggleable, clearable; off switch stops recording', async () => {
      assert.equal((await anon.get('/api/searches')).status, 401);
      await A.get('/api/search?q=sourdough'); await A.get('/api/search?q=sourdough'); await A.get('/api/search?q=jazz nights');
      let hist = (await A.get('/api/searches')).body;
      assert.equal(hist.recordSearches, true);
      const sd = hist.searches.find((q) => q.query.toLowerCase() === 'sourdough'); assert.ok(sd && sd.count >= 2, JSON.stringify(hist.searches));
      assert.ok(hist.searches.some((q) => /jazz/i.test(q.query)));
      const bHist = (await B.get('/api/searches')).body.searches;
      assert.ok(!bHist.some((q) => /sourdough|jazz/i.test(q.query)), 'another user does not see Alice\'s searches');
      const ctrl = (await A.get('/api/control')).body;
      assert.ok(ctrl.searches.some((q) => /sourdough/i.test(q.query)));
      await A.put('/api/control', { recordSearches: false });
      await A.get('/api/search?q=secrettermxyz');
      hist = (await A.get('/api/searches')).body;
      assert.equal(hist.recordSearches, false);
      assert.ok(!hist.searches.some((q) => /secrettermxyz/i.test(q.query)));
      const id = hist.searches[0].id; assert.equal((await B.del('/api/searches/' + id)).status, 404);
      assert.equal((await A.del('/api/searches/' + id)).status, 200);
      await A.del('/api/searches'); assert.equal((await A.get('/api/searches')).body.searches.length, 0);
      await A.put('/api/control', { recordSearches: true });
      await A.get('/api/search?q=sourdough');
    });
    await t('Becka profile lists sources; forget removes a signal; suggestions ranked with Why; Ask Becka matches real records only', async () => {
      const prof = (await A.get('/api/becka')).body.profile;
      assert.ok(Array.isArray(prof));
      assert.ok(prof.some((s) => s.kind === 'search' && /sourdough/i.test(s.label)), JSON.stringify(prof.map((s) => s.kind+':'+s.label)));
      assert.ok(prof.some((s) => s.kind === 'like-cat' || s.kind === 'like-user' || s.source === 'Likes'), 'likes appear in the profile');
      assert.ok(prof.every((s) => s.source && s.reason && s.key));
      const searchSig = prof.find((s) => s.kind === 'search');
      const beforeSug = (await A.get('/api/becka')).body.suggestions;
      await A.post('/api/becka/forget', { key: searchSig.key });
      const after = (await A.get('/api/becka')).body;
      assert.ok(!after.profile.some((s) => s.key === searchSig.key));
      assert.ok(! (await A.get('/api/searches')).body.searches.some((q) => q.query === searchSig.label) || searchSig.kind !== 'search');
      // suggestions still proposals only
      const fol = (await A.get('/api/following')).body;
      await A.get('/api/becka');
      assert.deepEqual((await A.get('/api/following')).body, fol);
      const sug = (await A.get('/api/becka')).body.suggestions;
      assert.ok(sug.every((x) => /^Why:/i.test(x.reason) || /No posts|never posted|follow it but also hide|saved/.test(x.reason)), JSON.stringify(sug.map((x) => x.reason)));
      const ask = await A.post('/api/becka/ask', { text: 'sourdough baking' });
      assert.equal(ask.status, 200, JSON.stringify(ask.body));
      assert.equal(ask.body.aiUsed, false);
      assert.ok(ask.body.suggestions.some((s) => s.kind === 'subject' && /sourdough/i.test(s.title)), JSON.stringify(ask.body.suggestions.map((s) => s.title)));
      assert.ok(ask.body.interests.some((s) => /Food/i.test(s.title)), 'offers to add Food interest');
      assert.ok(ask.body.suggestions.every((s) => s.accept && s.reason));
      const fol2 = (await A.get('/api/following')).body;
      assert.deepEqual(fol2, fol, 'Ask Becka never follows on its own');
      const emptyAsk = (await A.post('/api/becka/ask', { text: 'zzzxyqnotarealtopic999' })).body;
      assert.equal(emptyAsk.suggestions.length, 0, 'no invented creators or topics');
      assert.equal((await A.post('/api/becka/ask', { text: 'x' })).status, 400);
    });
    console.log('Beck + Becka (two helpers, proposal-only)');
    const kbm = require('../src/knowledge'); const placesMod = require('../src/places');
    await t('helper endpoints require sign-in', async () => {
      for (const u of ['/api/beck', '/api/beck/places', '/api/beck/topic/food/coffee', '/api/beck/topic-list/food']) assert.equal((await anon.get(u)).status, 401, u);
      for (const u of ['/api/beck/ask', '/api/beck/follow-topic', '/api/beck/follow-place', '/api/beck/dismiss']) assert.equal((await anon.post(u, {})).status, 401, u);
    });
    await t('knowledge base covers all 10 categories with subtopics, related topics, explainers, sources and place types', async () => {
      const CATS = require('../src/categories');
      assert.equal(CATS.length, 10);
      for (const c of CATS) {
        const cat = kbm.category(c.slug); assert.ok(cat, c.slug);
        assert.ok(cat.topics.length >= 10, `${c.slug} has ${cat.topics.length} topics`);
        assert.ok(cat.intro && cat.intro.length > 30 && cat.people.length >= 3 && cat.places.length >= 1, c.slug + ' intro/people/places');
        cat.places.forEach((f) => placesMod.filterQL(f));
        for (const tp of cat.topics) {
          assert.ok(tp.about && tp.about.length >= 60, tp.key + ' explainer');
          assert.ok(tp.sources && tp.sources.length >= 1, tp.key + ' sources');
          assert.ok((tp.aka || []).length >= 2, tp.key + ' aliases');
          assert.ok(tp.related.length >= 1 && kbm.related(tp).length === tp.related.length, tp.key + ' related resolve');
          (tp.osm || []).forEach((f) => placesMod.filterQL(f));
        }
        assert.ok(cat.topics.some((tp) => tp.osm && tp.osm.length), c.slug + ' has at least one place-type topic');
      }
      assert.ok(kbm.TOPICS.length >= 100, 'at least 100 topics, got ' + kbm.TOPICS.length);
      const raw = JSON.stringify(kbm.KB); assert.ok(!/@\w{3,}/.test(raw), 'no @handles (no accounts) in the knowledge base');
      assert.equal(kbm.match('best ramen in Lisbon')[0].topic.key, 'food/ramen-noodles');
      assert.deepEqual(kbm.placeIntent('best ramen in Lisbon'), { wants: true, near: false, city: 'Lisbon' });
      assert.ok(kbm.placeIntent('climbing near me').near);
    });
    let eve;
    await t('Beck cold start: a brand-new user with nothing followed still gets topics from every interest, each with a Why; nothing is followed', async () => {
      eve = new Client('eve'); await signup(eve, 'eve');
      const r = (await eve.get('/api/beck')).body;
      assert.equal(r.coldStart, true);
      assert.ok(r.suggestions.length >= 10, 'got ' + r.suggestions.length);
      assert.equal(new Set(r.suggestions.map((s) => s.topic.category)).size, 10, 'one from every interest');
      assert.ok(r.suggestions.every((s) => /^Why: /.test(s.reason) && s.accept.action === 'followTopic' && s.topic.about));
      assert.equal(r.explore.length, 10);
      const f = (await eve.get('/api/following')).body;
      assert.equal(f.subjects.length + f.creators.length + f.centers.length + f.categories.length, 0, 'GET never follows');
      const bk = (await eve.get('/api/becka')).body;
      assert.equal(bk.suggestions.length, 0, 'Becka invents no people');
      assert.ok(bk.coldStart.length >= 1 && bk.coldStart.every((c) => c.people.length >= 3), 'Becka teaches which kinds of people to look for');
    });
    await t('Beck proposals use interests + searches with a Why; following happens only on the tap; followed and dismissed topics drop out', async () => {
      const cats = (await eve.get('/api/categories')).body.categories;
      await eve.put('/api/me', { interests: [cats.find((c) => c.slug === 'food').id] });
      await eve.get('/api/search?q=espresso');
      const before = (await eve.get('/api/following')).body;
      const r = (await eve.get('/api/beck')).body;
      assert.equal(r.coldStart, false);
      const coffee = r.suggestions.find((s) => s.topic.key === 'food/coffee');
      assert.ok(coffee, JSON.stringify(r.suggestions.map((s) => s.topic.key)));
      assert.ok(/you searched “espresso”/.test(coffee.reason), coffee.reason);
      assert.ok(r.suggestions.some((s) => /you chose Food and hospitality/.test(s.reason)));
      assert.deepEqual((await eve.get('/api/following')).body, before, 'proposals never follow');
      for (let i = 0; i < 2; i++) await eve.get('/api/beck');
      assert.deepEqual((await eve.get('/api/following')).body, before);
      // the tap
      const fr = await eve.post('/api/beck/follow-topic', { topic: 'food/coffee' }); assert.equal(fr.status, 200, JSON.stringify(fr.body));
      const after = (await eve.get('/api/following')).body;
      assert.ok(after.subjects.some((s) => s.name === 'Coffee' && s.categorySlug === 'food'), 'Coffee subject followed');
      assert.equal((await eve.post('/api/beck/follow-topic', { topic: 'food/coffee' })).status, 200, 'idempotent');
      assert.equal((await eve.post('/api/beck/follow-topic', { topic: 'food/not-a-topic' })).status, 400);
      const r2 = (await eve.get('/api/beck')).body;
      assert.ok(!r2.suggestions.some((s) => s.topic.key === 'food/coffee'), 'followed topic not proposed again');
      assert.ok(r2.suggestions.some((s) => /related to “Coffee”, which you follow/.test(s.reason)), JSON.stringify(r2.suggestions.map((s) => s.reason)));
      const tp = (await eve.get('/api/beck/topic/food/coffee')).body;
      assert.equal(tp.following, true); assert.ok(tp.subject.followers >= 1); assert.ok(tp.related.length >= 1); assert.equal(tp.handoff.to, 'becka');
      assert.equal((await eve.get('/api/beck/topic/food/nope')).status, 404);
      const tl = (await eve.get('/api/beck/topic-list/food')).body; assert.ok(tl.topics.find((x) => x.key === 'food/coffee').following);
      // Following the topic is a real follow: a post on that subject reaches the feed
      const sub = after.subjects.find((s) => s.name === 'Coffee');
      await C.post('/api/posts', { body: 'Pulled a great shot today', category: 'food', subject: sub.id });
      assert.ok((await eve.get('/api/feed')).body.posts.some((p) => p.body === 'Pulled a great shot today'), 'follow-only feed shows the followed subject');
      // Not now
      const target = r2.suggestions[0];
      assert.equal((await eve.post('/api/beck/dismiss', { key: target.key })).status, 200);
      assert.ok(!(await eve.get('/api/beck')).body.suggestions.some((s) => s.key === target.key), 'dismissed topic gone');
      const askAfter = (await eve.post('/api/beck/ask', { text: target.topic.name })).body;
      assert.ok(!askAfter.suggestions.some((s) => s.key === target.key), 'dismissed topic not offered by Ask either');
      assert.equal((await eve.post('/api/beck/dismiss', { key: 'user:1' })).status, 400, 'Beck only dismisses his own keys');
      // unfollow from the topic page
      assert.equal((await eve.req('DELETE', '/api/beck/follow-topic', { topic: 'food/coffee' })).status, 200);
      assert.ok(!(await eve.get('/api/following')).body.subjects.some((s) => s.name === 'Coffee'));
    });
    await t('Ask Beck works with no AI key: knowledge-base answers, Why on every card, honest misses, handoffs both ways', async () => {
      const a = (await eve.post('/api/beck/ask', { text: 'I want to get into marathon training' })).body;
      assert.equal(a.aiUsed, false);
      assert.ok(a.suggestions.some((s) => s.topic.key === 'sports/running'), JSON.stringify(a.suggestions.map((s) => s.topic.key)));
      assert.ok(/^Running and|^Running:/.test(a.reply) || /Running/.test(a.reply), a.reply);
      assert.ok(a.suggestions.concat(a.deeper).every((s) => /^Why: /.test(s.reason) && s.accept));
      assert.ok(a.deeper.length >= 1, 'offers related topics to go deeper');
      assert.equal(a.handoff.to, 'becka');
      const miss = (await eve.post('/api/beck/ask', { text: 'zzzxyq qwvvb' })).body;
      assert.equal(miss.suggestions.length, 0); assert.ok(/don’t know/.test(miss.reply));
      const cat = (await eve.post('/api/beck/ask', { text: 'sports' })).body; assert.ok(cat.suggestions.length >= 3, 'a bare interest word gives its starter topics');
      const pl = (await eve.post('/api/beck/ask', { text: 'museums in Lisbon' })).body;
      assert.equal(pl.placeQuestion, true); assert.ok(pl.places && (pl.places.unavailable || pl.places.needLocation), 'geocoder off → says so, invents nothing');
      assert.equal((await eve.post('/api/beck/ask', { text: 'x' })).status, 400);
      assert.equal((await eve.post('/api/beck/ask', { text: 'y'.repeat(281) })).status, 400);
      const bk = (await eve.post('/api/becka/ask', { text: 'coffee places near me' })).body;
      assert.equal(bk.handoff.to, 'beck'); assert.ok(/places/.test(bk.handoff.label)); assert.ok(bk.teach.some((x) => x.topic === 'Coffee' && x.lookFor.length >= 2));
      const bk2 = (await eve.post('/api/beck/ask', { text: 'who should I follow for pizza' })).body; assert.equal(bk2.handoff.to, 'becka');
      const nowhere = (await eve.get('/api/beck/places')).body; assert.ok(nowhere.needLocation || nowhere.unavailable, JSON.stringify(nowhere));
      assert.deepEqual((await eve.get('/api/following')).body.centers, [], 'asking never follows a place');
    });
    await t('Becka: friends who follow you get a Follow back card with a Why; role labels; still proposal-only', async () => {
      const fan = B; const ufan = (await B.get('/api/me')).body.user;
      assert.equal((await fan.post('/api/follows', { type: 'user', id: (await eve.get('/api/me')).body.user.id })).status, 200);
      const before = (await eve.get('/api/following')).body;
      const s = (await eve.get('/api/becka')).body.suggestions;
      const fb = s.find((x) => x.kind === 'friend' && x.accept.id === ufan.id);
      assert.ok(fb, JSON.stringify(s.map((x) => x.title)));
      assert.ok(/^Why: @bob follows you/.test(fb.reason), fb.reason); assert.equal(fb.role, 'Friend · follows you');
      assert.deepEqual((await eve.get('/api/following')).body, before);
      await eve.post('/api/becka/dismiss', { key: fb.key });
      assert.ok(!(await eve.get('/api/becka')).body.suggestions.some((x) => x.key === fb.key), 'Not now respected');
    });
    console.log('Capture + centers');
    let cap1;
    await t('capture: EXIF GPS read, then stripped from stored file; suggestions have sources', async () => {
      const r = await A.req('POST', '/api/captures', undefined, { form: postForm({}, jpgGps, 'c.jpg', 'image/jpeg') }); assert.equal(r.status, 200, JSON.stringify(r.body));
      const d = r.body.draft; assert.ok(d.place && Math.abs(d.place.lat - 40.7667) < 0.01 && d.place.lng < -73.9, JSON.stringify(d.place)); assert.equal(d.place.source, 'photo');
      assert.equal(d.suggestions.category, null, 'unresolved place + no note → no invented category');
      const stored = fs.readdirSync(TMP + '/uploads').filter((f) => f.endsWith('.jpg'))[0];
      const exifr = require('exifr'); const g = await exifr.gps(path.join(TMP, 'uploads', stored)).catch(() => null); assert.ok(!g || !g.latitude, 'GPS stripped');
      cap1 = d;
    });
    await t('capture: note drives suggestions; publish in one call → followers see it', async () => {
      const s = (await A.post(`/api/captures/${cap1.id}/suggest`, { note: 'Great dinner at the new restaurant', place: { name: 'Chez Test' } })).body.suggestions; assert.equal(s.category.slug, 'food'); assert.equal(s.category.source, 'note');
      const pub = await A.post(`/api/captures/${cap1.id}/publish`, { note: 'Dinner', category: 'food', place: { name: 'Chez Test', includeLocation: false }, center: { attraction: 'Duck Confit', whole: 'Chez Test' } });
      assert.equal(pub.status, 200, JSON.stringify(pub.body)); assert.equal(pub.body.post.isCapture, true); assert.equal(pub.body.post.place.lat, null);
      assert.equal((await A.post(`/api/captures/${cap1.id}/publish`, {})).status, 404, 'draft consumed');
      // bob follows alice's creator → sees; carol does not
      await B.post('/api/follows', { type: 'user', id: ua.id });
      assert.ok((await B.get('/api/feed')).body.posts.some((p) => p.id === pub.body.post.id));
      assert.ok(!(await C.get('/api/feed')).body.posts.some((p) => p.id === pub.body.post.id));
      assert.equal((await A.get('/api/users/alice?captures=1')).body.posts.length, 1, 'gallery');
    });
    await t('another user cannot touch my draft', async () => {
      const r = await A.req('POST', '/api/captures', undefined, { form: postForm({}, png) }); const id = r.body.draft.id;
      assert.equal((await B.post(`/api/captures/${id}/publish`, { category: 'food' })).status, 404); assert.equal((await B.del('/api/captures/' + id)).status, 404); await A.del('/api/captures/' + id);
    });
    await t('expansion: same center joins one thread; follow rule governs related', async () => {
      const mk = async (cl, whole, att, body) => (await cl.req('POST', '/api/posts', undefined, { form: postForm({ body, category: 'entertainment', center: JSON.stringify({ larger: 'City Museum', whole, attraction: att }) }, png) })).body.post;
      const a1 = await mk(A, 'Van Gogh Exhibit', 'Starry Night', 'a1'); const b1 = await mk(B, 'Van Gogh Exhibit', 'Starry Night', 'b1'); const b2 = await mk(B, 'Van Gogh Exhibit', 'Sunflowers', 'b2'); const c1 = await mk(C, 'Modern Hall', 'Cube', 'c1');
      assert.equal(a1.center.chain.join('>'), 'City Museum>Van Gogh Exhibit>Starry Night');
      // alice follows bob; carol is not followed
      let rel = (await A.get(`/api/posts/${a1.id}/related`)).body; assert.deepEqual(rel.posts.map((p) => p.body).sort(), ['b1', 'b2']); assert.equal(rel.scope.name, 'Van Gogh Exhibit');
      assert.ok(!rel.posts.some((p) => p.body === 'c1'));
      const th = (await A.get(`/api/centers/${a1.center.chain.length ? a1.center.id : 0}`)).body; assert.ok(th.total >= 1);
      const root = (await A.get('/api/centers/search?q=City Museum')).body.centers[0]; const whole = (await A.get(`/api/centers/${root.id}`)).body;
      assert.deepEqual(whole.posts.map((p) => p.body).sort(), ['a1', 'b1', 'b2'], 'museum thread excludes unfollowed carol'); assert.ok(whole.notFollowed >= 1);
      await A.post('/api/follows', { type: 'user', id: uc.id }); assert.equal((await A.get(`/api/centers/${root.id}`)).body.posts.length, 4, 'following carol widens it');
      const b3 = await mk(B, 'Van Gogh Exhibit', 'Irises', 'b3'); assert.equal((await A.get(`/api/posts/${a1.id}/related`)).body.count, 3, 'new capture widens the thread');
      // carol (follows bob + alice? only bob via earlier like test) sees only followed
      const cr = (await C.get(`/api/posts/${c1.id}/related`)).body; assert.equal(cr.count, 0, 'carol has no followed related items at Modern Hall');
    });
    await t('following a center puts those posts in the follower\'s feed only', async () => {
      const center = (await A.get('/api/centers/search?q=Van+Gogh')).body.centers[0] || (await A.get('/api/centers/search?q=City+Museum')).body.centers[0];
      assert.ok(center, 'expected a center from earlier posts');
      assert.equal(typeof (await A.get('/api/centers/' + center.id)).body.center.following, 'boolean');
      // Reuse dave (empty follows, already signed up — a new signup would trip the rate limit)
      assert.ok(dave, 'dave client from earlier test');
      assert.equal((await dave.get('/api/feed')).body.posts.length, 0);
      assert.equal((await dave.post('/api/follows', { type: 'center', id: center.id })).status, 200);
      const feed = (await dave.get('/api/feed')).body.posts;
      assert.ok(feed.length >= 1, 'following the center fills the feed, got ' + feed.length);
      assert.ok(feed.every((p) => p.center), JSON.stringify(feed.map((p) => p.why)));
      assert.ok(feed.some((p) => (p.why || []).some((w) => /place or attraction|You follow/i.test(w))));
    });

    await t('vision hook: off without key (never fakes tags)', async () => { const r = await A.req('POST', '/api/captures', undefined, { form: postForm({}, png) }); assert.equal(r.body.draft.visionEnabled, false); assert.equal(r.body.draft.visionUsed, false); await A.del('/api/captures/' + r.body.draft.id); });
    await t('official logo and icons are served as static files (not swallowed by the SPA)', async () => {
      for (const u of ['/brand/logo-full.png','/brand/logo-full.webp','/brand/logo-mark.png','/brand/icon-192.png','/brand/favicon-32.png','/brand/favicon-180.png','/brand/icon-512.png','/manifest.webmanifest']) {
        const r = await fetch(BASE + u); assert.equal(r.status, 200, u + ' ' + r.status);
        if (u.endsWith('.png')) assert.ok(r.headers.get('content-type').includes('image/png'), u);
        if (u.endsWith('.webp')) assert.ok(r.headers.get('content-type').includes('image/webp'), u);
      }
      const miss = await fetch(BASE + '/brand/does-not-exist.png'); assert.equal(miss.status, 404);
      const html = await (await fetch(BASE + '/')).text();
      assert.ok(html.includes('/brand/favicon-32.png') && html.includes('/brand/favicon-180.png') && html.includes('/brand/icon-192.png'));
    });
    await t('headers: security headers + uploads need auth + SPA fallback', async () => {
      const r = await fetch(BASE + '/'); assert.ok(r.headers.get('content-security-policy').includes("script-src 'self'")); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      const stored = fs.readdirSync(TMP + '/uploads')[0]; assert.equal((await fetch(BASE + '/uploads/' + stored)).status, 401);
      const ok = await fetch(BASE + '/uploads/' + stored, { headers: { cookie: A.cookie } }); assert.equal(ok.status, 200);
      assert.equal((await fetch(BASE + '/some/spa/route')).status, 200);
    });

    console.log('Supabase Storage mode (mock Storage API)');
    await t('uploads go to Supabase Storage (not local disk); media served via signed-URL redirect; delete removes object', async () => {
      const objects = new Map(); const calls = [];
      const mock = http.createServer((req, res) => {
        const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
          const body = Buffer.concat(chunks); calls.push(req.method + ' ' + req.url);
          if (req.headers.authorization !== 'Bearer srk-test') { res.writeHead(401); return res.end(); }
          const m = req.url.match(/^\/storage\/v1\/object\/(sign\/)?([^/]+)\/([^?]+)/);
          if (m && m[1] && req.method === 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ signedURL: `/object/sign/${m[2]}/${m[3]}?token=abc` })); }
          // Like the real bucket: allowed_mime_types without image/avif → 400 for that format only.
          if (m && req.method === 'POST' && req.headers['content-type'] === 'image/avif') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"statusCode":"415","error":"invalid_mime_type"}'); }
          if (m && req.method === 'POST') { objects.set(m[3], { body, type: req.headers['content-type'] }); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"Key":"ok"}'); }
          const rd = req.url.match(/^\/storage\/v1\/object\/authenticated\/[^/]+\/([^?]+)/);
          if (rd && req.method === 'GET') { const o = objects.get(rd[1]); if (!o) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': o.type }); return res.end(o.body); }
          if (m && req.method === 'DELETE') { objects.delete(m[3]); res.writeHead(200); return res.end('{}'); }
          if (req.url.startsWith('/storage/v1/object/sign/') && req.method === 'GET') { res.writeHead(200); return res.end(); }
          res.writeHead(404); res.end();
        });
      });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r));
      const mport = mock.address().port; const SPORT = await harness.freePorts(1);
      const s2 = await spawnServer(SPORT, { SUPABASE_URL: `http://127.0.0.1:${mport}`, SUPABASE_SERVICE_ROLE_KEY: 'srk-test', SUPABASE_BUCKET: 'media', UPLOAD_DIR: TMP + '/uploads-supabase' });
      try {
        const S = `http://127.0.0.1:${SPORT}`;
        let cookie = '';
        const rq = async (m, u, body, form) => { const h = {}; if (cookie) h.cookie = cookie; if (body) h['content-type'] = 'application/json'; const r = await fetch(S + u, { method: m, headers: h, body: form || (body ? JSON.stringify(body) : undefined), redirect: 'manual' }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r; };
        assert.equal((await rq('POST', '/api/auth/signup', { acceptConduct: true, username: 'sup', email: 'sup@example.test', password: 'password123' })).status, 200);
        const fd = postForm({ body: 'cloud', category: 'food' }, png);
        const pr = await rq('POST', '/api/posts', null, fd); assert.equal(pr.status, 200, await pr.clone().text()); const post = (await pr.json()).post;
        const name = post.media.url.split('/').pop();
        // Background variants: a format the bucket refuses (AVIF) is skipped; the WebP variants still land.
        let pv = null; for (let i = 0; i < 60; i++) { pv = await (await rq('GET', '/api/posts/' + post.id)).json(); if (pv.post.media.variants) break; await new Promise((r) => setTimeout(r, 150)); }
        assert.ok(pv.post.media.variants && pv.post.media.variants.thumb && pv.post.media.variants.display, 'webp variants stored despite AVIF refusal: ' + JSON.stringify(pv.post.media));
        assert.ok(!pv.post.media.variants.avif, 'refused AVIF is not advertised');
        assert.ok(objects.has(name.replace(/\.png$/, '_t.webp')));
        assert.ok(objects.has(name), 'object stored in mock bucket'); assert.equal(objects.get(name).type, 'image/png');
        assert.ok(!fs.existsSync(TMP + '/uploads-supabase') || fs.readdirSync(TMP + '/uploads-supabase').length === 0, 'nothing persisted on local disk');
        assert.deepEqual(fs.readdirSync(TMP + '/tmpup'), [], 'temp file removed');
        const un = await fetch(S + post.media.url, { redirect: 'manual' }); assert.equal(un.status, 401, 'media requires sign-in');
        const red = await rq('GET', post.media.url); assert.equal(red.status, 302); assert.ok(red.headers.get('location').startsWith(`http://127.0.0.1:${mport}/storage/v1/object/sign/media/${name}?token=`), red.headers.get('location'));
        const home = await fetch(S + '/'); assert.ok(home.headers.get('content-security-policy').includes(`img-src 'self' data: blob: http://127.0.0.1:${mport}`));
        assert.equal((await rq('DELETE', '/api/posts/' + post.id)).status, 200); await new Promise((r) => setTimeout(r, 300)); assert.ok(!objects.has(name), 'object deleted from bucket with the post'); assert.ok(![...objects.keys()].some((k) => k.startsWith(name.replace(/\.png$/, ''))), 'variants deleted too');
      } finally { s2.kill(); mock.close(); }
    });
    await t('geocoder (Nominatim) + vision hooks: place type -> category, cache, vision tags only when key set', async () => {
      let nominatimHits = 0; let visionHits = 0;
      const mock = http.createServer((req, res) => {
        const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
          if (req.url.startsWith('/reverse')) { nominatimHits++; assert.ok(/Feedessa\/1\.0/.test(req.headers['user-agent']), 'identifying UA'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ name: 'City Art Museum', category: 'tourism', type: 'museum', display_name: 'City Art Museum, Springfield', address: { city: 'Springfield' } })); }
          if (req.url.startsWith('/v1/chat')) { visionHits++; assert.equal(req.headers.authorization, 'Bearer vk-test'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: '{"subject":"oil painting","attraction":"Starry Night","whole":"Van Gogh Exhibit","category":"entertainment"}' } }] })); }
          res.writeHead(404); res.end();
        });
      });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r)); const mp = mock.address().port;
      const geoPort = await harness.freePorts(1); const s3 = await spawnServer(geoPort, { GEOCODER_DISABLED: '', NOMINATIM_URL: `http://127.0.0.1:${mp}`, GEOCODER_CONTACT: 'test@example.test', VISION_API_KEY: 'vk-test', VISION_API_URL: `http://127.0.0.1:${mp}/v1/chat/completions` });
      try {
        const X = new Client('geo'); X.cookie = ''; const orig = BASE;
        const call = async (m, u, b, form) => { const h = {}; if (X.cookie) h.cookie = X.cookie; if (b) h['content-type'] = 'application/json'; const r = await fetch(`http://127.0.0.1:${geoPort}${u}`, { method: m, headers: h, body: form || (b ? JSON.stringify(b) : undefined) }); const sc = r.headers.get('set-cookie'); if (sc) X.cookie = sc.split(';')[0]; return { status: r.status, body: await r.json() }; };
        await call('POST', '/api/auth/signup', { acceptConduct: true, username: 'geo1', email: 'geo1@example.test', password: 'password123' });
        const d1 = (await call('POST', '/api/captures', null, postForm({}, jpgGps, 'c.jpg', 'image/jpeg'))).body.draft;
        assert.equal(d1.place.name, 'City Art Museum'); assert.equal(d1.place.resolved, true); assert.equal(d1.suggestions.category.slug, 'entertainment'); assert.equal(d1.suggestions.category.source, 'place');
        assert.equal(d1.visionUsed, true); assert.equal(d1.suggestions.center.attraction, 'Starry Night'); assert.equal(d1.suggestions.center.whole, 'Van Gogh Exhibit'); assert.equal(d1.suggestions.center.source, 'vision');
        await call('POST', '/api/captures', null, postForm({}, jpgGps, 'c.jpg', 'image/jpeg')); assert.equal(nominatimHits, 1, 'second lookup of same spot served from cache table'); assert.equal(visionHits, 2);
      } finally { s3.kill(); mock.close(); }
    });
    await t('capture location: Nominatim refusal (HTTP 629) falls back to Photon reverse geocoding', async () => {
      const hits = { nom: 0, photon: 0 };
      const mock = http.createServer((req, res) => {
        req.resume(); req.on('end', () => {
          if (req.url.startsWith('/reverse')) { hits.nom++; res.writeHead(629); return res.end('Bandwidth limit exceeded'); }
          if (req.url.startsWith('/photon/reverse')) { hits.photon++; const u = new URL(req.url, 'http://x'); assert.equal(u.searchParams.get('lat'), '48.8606'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [2.3376, 48.8606] }, properties: { osm_key: 'tourism', osm_value: 'museum', name: 'Louvre Museum', city: 'Paris', country: 'France' } }] })); }
          res.writeHead(404); res.end();
        });
      });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r)); const mp = mock.address().port; const P = await harness.freePorts(1);
      const s6 = await spawnServer(P, { GEOCODER_DISABLED: '', NOMINATIM_URL: `http://127.0.0.1:${mp}`, PHOTON_URL: `http://127.0.0.1:${mp}/photon`, GEOCODER_CONTACT: 'test@example.test' });
      try {
        let cookie = '';
        const call = async (m, u, b, form) => { const h = {}; if (cookie) h.cookie = cookie; if (b) h['content-type'] = 'application/json'; const r = await fetch(`http://127.0.0.1:${P}${u}`, { method: m, headers: h, body: form || (b ? JSON.stringify(b) : undefined) }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, body: await r.json() }; };
        await call('POST', '/api/auth/signup', { acceptConduct: true, username: 'geofb', email: 'geofb@example.test', password: 'password123' });
        const d = (await call('POST', '/api/captures', null, postForm({ lat: '48.8606', lng: '2.3376' }, png))).body.draft;
        assert.equal(d.place.name, 'Louvre Museum', JSON.stringify(d.place)); assert.equal(d.place.locality, 'Paris'); assert.equal(d.place.resolved, true);
        assert.equal(d.suggestions.category.slug, 'entertainment', 'museum -> entertainment from the Photon place type');
        assert.deepEqual(hits, { nom: 1, photon: 1 });
        // a refusal pauses Nominatim: the next new spot goes straight to Photon
        const d2 = (await call('POST', '/api/captures/' + d.id + '/locate', { lat: 48.8606, lng: 2.3377 })).body;
        assert.equal(d2.place.resolved, true); assert.deepEqual(hits, { nom: 1, photon: 2 });
      } finally { s6.kill(); mock.close(); }
    });
    await t('capture location: when Nominatim and Photon both fail, Overpass names the nearest place', async () => {
      const hits = { nom: 0, photon: 0, overpass: 0 };
      const mock = http.createServer((req, res) => {
        const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
          if (req.url.startsWith('/reverse')) { hits.nom++; res.writeHead(629); return res.end('Bandwidth limit exceeded'); }
          if (req.url.startsWith('/photon/reverse')) { hits.photon++; res.writeHead(503); return res.end(); }
          if (req.url.startsWith('/interpreter')) {
            hits.overpass++;
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ elements: [{ type: 'node', id: 77, lat: 41.0001, lon: -74.0001, tags: { name: 'Overpass Cafe', amenity: 'cafe', 'addr:city': 'Hoboken' } }] }));
          }
          res.writeHead(404); res.end();
        });
      });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r)); const mp = mock.address().port; const P = await harness.freePorts(1);
      const s7 = await spawnServer(P, { GEOCODER_DISABLED: '', NOMINATIM_URL: `http://127.0.0.1:${mp}`, PHOTON_URL: `http://127.0.0.1:${mp}/photon`, OVERPASS_URL: `http://127.0.0.1:${mp}/interpreter`, GEOCODER_CONTACT: 'test@example.test' });
      try {
        let cookie = '';
        const call = async (m, u, b, form) => { const h = {}; if (cookie) h.cookie = cookie; if (b) h['content-type'] = 'application/json'; const r = await fetch(`http://127.0.0.1:${P}${u}`, { method: m, headers: h, body: form || (b ? JSON.stringify(b) : undefined) }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, body: await r.json() }; };
        await call('POST', '/api/auth/signup', { acceptConduct: true, username: 'geofb2', email: 'geofb2@example.test', password: 'password123' });
        const d = (await call('POST', '/api/captures', null, postForm({ lat: '41.0000', lng: '-74.0000' }, png))).body.draft;
        assert.equal(d.place.name, 'Overpass Cafe', JSON.stringify(d.place)); assert.equal(d.place.locality, 'Hoboken'); assert.equal(d.place.resolved, true);
        assert.equal(hits.overpass, 1); assert.equal(hits.photon, 1);
        const d2 = (await call('POST', '/api/captures/' + d.id + '/locate', { lat: 41.0000, lng: -74.0000 })).body;
        assert.equal(d2.place.name, 'Overpass Cafe'); assert.equal(hits.overpass, 1);
      } finally { s7.kill(); mock.close(); }
    });
    await t('Ask Becka optional AI expands terms, then matches only real records', async () => {
      let hits = 0;
      const mock = http.createServer((req, res) => {
        const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
          if (req.url.includes('/v1/chat')) { hits++; assert.equal(req.headers.authorization, 'Bearer bk-test'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: '["sourdough","artisan bread"]' } }] })); }
          res.writeHead(404); res.end();
        });
      });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r));
      const mp = mock.address().port; const P = await harness.freePorts(1);
      const s3 = await spawnServer(P, { BECKA_AI_API_KEY: 'bk-test', BECKA_AI_API_URL: `http://127.0.0.1:${mp}/v1/chat/completions` });
      try {
        const X = new Client('ai');
        // swap this client's base by wrapping
        const origReq = X.req.bind(X);
        X.req = (m, u, b, o) => origReq(m, u.replace('http://127.0.0.1:'+PORT, 'http://127.0.0.1:'+P).startsWith('/api') ? u : u, b, o);
        // simpler: raw fetch
        let cookie = '';
        const call = async (m, u, b) => { const h = {}; if (cookie) h.cookie = cookie; if (b) h['content-type'] = 'application/json'; const r = await fetch('http://127.0.0.1:'+P+u, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, body: await r.json() }; };
        await call('POST', '/api/auth/signup', { acceptConduct: true, username: 'aibecka', email: 'aibecka@example.test', password: 'password123' });
        await call('PUT', '/api/me', { onboarded: true });
        // seed a subject on the shared DB? This server uses the SAME DATABASE_URL, so Sourdough Baking already exists
        const ask = await call('POST', '/api/becka/ask', { text: 'bread' });
        assert.equal(ask.status, 200, JSON.stringify(ask.body));
        assert.equal(ask.body.aiUsed, true); assert.ok(ask.body.expanded.includes('sourdough') || ask.body.expanded.includes('artisan bread'));
        assert.ok(hits >= 1);
        assert.ok(ask.body.suggestions.some((s) => /sourdough/i.test(s.title)), JSON.stringify(ask.body.suggestions.map((s)=>s.title)));
        assert.ok(!ask.body.suggestions.some((s) => /invented|fake/i.test(s.title)));
      } finally { s3.kill(); mock.close(); }
    });
    await t('Beck places: OpenStreetMap lookups (mocked) with contact User-Agent, cached; Follow only on tap; Not now respected; Overpass outage falls back to Nominatim; full outage is honest', async () => {
      const hits = { search: 0, near: 0, overpass: 0, meteo: 0 }; let overpassDown = false; let nominatimDown = false; let photonDown = false; let meteoDown = false; const uas = new Set(); hits.photon = 0;
      const mock = http.createServer((req, res) => {
        const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
          uas.add(req.headers['user-agent']);
          const json = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
          if (req.url.startsWith('/v1/search')) {
            hits.meteo = (hits.meteo || 0) + 1; if (meteoDown) { res.writeHead(503); return res.end(); }
            const u = new URL(req.url, 'http://x'); const q = u.searchParams.get('name') || '';
            if (/nowhere/i.test(q)) return json(200, { results: [] });
            return json(200, { results: [{ name: q.split(',')[0], latitude: 12.0, longitude: 12.0, country: 'Testland', admin1: 'Test' }] });
          }
          if (req.url.startsWith('/interpreter')) {
            hits.overpass++; if (overpassDown) { res.writeHead(504); return res.end('busy'); }
            const q = decodeURIComponent(Buffer.concat(chunks).toString().replace(/^data=/, ''));
            assert.ok(/\[out:json\]/.test(q) && /around:\d+,/.test(q) && /\["name"\]/.test(q), q);
            return json(200, { elements: [
              { type: 'node', id: 101, lat: 40.0012, lon: -75.0011, tags: { name: 'Bean There Cafe', amenity: 'cafe', cuisine: 'coffee_shop', 'addr:street': 'Main St', 'addr:housenumber': '5' } },
              { type: 'way', id: 202, center: { lat: 40.004, lon: -75.003 }, tags: { name: 'Grand Art Museum', tourism: 'museum', wikidata: 'Q1', website: 'https://museum.example' } },
              { type: 'node', id: 303, lat: 40.002, lon: -75.002, tags: { amenity: 'cafe' } },
            ] });
          }
          if (req.url.startsWith('/photon/api')) {
            hits.photon++; if (photonDown) { res.writeHead(503); return res.end(); }
            const u = new URL(req.url, 'http://x');
            if (u.searchParams.get('bbox')) return json(200, { features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [12.0011, 12.0012] }, properties: { osm_type: 'N', osm_id: 4242, osm_key: 'amenity', osm_value: 'restaurant', name: 'Photon Pizzeria' } }, { type: 'Feature', geometry: { type: 'Point', coordinates: [12.002, 12.002] }, properties: { osm_type: 'W', osm_id: 5, osm_key: 'highway', osm_value: 'residential', name: 'Photon Road' } }] });
            return json(200, { features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [12.0, 12.0] }, properties: { osm_type: 'R', osm_id: 1, name: u.searchParams.get('q'), country: 'Testland' } }] });
          }
          if (req.url.startsWith('/search')) {
            if (nominatimDown) { res.writeHead(503); return res.end(); }
            const u = new URL(req.url, 'http://x');
            if (u.searchParams.get('bounded') === '1') { hits.near++; return json(200, [{ osm_type: 'node', osm_id: 909, lat: '41.0101', lon: '-76.0102', category: 'amenity', type: 'cafe', name: 'Fallback Roasters' }, { osm_type: 'way', osm_id: 1, lat: '40.01', lon: '-75.01', category: 'highway', type: 'residential', name: 'Some Road' }]); }
            hits.search++;
            const q = u.searchParams.get('q');
            if (/nowhere/i.test(q)) return json(200, []);
            return json(200, [{ lat: /other/i.test(q) ? '41.0' : '40.0', lon: /other/i.test(q) ? '-76.0' : '-75.0', name: q.split(',')[0], display_name: q + ', Testland' }]);
          }
          res.writeHead(404); res.end();
        });
      });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r)); const mp = mock.address().port; const P = await harness.freePorts(1);
      const s4 = await spawnServer(P, { GEOCODER_DISABLED: '', NOMINATIM_URL: `http://127.0.0.1:${mp}`, OVERPASS_URL: `http://127.0.0.1:${mp}/interpreter`, PHOTON_URL: `http://127.0.0.1:${mp}/photon`, GEOCODE_FALLBACK_URL: `http://127.0.0.1:${mp}`, GEOCODER_CONTACT: 'beck-test@example.test' });
      try {
        let cookie = '';
        const call = async (m, u, b) => { const h = {}; if (cookie) h.cookie = cookie; if (b) h['content-type'] = 'application/json'; const r = await fetch(`http://127.0.0.1:${P}${u}`, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, body: await r.json() }; };
        await call('POST', '/api/auth/signup', { acceptConduct: true, username: 'placey', email: 'placey@example.test', password: 'password123' });
        await call('PUT', '/api/me', { onboarded: true });
        const r1 = await call('GET', '/api/beck/places?city=Springfield&save=1&topic=food/coffee');
        assert.equal(r1.status, 200, JSON.stringify(r1.body));
        assert.equal(r1.body.where.name, 'Springfield'); assert.ok(/OpenStreetMap/.test(r1.body.attribution));
        const names = r1.body.places.map((p) => p.place.name);
        assert.ok(names.includes('Bean There Cafe') && names.includes('Grand Art Museum'), JSON.stringify(names)); assert.equal(names.length, 2, 'unnamed elements skipped');
        const cafe = r1.body.places.find((p) => p.place.name === 'Bean There Cafe');
        assert.ok(/^Why: it fits “Coffee”, and it’s a cafe/.test(cafe.reason), cafe.reason); assert.equal(cafe.place.address, '5 Main St'); assert.ok(cafe.place.distance < 400);
        assert.equal(cafe.accept.action, 'followPlace'); assert.equal(cafe.following, false);
        assert.ok([...uas].every((u) => /^Feedessa\/1\.0 \(\+beck-test@example\.test\)$/.test(u)), [...uas].join(' | '));
        assert.deepEqual([hits.search, hits.overpass], [1, 1]);
        // cached: same question again → no network
        await call('GET', '/api/beck/places?city=Springfield&topic=food/coffee');
        assert.deepEqual([hits.search, hits.overpass], [1, 1], 'second identical lookup served from the geocache table');
        // the saved city is used when no location is given
        const r2 = await call('GET', '/api/beck/places?topic=food/coffee'); assert.equal(r2.body.where.source, 'saved city'); assert.equal(hits.overpass, 1);
        // proposal-only: nothing followed yet
        assert.equal((await call('GET', '/api/following')).body.centers.length, 0);
        // follow on tap → a real center, idempotent, shows in Following, unknown ref refused
        const f1 = await call('POST', '/api/beck/follow-place', { ref: cafe.place.ref }); assert.equal(f1.status, 200, JSON.stringify(f1.body));
        const f2 = await call('POST', '/api/beck/follow-place', { ref: cafe.place.ref }); assert.equal(f2.body.center.id, f1.body.center.id);
        const fol = (await call('GET', '/api/following')).body.centers; assert.equal(fol.length, 1); assert.equal(fol[0].name, 'Bean There Cafe');
        assert.equal((await call('POST', '/api/beck/follow-place', { ref: 'osm:node/999999' })).status, 404, 'only places Beck really showed');
        assert.equal((await call('POST', '/api/beck/follow-place', { ref: "osm:node/1'; DROP TABLE x" })).status, 404);
        const r3 = (await call('GET', '/api/beck/places?topic=food/coffee')).body; assert.equal(r3.places.find((p) => p.place.ref === cafe.place.ref).following, true);
        // Not now
        const museum = r1.body.places.find((p) => p.place.name === 'Grand Art Museum');
        assert.equal((await call('POST', '/api/beck/dismiss', { key: museum.key })).status, 200);
        assert.ok(!(await call('GET', '/api/beck/places?topic=food/coffee')).body.places.some((p) => p.key === museum.key));
        // Ask Beck with a city does the place lookup inline
        const ask = (await call('POST', '/api/beck/ask', { text: 'coffee in Springfield' })).body;
        assert.ok(ask.places && ask.places.places.length >= 1 && ask.suggestions.some((s) => s.topic.key === 'food/coffee'), JSON.stringify(ask.places));
        // unknown city: honest
        const nf = (await call('GET', '/api/beck/places?city=Nowhereville')).body; assert.ok(nf.needLocation && /couldn’t find/.test(nf.message));
        // Overpass AND Photon down → Nominatim bounded search is the last fallback (roads filtered out)
        overpassDown = true; photonDown = true;
        const fb = (await call('GET', '/api/beck/places?city=Otherton&topic=food/coffee')).body;
        assert.ok(fb.places.some((p) => p.place.name === 'Fallback Roasters'), JSON.stringify(fb)); assert.ok(!fb.places.some((p) => p.place.name === 'Some Road'));
        assert.ok(hits.near >= 1);
        photonDown = false;
        // Overpass down, Photon up → Photon answers the nearby search first; Nominatim is not asked
        const nearBefore = hits.near; const photonBefore = hits.photon;
        const pf = (await call('GET', '/api/beck/places?lat=12.0&lng=12.0&topic=food/pizza')).body;
        assert.ok(pf.places.some((p) => p.place.name === 'Photon Pizzeria'), JSON.stringify(pf));
        assert.equal(hits.near, nearBefore, 'Nominatim not used when Photon answers'); assert.ok(hits.photon > photonBefore);
        // Nominatim refuses (some cloud IPs get blocked) → Photon geocodes the city and finds places (roads filtered out)
        nominatimDown = true;
        const meteoBefore = hits.meteo;
        const ph = (await call('GET', '/api/beck/places?city=Photonville&topic=food/pizza')).body;
        assert.ok(ph.places.some((p) => p.place.name === 'Photon Pizzeria' && p.place.ref === 'osm:node/4242'), JSON.stringify(ph)); assert.ok(!ph.places.some((p) => p.place.name === 'Photon Road'));
        assert.equal((await call('POST', '/api/beck/follow-place', { ref: 'osm:node/4242' })).status, 200, 'a Photon place is followable');
        // Photon also down → Open-Meteo geocodes the city name
        photonDown = true;
        const mt = (await call('GET', '/api/beck/places?city=Meteorville&topic=food/pizza')).body;
        assert.ok(mt.places.some((p) => p.place.name === 'Photon Pizzeria'), JSON.stringify(mt));
        assert.ok(hits.meteo > meteoBefore, 'Open-Meteo used after Nominatim and Photon fail');
        // everything down, new area → honest "unavailable", never invented
        meteoDown = true;
        const down = (await call('GET', '/api/beck/places?lat=10.5&lng=10.5&topic=food/pizza')).body;
        assert.equal(down.unavailable, true); assert.equal(down.places.length, 0);
        assert.ok(!/Error|ECONN/.test(down.message || ''));
        // forgetting the saved city
        assert.equal((await call('DELETE', '/api/beck/city')).status, 200);
      } finally { s4.kill(); mock.close(); }
    });
    await t('Ask Beck optional AI only expands words, then matches the knowledge base (never invents topics)', async () => {
      const mock = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: '["espresso","made-up-thing-xyz"]' } }] })); }); });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r)); const mp = mock.address().port; const P = await harness.freePorts(1);
      const s5 = await spawnServer(P, { BECKA_AI_API_KEY: 'bk-test', BECKA_AI_API_URL: `http://127.0.0.1:${mp}/v1/chat/completions` });
      try {
        let cookie = '';
        const call = async (m, u, b) => { const h = {}; if (cookie) h.cookie = cookie; if (b) h['content-type'] = 'application/json'; const r = await fetch(`http://127.0.0.1:${P}${u}`, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, body: await r.json() }; };
        await call('POST', '/api/auth/signup', { acceptConduct: true, username: 'aibeck', email: 'aibeck@example.test', password: 'password123' });
        await call('PUT', '/api/me', { onboarded: true });
        const a = (await call('POST', '/api/beck/ask', { text: 'my morning pick-me-up drink' })).body;
        assert.equal(a.aiUsed, true);
        const c = a.suggestions.find((s) => s.topic.key === 'food/coffee'); assert.ok(c, JSON.stringify(a.suggestions.map((s) => s.topic.key)));
        assert.ok(/closely related/.test(c.reason));
        assert.ok(a.suggestions.every((s) => kbm.topic(s.topic.key)), 'only knowledge-base topics');
        assert.equal((await call('GET', '/api/beck')).body.aiAvailable, true);
      } finally { s5.kill(); mock.close(); }
    });
    console.log('Permalinks & Open Graph');
    const getHtml = async (url, cookie) => {
      const r = await fetch(BASE + url, { redirect: 'manual', headers: cookie ? { cookie } : {} });
      return { status: r.status, text: await r.text(), headers: r.headers };
    };
    await t('missing permalink is a clean 404, not the SPA', async () => {
      const r = await getHtml('/p/999999999');
      assert.equal(r.status, 404);
      assert.match(r.headers.get('content-type') || '', /text\/html/);
      assert.match(r.text, /isn.t available/i);
      assert.ok(!r.text.includes('id="app"'), 'must not serve the SPA shell');
      assert.match(r.text, /Feedessa/);
      assert.match(r.text, /Back to Feedessa/);
    });
    await t('invalid permalink ids are clean 404s', async () => {
      for (const u of ['/p/0', '/p/abc', '/p/-1', '/p/9999999999']) {
        const r = await getHtml(u);
        assert.equal(r.status, 404, u);
        assert.ok(!r.text.includes('id="app"'), u);
      }
    });
    await t('logged-out permalink shows the author, hides content, and serves OG + Twitter tags', async () => {
      const r = await getHtml('/p/' + p1.id);
      assert.equal(r.status, 200, r.text.slice(0, 400));
      assert.match(r.text, /@bob/);
      assert.match(r.text, /BOB/);
      assert.match(r.text, /Join Feedessa to follow/i);
      assert.ok(!r.text.includes('hello world'), 'must not leak post body');
      assert.ok(!r.text.includes('/uploads/'), 'must not leak media path');
      assert.ok(!r.text.includes(p1.media.url), 'must not leak media url');
      assert.match(r.text, /property="og:site_name" content="Feedessa"/);
      assert.match(r.text, /property="og:title" content="BOB \(@bob\) on Feedessa"/);
      assert.match(r.text, /property="og:description" content="Join Feedessa to follow @bob\. Your Interests\. Your Feed\."/);
      assert.match(r.text, new RegExp(`property="og:url" content="${BASE}/p/${p1.id}"`));
      assert.match(r.text, new RegExp(`property="og:image" content="${BASE}/og/card\\.png\\?`)); // signed Feedessa card (src/share/card.js)
      assert.match(r.text, /name="twitter:card" content="summary_large_image"/);
      assert.match(r.text, /name="twitter:title" content="BOB \(@bob\) on Feedessa"/);
      assert.match(r.text, new RegExp(`name="twitter:image" content="${BASE}/og/card\\.png\\?`));
    });
    await t('signed-in visitor is redirected to the in-app post', async () => {
      const r = await B.req('GET', '/p/' + p1.id);
      assert.equal(r.status, 302);
      assert.equal(r.headers.get('location'), '/#/post/' + p1.id);
    });

    await t('production refuses to start without DATABASE_URL / SESSION_SECRET', async () => {
      for (const env of [{ NODE_ENV: 'production', DATABASE_URL: '' }, { NODE_ENV: 'production', SESSION_SECRET: '' }]) {
        const p = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: { ...baseEnv, PORT: 0, ...env }, stdio: 'pipe' });
        let out = ''; p.stderr.on('data', (d) => (out += d)); p.stdout.on('data', (d) => (out += d));
        const code = await new Promise((r) => p.on('exit', r)); assert.notEqual(code, 0, out); assert.ok(/required in production/.test(out), out);
      }
    });
  } finally {
    srv.kill();
    console.log(`\n${results.pass} passed, ${results.fail} failed`);
    if (results.fail) console.log('--- server log ---\n' + log());
    else if (/Error/.test(log())) console.log('--- server log contained errors ---\n' + log());
    if (ownPg) devpg.stop(TMP + '/pg');
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(results.fail ? 1 : 0);
  }
})();
