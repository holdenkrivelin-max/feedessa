// Avatars and profile customisation: drawn avatar set, avatar choice (drawn / photo / initials), photo upload with
// square crop + EXIF strip, banner, bio 160, links (scam check), pronouns, city-only, top interests from real follows,
// pinned post (own posts only), public /avatar image, OG card avatar, avatars on posts/comments/notifications.
// Own throwaway Postgres + server; nothing here touches production.   node test/profile.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sharp = require('sharp');
const devpg = require('../tools/dev-postgres');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-profile-test-'));
const PORT = 4350 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Client {
  constructor() { this.cookies = {}; }
  get cookie() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body) {
    const h = {};
    if (this.cookie) h.cookie = this.cookie;
    let b;
    if (body instanceof FormData) b = body;
    else if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (v === '') delete this.cookies[k]; else this.cookies[k] = v; }
    const buf = Buffer.from(await r.arrayBuffer()); const text = buf.toString('utf8'); let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, body: j, text, buf, type: r.headers.get('content-type') || '', cache: r.headers.get('cache-control') || '' };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b); } put(u, b) { return this.req('PUT', u, b); } del(u) { return this.req('DELETE', u); }
}
const PW = 'Lantern-Harbor-42';
const signup = async (c, name) => { const r = await c.post('/api/auth/signup', { username: name, email: name + '@example.test', password: PW, acceptConduct: true }); assert.equal(r.status, 200, 'signup ' + r.text); await c.put('/api/me', { onboarded: true }); return r.body.user; };
async function jpegWithExif() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#1d5fd6"/><rect x="600" width="600" height="800" fill="#f5a60b"/></svg>';
  return sharp(Buffer.from(svg)).jpeg().withExif({ IFD0: { Copyright: 'exif-marker-should-be-stripped', Artist: 'exif-marker' } }).toBuffer();
}
const upload = async (c, buf, kind, crop) => {
  const fd = new FormData();
  fd.append('media', new Blob([buf], { type: 'image/jpeg' }), 'photo.jpg');
  fd.append('kind', kind); if (crop) fd.append('crop', JSON.stringify(crop));
  return c.post('/api/profile/media', fd);
};

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', SOURCES_FETCH_DISABLED: '1', SESSION_SECRET: 'profile-test-secret-profile-test', LOG_LEVEL: 'error', INVITE_TEST_BYPASS: '1', PUBLIC_URL: BASE } });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* wait */ } await sleep(100); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  const q = async (sql, v) => (await pool.query(sql, v)).rows;
  try {
    console.log('Avatars and profile');
    const art = require('../public/js/avatar-art');
    const colors = require('../src/category-colors');
    const A = new Client(), B = new Client();
    const ua = await signup(A, 'profalice');
    const ub = await signup(B, 'profbob');
    const food = (await q("SELECT id FROM interests WHERE kind='category' AND slug='food'"))[0].id;
    const tech = (await q("SELECT id FROM interests WHERE kind='category' AND slug='technology'"))[0].id;
    const sports = (await q("SELECT id FROM interests WHERE kind='category' AND slug='sports'"))[0].id;

    await t('24 original drawn avatars: 8 faces, 8 animals, 8 objects', async () => {
      assert.equal(art.KEYS.length, 24);
      for (const k of art.KEYS) { assert.ok(art.ART[k].length > 20, k); assert.ok(art.NAMES[k], k); }
      const r = await A.get('/api/profile/avatars');
      assert.equal(r.status, 200); assert.equal(r.body.avatars.length, 24); assert.equal(r.body.colors.length, 10);
    });

    await t('new account: coloured initial on a category colour', async () => {
      const r = await A.get('/api/me');
      assert.equal(r.body.user.avatar.kind, 'initials');
      assert.ok(Object.keys(colors.CATEGORY_COLORS).includes(r.body.user.avatar.color));
    });

    await t('initials take the colour of the first followed category', async () => {
      assert.equal((await A.post('/api/follows', { type: 'category', id: food })).status, 200);
      assert.equal((await A.post('/api/follows', { type: 'category', id: tech })).status, 200);
      const r = await A.get('/api/me');
      assert.deepEqual(r.body.user.avatar, { kind: 'initials', color: 'food' });
    });

    await t('choose a drawn avatar with a category colour; unknown key or colour refused', async () => {
      let r = await A.put('/api/profile', { avatar: { kind: 'drawn', key: 'fox', color: 'travel' } });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.body.avatar, { kind: 'drawn', key: 'fox', color: 'travel' });
      assert.equal((await A.put('/api/profile', { avatar: { kind: 'drawn', key: 'pikachu' } })).status, 400);
      assert.equal((await A.put('/api/profile', { avatar: { kind: 'drawn', key: 'fox', color: 'gold' } })).status, 400);
    });

    await t('posts and the public avatar image carry the drawn avatar', async () => {
      const p = await A.post('/api/posts', (() => { const f = new FormData(); f.append('body', 'Hello from Alice'); f.append('category', 'food'); return f; })());
      assert.equal(p.status, 200, p.text);
      assert.deepEqual(p.body.post.author.avatar, { kind: 'drawn', key: 'fox', color: 'travel' });
      const img = await new Client().get('/avatar/profalice');
      assert.equal(img.status, 200); assert.match(img.type, /svg/); assert.match(img.text, /<svg/);
    });

    let photo;
    await t('photo upload: square crop, stored as webp, EXIF stripped, not applied until saved', async () => {
      const jpg = await jpegWithExif();
      assert.ok((await sharp(jpg).metadata()).exif, 'test photo should carry EXIF');
      const r = await upload(A, jpg, 'avatar', { x: 600, y: 0, size: 800 });
      assert.equal(r.status, 200, r.text); photo = r.body.media;
      const prev = await A.get('/api/profile/media/' + photo);
      assert.equal(prev.status, 200);
      const m = await sharp(prev.buf).metadata();
      assert.equal(m.format, 'webp'); assert.equal(m.width, 512); assert.equal(m.height, 512);
      assert.ok(!m.exif, 'EXIF must be stripped');
      // the crop took the right (topaz) half
      const { data, info } = await sharp(prev.buf).resize(1, 1).raw().toBuffer({ resolveWithObject: true });
      assert.ok(data[0] > 180 && data[2] < 80, `expected topaz crop, got ${[...data.slice(0, info.channels)]}`);
      const me = await A.get('/api/me');
      assert.equal(me.body.user.avatar.kind, 'drawn', 'upload alone does not change the avatar');
    });

    await t('save the photo avatar; public /avatar serves it; someone else cannot use or preview it', async () => {
      const r = await A.put('/api/profile', { avatar: { kind: 'photo', media: photo } });
      assert.equal(r.status, 200, r.text); assert.equal(r.body.avatar.kind, 'photo');
      const pub = await new Client().get(r.body.avatar.url);
      assert.equal(pub.status, 200); assert.match(pub.type, /webp/);
      assert.equal((await B.put('/api/profile', { avatar: { kind: 'photo', media: photo } })).status, 400);
      assert.equal((await B.get('/api/profile/media/' + photo)).status, 404);
    });

    await t('OG cards for the profile and a shared post include the avatar', async () => {
      const page = await new Client().get('/u/profalice');
      assert.equal(page.status, 200);
      const m = page.text.match(/og:image" content="([^"]+)"/); assert.ok(m, 'og:image');
      const url = m[1].replace(/&amp;/g, '&');
      assert.match(url, /[?&]a=profalice/);
      const img = await new Client().get(url.replace(BASE, ''));
      assert.equal(img.status, 200, img.text.slice(0, 100)); assert.match(img.type, /png/);
      const meta = await sharp(img.buf).metadata(); assert.equal(meta.width, 1200); assert.equal(meta.height, 630);
      const post = (await q('SELECT id FROM posts WHERE user_id = $1', [ua.id]))[0];
      const pp = await new Client().get('/p/' + post.id);
      assert.match(pp.text.replace(/&amp;/g, '&'), /[?&]a=profalice/);
      assert.match(pp.text, /src="\/avatar\/profalice"/);
      // tampering with the avatar parameter breaks the signature
      const bad = await new Client().get(url.replace(BASE, '').replace('a=profalice', 'a=profbob'));
      assert.equal(bad.status, 404);
    });

    await t('reset to initials removes the stored photo files', async () => {
      const r = await A.del('/api/profile/avatar');
      assert.equal(r.status, 200, r.text); assert.equal(r.body.avatar.kind, 'initials');
      assert.equal((await q('SELECT count(*)::int AS n FROM profile_media WHERE user_id = $1', [ua.id]))[0].n, 0);
      assert.ok(!fs.existsSync(path.join(TMP, 'uploads', photo)), 'photo file removed');
    });

    await t('banner: category colour or uploaded 3:1 image', async () => {
      let r = await A.put('/api/profile', { banner: { kind: 'color', color: 'entertainment' } });
      assert.equal(r.status, 200); assert.deepEqual(r.body.banner, { kind: 'color', color: 'entertainment' });
      const up = await upload(A, await jpegWithExif(), 'banner');
      assert.equal(up.status, 200, up.text);
      r = await A.put('/api/profile', { banner: { kind: 'photo', media: up.body.media } });
      assert.equal(r.status, 200, r.text); assert.equal(r.body.banner.kind, 'photo');
      const img = await new Client().get('/avatar/profalice/banner');
      assert.equal(img.status, 200);
      const m = await sharp(img.buf).metadata(); assert.equal(m.width, 1500); assert.equal(m.height, 500); assert.ok(!m.exif);
    });

    await t('bio 160, pronouns, city only, up to 3 links through the scam check', async () => {
      assert.equal((await A.put('/api/profile', { bio: 'x'.repeat(160) })).status, 200);
      assert.equal((await A.put('/api/profile', { bio: 'x'.repeat(161) })).status, 400);
      assert.equal((await A.put('/api/profile', { pronouns: 'they/them' })).status, 200);
      assert.equal((await A.put('/api/profile', { city: 'Austin' })).status, 200);
      assert.equal((await A.put('/api/profile', { city: '221B Baker Street' })).status, 400);
      assert.equal((await A.put('/api/profile', { city: '51.5237, -0.1585' })).status, 400);
      assert.equal((await A.put('/api/profile', { city: 'Austin' })).status, 200);
      let r = await A.put('/api/profile', { links: [{ url: 'example.com', label: 'My site' }, { url: 'https://example.org' }] });
      assert.equal(r.status, 200, r.text); assert.equal(r.body.links.length, 2); assert.equal(r.body.links[0].url, 'https://example.com/');
      assert.equal((await A.put('/api/profile', { links: [{ url: 'javascript:alert(1)' }] })).status, 400);
      assert.equal((await A.put('/api/profile', { links: [{ url: 'https://a.com' }, { url: 'https://b.com' }, { url: 'https://c.com' }, { url: 'https://d.com' }] })).status, 400);
      assert.equal((await A.put('/api/profile', { links: [{ url: 'http://paypa1-secure-login.example.xyz/login' }] })).status, 400);
    });

    await t('top interests: up to 5 of the real follows only', async () => {
      let r = await A.put('/api/profile', { topInterests: [{ type: 'category', id: tech }] });
      assert.equal(r.status, 200, r.text); assert.deepEqual(r.body.topInterests.map((x) => x.slug), ['technology']);
      assert.equal((await A.put('/api/profile', { topInterests: [{ type: 'category', id: sports }] })).status, 400);
      const prof = await B.get('/api/users/profalice');
      assert.deepEqual(prof.body.profile.topInterests.map((x) => x.slug), ['technology']);
    });

    let alicePost;
    await t('pinned post: one of your own posts, shown on the profile', async () => {
      alicePost = (await q('SELECT id FROM posts WHERE user_id = $1 ORDER BY id LIMIT 1', [ua.id]))[0].id;
      const bp = await B.post('/api/posts', (() => { const f = new FormData(); f.append('body', 'Bob here'); f.append('category', 'food'); return f; })());
      assert.equal(bp.status, 200, bp.text);
      assert.equal((await A.put('/api/profile', { pinnedPostId: bp.body.post.id })).status, 400);
      const r = await A.put('/api/profile', { pinnedPostId: alicePost });
      assert.equal(r.status, 200, r.text);
      const prof = await B.get('/api/users/profalice');
      assert.equal(prof.body.pinnedPost && prof.body.pinnedPost.id, alicePost);
      assert.equal(prof.body.profile.pronouns, 'they/them'); assert.equal(prof.body.profile.city, 'Austin');
    });

    await t('comments and notifications carry the actor avatar', async () => {
      const c = await B.post(`/api/posts/${alicePost}/comments`, { body: 'Nice post' });
      assert.equal(c.status, 200, c.text); assert.ok(c.body.comment.author.avatar && c.body.comment.author.avatar.kind);
      const list = await A.get(`/api/posts/${alicePost}/comments`);
      assert.ok(list.body.comments[0].author.avatar);
      const n = await A.get('/api/notifications');
      const hit = (n.body.notifications || []).find((x) => x.actor && x.actor.username === 'profbob');
      assert.ok(hit && hit.actor.avatar, 'notification actor avatar');
    });

    await t('profile endpoints need a session', async () => {
      const g = new Client();
      assert.equal((await g.get('/api/profile')).status, 401);
      assert.equal((await g.put('/api/profile', { bio: 'x' })).status, 401);
      assert.equal((await g.del('/api/profile/avatar')).status, 401);
    });
  } catch (e) { console.log('fatal', e); results.fail++; }
  console.log(`profile: ${results.pass} passed, ${results.fail} failed`);
  srv.kill('SIGTERM'); await pool.end().catch(() => {});
  try { await pg.stop(); } catch { /* ignore */ }
  if (results.fail) { console.log(slog.slice(-3000)); process.exit(1); }
  process.exit(0);
})();
