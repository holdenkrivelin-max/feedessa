// Public sources: catalog integrity, feed parsing (RSS / Atom / YouTube / HTML+entities / dedupe), fetching
// with ETag, follow-a-source flow, feed mixing (chronological, why-lines, keyset paging), topic pages,
// add-by-URL autodiscovery, saving items, and "who should I follow for X" from Becka and Beck.
// A local fixture server stands in for every publisher (no internet); its own throwaway Postgres + server.
const { spawn } = require('child_process');
const harness = require('./harness');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');
const { parseFeed, discoverFeeds } = require('../src/sources/parse');
const catalog = require('../src/sources/catalog.json');
const kb = require('../src/knowledge');
const CATEGORIES = require('../src/categories');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-sources-test-'));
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
async function user(name, interests) {
  const c = new Client();
  const r = await c.post('/api/auth/signup', { acceptConduct: true, username: name, email: name + '@example.invalid', password: 'password-' + name });
  assert.equal(r.status, 200, name + ' signup ' + r.text);
  c.id = r.body.user.id;
  const cats = (await c.get('/api/categories')).body.categories;
  const ids = cats.filter((x) => (interests || ['technology']).includes(x.slug)).map((x) => x.id);
  await c.put('/api/me', { interests: ids, displayName: name, onboarded: true });
  return c;
}

// ---------- fixtures ----------
const H = (n) => new Date(Date.now() - n * 3600e3);
const rss = (slug, n = 5, hoursOff = 1) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>${slug} feed</title><link>https://example.com/${slug}</link>
${Array.from({ length: n }, (_, i) => `<item><title>${slug} story ${i + 1} &amp;amp; more</title><link>https://example.com/${slug}/${i + 1}</link><guid>${slug}-${i + 1}</guid>
<pubDate>${H(hoursOff + i * 2).toUTCString()}</pubDate><description><![CDATA[<p>Hello <b>world</b> &mdash; <script>alert(1)</script>item ${i + 1} of ${slug}.</p>]]></description>
${i === 0 ? `<media:thumbnail url="https://img.example.com/${slug}.jpg"/>` : ''}</item>`).join('\n')}
</channel></rss>`;
const atom = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Blog</title><link href="https://atom.example.org/" rel="alternate"/>
<entry><title type="html">First &lt;em&gt;post&lt;/em&gt;</title><link href="https://atom.example.org/1" rel="alternate"/><id>tag:atom,1</id><updated>${H(3).toISOString()}</updated><summary>Short summary one</summary></entry>
<entry><title>Second</title><link href="/2"/><id>tag:atom,2</id><published>${H(5).toISOString()}</published><content type="html">&lt;p&gt;Body two&lt;/p&gt;</content></entry>
<entry><title>Dup of second</title><link href="https://atom.example.org/2"/><id>tag:atom,2</id><published>${H(6).toISOString()}</published></entry>
<entry><title>Undated</title><link href="https://atom.example.org/u"/><id>tag:atom,u</id></entry></feed>`;
const youtube = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
<title>Some Channel</title><link rel="alternate" href="https://www.youtube.com/channel/UCxxxxxxxxxxxxxxxxxxxxxx"/>
<entry><id>yt:video:abc</id><yt:videoId>abc</yt:videoId><title>Video one</title><link rel="alternate" href="https://www.youtube.com/watch?v=abc"/><published>${H(2).toISOString()}</published>
<media:group><media:title>Video one</media:title><media:thumbnail url="https://i.ytimg.com/vi/abc/hqdefault.jpg" width="480" height="360"/><media:description>A video description</media:description></media:group></entry></feed>`;
let hits = { etag304: 0 };
const fixture = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/rss') {
    const slug = u.searchParams.get('s');
    if (!slug) { res.writeHead(404); return res.end('no'); }
    const etag = `"${slug}-v1"`;
    if (req.headers['if-none-match'] === etag) { hits.etag304++; res.writeHead(304); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', etag });
    return res.end(rss(slug, 5, Number(u.searchParams.get('off') || 1)));
  }
  if (u.pathname === '/site') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(`<html><head><title>Site</title><link rel="alternate" type="application/rss+xml" title="Feed" href="/rss?s=pasted-site"></head><body>hi</body></html>`); }
  if (u.pathname === '/nofeed') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><head><title>x</title></head><body>no feed</body></html>'); }
  res.writeHead(404); res.end('nope');
});

(async () => {
  console.log('Catalog');
  await t('every source is complete, unique, verified-looking and tagged to real topics', () => {
    const S = catalog.sources;
    assert.ok(S.length >= 300, 'catalog size ' + S.length);
    assert.ok(Number.isInteger(catalog.version) && catalog.verifiedAt, 'versioned');
    const slugs = new Set(); const feeds = new Set();
    const topicKeys = new Set(kb.TOPICS ? kb.TOPICS.map((x) => x.key) : CATEGORIES.flatMap((c) => kb.topicsIn(c.slug).map((x) => x.key)));
    for (const s of S) {
      for (const k of ['slug', 'name', 'kind', 'homepage', 'feed', 'why']) assert.ok(s[k] && String(s[k]).trim(), `${s.slug} missing ${k}`);
      assert.ok(!slugs.has(s.slug), 'dup slug ' + s.slug); slugs.add(s.slug);
      assert.ok(!feeds.has(s.feed), 'dup feed ' + s.feed); feeds.add(s.feed);
      assert.ok(/^https:\/\//.test(s.feed) || /^http:\/\//.test(s.feed), 'feed url ' + s.feed);
      assert.ok(['outlet', 'blog', 'video', 'podcast', 'company', 'agency', 'community', 'reference', 'figure'].includes(s.kind), 'kind ' + s.kind);
      assert.ok(s.topics.length >= 1, s.slug + ' has no topic');
      for (const k of s.topics) assert.ok(topicKeys.has(k), `${s.slug}: unknown topic ${k}`);
      assert.ok(s.why.length >= 15 && s.why.length <= 200, `${s.slug} why length ${s.why.length}`);
      assert.ok(!/reddit\.com/.test(s.feed), 'no reddit');
    }
  });
  await t('every one of the 10 categories has 5–15+ sources and every topic has at least 2', () => {
    for (const c of CATEGORIES) {
      const n = catalog.sources.filter((s) => s.categories.includes(c.slug)).length;
      assert.ok(n >= 5, `${c.slug} has ${n}`);
      for (const tp of kb.topicsIn(c.slug)) assert.ok(catalog.sources.filter((s) => s.topics.includes(tp.key)).length >= 2, `${tp.key} thin`);
    }
  });

  console.log('Parser');
  await t('RSS 2.0: titles/excerpts plain text, entities decoded, scripts dropped, https thumbnail kept, newest first', () => {
    const f = parseFeed(rss('demo', 4));
    assert.equal(f.title, 'demo feed');
    assert.equal(f.items.length, 4);
    assert.equal(f.items[0].title, 'demo story 1 & more');
    assert.ok(!/[<>]/.test(f.items[0].excerpt) && !/alert/.test(f.items[0].excerpt), f.items[0].excerpt);
    assert.ok(/Hello world — item 1/.test(f.items[0].excerpt), f.items[0].excerpt);
    assert.equal(f.items[0].image, 'https://img.example.com/demo.jpg');
    assert.equal(f.items[1].image, null);
    for (let i = 1; i < f.items.length; i++) assert.ok(new Date(f.items[i - 1].publishedAt) >= new Date(f.items[i].publishedAt));
  });
  await t('Atom: html titles stripped, relative links resolved, duplicate ids collapsed, undated skipped', () => {
    const f = parseFeed(atom, { base: 'https://atom.example.org/feed' });
    assert.deepEqual(f.items.map((x) => x.title), ['First post', 'Second']);
    assert.equal(f.items[1].url, 'https://atom.example.org/2');
    assert.equal(f.items[1].excerpt, 'Body two');
  });
  await t('YouTube: media:group thumbnail + description', () => {
    const f = parseFeed(youtube);
    assert.equal(f.items[0].url, 'https://www.youtube.com/watch?v=abc');
    assert.equal(f.items[0].image, 'https://i.ytimg.com/vi/abc/hqdefault.jpg');
    assert.equal(f.items[0].excerpt, 'A video description');
  });
  await t('caps lengths; rejects javascript: links; future dates clamped; garbage throws', () => {
    const long = 'word '.repeat(400);
    const x = `<rss><channel><title>t</title><item><title>${long}</title><link>javascript:alert(1)</link><guid>a</guid><pubDate>${H(1).toUTCString()}</pubDate></item>
      <item><title>ok</title><link>https://e.com/b</link><description>${long}</description><pubDate>${new Date(Date.now() + 86400e3 * 30).toUTCString()}</pubDate></item></channel></rss>`;
    const f = parseFeed(x);
    assert.equal(f.items.length, 1, 'javascript: item dropped');
    assert.ok(f.items[0].excerpt.length <= 281);
    assert.ok(new Date(f.items[0].publishedAt).getTime() <= Date.now() + 1000, 'future clamped');
    assert.throws(() => parseFeed('<html><body>not a feed</body></html>'));
  });
  await t('autodiscovery finds <link rel=alternate> feeds', () => {
    const f = discoverFeeds('<link rel="alternate" type="application/atom+xml" href="/atom.xml"><link rel="stylesheet" href="/x.css">', 'https://e.org/blog/');
    assert.deepEqual(f.map((x) => x.url), ['https://e.org/atom.xml']);
  });

  // ---------- server ----------
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const FX = `http://127.0.0.1:${fixture.address().port}`;
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  const env = harness.cleanEnv({ PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', VISION_API_KEY: '', BECKA_AI_API_KEY: '', SESSION_SECRET: 'src-secret-src-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_BUCKET: '',
    LOG_LEVEL: 'error', RATE_LIMIT_DISABLED: '1', FEED_TEST_LOOPBACK: '1', SOURCES_SCHEDULER: '0', SOURCES_FETCH_DISABLED: '' });
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  let srv;
  const boot = async () => {
    srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    srv.log = ''; srv.stdout.on('data', (d) => (srv.log += d)); srv.stderr.on('data', (d) => (srv.log += d));
    for (let i = 0; i < 300; i++) { try { if ((await fetch(BASE + '/readyz')).ok) return; } catch { /* wait */ } await sleep(100); }
    throw new Error('server did not start\n' + srv.log);
  };
  try {
    await boot();
    // Point every catalog source at the local fixture (no internet in tests).
    await pool.query(`UPDATE sources SET feed_url = $1 || '/rss?s=' || slug || '&off=' || (id % 40)`, [FX]);

    console.log('Seeding');
    await t('catalog is seeded into the DB at boot (idempotent across restarts)', async () => {
      const n = Number((await pool.query('SELECT COUNT(*) AS n FROM sources WHERE active AND NOT user_added')).rows[0].n);
      assert.equal(n, catalog.sources.length);
      srv.kill('SIGTERM'); await new Promise((r) => srv.once('exit', r));
      await boot();
      const n2 = Number((await pool.query('SELECT COUNT(*) AS n FROM sources')).rows[0].n);
      assert.equal(n2, catalog.sources.length, 'no duplicates after restart');
      // seed keeps the (test) feed urls? It restores catalog urls by slug — re-point again.
      await pool.query(`UPDATE sources SET feed_url = $1 || '/rss?s=' || slug || '&off=' || (id % 40)`, [FX]);
    });

    const A = await user('src_alice', ['technology', 'food']);
    const B = await user('src_bob', ['sports']);

    console.log('Topic pages');
    let techTopic;
    await t('a topic page lists real sources with why-lines and their latest items, newest first, nothing followed', async () => {
      const r = await A.get('/api/sources/topic/technology/artificial-intelligence');
      assert.equal(r.status, 200, r.text);
      techTopic = r.body;
      assert.ok(r.body.sources.length >= 3, 'sources ' + r.body.sources.length);
      for (const s of r.body.sources) { assert.ok(s.why && s.name && s.kindLabel); assert.equal(s.following, false); }
      assert.ok(r.body.items.length > 0, 'items fetched on first view');
      const times = r.body.items.map((x) => Date.parse(x.publishedAt));
      for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i], 'newest first');
      const it = r.body.items[0];
      assert.ok(it.title && it.url && it.source.name && it.why.length, 'item shape');
      assert.equal((await pool.query("SELECT COUNT(*) AS n FROM follows WHERE target_type='source'")).rows[0].n, '0', 'browsing never follows');
    });
    await t('topic page pages with a keyset cursor without repeats', async () => {
      const seen = new Set(techTopic.items.map((x) => x.id));
      let next = techTopic.next; let pages = 0;
      while (next && pages < 5) { const r = await A.get('/api/sources/topic/technology/artificial-intelligence?cursor=' + encodeURIComponent(next)); assert.equal(r.status, 200); for (const x of r.body.items) { assert.ok(!seen.has(x.id), 'repeat'); seen.add(x.id); } next = r.body.next; pages++; }
      assert.ok(seen.size > 20 || !techTopic.next);
    });
    await t('every category page has sources (Technology, News, Food, Sports, Entertainment, Business…)', async () => {
      for (const c of CATEGORIES) { const r = await A.get('/api/sources/category/' + c.slug); assert.equal(r.status, 200); assert.ok(r.body.sources.length >= 5, c.slug); }
      assert.equal((await A.get('/api/sources/category/nope')).status, 404);
      assert.equal((await A.get('/api/sources/topic/technology/nope')).status, 404);
    });
    await t('Beck topic explainer carries followable source cards', async () => {
      const r = await A.get('/api/beck/topic/food/baking');
      assert.ok(r.body.sources.length >= 2);
      assert.equal(r.body.sources[0].accept.type, 'source');
    });

    console.log('Follow + feed');
    let src1, src2;
    await t('following a source puts its items in the feed with "You follow X"; unfollow removes them', async () => {
      src1 = techTopic.sources[0]; src2 = techTopic.sources[1];
      assert.equal((await A.post('/api/follows', { type: 'source', id: src1.id })).status, 200);
      const f = await A.get('/api/feed');
      assert.equal(f.status, 200);
      const items = f.body.entries.filter((e) => e.type === 'item');
      assert.ok(items.length > 0, 'items in feed');
      assert.ok(items.every((x) => x.source.id === src1.id), 'only followed source');
      assert.deepEqual(items[0].why, [`You follow ${src1.name}`]);
      assert.equal(f.body.followCounts.source, 1);
      // B follows nothing: B's feed has no items
      const fb = await B.get('/api/feed');
      assert.equal(fb.body.entries.filter((e) => e.type === 'item').length, 0);
      await A.del('/api/follows', { type: 'source', id: src1.id });
      const f2 = await A.get('/api/feed');
      assert.equal(f2.body.entries.filter((e) => e.type === 'item').length, 0);
    });
    await t('posts and source items are merged chronologically and page without gaps or repeats', async () => {
      await A.post('/api/follows', { type: 'source', id: src1.id });
      await A.post('/api/follows', { type: 'source', id: src2.id });
      // make sure src2 is fetched too
      await A.get('/api/sources/' + src2.id);
      const cats = (await A.get('/api/categories')).body.categories;
      for (let i = 0; i < 3; i++) await A.post('/api/posts', { body: 'my post ' + i, category: cats[0].slug });
      let r = await A.get('/api/feed'); const all = [...r.body.entries];
      while (r.body.cursor) { r = await A.get('/api/feed?cursor=' + encodeURIComponent(r.body.cursor)); all.push(...r.body.entries); if (all.length > 200) break; }
      const posts = all.filter((e) => e.type === 'post'); const items = all.filter((e) => e.type === 'item');
      assert.equal(posts.length, 3, 'all my posts');
      const nItems = Number((await pool.query('SELECT COUNT(*) AS n FROM source_items WHERE source_id = ANY($1)', [[src1.id, src2.id]])).rows[0].n);
      assert.equal(items.length, nItems, 'all items exactly once');
      assert.equal(new Set(items.map((x) => x.id)).size, items.length, 'no repeats');
      const ts = all.map((e) => Date.parse(e.type === 'post' ? e.createdAt : e.publishedAt));
      for (let i = 1; i < ts.length; i++) assert.ok(ts[i - 1] >= ts[i], 'chronological at ' + i);
      assert.ok(posts.every((p) => Array.isArray(p.why)), 'posts keep why');
    });
    await t('Feed Control can turn source items off (and back on); followed sources listed', async () => {
      let c = (await A.get('/api/control')).body;
      assert.equal(c.sources.feeds, true);
      assert.equal(c.followedSources.length, 2);
      await A.put('/api/control', { sources: { feeds: false } });
      assert.equal((await A.get('/api/feed')).body.entries.filter((e) => e.type === 'item').length, 0);
      await A.put('/api/control', { sources: { feeds: true } });
      assert.ok((await A.get('/api/feed')).body.entries.some((e) => e.type === 'item'));
      const fl = (await A.get('/api/following')).body;
      assert.equal(fl.sources.length, 2);
      assert.ok(fl.sources[0].posts > 0);
    });
    await t('legacy ?before= paging still works (posts only)', async () => {
      const r = await A.get('/api/feed?before=999999999');
      assert.equal(r.status, 200);
      assert.ok(Array.isArray(r.body.posts));
    });
    await t('follow rejects unknown/inactive sources', async () => {
      assert.equal((await A.post('/api/follows', { type: 'source', id: 99999999 })).status, 404);
    });

    console.log('Ingestion');
    await t('refresh uses ETag (304), keeps one row per guid, and backs off on failure', async () => {
      const S = require('../src/sources');
      const before304 = hits.etag304;
      await pool.query('UPDATE sources SET next_fetch_at = now() - interval \'1 minute\' WHERE id = $1', [src1.id]);
      const n1 = Number((await pool.query('SELECT COUNT(*) AS n FROM source_items WHERE source_id = $1', [src1.id])).rows[0].n);
      // trigger via the page (stale -> queued job) and wait for the job
      await A.get('/api/sources/' + src1.id);
      for (let i = 0; i < 50 && hits.etag304 === before304; i++) await sleep(100);
      assert.ok(hits.etag304 > before304, 'conditional GET answered 304');
      const n2 = Number((await pool.query('SELECT COUNT(*) AS n FROM source_items WHERE source_id = $1', [src1.id])).rows[0].n);
      assert.equal(n2, n1, 'no duplicates');
      // a broken feed -> fail_count + backoff
      await pool.query(`UPDATE sources SET feed_url = $1, etag = NULL, next_fetch_at = now() - interval '1 minute' WHERE id = $2`, [FX + '/missing', src2.id]);
      await A.get('/api/sources/' + src2.id);
      let row; for (let i = 0; i < 50; i++) { row = (await pool.query('SELECT fail_count, last_error, next_fetch_at > now() + interval \'20 minutes\' AS backed FROM sources WHERE id = $1', [src2.id])).rows[0]; if (row.fail_count > 0) break; await sleep(100); }
      assert.ok(row.fail_count >= 1 && row.last_error && row.backed, JSON.stringify(row));
      void S;
    });

    console.log('Add by URL + save');
    await t('pasting a site URL autodiscovers its feed and creates a source without following it', async () => {
      const r = await A.post('/api/sources/discover', { url: FX + '/site' });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.created, true);
      assert.equal(r.body.source.following, false);
      assert.ok(r.body.items.length > 0 && /pasted-site story/.test(r.body.items[0].title));
      const again = await A.post('/api/sources/discover', { url: FX + '/site' });
      assert.equal(again.body.source.id, r.body.source.id, 'reused');
      const bad = await A.post('/api/sources/discover', { url: FX + '/nofeed' });
      assert.equal(bad.status, 422);
      assert.match(bad.body.error, /feed/i);
      const priv = await A.post('/api/sources/discover', { url: 'http://localhost/feed' });
      assert.equal(priv.status, 422);
    });
    await t('save / unsave an item; saved list is private', async () => {
      const it = (await A.get('/api/feed')).body.entries.find((e) => e.type === 'item');
      assert.equal((await A.post(`/api/source-items/${it.id}/save`)).status, 200);
      const s = (await A.get('/api/saved-items')).body.items;
      assert.equal(s[0].id, it.id); assert.equal(s[0].saved, true);
      assert.equal((await B.get('/api/saved-items')).body.items.length, 0);
      await A.del(`/api/source-items/${it.id}/save`);
      assert.equal((await A.get('/api/saved-items')).body.items.length, 0);
    });

    console.log('Who to follow');
    await t('Becka answers “who should I follow for AI / baking / Formula 1 / climate” with real sources + reasons', async () => {
      for (const [q, want] of [['who should I follow for AI', /ai|deepmind|openai|import|latent|papers|technology review/i], ['baking', /baking|kitchen|sally|lebovitz/i], ['Formula 1', /f1|formula|motorsport|race|autosport/i], ['climate', /climate|carbon|grist/i]]) {
        const r = await B.post('/api/becka/ask', { text: q });
        assert.equal(r.status, 200, r.text);
        assert.ok(r.body.sources.length >= 3, q + ' sources ' + r.body.sources.length);
        assert.ok(r.body.sources.some((s) => want.test(s.source.name)), q + ': ' + r.body.sources.map((s) => s.source.name).join(', '));
        for (const s of r.body.sources) { assert.ok(/^Why: /.test(s.reason)); assert.equal(s.accept.type, 'source'); }
        assert.ok(r.body.answer && r.body.answer.includes(r.body.sources[0].source.name), r.body.answer);
        assert.ok(r.body.handoff && r.body.handoff.to === 'beck', 'handoff kept');
      }
    });
    await t('Beck answers with best sources for a topic, and hands off to Becka', async () => {
      const r = await B.post('/api/beck/ask', { text: 'Formula 1' });
      assert.equal(r.status, 200, r.text);
      assert.ok(r.body.sources.length >= 3);
      assert.ok(/Formula|F1|follow/i.test(r.body.reply), r.body.reply);
      const r2 = await B.post('/api/beck/ask', { text: 'climate' });
      assert.ok(r2.body.sources.length >= 3 && /Best sources to follow/.test(r2.body.reply), r2.body.reply);
      assert.ok(r2.body.handoff && r2.body.handoff.to === 'becka');
    });
    await t('nothing real found → an honest answer, no invented sources', async () => {
      const r = await B.post('/api/becka/ask', { text: 'zxqvbn wobblefrump' });
      assert.equal(r.body.sources.length, 0);
      assert.match(r.body.answer, /couldn’t find|won’t make one up/);
      const r2 = await B.post('/api/beck/ask', { text: 'zxqvbn wobblefrump' });
      assert.equal(r2.body.sources.length, 0);
      assert.match(r2.body.reply, /don’t know that one/);
    });
    await t('Becka’s proposals include real sources for the interests you picked (proposals only)', async () => {
      const r = await B.get('/api/becka');
      const src = r.body.suggestions.filter((s) => s.kind === 'source');
      assert.ok(src.length >= 1, 'source proposals');
      assert.ok(src.every((s) => /You picked/.test(s.reason)));
    });
    await t('catalog search and onboarding suggestions', async () => {
      const s = (await A.get('/api/sources?q=espresso')).body.sources;
      assert.ok(s.length >= 2 && s.some((x) => /hoffmann|sprudge|barista/i.test(x.name)), s.map((x) => x.name).join(','));
      const g = (await A.get('/api/sources/suggest')).body.groups;
      assert.deepEqual(g.map((x) => x.category).sort(), ['food', 'technology']);
      assert.ok(g.every((x) => x.sources.length >= 1));
    });
    await t('auth required on every sources route', async () => {
      const anon = new Client();
      for (const [m, u] of [['GET', '/api/sources/topic/food/baking'], ['GET', '/api/sources/category/food'], ['GET', '/api/sources/1'], ['GET', '/api/sources?q=ai'], ['GET', '/api/sources/suggest'], ['POST', '/api/sources/discover'], ['POST', '/api/source-items/1/save'], ['GET', '/api/saved-items']]) {
        assert.equal((await anon.req(m, u, m === 'GET' ? undefined : {})).status, 401, `${m} ${u}`);
      }
    });
    await t('no server errors logged', () => { assert.ok(!/\b(TypeError|ReferenceError|SyntaxError|error":)/.test(srv.log), srv.log.slice(0, 1500)); });
  } catch (e) {
    results.fail++; console.log('  ✗ setup', e.stack);
  } finally {
    if (srv) srv.kill('SIGTERM');
    await pool.end().catch(() => {});
    fixture.close();
    await sleep(300); devpg.stop(TMP + '/pg'); fs.rmSync(TMP, { recursive: true, force: true });
    console.log(`\nsources: ${results.pass} passed, ${results.fail} failed`);
    process.exit(results.fail ? 1 : 0);
  }
})();
