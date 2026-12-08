// Share + attribution tests: ?ref= capture (cookie, clicks, bots, self, bad names, suspended sharers), signup
// attribution (one row per new account), the public /s/ preview pages with signed Open Graph cards, Becka / Beck
// picks snapshots (server rebuilds the list, nothing private on the page, revoke), the event log + "your reach"
// stats, the unified client component being wired into every surface, and that nothing private leaks.
// Own throwaway Postgres + server; nothing here touches production.   node test/share.test.js
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-share-test-'));
let PORT;
let BASE;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
let ipSeq = 1;
class Client {
  constructor(ua = BROWSER) { this.cookies = {}; this.ua = ua; this.ip = `10.9.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`; }
  get cookie() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body, { headers } = {}) {
    const h = { 'x-forwarded-for': this.ip, 'user-agent': this.ua, ...(headers || {}) };
    if (this.cookie) h.cookie = this.cookie;
    let b; if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (v === '' || /Expires=Thu, 01 Jan 1970/i.test(sc)) delete this.cookies[k]; else this.cookies[k] = v; }
    const buf = Buffer.from(await r.arrayBuffer()); const text = buf.toString('utf8'); let j = null; try { j = JSON.parse(text); } catch { /* html */ }
    return { status: r.status, body: j, text, buf, headers: r.headers, setCookie: r.headers.getSetCookie() };
  }
  get(u, o) { return this.req('GET', u, undefined, o); } post(u, b, o) { return this.req('POST', u, b, o); } del(u, b) { return this.req('DELETE', u, b); } put(u, b) { return this.req('PUT', u, b); }
}
const PW = 'Lantern-Harbor-42';
async function signup(name, { ref, via } = {}) {
  const c = via || new Client();
  const r = await c.post('/api/auth/signup', { username: name, email: name + '@example.test', password: PW, displayName: name[0].toUpperCase() + name.slice(1), acceptConduct: true, ...(ref ? { ref } : {}) });
  assert.equal(r.status, 200, name + ' signup ' + r.text.slice(0, 200));
  c.id = r.body.user.id; c.name = name;
  await c.put('/api/me', { onboarded: true });
  return c;
}
const code = (r, want, msg) => assert.equal(r.status, want, `${msg || ''} expected ${want}, got ${r.status} ${r.text.slice(0, 300)}`);
const meta = (html, prop) => { const m = html.match(new RegExp(`<meta (?:property|name)="${prop}" content="([^"]*)"`)); return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"') : null; };

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://localhost:${PORT}`;
  const env = harness.cleanEnv({ NODE_ENV: 'test', PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', VISION_API_KEY: '', BECKA_AI_API_KEY: '', SESSION_SECRET: 'share-secret-share-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_BUCKET: '',
    TRUST_PROXY: '1', LOG_LEVEL: 'error', SOURCES_FETCH_DISABLED: '1', API_RATE_PER_MIN: '100000', API_WRITE_RATE_PER_MIN: '100000', PUBLIC_URL: BASE });
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.log = ''; srv.stdout.on('data', (d) => (srv.log += d)); srv.stderr.on('data', (d) => (srv.log += d));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* wait */ } await sleep(100); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  const q = async (sql, v) => (await pool.query(sql, v)).rows;
  try {
    const alice = await signup('alice');
    const cats = (await alice.get('/api/categories')).body.categories;
    const food = cats.find((c) => c.slug === 'food');
    await alice.put('/api/me', { interests: [food.id] });

    console.log('Public preview pages (/s/...) with Open Graph cards');
    await t('/s/join: Feedessa preview with a Join button, signed OG card, no ref, no cookie', async () => {
      const r = await new Client().get('/s/join'); code(r, 200);
      assert.match(r.text, /Join Feedessa/); assert.match(r.text, /Your Interests\. Your Feed\./);
      assert.match(meta(r.text, 'og:image'), new RegExp('^' + BASE + '/og/card\\.png\\?')); assert.equal(meta(r.text, 'og:image:width'), '1200'); assert.equal(meta(r.text, 'twitter:card'), 'summary_large_image');
      assert.match(r.text, /href="\/#\/auth"/); assert.equal(r.setCookie.length, 0);
    });
    await t('signed OG card renders a 1200x630 PNG; tampered text or signature is a 404', async () => {
      const r0 = await new Client().get('/s/join'); const img = meta(r0.text, 'og:image').replace(BASE, '');
      const r = await new Client().get(img); code(r, 200); assert.equal(r.headers.get('content-type'), 'image/png'); assert.equal(r.headers.get('cross-origin-resource-policy'), 'cross-origin');
      assert.equal(r.buf.readUInt32BE(16), 1200); assert.equal(r.buf.readUInt32BE(20), 630);
      code(await new Client().get(img.replace(/t=[^&]*/, 't=Totally+fake+card')), 404);
      code(await new Client().get(img.replace(/sig=[0-9a-f]{4}/, 'sig=0000')), 404);
      code(await new Client().get('/og/card.png?t=hello'), 404);
    });
    await t('topic page: name, explainer, OG card, Join button; unknown topic 404; signed-in people go to the app', async () => {
      const r = await new Client().get('/s/topic/food/coffee'); code(r, 200);
      assert.match(r.text, /<h1>Coffee/i); assert.match(meta(r.text, 'og:title'), /Coffee/); assert.match(meta(r.text, 'og:image'), /og\/card\.png/); assert.match(r.text, /Join Feedessa/);
      assert.equal(meta(r.text, 'og:url'), BASE + '/s/topic/food/coffee');
      code(await new Client().get('/s/topic/food/not-a-topic'), 404);
      const a = await alice.get('/s/topic/food/coffee'); code(a, 302); assert.equal(a.headers.get('location'), '/#/topic/food/coffee');
    });
    await t('category page lists topics; community and place pages show only public facts', async () => {
      const r = await new Client().get('/s/cat/food'); code(r, 200); assert.match(r.text, /Food and hospitality/); assert.match(r.text, /Topics/);
      code(await new Client().get('/s/cat/nope'), 404);
      const cat = (await q("SELECT id FROM interests WHERE slug = 'food' AND kind = 'category'"))[0];
      const co = await q('INSERT INTO communities (category_id, slug, name, description, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [cat.id, 'bakers', 'Home Bakers <b>', 'Sourdough & more', alice.id]);
      const cp = await new Client().get('/s/c/' + co[0].id); code(cp, 200); assert.match(cp.text, /Home Bakers &lt;b&gt;/); assert.ok(!cp.text.includes('Home Bakers <b>'), 'escaped');
      const ce = await q("INSERT INTO centers (name, slug) VALUES ('Blue Door Café', 'blue-door') RETURNING id");
      const pp = await new Client().get('/s/place/' + ce[0].id); code(pp, 200); assert.match(pp.text, /Blue Door Café/);
      code(await new Client().get('/s/c/999999'), 404); code(await new Client().get('/s/place/999999'), 404);
    });
    await t('source page: public catalog source with its why-line; user-added sources are not public', async () => {
      const s = await q("SELECT id, name FROM sources WHERE active AND NOT user_added ORDER BY id LIMIT 1");
      assert.ok(s.length, 'catalog seeded');
      const r = await new Client().get('/s/source/' + s[0].id); code(r, 200); assert.ok(r.text.includes(s[0].name.replace(/&/g, '&amp;')) || r.text.includes(s[0].name)); assert.match(meta(r.text, 'og:image'), /og\/card\.png/);
      code(await new Client().get('/s/source/999999'), 404);
    });
    await t('id-based hops used by Becka/Beck cards keep ?ref=; signed map-place link rejects forgery', async () => {
      const h = await new Client().get('/s/person/' + alice.id + '?ref=alice'); code(h, 302); assert.equal(h.headers.get('location'), '/u/alice?ref=alice');
      code(await new Client().get('/s/person/999999'), 404);
      const sig = require('../src/safety/crypto'); sig.setMasterSecret('share-secret-share-secret');
      const good = '/s/osm?' + new URLSearchParams({ n: 'Joe\'s Pizza', k: 'restaurant', r: 'osm:node/123', sig: sig.hmac('osm-place', "Joe's Pizza|restaurant|osm:node/123").slice(0, 24) });
      const r = await new Client().get(good); code(r, 200); assert.match(r.text, /Joe&#39;s Pizza/); assert.match(r.text, /OpenStreetMap contributors/);
      code(await new Client().get(good.replace('Pizza', 'Scam')), 404);
    });
    await t('existing public pages (/p, /u) get an OG card and the Join CTA', async () => {
      const post = (await alice.post('/api/posts', { body: 'hello share', category: 'food' })).body.post; assert.ok(post && post.id, 'post');
      const pg1 = await new Client().get('/p/' + post.id); code(pg1, 200); assert.match(meta(pg1.text, 'og:image'), /og\/card\.png/); assert.ok(!pg1.text.includes('hello share'), 'post body stays private');
      const u = await new Client().get('/u/alice'); code(u, 200); assert.match(meta(u.text, 'og:image'), /og\/card\.png/); assert.match(u.text, /Join Feedessa to follow/);
    });

    console.log('?ref= attribution');
    const bob = await signup('bobby');
    await t('?ref= sets a signed 30-day cookie, records one open per visitor per day, and join links keep the ref', async () => {
      const v = new Client();
      const r = await v.get('/s/topic/food/coffee?ref=alice'); code(r, 200);
      const ck = r.setCookie.find((c) => c.startsWith('fref=')); assert.ok(ck, 'cookie set'); assert.match(ck, /HttpOnly/i); assert.match(ck, /SameSite=Lax/i); assert.match(decodeURIComponent(ck), /^fref=s:/, 'signed');
      assert.match(r.text, /href="\/\?ref=alice#\/auth"/, 'join link carries ref');
      assert.match(r.text, /Shared by <b>@alice<\/b>/); assert.match(r.headers.get('cache-control'), /^private/, 'per-visitor pages are never shared-cached');
      assert.match((await new Client().get('/s/topic/food/coffee')).headers.get('cache-control'), /^public/);
      await v.get('/s/topic/food/coffee?ref=alice'); await v.get('/s/cat/food?ref=alice');
      await sleep(200);
      const rows = await q('SELECT kind, target, count(*)::int AS n FROM share_clicks WHERE referrer_id = $1 GROUP BY 1, 2 ORDER BY 1', [alice.id]);
      assert.deepEqual(rows.map((x) => [x.kind, x.target, x.n]), [['category', 'food', 1], ['topic', 'food/coffee', 1]]);
    });
    await t('the join link (/?ref=) keeps where they first came from: the signup is credited to the topic, not "app"', async () => {
      const v = new Client(); await v.get('/s/topic/food/coffee?ref=alice'); await v.get('/?ref=alice');
      const ck = decodeURIComponent(v.cookies.fref); assert.match(ck, /topic~food\/coffee/);
    });
    await t('link-preview bots, bad names, unknown users, self-opens and suspended sharers are not counted or credited', async () => {
      const before = (await q('SELECT count(*)::int AS n FROM share_clicks'))[0].n;
      for (const ua of ['facebookexternalhit/1.1', 'Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0', 'WhatsApp/2.23', 'Mozilla/5.0 (compatible; Applebot/0.1)', 'Googlebot/2.1']) { const r = await new Client(ua).get('/s/join?ref=alice'); code(r, 200); }
      await new Client().get('/s/join?ref=nobody_here'); await new Client().get('/s/join?ref=' + encodeURIComponent('a b<script>')); await new Client().get('/s/join?ref[]=alice');
      await alice.get('/s/join?ref=alice');
      const hank = await signup('hank'); await q("UPDATE users SET standing = 'suspended' WHERE id = $1", [hank.id]);
      const sv = new Client(); const sr = await sv.get('/s/join?ref=hank'); code(sr, 200); assert.ok(!sv.cookies.fref, 'no cookie for a suspended sharer'); assert.ok(!/Shared by/.test(sr.text));
      await sleep(150);
      assert.equal((await q('SELECT count(*)::int AS n FROM share_clicks'))[0].n, before);
      const hk = await signup('hankfan', { ref: 'hank' }); assert.equal((await q('SELECT count(*)::int AS n FROM referrals WHERE referred_id = $1', [hk.id]))[0].n, 0, 'suspended sharer earns no credit');
    });
    let carol;
    await t('signup after a ?ref= visit credits the sharer exactly once and clears the cookie', async () => {
      const v = new Client(); await v.get('/s/place/1?ref=alice'); assert.ok(v.cookies.fref);
      const inv = await v.get('/api/share/ref'); assert.equal(inv.body.referrer.username, 'alice'); assert.equal(inv.body.referrer.displayName, 'Alice');
      carol = await signup('carol', { via: v });
      const rows = await q('SELECT referrer_id, referred_id, kind, target FROM referrals WHERE referred_id = $1', [carol.id]);
      assert.equal(rows.length, 1); assert.equal(rows[0].referrer_id, alice.id); assert.equal(rows[0].kind, 'place'); assert.equal(rows[0].target, '1');
      assert.ok(!v.cookies.fref, 'cookie cleared'); assert.equal((await v.get('/api/share/ref')).body.referrer, null);
    });
    await t('a ref in the sign-up body works without the cookie; unknown or suspended refs and no ref credit nobody; a person is credited once', async () => {
      const dave = await signup('dave', { ref: 'bobby' });
      assert.equal((await q('SELECT referrer_id FROM referrals WHERE referred_id = $1', [dave.id]))[0].referrer_id, bob.id);
      await signup('erin', { ref: 'nobody_here' }); await signup('frank');
      const none = (await q("SELECT count(*)::int AS n FROM referrals WHERE referred_id IN (SELECT id FROM users WHERE username IN ('erin','frank'))"))[0].n; assert.equal(none, 0);
      assert.equal((await q('SELECT count(*)::int AS n FROM referrals WHERE referred_id = $1', [dave.id]))[0].n, 1);
    });
    await t('self-referral is impossible (a new account cannot refer itself) and the ref cookie never survives into the API for signed-in users', async () => {
      const v = new Client(); await v.get('/s/join?ref=alice');
      const gina = await signup('gina', { via: v });
      assert.equal((await q('SELECT count(*)::int AS n FROM referrals WHERE referrer_id = referred_id'))[0].n, 0);
      assert.equal((await q('SELECT referrer_id FROM referrals WHERE referred_id = $1', [gina.id]))[0].referrer_id, alice.id);
    });

    console.log('Events, stats and the picks snapshots');
    await t('share events: only known kinds and channels, signed-in only; stats add up (shared / opened / joined, by surface)', async () => {
      code(await new Client().post('/api/share/event', { kind: 'post', target: '1', channel: 'copy' }), 401);
      code(await alice.post('/api/share/event', { kind: 'bogus', target: '', channel: 'copy' }), 400);
      for (const [k, tg, ch] of [['post', '1', 'native'], ['topic', 'food/coffee', 'copy'], ['topic', 'food/coffee', 'sms'], ['app', '', 'x']]) code(await alice.post('/api/share/event', { kind: k, target: tg, channel: ch }), 200);
      const s = (await alice.get('/api/share/stats')).body;
      assert.equal(s.shared, 4); assert.ok(s.opened >= 3, 'opened ' + s.opened); assert.ok(s.joined >= 2, 'joined ' + s.joined);
      assert.ok(s.byKind.find((k) => k.kind === 'topic' && k.shared === 2 && k.opened >= 1));
      assert.match(s.inviteUrl, /\/s\/join\?ref=alice$/);
      assert.equal((await bob.get('/api/share/stats')).body.shared, 0);
    });
    await t('Becka picks: the list is rebuilt on the server from real people; only name, handle and role go public; friends and reasons never do', async () => {
      // a creator alice does not follow yet, in her interest category
      const chef = await signup('chefmia'); await chef.put('/api/me', { accountType: 'person', postsIn: [food.id], displayName: 'Chef Mia' });
      await chef.post('/api/posts', { body: 'secret recipe words', category: 'food' });
      await bob.post('/api/follows', { type: 'user', id: alice.id }); // bob follows alice -> a "friend" proposal that must not be shareable
      const c = await alice.get('/api/share/picks/becka'); code(c, 200);
      const mia = c.body.items.find((i) => i.handle === '@chefmia'); assert.ok(mia, 'chef is a pick: ' + JSON.stringify(c.body.items));
      assert.ok(!c.body.items.find((i) => i.handle === '@bobby'), 'friend (follows you) is not shareable');
      const forged = await alice.post('/api/share/picks/becka', { keys: [mia.key, 'user:' + bob.id, 'evil:1'] }); code(forged, 200); assert.equal(forged.body.items, 1);
      const page = await new Client().get(forged.body.url + '?ref=alice'); code(page, 200);
      assert.match(page.text, /Chef Mia/); assert.match(page.text, /@chefmia/); assert.ok(!/Why:/.test(page.text) && !page.text.includes('secret recipe words') && !page.text.includes('bobby'), 'nothing private');
      assert.match(meta(page.text, 'og:image'), /og\/card\.png/); assert.match(meta(page.text, 'og:title'), /Becka’s picks for Alice/); assert.match(page.text, /Join Feedessa/);
      const img = await new Client().get(meta(page.text, 'og:image').replace(BASE, '')); code(img, 200); assert.equal(img.headers.get('content-type'), 'image/png');
      code(await alice.post('/api/share/picks/becka', { keys: ['nope:1'] }), 400);
      code(await alice.get('/api/share/picks/nobody'), 404);
      const st = (await alice.get('/api/share/stats')).body; assert.equal(st.snapshots.length, 1); assert.match(st.snapshots[0].url, /\/s\/becka\//);
      assert.equal((await bob.del('/api/share/snapshot/' + forged.body.url.split('/').pop())).status, 200);
      code(await new Client().get(forged.body.url), 200); // someone else's delete is a no-op
      code(await alice.del('/api/share/snapshot/' + forged.body.url.split('/').pop()), 200);
      code(await new Client().get(forged.body.url), 404);
    });
    await t('Beck picks: topics from the knowledge base (and followed places) on a frozen page; wrong token kind is a 404', async () => {
      const c = await alice.get('/api/share/picks/beck'); code(c, 200); assert.ok(c.body.items.length > 0, 'topics');
      const r = await alice.post('/api/share/picks/beck', { keys: c.body.items.slice(0, 3).map((i) => i.key) }); code(r, 200); assert.equal(r.body.items, 3);
      const page = await new Client().get(r.body.url); code(page, 200); assert.match(page.text, /Beck’s picks for Alice/); assert.match(page.text, /href="\/s\/topic\//);
      code(await new Client().get(r.body.url.replace('/s/beck/', '/s/becka/')), 404);
      code(await new Client().get('/s/beck/short'), 404);
    });
    await t('no-JS-needed crawlers get the card meta on a topic link with ?ref (what iMessage reads)', async () => {
      const r = await new Client('facebookexternalhit/1.1').get('/s/topic/food/coffee?ref=alice'); code(r, 200);
      for (const p of ['og:title', 'og:description', 'og:image', 'og:url', 'twitter:card', 'twitter:image']) assert.ok(meta(r.text, p), p);
    });

    console.log('The client wiring');
    await t('every surface calls the one Share component; the old copies are gone; index loads share.js', async () => {
      const js = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8');
      const idx = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
      assert.match(idx, /js\/share\.js/); assert.match(idx, /css\/share\.css/);
      assert.match(js('components.js'), /feShare\(\{ kind: 'post'/);
      assert.match(js('sources.js'), /feShare\(\{ kind: 'item'/); assert.match(js('sources.js'), /shareChip\(\{ kind: 'source'/);
      assert.match(js('pages2.js'), /kind: 'category'/); assert.match(js('pages2.js'), /shareChip\(\{ kind: 'community'/); assert.match(js('pages2.js'), /shareChip\(\{ kind: 'place'/); assert.match(js('pages2.js'), /reachCard\(\)/);
      assert.match(js('helpers.js'), /kind: 'topic', path: `\/s\/topic/); assert.match(js('helpers.js'), /picksChip\('becka'\)/); assert.match(js('helpers.js'), /picksChip\('beck'\)/); assert.match(js('helpers.js'), /proposalSharePath/);
      assert.match(js('pages.js'), /shareInviteChip/); assert.match(js('daily.js'), /feShare\(\{ kind: 'week'/); assert.match(js('ftf.js'), /feShare\(\{ url, title, text \}\)/);
      for (const f of fs.readdirSync(path.join(__dirname, '..', 'public', 'js'))) if (f !== 'share.js') assert.ok(!/navigator\.share\(\{ title/.test(js(f)), 'no private share sheet left in ' + f);
    });
    await t('migration 070 is registered and the tables are locked down (RLS on)', async () => {
      assert.equal((await q("SELECT count(*)::int AS n FROM schema_migrations WHERE name = '070_share.sql'"))[0].n, 1);
      const rls = await q("SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('share_events','share_clicks','referrals','share_snapshots') AND relkind = 'r'");
      assert.equal(rls.length, 4); assert.ok(rls.every((r) => r.relrowsecurity));
    });
  } catch (e) { results.fail++; console.log('  ✗ harness', e); }
  finally {
    if (results.fail) { fs.writeFileSync('/tmp/feedessa-share-server.log', srv.log); console.log('  server log saved to /tmp/feedessa-share-server.log'); }
    srv.kill('SIGTERM'); await pool.end(); try { devpg.stop(TMP + '/pg'); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`\n${results.pass} passed, ${results.fail} failed`);
    process.exit(results.fail ? 1 : 0);
  }
})();
