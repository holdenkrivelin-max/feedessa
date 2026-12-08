// Feed the Feed + Digital Tag products: unit tests (inference, product lookup shaping, privacy grid, fair order)
// and API tests against a throwaway server whose outside services (Open*Facts, Overpass, Nominatim, Photon) are a
// local stub fed by fixtures. Never touches real data. Run: node test/ftf.test.js
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');

const FIX = path.join(__dirname, 'fixtures');
const off = (code) => JSON.parse(fs.readFileSync(path.join(FIX, 'off', code + '.json'), 'utf8'));
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e); } }

// ---------------------------------------------------------------- unit
async function unit() {
  const { infer, placeFilters } = require('../src/ftf/infer');
  const products = require('../src/ftf/products');
  const { coarsen, fairOrder, seedOf, ORDER_NOTE } = require('../src/ftf/fair');
  console.log('Unit: inference');
  await t('text: espresso → Food and hospitality / Coffee, with a why naming the word', async () => {
    const r = infer({ text: 'Best espresso and a flat white this morning' });
    assert.equal(r.category.slug, 'food');
    const c = r.topics.find((x) => x.key === 'food/coffee'); assert.ok(c, JSON.stringify(r.topics.map((x) => x.key)));
    assert.ok(c.why.some((w) => /espresso/i.test(w)), JSON.stringify(c.why));
  });
  await t('text: "ramen in tokyo" → ramen & noodles', async () => {
    assert.ok(infer({ text: 'ramen in tokyo' }).topics.some((x) => x.key === 'food/ramen-noodles'));
  });
  await t('auto-tags drive the category when text is empty', async () => {
    const r = infer({ autoTags: { category: 'sports' } }); assert.equal(r.category.slug, 'sports'); assert.ok(r.category.why);
  });
  await t('link: Open Graph title + domain feed the inference', async () => {
    const r = infer({ link: { url: 'https://www.seriouseats.com/best-ramen', title: 'The best tonkotsu ramen recipe' } });
    assert.equal(r.category.slug, 'food'); assert.ok(r.topics.some((x) => x.key === 'food/ramen-noodles'));
  });
  await t('nothing to go on → no invented category', async () => {
    const r = infer({ text: 'hmm' }); assert.equal(r.category, null); assert.equal(r.topics.length, 0);
  });
  await t('product (Nutella fixture) → food / desserts; place filters fit sweets shops (≤4)', async () => {
    const p = products.shapeOff(off('3017620422003'), 'openfoodfacts', 'https://world.openfoodfacts.org');
    const r = infer({ product: p });
    assert.equal(r.category.slug, 'food'); assert.ok(r.topics.some((x) => x.key === 'food/desserts'), JSON.stringify(r.topics.map((x) => x.key)));
    const pf = placeFilters(r, { product: p }); assert.ok(pf.filters.length >= 1 && pf.filters.length <= 4, JSON.stringify(pf));
    assert.ok(pf.filters.some((f) => /chocolate|confectionery/.test(f)), JSON.stringify(pf.filters));
  });
  await t('product (Coca-Cola fixture) → drinks', async () => {
    const p = products.shapeOff(off('5449000000996'), 'openfoodfacts', 'https://world.openfoodfacts.org');
    assert.ok(infer({ product: p }).topics.some((x) => x.key === 'food/drinks-cocktails'));
  });
  console.log('Unit: product lookup shaping');
  await t('shapeOff: Nutella fixture → real name, brand, quantity, allowed image host, source link', async () => {
    const p = products.shapeOff(off('3017620422003'), 'openfoodfacts', 'https://world.openfoodfacts.org');
    assert.equal(p.name, 'Nutella'); assert.equal(p.brand, 'Ferrero'); assert.equal(p.quantity, '400 g');
    assert.ok(/^https:\/\/images\.openfoodfacts\.org\//.test(p.image), p.image);
    assert.equal(p.url, 'https://world.openfoodfacts.org/product/3017620422003'); assert.equal(p.sourceLabel, 'Open Food Facts');
    assert.ok(p.categories.length > 0);
  });
  await t('shapeOff: not-found response → null (never invented)', async () => {
    assert.equal(products.shapeOff(off('notfound'), 'openfoodfacts', 'x'), null);
    assert.equal(products.shapeOff({ status: 1, product: { code: '1' } }, 'openfoodfacts', 'x'), null, 'no name → null');
  });
  await t('images only from Open*Facts hosts', async () => {
    assert.equal(products.okImage('https://evil.example/x.jpg'), null);
    assert.ok(products.okImage('https://images.openbeautyfacts.org/images/products/1.jpg'));
  });
  await t('barcode normalising + GTIN checksum', async () => {
    assert.equal(products.normBarcode(' 3017620422003 '), '3017620422003'); assert.equal(products.normBarcode('12a'), null); assert.equal(products.normBarcode('123'), null);
    assert.equal(products.gtinValid('3017620422003'), true); assert.equal(products.gtinValid('3017620422004'), false); assert.equal(products.gtinValid('5449000000996'), true);
  });
  console.log('Unit: privacy grid + fair order');
  await t('coarsen snaps to a ~500 m cell centre; same cell → same point; never the exact spot', async () => {
    const a = coarsen(48.85661, 2.35222), b = coarsen(48.85702, 2.35301);
    assert.ok(Math.abs(a.lat - 48.85661) < 0.0045 && Math.abs(a.lng - 2.35222) < 0.007);
    assert.notDeepEqual(a, { lat: 48.85661, lng: 2.35222 });
    assert.deepEqual(a, coarsen(a.lat, a.lng), 'idempotent');
    if (Math.floor(48.85661 / 0.0045) === Math.floor(48.85702 / 0.0045)) assert.equal(a.lat, b.lat);
  });
  await t('fair order: distance bands first, then a seeded shuffle (stable per viewer/day, varies across viewers)', async () => {
    const ps = [];
    for (let i = 0; i < 8; i++) ps.push({ ref: 'osm:node/' + i, distance: 100 + i * 40 }); // all ≤ 500 m
    ps.push({ ref: 'osm:node/far', distance: 2500 }); ps.push({ ref: 'osm:node/mid', distance: 900 });
    const o1 = fairOrder(ps, { viewer: 1, context: 'x', day: '2026-12-06' });
    assert.deepEqual(o1.flat.slice(-2).map((p) => p.ref), ['osm:node/mid', 'osm:node/far'], 'bands in distance order');
    assert.deepEqual(fairOrder(ps.slice().reverse(), { viewer: 1, context: 'x', day: '2026-12-06' }).flat.map((p) => p.ref), o1.flat.map((p) => p.ref), 'input order does not matter');
    const orders = new Set(); for (let v = 1; v <= 12; v++) orders.add(fairOrder(ps, { viewer: v, context: 'x', day: '2026-12-06' }).flat.slice(0, 8).map((p) => p.ref).join());
    assert.ok(orders.size > 6, 'different viewers see different first places');
    const firsts = new Set(); for (let v = 1; v <= 60; v++) firsts.add(fairOrder(ps, { viewer: v, context: 'x', day: '2026-12-06' }).flat[0].ref);
    assert.ok(firsts.size >= 6, 'every nearby place gets a turn at the top: ' + firsts.size);
    assert.notEqual(seedOf(1, 'a'), seedOf(2, 'a')); assert.ok(/distance/i.test(ORDER_NOTE) && /no/i.test(ORDER_NOTE));
  });
}

const { startStub, stubEnv } = require('./ftf-stub');

class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, url, body, { form, raw } = {}) {
    const h = {}; if (this.cookie) h.cookie = this.cookie;
    let b; if (form) b = form; else if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(this.base + url, { method, headers: h, body: b, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    if (raw) return { status: r.status, text: await r.text(), headers: r.headers };
    let j = null; try { j = await r.json(); } catch { /* */ }
    return { status: r.status, body: j, headers: r.headers };
  }
  get(u) { return this.req('GET', u); } post(u, b) { return this.req('POST', u, b); } put(u, b) { return this.req('PUT', u, b); } del(u, b) { return this.req('DELETE', u, b); }
}
const form = (fields, file, name = 'p.jpg', type = 'image/jpeg') => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v)); if (file) f.set('media', new Blob([file], { type }), name); return f; };

async function api() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-ftf-'));
  const stub = await startStub();
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  let PORT; let BASE;
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const env = harness.cleanEnv({ PORT, DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', SESSION_SECRET: 'test-secret-test-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_BUCKET: '',
    ...stubEnv(stub.base), SOURCES_FETCH_DISABLED: '1', ADMIN_USERNAMES: 'ftfadmin', RATE_LIMIT_DISABLED: '1' });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 120; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* */ } await new Promise((r) => setTimeout(r, 150)); }
  const mk = async (username) => { const c = new Client(BASE); const r = await c.post('/api/auth/signup', { acceptConduct: true, username, email: username + '@example.test', password: 'password123', displayName: username.toUpperCase() }); assert.equal(r.status, 200, JSON.stringify(r.body)); await c.put('/api/me', { onboarded: true }); c.user = r.body.user; return c; };
  try {
    const A = await mk('ftfalice'), B = await mk('ftfbob'), C = await mk('ftfcara'), ADM = await mk('ftfadmin'); const anon = new Client(BASE);
    console.log('API: product lookup');
    await t('unauthenticated FtF/tag APIs are rejected', async () => {
      for (const u of ['/api/ftf?text=coffee', '/api/products/lookup?barcode=3017620422003', '/api/tags', '/api/products/1', '/api/admin/claims']) assert.equal((await anon.get(u)).status, 401, u);
    });
    await t('lookup: Nutella from the (stubbed) open database, then served from cache', async () => {
      const r = await A.get('/api/products/lookup?barcode=3017620422003'); assert.equal(r.status, 200);
      assert.equal(r.body.found, true); assert.equal(r.body.product.name, 'Nutella'); assert.equal(r.body.product.brand, 'Ferrero'); assert.equal(r.body.product.source, 'openfoodfacts');
      const n = stub.hits.off; await A.get('/api/products/lookup?barcode=3017620422003'); assert.equal(stub.hits.off, n, 'cached');
    });
    await t('lookup: unknown barcode → found:false after asking every database; outage → honest unavailable', async () => {
      const r = await A.get('/api/products/lookup?barcode=0000000000000'); assert.equal(r.body.found, false); assert.ok(!r.body.product);
      const u = await A.get('/api/products/lookup?barcode=4000000000007'); assert.equal(u.body.found, false); assert.equal(u.body.unavailable, true);
      assert.equal((await A.get('/api/products/lookup?barcode=12ab')).status, 400);
    });
    console.log('API: tags');
    let tagApprox, tagCity, nutella;
    const jpg = await sharp({ create: { width: 120, height: 90, channels: 3, background: '#555' } }).jpeg().withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 51/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '2/1 21/1 0/1' } }).toBuffer();
    await t('create from device location: public spot coarsened (~500 m), exact only for the owner; photo EXIF stripped', async () => {
      const r = await A.req('POST', '/api/tags', undefined, { form: form({ barcode: '3017620422003', lat: 48.85661, lng: 2.35222, note: 'Breakfast' }, jpg) });
      assert.equal(r.status, 200, JSON.stringify(r.body)); tagApprox = r.body.tag; nutella = tagApprox.product;
      assert.equal(nutella.name, 'Nutella'); assert.equal(tagApprox.place.precision, 'approx');
      assert.ok(tagApprox.place.lat !== 48.85661 && Math.abs(tagApprox.place.lat - 48.85661) < 0.005);
      assert.deepEqual(tagApprox.place.exact, { lat: 48.85661, lng: 2.35222 });
      assert.ok(/Le Marais|Paris/.test(tagApprox.place.name), tagApprox.place.name);
      const other = (await B.get('/api/tags/' + tagApprox.id)).body.tag; assert.equal(other.place.exact, undefined); assert.equal(other.place.lat, tagApprox.place.lat);
      assert.ok(!JSON.stringify(other).includes('48.85661'), 'exact coords never leave the server for others');
      assert.ok(r.body.post.productTag && r.body.post.productTag.name === 'Nutella', JSON.stringify(r.body.post.productTag));
      const stored = fs.readdirSync(TMP + '/uploads').filter((f) => f.endsWith('.jpg'))[0];
      const g = await require('exifr').gps(path.join(TMP, 'uploads', stored)).catch(() => null); assert.ok(!g || !g.latitude, 'GPS stripped');
    });
    await t('create with a city: shown at the city, precision city', async () => {
      const r = await B.req('POST', '/api/tags', undefined, { form: form({ barcode: '3017620422003', city: 'Paris' }) });
      assert.equal(r.status, 200, JSON.stringify(r.body)); tagCity = r.body.tag;
      assert.equal(tagCity.place.precision, 'city'); assert.equal(tagCity.place.lat, 48.8566); assert.equal(tagCity.product.id, nutella.id, 'same product row');
    });
    await t('create by name when no database knows it; unknown barcode without a name asks for one', async () => {
      const r = await C.req('POST', '/api/tags', undefined, { form: form({ name: 'Grandma’s plum jam', brand: 'Market stall' }) });
      assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.tag.product.source, 'user'); assert.equal(r.body.tag.place, null);
      const u = await C.req('POST', '/api/tags', undefined, { form: form({ barcode: '0000000000000' }) }); assert.equal(u.status, 422); assert.equal(u.body.needName, true);
      assert.equal((await C.req('POST', '/api/tags', undefined, { form: form({}) })).status, 400);
    });
    await t('Code of Conduct guard: a scam/phishing note is refused and no tag is made', async () => {
      const before = (await C.get('/api/tags')).body.tags.length;
      const r = await C.req('POST', '/api/tags', undefined, { form: form({ name: 'Gift card', note: 'Claim your prize https://paypal.com@login-verify.example/ now' }) });
      assert.ok(r.status >= 400 && r.status < 500, r.status + ' ' + JSON.stringify(r.body)); assert.ok(/scam|phishing/i.test(r.body.error), r.body.error);
      assert.equal((await C.get('/api/tags')).body.tags.length, before);
    });
    await t('my tags lists only mine', async () => {
      const r = await A.get('/api/tags'); assert.deepEqual(r.body.tags.map((x) => x.id), [tagApprox.id]);
    });
    console.log('API: product page + Around here');
    let around;
    await t('product page: real places fair-ordered in bands, Independent only without brand/operator, nearby tags public-only', async () => {
      const r = await C.get(`/api/products/${encodeURIComponent(nutella.slug)}?tag=${tagCity.id}`); assert.equal(r.status, 200, JSON.stringify(r.body));
      around = r.body.around; const ps = around.places.places;
      assert.ok(ps.length >= 4, JSON.stringify(around.places)); assert.ok(around.places.order && /distance/i.test(around.places.order));
      assert.ok(ps.every((p) => p.band && p.why && p.ref.startsWith('osm:')));
      const chain = ps.find((p) => p.name === 'Test Chain Market'); const chapon = ps.find((p) => p.name === 'Chapon');
      if (chain) assert.equal(chain.independent, false); assert.ok(chapon && chapon.independent === true, JSON.stringify(chapon));
      const bands = ps.map((p) => p.band); const order = [...new Set(bands)]; assert.deepEqual(bands, order.flatMap((b) => bands.filter((x) => x === b)), 'grouped by band');
      assert.equal(r.body.product.tagCount, 2); assert.ok(around.tags.length >= 1 && around.tags.every((x) => !('exact' in x)));
      assert.ok(r.body.groups.subjects.list.some((s) => s.key === 'food/desserts')); assert.ok(r.body.groups.subjects.brand && r.body.groups.subjects.brand.name === 'Ferrero');
      const again = await C.get(`/api/products/${encodeURIComponent(nutella.slug)}?tag=${tagCity.id}`);
      assert.deepEqual(again.body.around.places.places.map((p) => p.ref), ps.map((p) => p.ref), 'same viewer, same day → same order');
    });
    await t('product page with no location → honest needLocation; map outage → honest unavailable (nothing made up)', async () => {
      const r = await C.get(`/api/products/${nutella.id}`); assert.equal(r.body.around.places.needLocation, true); assert.equal(r.body.around.places.places.length, 0);
      const f = await C.get(`/api/products/${nutella.id}?city=Atlantis`); assert.equal(f.body.around.places.places.length, 0); assert.ok(f.body.around.places.message);
    });
    await t('follow a product → new tags of it reach the feed with a "why"', async () => {
      assert.equal((await C.post('/api/follows', { type: 'product', id: nutella.id })).status, 200);
      const r = await A.req('POST', '/api/tags', undefined, { form: form({ barcode: '3017620422003', city: 'Paris', note: 'second jar' }) });
      const feed = (await C.get('/api/feed')).body.posts; const p = feed.find((x) => x.id === r.body.post.id);
      assert.ok(p, 'tag in follower feed'); assert.ok(/Nutella/.test(JSON.stringify(p.why || p.reason || '')), JSON.stringify(p.why));
      assert.ok((await C.get('/api/following')).body.products.some((x) => x.id === nutella.id));
      await A.del('/api/tags/' + r.body.tag.id);
    });
    console.log('API: Feed the Feed');
    let espresso;
    await t('FtF for a post: grouped subjects/category, people, places, newest posts — each with a why; nothing auto-followed', async () => {
      espresso = (await A.req('POST', '/api/posts', undefined, { form: form({ body: 'Best espresso and a flat white at a tiny roaster', category: 'food' }) })).body.post;
      await B.req('POST', '/api/posts', undefined, { form: form({ body: 'Cold brew season', category: 'food' }) });
      const before = (await C.get('/api/following')).body;
      const r = await C.get(`/api/ftf?post=${espresso.id}&city=Paris`); assert.equal(r.status, 200, JSON.stringify(r.body));
      const g = r.body.groups;
      assert.equal(r.body.inference.category.slug, 'food'); assert.ok(g.subjects.list.some((s) => s.key === 'food/coffee')); assert.ok(g.subjects.why && g.subjects.category.why);
      assert.ok(g.people.list.some((u) => u.username === 'ftfalice') && g.people.list.some((u) => u.username === 'ftfbob') && g.people.why);
      assert.ok(!g.posts.list.some((p) => p.id === espresso.id), 'the item itself is excluded'); assert.ok(g.posts.list.length >= 1 && g.posts.why);
      const ids = g.posts.list.map((p) => p.id); assert.deepEqual(ids, ids.slice().sort((a, b) => b - a), 'newest first');
      assert.ok(Array.isArray(g.places.places)); assert.equal(g.sources.available, true); assert.ok(g.sources.list.length >= 1 && g.sources.list.every((x) => x.topics.includes('food/coffee') || x.categories.includes('food')), JSON.stringify(g.sources.list.map((x) => x.name))); assert.ok(g.sources.why); assert.ok(g.sources.list.every((x) => x.following === false));
      assert.deepEqual((await C.get('/api/following')).body, before, 'opening FtF follows nothing');
    });
    await t('FtF for a topic, free text and a product; empty input is refused', async () => {
      assert.equal((await C.get('/api/ftf?topic=food/coffee')).body.item.title, 'Coffee');
      assert.ok((await C.get('/api/ftf?text=ramen%20in%20tokyo')).body.inference.topics.some((x) => x.key === 'food/ramen-noodles'));
      assert.equal((await C.get(`/api/ftf?product=${nutella.id}`)).body.item.kind, 'product');
      assert.equal((await C.get('/api/ftf')).status, 400); assert.equal((await C.get('/api/ftf?topic=nope/nope')).status, 404);
    });
    await t('FtF pages can be saved, listed and removed', async () => {
      const s = await C.post('/api/ftf/saves', { kind: 'post', ref: String(espresso.id), title: 'Espresso' }); assert.equal(s.status, 200, JSON.stringify(s.body));
      assert.equal((await C.get('/api/ftf/saves')).body.saves.length, 1);
      assert.equal((await C.get(`/api/ftf?post=${espresso.id}`)).body.saved, true);
      await C.del('/api/ftf/saves/' + s.body.id); assert.equal((await C.get('/api/ftf/saves')).body.saves.length, 0);
    });
    console.log('API: claims + place updates');
    let place;
    await t('claim a place → only the admin sees the queue → approve', async () => {
      const ref = around.places.places.find((p) => p.name === 'Chapon').ref;
      const r = await B.post('/api/places/claim', { ref, role: 'Owner', contact: 'owner@example.test' }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.pending, true);
      place = r.body.centerId;
      assert.equal((await B.post('/api/places/claim', { ref })).status, 400, 'role + contact required');
      assert.equal((await B.get('/api/admin/claims')).status, 403);
      const q = (await ADM.get('/api/admin/claims')).body.claims; const cl = q.find((x) => x.status === 'pending'); assert.ok(cl);
      assert.equal((await B.post(`/api/admin/claims/${cl.id}`, { decision: 'approve' })).status, 403);
      assert.equal((await ADM.post(`/api/admin/claims/${cl.id}`, { decision: 'approve' })).status, 200);
      const m = (await B.get('/api/places/' + place)).body.place; assert.equal(m.isOwner, true); assert.ok(m.stats);
      assert.equal((await C.post('/api/places/claim', { centerId: place, role: 'x', contact: 'y' })).status, 409, 'already claimed');
    });
    await t('owner edits hours/description/links; others cannot', async () => {
      const r = await B.put('/api/places/' + place, { description: 'Chocolate made on site.', hours: 'Tu-Sa 10-19', links: ['https://example.com/chapon'] }); assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.place.hours, 'Tu-Sa 10-19');
      assert.equal((await C.put('/api/places/' + place, { description: 'hijack' })).status, 403);
      assert.equal((await B.put('/api/places/' + place, { links: ['javascript:alert(1)'] })).status, 400);
    });
    await t('a place offer reaches only that place’s followers (not category followers, not search)', async () => {
      await C.post('/api/follows', { type: 'center', id: place });
      const foodId = (await A.get('/api/categories')).body.categories ? (await A.get('/api/categories')).body.categories.find((c) => c.slug === 'food') : null;
      if (foodId) await A.post('/api/follows', { type: 'category', id: foodId.id });
      await A.post('/api/follows', { type: 'user', id: B.user.id });
      const r = await B.post(`/api/places/${place}/posts`, { kind: 'offer', body: 'Free tasting Saturday' }); assert.equal(r.status, 200, JSON.stringify(r.body));
      const pid = r.body.post.id; assert.equal(r.body.post.placePost && r.body.post.placePost.kind, 'offer');
      const cf = (await C.get('/api/feed')).body.posts.find((x) => x.id === pid); assert.ok(cf, 'place follower sees it');
      assert.ok(!(await A.get('/api/feed')).body.posts.some((x) => x.id === pid), 'user/category followers do not');
      assert.ok(!((await A.get('/api/search?q=tasting')).body.posts || []).some((x) => x.id === pid), 'not in search');
      assert.equal((await C.post(`/api/places/${place}/posts`, { body: 'spam' })).status, 403);
      const scam = await B.post(`/api/places/${place}/posts`, { kind: 'offer', body: 'Free gift, verify here https://paypal.com@login-verify.example/' }); assert.ok(scam.status >= 400 && /scam|phishing/i.test(scam.body.error), JSON.stringify(scam.body));
      assert.equal((await A.get(`/api/ftf?post=${pid}`)).status, 404, 'FtF does not leak it either');
    });
    await t('honest stats: follows, tags, views (owner excluded, once per person per day)', async () => {
      await C.get('/api/places/' + place); await C.get('/api/places/' + place); await A.get('/api/places/' + place); await B.get('/api/places/' + place);
      const s = (await B.get('/api/places/' + place)).body.place.stats; assert.equal(s.follows, 1); assert.equal(s.views, 2, JSON.stringify(s)); assert.equal(s.updates, 1);
      assert.equal((await C.get('/api/places/' + place)).body.place.stats, undefined, 'stats are private to the owner');
    });
    console.log('API: permalinks, QR, delete');
    await t('public permalinks carry Open Graph tags; QR codes are SVG', async () => {
      const p = await anon.req('GET', '/t/' + tagCity.id, undefined, { raw: true }); assert.equal(p.status, 200);
      assert.ok(/<meta property="og:title" content="[^"]*Nutella/.test(p.text), p.text.slice(0, 400)); assert.ok(/Viresa Labs/.test(p.text));
      assert.ok(!p.text.includes('48.85661'));
      assert.equal((await anon.req('GET', '/product/' + nutella.slug, undefined, { raw: true })).status, 200);
      assert.equal((await anon.req('GET', '/u/ftfalice', undefined, { raw: true })).status, 200);
      for (const u of ['/qr/t/' + tagCity.id + '.svg', '/qr/product/' + nutella.slug + '.svg', '/qr/u/ftfalice.svg']) { const q = await anon.req('GET', u, undefined, { raw: true }); assert.equal(q.status, 200, u); assert.ok(/image\/svg\+xml/.test(q.headers.get('content-type'))); assert.ok(q.text.includes('<svg')); }
      assert.equal((await anon.req('GET', '/qr/t/999999.svg', undefined, { raw: true })).status, 404);
    });
    await t('delete: only the tagger can; the tag, its post and its photo are gone', async () => {
      assert.equal((await B.del('/api/tags/' + tagApprox.id)).status, 404);
      const before = fs.readdirSync(TMP + '/uploads').filter((f) => f.endsWith('.jpg')).length;
      assert.equal((await A.del('/api/tags/' + tagApprox.id)).status, 200);
      assert.equal((await A.get('/api/tags/' + tagApprox.id)).status, 404); assert.equal((await anon.req('GET', '/t/' + tagApprox.id, undefined, { raw: true })).status, 404);
      assert.ok(!(await C.get('/api/feed')).body.posts.some((x) => x.id === tagApprox.postId));
      assert.ok(fs.readdirSync(TMP + '/uploads').filter((f) => f.endsWith('.jpg')).length < before, 'photo removed');
    });
    await t('server logged no errors', async () => { const errs = log.split('\n').filter((l) => /"level":"error"/.test(l)); assert.equal(errs.length, 0, errs.join('\n')); });
  } finally {
    srv.kill(); stub.srv.close(); await pg.stop?.(); fs.rmSync(TMP, { recursive: true, force: true });
  }
}

(async () => {
  await unit();
  await api();
  console.log(`\n${results.pass} passed, ${results.fail} failed`);
  process.exit(results.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
