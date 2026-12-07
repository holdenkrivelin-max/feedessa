// Follow with Beck & Becka + "followed means on your feed": every follow type end to end (topic, category, person,
// publisher, public figure, news source, place/attraction incl. claimed-place updates, community, product, brand),
// immediate fetch on follow, unfollow (items stay only when another follow covers them), Feed Control, paging,
// live updates for new source items, the "keeps opening" nudge, Beck's map, bundles, tidy and gaps.
// Own throwaway Postgres + server; every publisher is a local fixture (no internet). node test/follow.test.js
const { spawn } = require('child_process');
const harness = require('./harness');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');
const catalog = require('../src/sources/catalog.json');
const kb = require('../src/knowledge');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-follow-test-'));
let PORT;
let BASE;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n     ') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body) {
    const h = {}; if (this.cookie) h.cookie = this.cookie;
    let b; if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc && /fsid=/.test(sc)) this.cookie = sc.split(';')[0];
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
    return { status: r.status, body: j, text };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b); } del(u, b) { return this.req('DELETE', u, b); } put(u, b) { return this.req('PUT', u, b); }
}
async function user(name, interests = ['technology'], extra = {}) {
  const c = new Client();
  const r = await c.post('/api/auth/signup', { acceptConduct: true, username: name, email: name + '@example.invalid', password: 'password-' + name, ...extra });
  assert.equal(r.status, 200, name + ' signup ' + r.text);
  c.id = r.body.user.id; c.name = name;
  const cats = (await c.get('/api/categories')).body.categories;
  await c.put('/api/me', { interests: cats.filter((x) => interests.includes(x.slug)).map((x) => x.id), displayName: name, onboarded: true });
  return c;
}
const H = (n) => new Date(Date.now() - n * 3600e3);
const extra = new Map(); // slug -> number of extra fresh items (simulates a publisher posting something new)
const rss = (slug, hoursOff) => {
  const n = extra.get(slug) || 0;
  const items = [...Array.from({ length: n }, (_, i) => ({ g: `${slug}-new-${i}`, t: `${slug} fresh ${i}`, d: new Date(Date.now() - i * 1000) })),
    ...Array.from({ length: 4 }, (_, i) => ({ g: `${slug}-${i}`, t: `${slug} story ${i + 1}`, d: H(hoursOff + i * 3) }))];
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>${slug}</title><link>https://example.com/${slug}</link>${items.map((x) => `<item><title>${x.t}</title><link>https://example.com/${slug}/${x.g}</link><guid>${x.g}</guid><pubDate>${x.d.toUTCString()}</pubDate><description>About ${x.t}</description></item>`).join('')}</channel></rss>`;
};
const fixture = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const slug = u.searchParams.get('s');
  if (u.pathname === '/rss' && slug) { res.writeHead(200, { 'content-type': 'application/rss+xml' }); return res.end(rss(slug, Number(u.searchParams.get('off') || 1))); }
  res.writeHead(404); res.end('no');
});
async function post(c, fields) {
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  const r = await fetch(BASE + '/api/posts', { method: 'POST', headers: { cookie: c.cookie }, body: fd });
  const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j.post;
}
async function feedAll(c) {
  const out = []; let r = await c.get('/api/feed'); assert.equal(r.status, 200, r.text);
  out.push(...r.body.entries); let cur = r.body.cursor; let pages = 0;
  while (cur && pages++ < 40) { r = await c.get('/api/feed?cursor=' + encodeURIComponent(cur)); out.push(...r.body.entries); cur = r.body.cursor; }
  return out;
}
const timeOf = (e) => Date.parse(e.type === 'item' ? e.publishedAt : e.createdAt);

(async () => {
  console.log('Catalog: public figures and celebrities');
  await t('figures are official channels only (YouTube channel feed or their own blog), tagged, on real topics', () => {
    const figs = catalog.sources.filter((s) => s.kind === 'figure');
    assert.ok(figs.length >= 20, 'figures ' + figs.length);
    const keys = new Set(kb.TOPICS.map((x) => x.key));
    for (const f of figs) {
      assert.ok(/^https:\/\/www\.youtube\.com\/feeds\/videos\.xml\?channel_id=UC[\w-]{22}$/.test(f.feed) || /^https:\/\//.test(f.feed), f.feed);
      assert.ok(f.tags.includes('celebrity') || f.tags.includes('public-figure'), f.slug);
      assert.ok(/official|own/i.test(f.why), 'why says official: ' + f.why);
      for (const k of f.topics) assert.ok(keys.has(k), k);
    }
    for (const s of ['marques-brownlee-mkbhd', 'mark-rober']) assert.ok(catalog.sources.find((x) => x.slug === s).tags.includes('public-figure'), s);
  });

  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const FX = `http://127.0.0.1:${fixture.address().port}`;
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  const env = harness.cleanEnv({ PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', VISION_API_KEY: '', BECKA_AI_API_KEY: '', SESSION_SECRET: 'follow-secret-follow-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_BUCKET: '',
    LOG_LEVEL: 'error', RATE_LIMIT_DISABLED: '1', FEED_TEST_LOOPBACK: '1', SOURCES_SCHEDULER: '0', SOURCES_FETCH_DISABLED: '', FOLLOW_OPEN_DEDUPE_MIN: '0' });
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  const q = async (s, p) => (await pool.query(s, p)).rows;
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.log = ''; srv.stdout.on('data', (d) => (srv.log += d)); srv.stderr.on('data', (d) => (srv.log += d));
  try {
    for (let i = 0; i < 300; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* wait */ } await sleep(100); }
    await q(`UPDATE sources SET feed_url = $1 || '/rss?s=' || slug || '&off=' || (id % 30)`, [FX]);
    const followsNow = async () => Number((await q('SELECT COUNT(*) AS n FROM follows'))[0].n);

    const A = await user('fol_alice', ['technology', 'entertainment']);
    const B = await user('fol_bob', ['technology', 'food']);
    const P = await user('fol_paper', ['news'], { accountType: 'publisher' });
    const cats = Object.fromEntries((await A.get('/api/categories')).body.categories.map((c) => [c.slug, c]));

    console.log('Beck’s map (proposals only)');
    let map;
    await t('map: topics, news sources, figures, publishers, each with a true “because” line; GET never follows', async () => {
      const before = await followsNow();
      const r = await A.get('/api/follow/map'); assert.equal(r.status, 200, r.text); map = r.body;
      const sec = Object.fromEntries(map.sections.map((s) => [s.id, s]));
      for (const id of ['topics', 'news', 'figures', 'publishers']) assert.ok(sec[id] && sec[id].items.length, id + ' empty');
      for (const s of map.sections) for (const x of s.items) assert.match(x.reason, /^Because you (follow|chose) /, x.reason);
      assert.ok(sec.figures.items.every((x) => x.type === 'source'), 'figures are catalog sources');
      assert.ok(sec.news.items.some((x) => /Technology and innovation|Entertainment and culture/.test(x.reason)));
      const tech = map.bundles.find((b) => b.id === 'technology'); assert.ok(tech && tech.name === 'Tech News' && tech.items.length >= 3, JSON.stringify(map.bundles));
      assert.equal(await followsNow(), before, 'nothing followed by looking');
      const strip = (await A.get('/api/follow/map?strip=1')).body; assert.ok(strip.sections.every((s) => s.items.length <= 3));
    });
    await t('map only uses your own interests (food person gets food, not entertainment)', async () => {
      const m = (await B.get('/api/follow/map')).body;
      const all = m.sections.flatMap((s) => s.items);
      assert.ok(all.length > 0);
      for (const x of all) assert.ok(!/Entertainment/.test(x.reason), x.reason);
      assert.ok(all.some((x) => /Food and hospitality/.test(x.reason)));
    });
    await t('Not now is remembered (dismissed card never comes back)', async () => {
      const x = map.sections.find((s) => s.id === 'news').items[0];
      assert.equal((await A.post('/api/follow/dismiss', { key: x.key })).status, 200);
      const again = (await A.get('/api/follow/map')).body.sections.flatMap((s) => s.items);
      assert.ok(!again.some((y) => y.key === x.key));
      assert.equal((await A.post('/api/follow/dismiss', { key: 'evil' })).status, 400);
    });

    console.log('Follow → on your feed, immediately');
    await t('news source: one tap follows, fetched NOW (not in 20 min), items on the feed with “You follow X”', async () => {
      const s = (await q("SELECT id, name FROM sources WHERE slug = 'the-verge'"))[0];
      assert.equal(Number((await q('SELECT COUNT(*) AS n FROM source_items WHERE source_id = $1', [s.id]))[0].n), 0, 'not fetched yet');
      const r = await A.post('/api/follows', { type: 'source', id: s.id });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.feed.label, s.name); assert.ok(r.body.feed.items >= 4, JSON.stringify(r.body.feed)); assert.equal(r.body.feed.sourcesOff, false);
      const f = (await A.get('/api/feed')).body.entries.filter((e) => e.type === 'item' && e.source.id === s.id);
      assert.ok(f.length >= 4); assert.deepEqual(f[0].why, [`You follow ${s.name}`]);
    });
    let topicSub;
    await t('topic: people’s posts tagged with it AND every catalog source tagged with it, with accurate why-lines', async () => {
      const r = await B.post('/api/beck/follow-topic', { topic: 'technology/artificial-intelligence' });
      assert.equal(r.status, 200, r.text); topicSub = r.body.subject.id;
      assert.equal(r.body.feed.label, 'Artificial intelligence');
      const want = catalog.sources.filter((x) => x.topics.includes('technology/artificial-intelligence')).length;
      assert.equal(r.body.feed.sources, want);
      const p = await post(A, { body: 'Notes on evaluating LLMs', category: 'technology', subject: String(topicSub) });
      const f = await feedAll(B);
      const mine = f.find((e) => e.type === 'post' && e.id === p.id); assert.ok(mine, 'tagged post on feed');
      assert.ok(mine.why.some((w) => /subject “Artificial intelligence”/.test(w)));
      const items = f.filter((e) => e.type === 'item');
      assert.ok(items.length >= 4, 'topic sources fetched now: ' + items.length);
      assert.ok(items.every((e) => e.why.some((w) => /You follow the subject “Artificial intelligence” · .+ covers it/.test(w))), JSON.stringify(items[0].why));
      const keys = new Set((await q("SELECT id FROM sources WHERE 'technology/artificial-intelligence' = ANY(topics)")).map((x) => x.id));
      assert.ok(items.every((e) => keys.has(e.source.id)), 'only sources tagged with the topic');
    });
    await t('category: every topic in it (posts in any of its subjects + all its sources)', async () => {
      const C = await user('fol_cat', ['sports']);
      const r = await C.post('/api/follows', { type: 'category', id: cats.entertainment.id }); assert.equal(r.status, 200);
      assert.ok(r.body.feed.sources >= 10, JSON.stringify(r.body.feed));
      const film = (await A.post('/api/beck/follow-topic', { topic: 'entertainment/film' })).body.subject.id;
      const p1 = await post(A, { body: 'A film I loved', category: 'entertainment', subject: String(film) });
      const p2 = await post(B, { body: 'Plain entertainment post', category: 'entertainment' });
      const f = await feedAll(C);
      assert.ok(f.some((e) => e.type === 'post' && e.id === p1.id) && f.some((e) => e.type === 'post' && e.id === p2.id));
      const items = f.filter((e) => e.type === 'item'); assert.ok(items.length > 0, 'category sources fetched');
      assert.ok(items.every((e) => e.why.some((w) => /whole category “Entertainment and culture”/.test(w))));
      C.done = true; global.C = C;
    });
    await t('person and publisher: all their posts, newest first, new ones too', async () => {
      const old = await post(P, { body: 'Morning edition', category: 'news' });
      const r = await A.post('/api/follows', { type: 'user', id: P.id }); assert.equal(r.status, 200);
      assert.ok(r.body.feed.posts >= 1);
      const neu = await post(P, { body: 'Evening edition', category: 'news' });
      const f = (await A.get('/api/feed')).body.entries.filter((e) => e.type === 'post' && e.author && e.author.id === P.id);
      assert.deepEqual(f.map((e) => e.id).slice(0, 2), [neu.id, old.id]);
      assert.ok(f[0].why.some((w) => /@fol_paper/.test(w)), JSON.stringify(f[0].why));
    });
    await t('public figure: following their official channel brings its videos right away', async () => {
      const fig = (await q("SELECT id, name FROM sources WHERE kind = 'figure' ORDER BY slug LIMIT 1"))[0];
      const r = await B.post('/api/follows', { type: 'source', id: fig.id });
      assert.ok(r.body.feed.items >= 4, JSON.stringify(r.body.feed));
      assert.ok((await B.get('/api/feed')).body.entries.some((e) => e.type === 'item' && e.source.id === fig.id && e.why.includes(`You follow ${fig.name}`)));
    });
    let place;
    await t('place / attraction: posts at it and inside it, product tags there, and the claimed place’s own updates', async () => {
      const p1 = await post(B, { body: 'At the museum', category: 'entertainment', center: { whole: 'City Museum', attraction: 'Main Hall' } });
      place = (await q("SELECT id FROM centers WHERE name = 'City Museum'"))[0].id;
      const r = await A.post('/api/follows', { type: 'center', id: place }); assert.equal(r.status, 200); assert.ok(r.body.feed.posts >= 1);
      await q("UPDATE centers SET claimed_by = $1, osm_ref = 'osm:node/42' WHERE id = $2", [P.id, place]);
      const up = await P.post(`/api/places/${place}/posts`, { body: 'Open late on Friday', kind: 'update' }); assert.equal(up.status, 200, up.text);
      const prod = (await q("INSERT INTO products (slug, name, brand, source) VALUES ('test-cola', 'Test Cola', 'Fizz', 'user') RETURNING id"))[0].id;
      const tag = (await q(`INSERT INTO posts (user_id, kind, body, category_id, center_id, product_id) VALUES ($1, 'text', 'Tagged here', $2, $3, $4) RETURNING id`, [B.id, cats.food.id, place, prod]))[0].id;
      const f = (await A.get('/api/feed')).body.entries;
      for (const id of [p1.id, up.body.post.id, Number(tag)]) assert.ok(f.some((e) => e.type === 'post' && e.id === id), 'missing ' + id);
      assert.ok(f.find((e) => e.type === 'post' && e.id === up.body.post.id).why.some((w) => /City Museum/.test(w)));
      const bx = (await B.get('/api/feed')).body.entries.find((e) => e.type === 'post' && e.id === up.body.post.id); assert.ok(!bx, 'place updates reach only its followers ' + JSON.stringify(bx && bx.why) + JSON.stringify(await q('SELECT target_type, target_id FROM follows WHERE user_id = $1', [B.id])));
      global.prod = Number(prod); global.tag = Number(tag);
    });
    await t('product and brand: every Digital Tag of the product; a brand follow brings its tags', async () => {
      const D = await user('fol_dan', ['food']);
      { const r = await D.post('/api/follows', { type: 'product', id: global.prod }); assert.equal(r.status, 200, r.text); }
      assert.ok((await D.get('/api/feed')).body.entries.some((e) => e.id === global.tag && e.why.some((w) => /product “Test Cola”/.test(w))));
      const brand = Number((await q("INSERT INTO interests (kind, slug, name, parent_id) VALUES ('subject', 'fizz', 'Fizz', $1) RETURNING id", [cats.food.id]))[0].id);
      await q('UPDATE posts SET subject_id = $1 WHERE id = $2', [brand, global.tag]);
      const E = await user('fol_eve', ['food']);
      await E.post('/api/follows', { type: 'subject', id: brand });
      assert.ok((await E.get('/api/feed')).body.entries.some((e) => e.id === global.tag));
    });
    await t('community: its posts', async () => {
      const co = (await A.post('/api/communities', { name: 'Home Lab Builders', categorySlug: 'technology', description: 'Racks and routers' })).body.community;
      const p = await post(B, { body: 'My new rack', category: 'technology', community: String(co.id) });
      const G = await user('fol_gus', ['technology']);
      await G.post('/api/follows', { type: 'community', id: co.id });
      assert.ok((await G.get('/api/feed')).body.entries.some((e) => e.id === p.id && e.why.some((w) => /community “Home Lab Builders”/.test(w))));
    });

    console.log('Feed rules');
    await t('the feed is strictly newest first, only followed things, and paging never repeats', async () => {
      const f = await feedAll(B);
      assert.ok(f.length > 25, 'enough to page: ' + f.length);
      for (let i = 1; i < f.length; i++) assert.ok(timeOf(f[i - 1]) >= timeOf(f[i]), `order at ${i}`);
      const keys = f.map((e) => e.type + e.id); assert.equal(new Set(keys).size, keys.length, 'no duplicates');
      assert.ok(f.every((e) => e.why && e.why.length), 'every entry says why');
    });
    await t('unfollow removes its items cleanly; an item stays when another follow still covers it', async () => {
      const s = (await q("SELECT id, name FROM sources WHERE 'technology/artificial-intelligence' = ANY(topics) ORDER BY id LIMIT 1"))[0];
      await B.post('/api/follows', { type: 'source', id: s.id });
      let it = (await B.get('/api/feed')).body.entries.filter((e) => e.type === 'item' && e.source.id === s.id);
      assert.ok(it.length && it[0].why.length === 2, JSON.stringify(it[0] && it[0].why));
      assert.equal((await B.del('/api/beck/follow-topic', { topic: 'technology/artificial-intelligence' })).status, 200);
      const f = await feedAll(B);
      it = f.filter((e) => e.type === 'item' && e.source.id === s.id);
      assert.ok(it.length, 'still covered by the direct follow'); assert.deepEqual(it[0].why, [`You follow ${s.name}`]);
      const others = new Set((await q("SELECT id FROM sources WHERE 'technology/artificial-intelligence' = ANY(topics) AND id <> $1", [s.id])).map((x) => x.id));
      const fig = new Set((await q("SELECT f.target_id AS id FROM follows f WHERE f.user_id = $1 AND f.target_type = 'source'", [B.id])).map((x) => x.id));
      assert.ok(!f.some((e) => e.type === 'item' && others.has(e.source.id) && !fig.has(e.source.id)), 'topic-only sources gone');
      assert.ok(!f.some((e) => e.type === 'post' && /evaluating LLMs/.test(e.body)), 'topic post gone');
    });
    await t('Feed Control: with public sources off, the follow says so and offers to turn them back on', async () => {
      await A.put('/api/control', { sources: { feeds: false } });
      const s = (await q("SELECT id FROM sources WHERE slug = 'wired'"))[0];
      const r = await A.post('/api/follows', { type: 'source', id: s.id });
      assert.equal(r.body.feed.sourcesOff, true); assert.deepEqual(r.body.feed.hiddenBy.map((x) => x.key), ['sources']);
      assert.ok(!(await A.get('/api/feed')).body.entries.some((e) => e.type === 'item'), 'toggle respected');
      await A.put('/api/control', { sources: { feeds: true } });
      assert.ok((await A.get('/api/feed')).body.entries.some((e) => e.type === 'item' && e.source.id === s.id));
    });
    await t('hidden topics keep their topic-derived items out too', async () => {
      const H2 = await user('fol_hid', ['technology']);
      const sub = (await H2.post('/api/beck/follow-topic', { topic: 'technology/robotics' })).body.subject.id;
      assert.ok((await H2.get('/api/feed')).body.entries.some((e) => e.type === 'item'));
      await H2.post('/api/control/hide', { type: 'subject', id: sub });
      assert.ok(!(await H2.get('/api/feed')).body.entries.some((e) => e.type === 'item'));
    });
    await t('new items from a followed source count as new on /api/feed/updates and push a live event', async () => {
      const s = (await q("SELECT id, slug FROM sources WHERE slug = 'the-verge'"))[0];
      const since = (await A.get('/api/feed')).body.entries.find((e) => e.type === 'item').publishedAt; // what the client sends: the newest item shown
      const ctl = new AbortController(); const got = [];
      const sse = fetch(BASE + '/api/stream', { headers: { cookie: A.cookie }, signal: ctl.signal }).then(async (r) => { if (r.status !== 200) return; const rd = r.body.getReader(); for (;;) { const { value, done } = await rd.read(); if (done) break; got.push(Buffer.from(value).toString()); } }).catch(() => {});
      await sleep(600);
      extra.set(s.slug, 2);
      await q('UPDATE sources SET next_fetch_at = now() - interval \'1 minute\' WHERE id = $1', [s.id]);
      await A.get(`/api/sources/${s.id}`); // a view of a stale source queues its refresh
      let u; for (let i = 0; i < 80; i++) { await sleep(250); u = (await A.get('/api/feed/updates?after=1&since=' + encodeURIComponent(since))).body; if (u.items >= 2) break; }
      assert.ok(u.items >= 2, JSON.stringify(u) + JSON.stringify(await q("SELECT * FROM jobs WHERE dedupe_key = $1", ['src:' + s.id]).catch((e) => e.message)) + JSON.stringify(await q('SELECT last_fetched_at, next_fetch_at, last_error FROM sources WHERE id = $1', [s.id])));
      for (let i = 0; i < 20 && !got.join('').includes('"item":true'); i++) await sleep(200);
      ctl.abort(); await sse;
      const live = got.join('');
      assert.ok(/event: hello/.test(live), 'stream opened'); assert.ok(/"item":true/.test(live), 'live event for new items: ' + live.slice(0, 300));
    });

    console.log('Becka walks it');
    await t('“You keep opening Film — follow it?” after 3 opens in 14 days without following; dismiss is respected', async () => {
      const K = await user('fol_kim', ['entertainment']);
      for (let i = 0; i < 2; i++) await K.get('/api/beck/topic/entertainment/theatre');
      assert.equal((await K.get('/api/follow/nudges')).body.nudges.length, 0, 'not after 2');
      await K.get('/api/beck/topic/entertainment/theatre');
      await K.get('/api/beck/topic/entertainment/theatre?x=1');
      let n = (await K.get('/api/follow/nudges')).body.nudges;
      assert.equal(n.length, 1); assert.equal(n[0].line, 'You keep opening Theatre and performance — follow it?'); assert.deepEqual(n[0].follow, { topic: 'entertainment/theatre' });
      assert.equal((await K.get('/api/follow/nudges?ref=' + encodeURIComponent('topic:entertainment/theatre'))).body.nudges.length, 1);
      assert.equal(await followsNow(), await followsNow(), 'noticing never follows');
      assert.equal(Number((await q("SELECT COUNT(*) AS n FROM follows WHERE user_id = $1", [K.id]))[0].n), 0);
      await K.post('/api/follow/dismiss', { key: n[0].key });
      assert.equal((await K.get('/api/follow/nudges')).body.nudges.length, 0, 'dismissed');
      for (let i = 0; i < 3; i++) await K.get(`/api/users/fol_paper`);
      n = (await K.get('/api/follow/nudges')).body.nudges; assert.equal(n.length, 1); assert.deepEqual(n[0].follow, { type: 'user', id: P.id });
      await K.post('/api/follows', { type: 'user', id: P.id });
      assert.equal((await K.get('/api/follow/nudges')).body.nudges.length, 0, 'gone once followed');
      for (let i = 0; i < 3; i++) await K.get('/api/users/fol_paper?before=5');
      assert.equal(Number((await q("SELECT COALESCE(SUM(n),0) AS n FROM follow_opens WHERE user_id = $1 AND ref = 'user:fol_paper'", [K.id]))[0].n), 3, 'scrolling is not another open');
    });
    await t('“Follow all” on Beck’s Tech News bundle follows exactly those sources and confirms “Tech News is on your feed now”', async () => {
      const N = await user('fol_nat', ['technology']);
      const b = (await N.get('/api/follow/map')).body.bundles.find((x) => x.id === 'technology');
      const r = await N.post('/api/follow/all', { items: b.items.map((x) => ({ type: x.type, id: x.id })), name: b.name });
      assert.equal(r.status, 200, r.text); assert.equal(r.body.added, b.items.length); assert.equal(r.body.feed.label, 'Tech News');
      const got = (await q("SELECT target_id AS id FROM follows WHERE user_id = $1 AND target_type = 'source' ORDER BY target_id", [N.id])).map((x) => x.id);
      assert.deepEqual(got, b.items.map((x) => x.id).sort((x, y) => x - y));
      assert.ok((await N.get('/api/feed')).body.entries.filter((e) => e.type === 'item').length >= 3, 'on the feed right away');
      assert.ok(!(await N.get('/api/follow/map')).body.bundles.some((x) => x.id === 'technology'), 'no second Tech News');
      assert.equal((await N.post('/api/follow/all', { items: [] })).status, 400);
      assert.equal((await N.post('/api/follow/all', { items: [{ type: 'source', id: 99999999 }] })).status, 404);
      assert.equal((await N.post('/api/follow/all', { items: [{ topic: 'technology/robotics' }] })).body.followed[0].topic, 'technology/robotics');
    });
    await t('Following screen: Becka tidies duplicates, Beck names the gaps', async () => {
      const T = await user('fol_tid', ['technology', 'sports']);
      await T.post('/api/beck/follow-topic', { topic: 'technology/gadgets' });
      await T.post('/api/follows', { type: 'category', id: cats.technology.id });
      const s = (await q("SELECT id FROM sources WHERE 'technology' = ANY(categories) ORDER BY id LIMIT 1"))[0];
      await T.post('/api/follows', { type: 'source', id: s.id });
      const m = (await T.get('/api/follow/manage')).body;
      assert.ok(m.tidy.some((x) => x.key.startsWith('tidy:subject-in-category:')), JSON.stringify(m.tidy.map((x) => x.key)));
      assert.ok(m.tidy.some((x) => x.key === `tidy:source-covered:${s.id}` && x.action.type === 'source'));
      assert.ok(m.gaps.some((g) => g.category.slug === 'sports' && g.items.length));
      const before = Number((await q('SELECT COUNT(*) AS n FROM follows WHERE user_id = $1', [T.id]))[0].n);
      await T.post('/api/follow/dismiss', { key: m.tidy[0].key });
      const m2 = (await T.get('/api/follow/manage')).body;
      assert.ok(!m2.tidy.some((x) => x.key === m.tidy[0].key));
      assert.equal(Number((await q('SELECT COUNT(*) AS n FROM follows WHERE user_id = $1', [T.id]))[0].n), before, 'tidy never unfollows by itself');
    });
  } finally {
    srv.kill('SIGTERM'); await pool.end().catch(() => {}); fixture.close(); await sleep(300); devpg.stop(TMP + '/pg'); fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`\n${results.pass} passed, ${results.fail} failed`);
  if (results.fail) { console.log(srv.log.split('\n').filter((l) => /error|warn/i.test(l)).slice(-15).join('\n')); }
  process.exit(results.fail ? 1 : 0);
})();
