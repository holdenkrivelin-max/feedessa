// Feed the Feed, Digital Tag products, QR digital tags, and small-business place control.
// Rules that hold everywhere here:
//  - discovery only: nothing auto-follows and nothing is injected into anyone's feed. A product tag is an ordinary
//    post that reaches people through the same follow rule as every post (you, your followers, the brand subject's,
//    the product's and the place's followers), newest first.
//  - real data only: open product databases, OpenStreetMap, real users' posts, the knowledge base, the sources catalog.
//  - privacy: a tagger's exact coordinates are never shown to anyone else (coarsened to ~500 m unless the tag is at a
//    public place); photos go through the same EXIF/GPS-stripping media pipeline as every upload.
const QRCode = require('qrcode');
const { db, bad, wrap, slugify, intParam, shapePost, getPost, uploadOne, rmTmp, storage, IMAGE_TYPES, publicUser } = require('../lib');
const { processUpload, variantName, VARIANTS } = require('../media');
const jobs = require('../jobs');
const log = require('../log');
const kb = require('../knowledge');
const places = require('../places');
const geo = require('../geo');
const CATEGORIES = require('../categories');
const products = require('./products');
const { infer } = require('./infer');
const { fetchMeta } = require('./linkmeta');
const { buildRelated, nearbyPlaces, resolveWhere, fmtDist } = require('./related');
const { coarsen, ORDER_NOTE } = require('./fair');
const { placeFilters } = require('./infer');
const { centerForOsmPlace } = require('./centers');
const { page, publicOrigin, esc } = require('../permalink');

const NOTE = 'Only suggestions. Nothing enters your feed unless you tap Follow.';
const guard = require('../safety/guard');
const nearbyAlert = (pid) => { try { require('../daily/nearby').onNewPost(pid); } catch { /* daily alerts not installed */ } };
// Admins = Trust & Safety's admin role (the owner account gets it in migration 050). ADMIN_USERNAMES can add more (tests).
const ADMINS = () => String(process.env.ADMIN_USERNAMES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const isAdmin = (u) => !!u && (u.role === 'admin' || ADMINS().includes(String(u.username).toLowerCase()));
const auditLog = async (...a) => { try { const sec = require('../safety/security'); if (sec.audit) await sec.audit(...a); } catch (e) { log.warn('ftf.audit_failed', { err: e.message }); } };
const num = (v) => (v === undefined || v === '' || v === null ? NaN : Number(v));
const okCoord = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const enqueueVariants = (postId, name, mime) => (name && /^image\/(jpeg|png|webp)$/.test(mime || '') ? jobs.enqueue('media.variants', { postId, name }, { dedupeKey: 'variants:' + name }) : null);

// product row -> API shape
function shapeProduct(r) {
  if (!r) return null;
  return {
    id: r.id, barcode: r.barcode, slug: r.slug, name: r.name, brand: r.brand, image: r.image_url, categories: r.categories || [], quantity: r.quantity,
    source: r.source, sourceLabel: products.DB_LABEL[r.source], sourceUrl: r.source_url, category: r.category_slug ? { slug: r.category_slug, name: (CATEGORIES.find((c) => c.slug === r.category_slug) || {}).name } : null,
    topics: (r.topic_keys || []).map((k) => kb.topic(k)).filter(Boolean).map((t) => ({ key: t.key, name: t.name })), brandSubjectId: r.brand_subject_id,
    permalink: `/product/${encodeURIComponent(r.slug)}`,
  };
}
const productInferInput = (r) => ({ name: r.name, brand: r.brand, categories: r.categories || [], source: r.source });

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;

  // ======================= Feed the Feed =======================
  // GET /api/ftf?post=ID | product=ID | topic=cat/slug | text=... [&link=URL] [&lat&lng | &city]
  app.get('/api/ftf', auth, limit(40, 60000), wrap(async (req, res) => {
    const me = req.user.id; const q = req.query || {};
    let item; let inf; const ctx = { query: q };
    if (q.post) {
      const row = await getPost(intParam(q.post), me);
      if (!row || (row.audience === 'place' && row.user_id !== me && !row.via_center)) return bad(res, 'Post not found.', 404);
      const shaped = await shapePost(row, me, { withRelated: false });
      let link = null;
      if (row.link_url) link = { url: row.link_url, ...((await fetchMeta(row.link_url).catch(() => null)) || {}) };
      let product = null;
      if (row.product_id) product = await db.get('SELECT * FROM products WHERE id = ?', [row.product_id]);
      inf = infer({ text: row.body, autoTags: { category: row.category_slug, subject: row.subject_name }, link, product: product ? productInferInput(product) : null, placeName: row.place_name });
      item = { kind: 'post', ref: String(row.id), title: (row.body || (link && link.title) || (product && product.name) || `${row.display_name}’s post`).slice(0, 80), post: shaped, link };
      ctx.excludePostId = row.id; ctx.context = 'post:' + row.id;
      if (Number.isFinite(row.place_lat)) ctx.itemPlace = { lat: row.place_lat, lng: row.place_lng, name: row.place_name };
      if (product) { ctx.product = shapeProduct(product); ctx.brandSubjectId = product.brand_subject_id; }
    } else if (q.product) {
      const p = await db.get('SELECT * FROM products WHERE id = ?', [intParam(q.product)]);
      if (!p) return bad(res, 'Product not found.', 404);
      inf = infer({ product: productInferInput(p) });
      item = { kind: 'product', ref: String(p.id), title: p.name, product: shapeProduct(p) };
      ctx.product = shapeProduct(p); ctx.brandSubjectId = p.brand_subject_id; ctx.context = 'product:' + p.id;
    } else if (q.topic) {
      const t = kb.topic(String(q.topic));
      if (!t) return bad(res, 'Unknown topic.', 404);
      inf = { category: { slug: t.category, name: t.categoryName, why: `${t.name} is part of ${t.categoryName}` }, topics: [{ key: t.key, slug: t.slug, name: t.name, category: t.category, categoryName: t.categoryName, why: ['You opened this topic'], osm: t.osm || null }] };
      item = { kind: 'topic', ref: t.key, title: t.name };
      ctx.context = 'topic:' + t.key;
    } else {
      const text = clean(q.text, 500);
      let link = null;
      if (q.link) {
        let u; try { u = new URL(String(q.link)); } catch { return bad(res, 'That link is not a valid URL.'); }
        if (!['http:', 'https:'].includes(u.protocol)) return bad(res, 'Links must start with http:// or https://');
        link = { url: u.toString(), ...((await fetchMeta(u.toString()).catch(() => null)) || {}) };
      }
      if (!text && !link) return bad(res, 'Capture something first: a post, a link, a product, or a few words.');
      inf = infer({ text, link });
      item = link ? { kind: 'link', ref: link.url, title: (link.title || link.url).slice(0, 80), link } : { kind: 'text', ref: text.toLowerCase(), title: text.slice(0, 80) };
      ctx.context = 'text:' + item.ref.slice(0, 80);
    }
    const groups = (inf.category || inf.topics.length) ? await buildRelated(me, inf, ctx) : null;
    const saved = await db.get('SELECT id FROM ftf_saves WHERE user_id = ? AND kind = ? AND ref = ?', [me, item.kind, item.ref.slice(0, 400)]);
    const shareQs = item.kind === 'post' ? `post=${item.ref}` : item.kind === 'product' ? `product=${item.ref}` : item.kind === 'topic' ? `topic=${encodeURIComponent(item.ref)}` : item.kind === 'link' ? `link=${encodeURIComponent(item.ref)}` : `text=${encodeURIComponent(item.title)}`;
    res.json({
      item, inference: { category: inf.category, topics: inf.topics.map(({ osm, ...t }) => t) }, groups,
      empty: groups ? null : 'Feedessa couldn’t tell what this is about yet. Add a few words or a topic, and it will find related things to follow.',
      saved: saved ? saved.id : null, share: `/ff?${shareQs}`, note: NOTE,
    });
  }));

  app.get('/api/ftf/saves', auth, wrap(async (req, res) => {
    res.json({ saves: await db.all('SELECT id, kind, ref, title, created_at AS "createdAt" FROM ftf_saves WHERE user_id = ? ORDER BY id DESC LIMIT 100', [req.user.id]) });
  }));
  app.post('/api/ftf/saves', auth, wrap(async (req, res) => {
    const kind = String(req.body.kind || ''); const ref = clean(req.body.ref, 400); const title = clean(req.body.title, 120);
    if (!['post', 'product', 'topic', 'text', 'link'].includes(kind) || !ref || !title) return bad(res, 'Nothing to save.');
    const n = (await db.get('SELECT COUNT(*) AS n FROM ftf_saves WHERE user_id = ?', [req.user.id])).n;
    if (n >= 200) return bad(res, 'You can keep up to 200 saved Feed the Feed pages.', 409);
    await db.run('INSERT INTO ftf_saves (user_id, kind, ref, title) VALUES (?,?,?,?) ON CONFLICT (user_id, kind, ref) DO UPDATE SET title = EXCLUDED.title', [req.user.id, kind, ref, title]);
    const row = await db.get('SELECT id FROM ftf_saves WHERE user_id = ? AND kind = ? AND ref = ?', [req.user.id, kind, ref]);
    res.json({ ok: true, id: row.id });
  }));
  app.delete('/api/ftf/saves/:id', auth, wrap(async (req, res) => {
    await db.run('DELETE FROM ftf_saves WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    res.json({ ok: true });
  }));

  // ======================= Products =======================
  app.get('/api/products/lookup', auth, limit(30, 60000), wrap(async (req, res) => {
    const code = products.normBarcode(req.query.barcode);
    if (!code) return bad(res, 'A barcode is 6 to 14 digits.');
    try {
      const r = await products.lookup(code);
      if (r.product) {
        const existing = await db.get('SELECT * FROM products WHERE barcode = ?', [code]);
        return res.json({ found: true, product: r.product, known: existing ? shapeProduct(existing) : null, checksum: products.gtinValid(code) });
      }
      const named = await db.get("SELECT * FROM products WHERE barcode = ? AND source = 'user'", [code]);
      res.json({ found: false, barcode: code, checksum: products.gtinValid(code), known: named ? shapeProduct(named) : null,
        message: named ? 'The open product databases don’t know this barcode, but someone on Feedessa named it.' : 'No open product database knows this barcode yet. Name the product yourself — only what you type is saved.' });
    } catch (e) {
      if (e.unavailable) return res.json({ found: false, barcode: code, unavailable: true, message: e.message });
      throw e;
    }
  }));

  async function brandSubject(brand, catSlug, me) {
    if (!brand) return null;
    const cat = await db.get("SELECT id FROM interests WHERE kind = 'category' AND slug = ?", [catSlug]);
    if (!cat) return null;
    const slug = slugify(brand);
    if (!slug) return null;
    await db.run('INSERT OR IGNORE INTO interests (kind, slug, name, parent_id, created_by) VALUES (?,?,?,?,?)', ['subject', slug, brand.slice(0, 60), cat.id, me]);
    return (await db.get("SELECT id FROM interests WHERE kind = 'subject' AND parent_id = ? AND slug = ?", [cat.id, slug])).id;
  }

  // Resolve (and upsert) the product for a tag: by barcode from the open databases, or as the user named it.
  async function resolveProduct(b, me) {
    const code = b.barcode ? products.normBarcode(b.barcode) : null;
    if (b.barcode && !code) throw Object.assign(new Error('A barcode is 6 to 14 digits.'), { status: 400 });
    const typedName = clean(b.name, 120); const typedBrand = clean(b.brand, 60) || null;
    let off = null;
    if (code) {
      try { const r = await products.lookup(code); off = r.product || null; } catch (e) { if (!e.unavailable) throw e; }
      if (!off && !typedName) {
        const named = await db.get("SELECT * FROM products WHERE barcode = ? AND source = 'user'", [code]);
        if (named) return named;
        throw Object.assign(new Error('No open product database knows this barcode. Type the product name to tag it.'), { status: 422, needName: true });
      }
    } else if (!typedName) throw Object.assign(new Error('Scan a barcode or type the product name.'), { status: 400 });
    const facts = off ? { name: off.name, brand: off.brand, image: off.image, categories: off.categories, quantity: off.quantity, source: off.source, url: off.url }
      : { name: typedName, brand: typedBrand, image: null, categories: [], quantity: null, source: 'user', url: null };
    const inf = infer({ product: { name: facts.name, brand: facts.brand, categories: facts.categories, source: facts.source }, text: off ? '' : `${facts.name} ${facts.brand || ''}` });
    const catSlug = inf.category ? inf.category.slug : 'lifestyle';
    const topicKeys = inf.topics.slice(0, 4).map((t) => t.key);
    const bsid = await brandSubject(facts.brand, catSlug, me);
    const slugBase = slugify(`${facts.brand || ''} ${facts.name}`).slice(0, 50) || 'product';
    if (code) {
      const slug = `${slugBase}-${code}`;
      await db.run(`INSERT INTO products (barcode, slug, name, brand, image_url, categories, quantity, source, source_url, category_slug, topic_keys, brand_subject_id, created_by)
        VALUES (@code, @slug, @name, @brand, @image, @cats::text[], @qty, @source, @url, @cat, @topics::text[], @bsid, @me)
        ON CONFLICT (barcode) DO UPDATE SET name = CASE WHEN products.source = 'user' AND EXCLUDED.source = 'user' THEN products.name ELSE EXCLUDED.name END,
          brand = COALESCE(EXCLUDED.brand, products.brand), image_url = COALESCE(EXCLUDED.image_url, products.image_url),
          categories = CASE WHEN EXCLUDED.source = 'user' THEN products.categories ELSE EXCLUDED.categories END, quantity = COALESCE(EXCLUDED.quantity, products.quantity),
          source = CASE WHEN EXCLUDED.source = 'user' THEN products.source ELSE EXCLUDED.source END, source_url = COALESCE(EXCLUDED.source_url, products.source_url),
          category_slug = EXCLUDED.category_slug, topic_keys = EXCLUDED.topic_keys, brand_subject_id = COALESCE(EXCLUDED.brand_subject_id, products.brand_subject_id)`,
      { code, slug, name: facts.name, brand: facts.brand, image: facts.image, cats: facts.categories, qty: facts.quantity, source: facts.source, url: facts.url, cat: catSlug, topics: topicKeys, bsid, me });
      return db.get('SELECT * FROM products WHERE barcode = ?', [code]);
    }
    const slug = `u-${slugBase}`;
    const ex = await db.get("SELECT * FROM products WHERE slug = ? AND source = 'user'", [slug]);
    if (ex) return ex;
    await db.run(`INSERT OR IGNORE INTO products (slug, name, brand, categories, source, category_slug, topic_keys, brand_subject_id, created_by)
      VALUES (@slug, @name, @brand, '{}', 'user', @cat, @topics::text[], @bsid, @me)`, { slug, name: facts.name, brand: facts.brand, cat: catSlug, topics: topicKeys, bsid, me });
    return db.get('SELECT * FROM products WHERE slug = ?', [slug]);
  }

  // Where the tag was. Exact coords stay private; public = the public place itself, the city, or ~500 m cell.
  async function resolveTagPlace(b, me) {
    if (b.placeRef) {
      const p = await places.placeByRef(String(b.placeRef));
      if (!p) throw Object.assign(new Error('That place is no longer in the map cache. Pick it again.'), { status: 404 });
      const c = await centerForOsmPlace(p, me);
      return { name: p.name, ref: p.ref, centerId: c.id, pub: { lat: p.lat, lng: p.lng }, exact: null, precision: 'place' };
    }
    const lat = num(b.lat), lng = num(b.lng);
    if (okCoord(lat, lng)) {
      const pub = coarsen(lat, lng);
      let name = clean(b.placeName, 80);
      if (!name) { try { const r = await geo.reverse(pub.lat, pub.lng); name = r && (r.locality || r.city) ? `Near ${r.locality || r.city}` : ''; } catch { /* map service down: stay generic */ } }
      return { name: name || 'Approximate location', ref: null, centerId: null, pub, exact: { lat, lng }, precision: 'approx' };
    }
    const city = clean(b.city, 80);
    if (city) {
      const clat = num(b.cityLat), clng = num(b.cityLng); // the browser's own geocode, when the server's map services are blocked
      let g = null;
      try { g = await places.geocode(city); } catch (e) { if (!e.unavailable) throw e; }
      if (!g && okCoord(clat, clng)) g = { name: city, lat: +clat.toFixed(4), lng: +clng.toFixed(4) };
      if (!g) return { name: city, ref: null, centerId: null, pub: null, exact: null, precision: 'city' };
      return { name: g.name || city, ref: null, centerId: null, pub: { lat: g.lat, lng: g.lng }, exact: null, precision: 'city' };
    }
    return { name: null, ref: null, centerId: null, pub: null, exact: null, precision: 'none' };
  }

  app.post('/api/tags', auth, limit(20, 60000), uploadOne, wrap(async (req, res) => {
    const f = req.file; const b = req.body || {};
    const fail = (m, code = 400, extra = {}) => { rmTmp(f); return res.status(code).json({ error: m, ...extra }); };
    const note = clean(b.note, 1000);
    if (f && !IMAGE_TYPES[f.mimetype]) return fail('Attach a photo (JPEG, PNG, WebP or GIF).');
    const gtext = [note, clean(b.name, 120), clean(b.brand, 60)].filter(Boolean).join(' ');
    try { await guard.checkContent(req.user, { kind: 'post', text: gtext }); } catch (e) { rmTmp(f); return guard.answer(res, e); } // scams, spam floods (Code of Conduct)
    let product; let where;
    try { product = await resolveProduct(b, req.user.id); where = await resolveTagPlace(b, req.user.id); } catch (e) {
      if (e.status) return fail(e.message, e.status, e.needName ? { needName: true } : {});
      rmTmp(f); throw e;
    }
    if (f) { try { await processUpload(f); await storage.save(f.path, f.filename, f.mimetype); } catch (e) { return fail(e.message); } }
    const cat = await db.get("SELECT id FROM interests WHERE kind = 'category' AND slug = ?", [product.category_slug || 'lifestyle']);
    let ids;
    try {
      ids = await db.tx(async (t) => {
        const pid = await t.insert(`INSERT INTO posts (user_id, kind, body, media_path, media_type, category_id, subject_id, center_id, place_name, place_lat, place_lng, place_type, product_id)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [req.user.id, f ? 'image' : 'text', note, f ? f.filename : null, f ? f.mimetype : null, cat.id, product.brand_subject_id, where.centerId, where.name, where.pub ? where.pub.lat : null, where.pub ? where.pub.lng : null, where.precision === 'place' ? 'place' : where.precision, product.id]);
        const tid = await t.insert(`INSERT INTO product_tags (user_id, product_id, post_id, place_name, place_ref, center_id, exact_lat, exact_lng, pub_lat, pub_lng, precision)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [req.user.id, product.id, pid, where.name, where.ref, where.centerId, where.exact ? where.exact.lat : null, where.exact ? where.exact.lng : null, where.pub ? where.pub.lat : null, where.pub ? where.pub.lng : null, where.precision]);
        await t.run('INSERT OR IGNORE INTO creator_categories (user_id, interest_id) VALUES (?,?)', [req.user.id, cat.id]);
        return { pid, tid };
      });
    } catch (e) { if (f) await storage.remove(f.filename); throw e; }
    if (f) await enqueueVariants(ids.pid, f.filename, f.mimetype);
    await guard.record(req.user, { kind: 'post', text: gtext });
    if (where.pub) nearbyAlert(ids.pid); // opt-in "near you" alerts, at the tag's public spot only
    res.json({ tag: await tagPayload(ids.tid, req.user.id), post: await shapePost(await getPost(ids.pid, req.user.id), req.user.id) });
  }));

  async function tagPayload(id, me) {
    const t = await db.get(`SELECT pt.*, u.username, u.display_name, u.account_type FROM product_tags pt JOIN users u ON u.id = pt.user_id WHERE pt.id = ?`, [id]);
    if (!t) return null;
    const p = await db.get('SELECT * FROM products WHERE id = ?', [t.product_id]);
    const own = t.user_id === me;
    return {
      id: t.id, product: shapeProduct(p), postId: t.post_id, createdAt: t.created_at, own,
      author: { id: t.user_id, username: t.username, displayName: t.display_name, accountType: t.account_type },
      place: t.place_name || t.pub_lat !== null ? { name: t.place_name, lat: t.pub_lat, lng: t.pub_lng, precision: t.precision, centerId: t.center_id, ref: t.place_ref,
        exact: own && t.exact_lat !== null ? { lat: t.exact_lat, lng: t.exact_lng } : undefined,
        note: t.precision === 'approx' ? 'Shown to others within about 500 m, never the exact spot.' : t.precision === 'place' ? 'Tagged at a public place.' : t.precision === 'city' ? 'Tagged with a city.' : '' } : null,
      permalink: `/t/${t.id}`, qr: `/qr/t/${t.id}.svg`,
    };
  }

  app.get('/api/tags/:id', auth, wrap(async (req, res) => {
    const t = await tagPayload(intParam(req.params.id), req.user.id);
    if (!t) return bad(res, 'This tag isn’t available (it may have been deleted).', 404);
    res.json({ tag: t });
  }));
  app.delete('/api/tags/:id', auth, wrap(async (req, res) => {
    const t = await db.get('SELECT id, post_id FROM product_tags WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    if (!t) return bad(res, 'Tag not found.', 404);
    const p = t.post_id ? await db.get('DELETE FROM posts WHERE id = ? AND user_id = ? RETURNING media_path', [t.post_id, req.user.id]) : null;
    await db.run('DELETE FROM product_tags WHERE id = ?', [t.id]);
    if (p && p.media_path) { await storage.remove(p.media_path); for (const v of VARIANTS) await storage.remove(variantName(p.media_path, v.suffix)); }
    res.json({ ok: true });
  }));
  app.get('/api/tags', auth, wrap(async (req, res) => { // my own tags
    const rows = await db.all('SELECT id FROM product_tags WHERE user_id = ? ORDER BY id DESC LIMIT 100', [req.user.id]);
    res.json({ tags: await Promise.all(rows.map((r) => tagPayload(r.id, req.user.id))) });
  }));

  // Product page: the product, "Around here" (fair-ordered real places + other people's tags of it nearby) and
  // "Feeds the feed" (related follows). Location: ?lat&lng | ?city | ?tag=ID (that tag's public spot) | viewer default.
  app.get('/api/products/:key', auth, limit(40, 60000), wrap(async (req, res) => {
    const me = req.user.id; const key = String(req.params.key);
    const p = /^\d{1,9}$/.test(key) ? await db.get('SELECT * FROM products WHERE id = ?', [Number(key)])
      : await db.get('SELECT * FROM products WHERE slug = ? OR barcode = ?', [key.slice(0, 120), key.slice(0, 14)]);
    if (!p) return bad(res, 'Product not found.', 404);
    const q = { ...(req.query || {}) };
    let itemPlace = null;
    if (q.tag) { const t = await db.get('SELECT place_name, pub_lat, pub_lng FROM product_tags WHERE id = ? AND product_id = ?', [intParam(q.tag), p.id]); if (t && t.pub_lat !== null) itemPlace = { lat: t.pub_lat, lng: t.pub_lng, name: t.place_name }; }
    const inf = infer({ product: productInferInput(p) });
    const groups = await buildRelated(me, inf, { query: q, itemPlace, product: shapeProduct(p), brandSubjectId: p.brand_subject_id, context: 'product:' + p.id });
    // other people's tags of this product near the same spot (public coordinates only)
    let where = null; try { where = await resolveWhere(me, q, itemPlace); } catch { /* none */ }
    const tagRows = await db.all(`SELECT pt.id, pt.place_name, pt.pub_lat, pt.pub_lng, pt.precision, pt.created_at, pt.user_id, u.username, u.display_name FROM product_tags pt JOIN users u ON u.id = pt.user_id
      WHERE pt.product_id = ? AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ? AND b.blocked_id = pt.user_id) OR (b.blocker_id = pt.user_id AND b.blocked_id = ?))
      ORDER BY pt.id DESC LIMIT 200`, [p.id, me, me]);
    const tagsAll = tagRows.map((t) => ({ id: t.id, place: t.place_name, lat: t.pub_lat, lng: t.pub_lng, precision: t.precision, createdAt: t.created_at, own: t.user_id === me, author: { username: t.username, displayName: t.display_name },
      distance: where && okCoord(where.lat, where.lng) && t.pub_lat !== null ? Math.round(places.haversine(where.lat, where.lng, t.pub_lat, t.pub_lng)) : null }));
    const nearbyTags = where && okCoord(where.lat, where.lng) ? tagsAll.filter((t) => t.distance !== null && t.distance <= 5000) : [];
    const following = !!(await db.get("SELECT 1 AS x FROM follows WHERE user_id = ? AND target_type = 'product' AND target_id = ?", [me, p.id]));
    const followers = (await db.get("SELECT COUNT(*) AS n FROM follows WHERE target_type = 'product' AND target_id = ?", [p.id])).n;
    res.json({
      product: { ...shapeProduct(p), following, followers, tagCount: tagsAll.length },
      inference: { category: inf.category, topics: inf.topics.map(({ osm, ...t }) => t) },
      around: { where: where && !where.notFound && !where.unavailable ? { name: where.name, source: where.source, lat: where.lat, lng: where.lng } : null, places: groups.places, tags: nearbyTags.slice(0, 30), tagsWhy: nearbyTags.length ? `Other people’s tags of ${p.name} within 5 km (public spots only, never exact locations)` : '' },
      groups: { subjects: groups.subjects, sources: groups.sources, people: groups.people, posts: groups.posts },
      latestTags: tagsAll.slice(0, 10), permalink: `/product/${encodeURIComponent(p.slug)}`, qr: `/qr/product/${encodeURIComponent(p.slug)}.svg`, note: NOTE,
    });
  }));

  // Places to pick from while tagging ("I'm at this place"): fair-ordered real places near a point that fit the product.
  app.get('/api/tag-places', auth, limit(30, 60000), wrap(async (req, res) => {
    const me = req.user.id; const q = req.query || {};
    let where = null;
    try { where = await resolveWhere(me, q, null); } catch { /* none */ }
    if (!where || where.notFound || where.unavailable) return res.json({ places: [], needLocation: true, message: where && where.notFound ? `Couldn’t find “${where.notFound}”.` : 'Share your location or type a city.' });
    let inf = { category: null, topics: [] }; let product = null;
    if (q.product) { const p = await db.get('SELECT * FROM products WHERE id = ?', [intParam(q.product)]); if (p) { product = shapeProduct(p); inf = infer({ product: productInferInput(p) }); } }
    else if (q.barcode) { const r = await products.lookup(q.barcode).catch(() => ({})); if (r.product) { product = r.product; inf = infer({ product: r.product }); } }
    const pf = placeFilters(inf, { product });
    if (!pf.filters.length) pf.filters.push('shop~^(supermarket|convenience|department_store|variety_store)$');
    res.json(await nearbyPlaces({ me, where, filters: pf.filters, why: pf.why, context: 'tagpick' }));
  }));

  // ======================= QR codes (digital tags) =======================
  const qr = async (res, url) => {
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111114', light: '#ffffff' } });
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
  };
  app.get('/qr/t/:id.svg', wrap(async (req, res) => { const id = intParam(req.params.id); if (!id || !(await db.get('SELECT 1 AS x FROM product_tags WHERE id = ?', [id]))) return res.status(404).end(); await qr(res, `${publicOrigin(req)}/t/${id}`); }));
  app.get('/qr/product/:slug.svg', wrap(async (req, res) => { const p = await db.get('SELECT slug FROM products WHERE slug = ?', [String(req.params.slug).slice(0, 120)]); if (!p) return res.status(404).end(); await qr(res, `${publicOrigin(req)}/product/${encodeURIComponent(p.slug)}`); }));
  app.get('/qr/u/:username.svg', wrap(async (req, res) => { const u = await db.get('SELECT username FROM users WHERE lower(username) = lower(?)', [String(req.params.username).slice(0, 40)]); if (!u) return res.status(404).end(); await qr(res, `${publicOrigin(req)}/u/${encodeURIComponent(u.username)}`); }));

  // ======================= public permalinks (Open Graph) =======================
  const productCardHtml = (p, extra = '') => `<div class="card permalink-card ftf-pub">
      ${p.image_url ? `<img class="ftf-pub-img" src="${esc(p.image_url)}" alt="" width="120" height="120" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <div><b>${esc(p.name)}</b>${p.brand ? `<div class="muted small">${esc(p.brand)}</div>` : ''}${p.quantity ? `<div class="muted small">${esc(p.quantity)}</div>` : ''}
      <div class="muted small">${esc(products.DB_LABEL[p.source] || '')}${p.source_url ? ` · <a href="${esc(p.source_url)}" rel="noopener nofollow">source</a>` : ''}</div>${extra}</div></div>`;
  const miss = (req, res, what) => page({ status: 404, title: `This ${what} isn’t available — Feedessa`, body: `<p class="kicker">Digital tag</p><h1>This ${what} isn’t available</h1><p class="muted">It may have been deleted, or the link might be wrong.</p><p class="permalink-cta"><a class="btn accent" href="/">Back to Feedessa</a></p>` })(req, res);
  const qrBlock = (src, label) => `<figure class="ftf-qr"><img src="${esc(src)}" width="180" height="180" alt="${esc(label)}"><figcaption class="muted small">${esc(label)}</figcaption></figure>`;

  app.get('/t/:id', wrap(async (req, res) => {
    const id = intParam(req.params.id);
    const t = id && await db.get('SELECT pt.id, pt.place_name, pt.precision, pt.product_id, u.username, u.display_name FROM product_tags pt JOIN users u ON u.id = pt.user_id WHERE pt.id = ?', [id]);
    if (!t) return miss(req, res, 'tag');
    if (req.user) return res.redirect(302, `/#/tag/${t.id}`);
    const p = await db.get('SELECT * FROM products WHERE id = ?', [t.product_id]);
    const where = t.place_name ? (t.precision === 'place' ? `at ${t.place_name}` : t.precision === 'city' ? `in ${t.place_name}` : t.place_name.replace(/^Near /, 'near ')) : '';
    const origin = publicOrigin(req);
    return page({
      title: `${p.name}${p.brand ? ` (${p.brand})` : ''} — tagged on Feedessa`,
      description: `${t.display_name} tagged ${p.name}${where ? ` ${where}` : ''}. Scan or open it to see places around it and follow what you like. Your Interests. Your Feed.`,
      canonical: `${origin}/t/${t.id}`, image: p.image_url || undefined,
      body: `<p class="kicker">Digital Tag · product</p><h1>${esc(p.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        ${productCardHtml(p, `<p class="muted small" style="margin:.5rem 0 0">Tagged by <b>${esc(t.display_name)}</b> (@${esc(t.username)})${where ? ` ${esc(where)}` : ''}.</p>`)}
        ${qrBlock(`/qr/t/${t.id}.svg`, 'Scan to open this tag')}
        <p class="permalink-cta"><a class="btn accent block" href="/#/auth">Join Feedessa</a></p>
        <p class="center small"><a href="/#/auth">Get your own digital tag</a> · <a href="/#/tour">How Feedessa works</a></p>
        <p class="center small muted">Product data: ${esc(products.DB_LABEL[p.source] || '')} (open database). Locations are never shown exactly.</p>
`,
    })(req, res);
  }));
  app.get('/product/:key', wrap(async (req, res) => {
    const key = String(req.params.key).slice(0, 120);
    const p = await db.get('SELECT * FROM products WHERE slug = ? OR barcode = ?', [key, key.slice(0, 14)]);
    if (!p) return miss(req, res, 'product');
    if (req.user) return res.redirect(302, `/#/product/${encodeURIComponent(p.slug)}`);
    const n = (await db.get('SELECT COUNT(*) AS n FROM product_tags WHERE product_id = ?', [p.id])).n;
    return page({
      title: `${p.name}${p.brand ? ` (${p.brand})` : ''} on Feedessa`,
      description: `${n === 1 ? 'Tagged once' : `Tagged ${n} times`} on Feedessa. See real places around it and follow what you like. Your Interests. Your Feed.`,
      canonical: `${publicOrigin(req)}/product/${encodeURIComponent(p.slug)}`, image: p.image_url || undefined,
      body: `<p class="kicker">Digital Tag · product</p><h1>${esc(p.name)}</h1><p class="tagline">Your Interests. Your Feed.</p>${productCardHtml(p)}
        ${qrBlock(`/qr/product/${encodeURIComponent(p.slug)}.svg`, 'Scan to open this product')}
        <p class="permalink-cta"><a class="btn accent block" href="/#/auth">Join Feedessa</a></p>
        <p class="center small"><a href="/#/auth">Get your own digital tag</a></p>
`,
    })(req, res);
  }));
  app.get('/u/:username', wrap(async (req, res) => {
    const u = await db.get('SELECT id, username, display_name, account_type FROM users WHERE lower(username) = lower(?)', [String(req.params.username).slice(0, 40)]);
    if (!u) return miss(req, res, 'profile');
    if (req.user) return res.redirect(302, `/#/u/${encodeURIComponent(u.username)}`);
    const name = u.display_name || u.username;
    return page({
      title: `${name} (@${u.username}) — digital tag on Feedessa`,
      description: `Follow @${u.username} on Feedessa. Your Interests. Your Feed.`,
      canonical: `${publicOrigin(req)}/u/${encodeURIComponent(u.username)}`,
      og: { kicker: u.account_type === 'publisher' ? 'Publisher on Feedessa' : 'Profile on Feedessa', title: name, subtitle: `@${u.username} · follow them on Feedessa`, avatar: u.username },
      body: `<p class="kicker">Digital tag</p><h1>${esc(name)}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card"><div class="row gap"><img class="avatar pav" src="/avatar/${encodeURIComponent(u.username)}" alt="" width="40" height="40"><div><b>${esc(name)}</b><div class="muted small">@${esc(u.username)}${u.account_type === 'publisher' ? ' · Publisher' : ''}</div></div></div>
        <p class="muted" style="margin:.8rem 0 0">Their posts stay in Feedessa for people who follow them — never an algorithm.</p></div>
        ${qrBlock(`/qr/u/${encodeURIComponent(u.username)}.svg`, `Scan to open @${u.username}`)}
        <p class="permalink-cta"><a class="btn accent block" href="/#/auth">Join Feedessa to follow</a></p>
        <p class="center small"><a href="/#/auth">Get your own digital tag</a></p>
`,
    })(req, res);
  }));
  app.get('/ff', wrap(async (req, res) => {
    const q = req.query || {};
    const qs = new URLSearchParams(Object.fromEntries(['post', 'product', 'topic', 'text', 'link'].filter((k) => typeof q[k] === 'string' && q[k]).map((k) => [k, String(q[k]).slice(0, 400)]))).toString();
    if (req.user) return res.redirect(302, `/#/ftf?${qs}`);
    let title = 'Feed the Feed on Feedessa';
    const t = typeof q.topic === 'string' ? kb.topic(q.topic) : null;
    if (t) title = `${t.name} — Feed the Feed on Feedessa`;
    else if (q.product) { const p = await db.get('SELECT name FROM products WHERE id = ?', [intParam(q.product)]); if (p) title = `${p.name} — Feed the Feed on Feedessa`; }
    return page({
      title, og: { kicker: 'Feed the Feed', title: title.replace(/ — Feed the Feed on Feedessa$/, '').replace(/ on Feedessa$/, ''), subtitle: 'Everything related: topics, sources, people and places.' },
      description: 'Capture anything and Feedessa opens everything related — topics, sources, people, places and posts — to follow if you want. Your Interests. Your Feed.',
      body: `<p class="kicker">Feed the Feed</p><h1>${esc(title.replace(/ — Feed the Feed on Feedessa$/, '').replace(/ on Feedessa$/, ''))}</h1><p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card"><p class="muted" style="margin:0">Someone shared a Feed the Feed page: everything related to one item — topics, real sources, people and places — each one followable. Nothing is ever followed for you.</p></div>
        <p class="permalink-cta"><a class="btn accent block" href="/#/auth">Join Feedessa</a></p>
`,
    })(req, res);
  }));

  // ======================= small-business place control =======================
  const viewSeen = new Map(); // `${day}:${center}:${user}` -> 1 (one counted view per signed-in person per day, per instance)
  async function placeMeta(centerId, user, { count = false } = {}) {
    const me = user.id;
    const c = await db.get('SELECT id, name, osm_ref, lat, lng, place_kind, claimed_by, claimed_at, description, hours, links FROM centers WHERE id = ?', [centerId]);
    if (!c) return null;
    const owner = c.claimed_by === me;
    if (count && !owner && c.osm_ref) {
      const day = new Date().toISOString().slice(0, 10); const k = `${day}:${c.id}:${me}`;
      if (!viewSeen.has(k)) {
        viewSeen.set(k, 1); if (viewSeen.size > 50000) viewSeen.clear();
        await db.run('INSERT INTO place_views (center_id, day, views) VALUES (?, ?::date, 1) ON CONFLICT (center_id, day) DO UPDATE SET views = place_views.views + 1', [c.id, day]);
      }
    }
    const claim = await db.get("SELECT id, status, created_at FROM place_claims WHERE center_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1", [c.id, me]);
    const ownerRow = c.claimed_by ? await db.get('SELECT id, username, display_name FROM users WHERE id = ?', [c.claimed_by]) : null;
    const out = {
      id: c.id, name: c.name, osmRef: c.osm_ref, kind: c.place_kind, lat: c.lat, lng: c.lng, claimable: !!c.osm_ref && !c.claimed_by,
      claimed: !!c.claimed_by, owner: ownerRow ? { username: ownerRow.username, displayName: ownerRow.display_name } : null, isOwner: owner,
      description: c.description || '', hours: c.hours || '', links: c.links || [], myClaim: claim ? { id: claim.id, status: claim.status } : null,
    };
    if (owner || isAdmin(user)) {
      const st = await db.get(`SELECT (SELECT COUNT(*) FROM follows WHERE target_type = 'center' AND target_id = @id) AS follows,
          (SELECT COUNT(*) FROM product_tags WHERE center_id = @id) AS tags,
          (SELECT COALESCE(SUM(views), 0) FROM place_views WHERE center_id = @id) AS views,
          (SELECT COALESCE(SUM(views), 0) FROM place_views WHERE center_id = @id AND day > CURRENT_DATE - 7) AS views7,
          (SELECT COUNT(*) FROM posts WHERE center_id = @id AND audience = 'place') AS updates`, { id: c.id });
      out.stats = { follows: st.follows, tags: st.tags, views: Number(st.views), views7: Number(st.views7), updates: st.updates,
        note: 'Counted from real data: follows of this place, product tags made here, and page views (one per signed-in person per day, owner excluded). Nothing is estimated.' };
    }
    return out;
  }

  app.get('/api/places/:id', auth, wrap(async (req, res) => {
    const m = await placeMeta(intParam(req.params.id), req.user, { count: true });
    if (!m) return bad(res, 'Place not found.', 404);
    res.json({ place: m });
  }));
  // Claim request: by center id, or by an OSM place Feedessa showed (creates its followable page first).
  app.post('/api/places/claim', auth, limit(5, 60000), wrap(async (req, res) => {
    const me = req.user.id; const b = req.body || {};
    let centerId = intParam(b.centerId);
    if (!centerId && b.ref) { const p = await places.placeByRef(String(b.ref)); if (!p) return bad(res, 'That place isn’t in the map cache any more. Open it again.', 404); centerId = (await centerForOsmPlace(p, me)).id; }
    const c = centerId && await db.get('SELECT id, osm_ref, claimed_by FROM centers WHERE id = ?', [centerId]);
    if (!c) return bad(res, 'Place not found.', 404);
    if (!c.osm_ref) return bad(res, 'Only real map places can be claimed.');
    if (c.claimed_by === me) return bad(res, 'You already manage this place.');
    if (c.claimed_by) return bad(res, 'This place has already been claimed. If that’s wrong, report it.', 409);
    const role = clean(b.role, 80); const contact = clean(b.contact, 160); const note = clean(b.note, 600);
    if (!role || !contact) return bad(res, 'Tell us your role at the business and how to reach you to verify it.');
    try { await guard.checkContent(req.user, { kind: 'comment', text: [role, contact, note].join(' ') }); } catch (e) { return guard.answer(res, e); }
    const r = await db.run("INSERT INTO place_claims (user_id, center_id, role, contact, note) VALUES (?,?,?,?,?) ON CONFLICT (user_id, center_id) WHERE status = 'pending' DO NOTHING", [me, c.id, role, contact, note]);
    res.json({ ok: true, pending: true, already: !r.changes, centerId: c.id, message: 'Claim sent. The Feedessa team verifies it — there’s no fee and no middleman.' });
  }));
  app.put('/api/places/:id', auth, wrap(async (req, res) => {
    const c = await db.get('SELECT id, claimed_by FROM centers WHERE id = ?', [intParam(req.params.id)]);
    if (!c) return bad(res, 'Place not found.', 404);
    if (c.claimed_by !== req.user.id) return bad(res, 'Only the verified owner can edit this place.', 403);
    const b = req.body || {};
    const links = (Array.isArray(b.links) ? b.links : String(b.links || '').split(/\s+/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 5);
    for (const l of links) { let u; try { u = new URL(l); } catch { return bad(res, `“${l.slice(0, 60)}” isn’t a valid link.`); } if (!['http:', 'https:'].includes(u.protocol) || l.length > 300) return bad(res, 'Links must start with http:// or https://'); }
    try { await guard.checkContent(req.user, { kind: 'post', text: [clean(b.description, 600), clean(b.hours, 200), ...links].join(' ') }); } catch (e) { return guard.answer(res, e); }
    await db.run('UPDATE centers SET description = ?, hours = ?, links = ?::text[] WHERE id = ?', [clean(b.description, 600), clean(b.hours, 200), links, c.id]);
    res.json({ place: await placeMeta(c.id, req.user) });
  }));
  // A claimed place's update or offer: reaches ONLY the place's followers' feeds (audience='place').
  app.post('/api/places/:id/posts', auth, limit(10, 60000), wrap(async (req, res) => {
    const c = await db.get('SELECT id, claimed_by, place_kind, name FROM centers WHERE id = ?', [intParam(req.params.id)]);
    if (!c) return bad(res, 'Place not found.', 404);
    if (c.claimed_by !== req.user.id) return bad(res, 'Only the verified owner can post for this place.', 403);
    const body = clean(req.body.body, 1000); const kind = req.body.kind === 'offer' ? 'offer' : 'update';
    if (!body) return bad(res, 'Write the update or offer.');
    try { await guard.checkContent(req.user, { kind: 'post', text: body }); } catch (e) { return guard.answer(res, e); }
    const pc = geo.categoryForPlace({ category: 'amenity', type: c.place_kind || '' }) || geo.categoryForPlace({ category: 'shop', type: c.place_kind || '' });
    const cat = await db.get("SELECT id FROM interests WHERE kind = 'category' AND slug = ?", [pc ? pc.slug : 'business']);
    const id = await db.insert('INSERT INTO posts (user_id, kind, body, category_id, center_id, place_name, audience, place_post_kind) VALUES (?,?,?,?,?,?,?,?)', [req.user.id, 'text', body, cat.id, c.id, c.name, 'place', kind]);
    await guard.record(req.user, { kind: 'post', text: body });
    nearbyAlert(id); // reaches only this place's followers (the alert uses the same follow rule)
    res.json({ post: await shapePost(await getPost(id, req.user.id), req.user.id) });
  }));

  // ---- admin: claim approvals (owner only) ----
  const admin = (req, res, next) => (isAdmin(req.user) ? next() : bad(res, 'Admins only.', 403));
  app.get('/api/admin/whoami', auth, (req, res) => res.json({ admin: isAdmin(req.user) }));
  app.get('/api/admin/claims', auth, admin, wrap(async (req, res) => {
    const rows = await db.all(`SELECT pc.id, pc.status, pc.role, pc.contact, pc.note, pc.created_at AS "createdAt", pc.decided_at AS "decidedAt",
        c.id AS "centerId", c.name AS "placeName", c.osm_ref AS "osmRef", c.place_kind AS kind, c.claimed_by AS "claimedBy", u.username, u.display_name AS "displayName"
      FROM place_claims pc JOIN centers c ON c.id = pc.center_id JOIN users u ON u.id = pc.user_id ORDER BY (pc.status = 'pending') DESC, pc.id DESC LIMIT 200`);
    res.json({ claims: rows });
  }));
  app.post('/api/admin/claims/:id', auth, admin, wrap(async (req, res) => {
    const decision = req.body.decision === 'approve' ? 'approved' : req.body.decision === 'reject' ? 'rejected' : null;
    if (!decision) return bad(res, 'Choose approve or reject.');
    const out = await db.tx(async (t) => {
      const cl = await t.get("SELECT * FROM place_claims WHERE id = ? AND status = 'pending' FOR UPDATE", [intParam(req.params.id)]);
      if (!cl) return { err: 'That claim is no longer pending.' };
      if (decision === 'approved') {
        const r = await t.run('UPDATE centers SET claimed_by = ?, claimed_at = now() WHERE id = ? AND claimed_by IS NULL', [cl.user_id, cl.center_id]);
        if (!r.changes) return { err: 'This place was already claimed by someone else.' };
        await t.run("UPDATE place_claims SET status = 'rejected', decided_by = ?, decided_at = now() WHERE center_id = ? AND status = 'pending' AND id <> ?", [req.user.id, cl.center_id, cl.id]);
      }
      await t.run('UPDATE place_claims SET status = ?, decided_by = ?, decided_at = now() WHERE id = ?', [decision, req.user.id, cl.id]);
      return { ok: true, userId: cl.user_id, centerId: cl.center_id };
    });
    if (out.err) return bad(res, out.err, 409);
    await auditLog(req.user.id, 'place_claim_' + decision, out.userId, `claim ${intParam(req.params.id)}; center ${out.centerId}`);
    res.json({ ok: true, status: decision });
  }));
  // Owner can release a place (or admin can revoke).
  app.delete('/api/places/:id/claim', auth, wrap(async (req, res) => {
    const c = await db.get('SELECT id, claimed_by FROM centers WHERE id = ?', [intParam(req.params.id)]);
    if (!c || (c.claimed_by !== req.user.id && !isAdmin(req.user))) return bad(res, 'Not allowed.', 403);
    await db.run('UPDATE centers SET claimed_by = NULL, claimed_at = NULL WHERE id = ?', [c.id]);
    res.json({ ok: true });
  }));

  app.locals.ftf = { isAdmin, ORDER_NOTE, fmtDist, publicUser };
};
