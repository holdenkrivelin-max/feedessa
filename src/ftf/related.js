// Feed the Feed: build the related page for an item. Every group is real data with a plain "why":
//   subjects  - Beck topics (knowledge base) + the category (+ the brand, for products)
//   sources   - catalog sources for those topics, and their latest fetched items (when the sources feature is live)
//   people    - real Feedessa users who post in those subjects/category (newest activity first, not popularity)
//   places    - real OpenStreetMap places near the item that fit it, in fair order (fair.js)
//   posts     - the newest real posts in those subjects/category
// Nothing here follows anything. The client shows a Follow button on each entry; only that tap writes a follow.
const { db, POST_SELECT, shapeRows } = require('../lib');
const kb = require('../knowledge');
const places = require('../places');
const log = require('../log');
const { placeFilters } = require('./infer');
const { fairOrder, ORDER_NOTE } = require('./fair');

let S;
function sourcesMod() { if (S === undefined) { try { S = require('../sources'); } catch { S = null; } } return S; }
let srcTable = null;
async function sourcesLive() {
  if (!sourcesMod()) return false;
  if (srcTable === null || srcTable.at < Date.now() - 60e3) srcTable = { ok: !!(await db.get("SELECT to_regclass('public.sources') AS t")).t, at: Date.now() };
  return srcTable.ok;
}
const fmtDist = (m) => (m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`);
const okCoord = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

async function subjectRowsFor(topics) {
  if (!topics.length) return [];
  return db.all(`SELECT s.id, s.slug, s.name, c.slug AS cat FROM interests s JOIN interests c ON c.id = s.parent_id
    WHERE s.kind = 'subject' AND (c.slug || '/' || s.slug = ANY(@keys::text[]) OR lower(c.slug || '/' || s.name) = ANY(@names::text[]))`,
  { keys: topics.map((t) => t.key), names: topics.map((t) => `${t.category}/${t.name}`.toLowerCase()) });
}

// Fair-ordered real places near a point. Returns { places, bands, unavailable?, message? }.
async function nearbyPlaces({ me, where, filters, why, context }) {
  if (!where) return { places: [], needLocation: true, message: 'Share your location or pick a city to see real places nearby.' };
  if (!filters.length) return { places: [], message: 'No place types fit this yet.' };
  let list;
  try { list = await places.nearby({ lat: where.lat, lng: where.lng, filters, radius: 3000, limit: 40, fair: true }); } catch (e) {
    if (!e.unavailable) log.warn('ftf.places_failed', { err: e.message });
    return { places: [], unavailable: true, where: { name: where.name }, message: 'OpenStreetMap place search is unavailable right now, so nearby places can’t be shown. Nothing is made up — try again in a minute.' };
  }
  const refs = list.map((p) => p.ref);
  const centers = refs.length ? await db.all(`SELECT c.id, c.osm_ref, c.claimed_by IS NOT NULL AS claimed, c.description,
      EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type = 'center' AND f.target_id = c.id) AS following
      FROM centers c WHERE c.osm_ref = ANY(@refs::text[])`, { me, refs }) : [];
  const byRef = new Map(centers.map((c) => [c.osm_ref, c]));
  const { bands, flat } = fairOrder(list, { viewer: me, context });
  const out = flat.map((p) => {
    const c = byRef.get(p.ref);
    return {
      ref: p.ref, name: p.name, kind: p.kind, cuisine: p.cuisine, address: p.address, website: p.website, lat: p.lat, lng: p.lng,
      distance: p.distance, distanceLabel: fmtDist(p.distance), band: p.band, independent: p.independent === true, hours: p.hours || null,
      centerId: c ? c.id : null, claimed: !!(c && c.claimed), description: c && c.claimed ? c.description : null, following: !!(c && c.following),
      why: `It’s a ${p.kind}${p.cuisine ? ` (${p.cuisine})` : ''} ${fmtDist(p.distance)} from ${where.name}${why.length ? `, one of the ${why[0]}` : ''}.`,
    };
  });
  return { places: out, bands: bands.map((b) => ({ label: b.label, count: b.places.length })), where: { name: where.name, source: where.source }, attribution: 'Place data © OpenStreetMap contributors', order: ORDER_NOTE };
}

// Where to look for places: explicit coords > city > the item's own public place > the viewer's saved city > last capture.
async function resolveWhere(me, q, itemPlace) {
  const lat = Number(q.lat), lng = Number(q.lng);
  if (q.lat !== undefined && okCoord(lat, lng)) return { lat, lng, name: q.label ? String(q.label).slice(0, 80) : 'where you are', source: 'device' };
  if (typeof q.city === 'string' && q.city.trim()) {
    const g = await places.geocode(q.city).catch((e) => { if (e.unavailable) return { unavailable: true }; throw e; });
    if (g && g.unavailable) return { unavailable: true, city: q.city.trim().slice(0, 80) };
    if (!g) return { notFound: q.city.trim().slice(0, 80) };
    return { ...g, source: 'city' };
  }
  if (itemPlace && okCoord(itemPlace.lat, itemPlace.lng)) return { lat: itemPlace.lat, lng: itemPlace.lng, name: itemPlace.name || 'this item’s place', source: 'item' };
  const pref = await db.get('SELECT city, city_lat, city_lng FROM helper_prefs WHERE user_id = ?', [me]);
  if (pref && okCoord(pref.city_lat, pref.city_lng)) return { lat: pref.city_lat, lng: pref.city_lng, name: pref.city, source: 'saved city' };
  const cap = await db.get('SELECT place_name, place_lat, place_lng FROM posts WHERE user_id = ? AND is_capture AND place_lat IS NOT NULL ORDER BY id DESC LIMIT 1', [me]);
  if (cap) return { lat: cap.place_lat, lng: cap.place_lng, name: cap.place_name || 'your last capture', source: 'capture' };
  return null;
}

/**
 * @param me viewer id
 * @param inf result of infer()
 * @param ctx { query, itemPlace, excludePostId, product, brandSubjectId, context }
 */
async function buildRelated(me, inf, ctx = {}) {
  const q = ctx.query || {};
  const topics = inf.topics.slice(0, 5);
  const catRow = inf.category ? await db.get("SELECT id, slug, name FROM interests WHERE kind = 'category' AND slug = ?", [inf.category.slug]) : null;
  const subRows = await subjectRowsFor(topics);
  const subIdFor = (t) => (subRows.find((s) => s.cat === t.category && (s.slug === t.slug || s.name.toLowerCase() === t.name.toLowerCase())) || {}).id || null;
  const subIds = [...new Set([...subRows.map((s) => s.id), ...(ctx.brandSubjectId ? [ctx.brandSubjectId] : [])])];
  const followed = new Set((await db.all("SELECT target_type || ':' || target_id AS k FROM follows WHERE user_id = ? AND target_type IN ('subject','category','product','user','source')", [me])).map((r) => r.k));
  const topicNames = topics.map((t) => t.name);
  const scopeName = topicNames.length ? topicNames.slice(0, 2).join(' and ') : inf.category ? inf.category.name : 'this';

  // ---- subjects & categories ----
  const subjects = topics.map((t) => {
    const sid = subIdFor(t);
    return { key: t.key, name: t.name, category: t.category, categoryName: t.categoryName, subjectId: sid, following: !!(sid && followed.has('subject:' + sid)), why: t.why.join(' · '), about: (kb.topic(t.key) || {}).about || '' };
  });
  // related topics of the best match, one hop (the knowledge base's own links)
  const extra = topics[0] ? kb.related(kb.topic(topics[0].key)).filter((r) => !subjects.some((s) => s.key === r.key)).slice(0, 3) : [];
  const extraRows = await subjectRowsFor(extra.map((r) => ({ key: r.key, category: r.category, name: r.name })));
  for (const r of extra) {
    const sr = extraRows.find((s) => s.cat === r.category && (s.slug === r.slug || s.name.toLowerCase() === r.name.toLowerCase()));
    subjects.push({ key: r.key, name: r.name, category: r.category, categoryName: r.categoryName, subjectId: sr ? sr.id : null, following: !!(sr && followed.has('subject:' + sr.id)), why: `Beck links it to ${topics[0].name}`, about: r.about || '', hop: true });
  }
  const category = catRow ? { id: catRow.id, slug: catRow.slug, name: catRow.name, following: followed.has('category:' + catRow.id), why: inf.category.why } : null;
  let brand = null;
  if (ctx.brandSubjectId) {
    const b = await db.get('SELECT s.id, s.name, c.slug AS cat FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.id = ?', [ctx.brandSubjectId]);
    if (b) brand = { subjectId: b.id, name: b.name, following: followed.has('subject:' + b.id), why: `It’s the brand on the product (${ctx.product && ctx.product.sourceLabel ? ctx.product.sourceLabel : 'from the product data'})` };
  }

  // ---- sources (catalog) ----
  let sources = { available: false, list: [], items: [], why: '', note: 'The public sources catalog isn’t live on this server yet, so there are no outlets or creators to show here.' };
  if (await sourcesLive()) {
    try {
      const SM = sourcesMod();
      let list = topics.length ? await SM.sourcesFor({ topics: topics.map((t) => t.key), me, limit: 8 }) : [];
      let broader = false;
      if (list.length < 3 && inf.category) { broader = true; list = [...list, ...(await SM.sourcesFor({ category: inf.category.slug, me, limit: 8 })).filter((x) => !list.some((y) => y.id === x.id))].slice(0, 8); }
      let official = [];
      if (ctx.product && ctx.product.brand) {
        const bslug = ctx.product.brand.toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (bslug.length >= 3) {
          const ids = (await db.all("SELECT id FROM sources WHERE active AND (regexp_replace(lower(name), '[^a-z0-9]+', '', 'g') = ? OR regexp_replace(lower(homepage), '[^a-z0-9]+', '', 'g') LIKE ?) LIMIT 3", [bslug, `%${bslug}%`])).map((r) => r.id);
          if (ids.length) official = (await SM.sourcesFor({ ids, me, limit: 3 })).map((s) => ({ ...s, official: true }));
        }
      }
      const all = [...official, ...list.filter((x) => !official.some((o) => o.id === x.id))];
      const items = all.length ? (await SM.itemsFor(all.map((s) => s.id), { limit: 8, me })).map((r) => SM.shapeItem(r, { why: [`From ${r.source_name}, a source for ${scopeName}`] })) : [];
      sources = { available: true, list: all, items, why: broader ? `Public sources for ${inf.category.name} (few match ${scopeName} exactly)` : `Public outlets, creators and companies that cover ${scopeName}`, note: all.length ? '' : `No catalog sources cover ${scopeName} yet.` };
    } catch (e) { log.warn('ftf.sources_failed', { err: e.message }); }
  }

  // ---- people who post about it (real users; newest activity first) ----
  let people = [];
  if (subIds.length || catRow) {
    people = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type, COUNT(p.id) AS n, MAX(p.created_at) AS last,
        EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type = 'user' AND f.target_id = u.id) AS following
      FROM posts p JOIN users u ON u.id = p.user_id
      WHERE p.audience IS NULL AND p.user_id <> @me AND (p.subject_id = ANY(@subs::int[]) OR p.category_id = @cat)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = @me AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = @me))
      GROUP BY u.id ORDER BY MAX(p.id) DESC LIMIT 8`, { me, subs: subIds, cat: catRow ? catRow.id : 0 });
    people = people.map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, accountType: u.account_type, following: !!u.following, posts: u.n, last: u.last,
      why: `Posted ${u.n === 1 ? 'once' : `${u.n} times`} about ${catRow ? catRow.name : scopeName}` }));
    await require('../profilekit/avatars').attachAvatars(people);
  }

  // ---- places ----
  const pf = placeFilters(inf, { product: ctx.product });
  let where = null; let placeOut;
  try { where = await resolveWhere(me, q, ctx.itemPlace); } catch (e) { log.warn('ftf.where_failed', { err: e.message }); }
  if (where && where.notFound) placeOut = { places: [], needLocation: true, message: `Couldn’t find “${where.notFound}” on the map. Try a nearby city.` };
  else if (where && where.unavailable) placeOut = { places: [], unavailable: true, needLocation: true, city: where.city, message: 'The map service couldn’t look up that city right now.' };
  else placeOut = await nearbyPlaces({ me, where, filters: pf.filters, why: pf.why, context: ctx.context || '' });
  placeOut.why = pf.why.length ? `Real places nearby: ${pf.why.join(' and ')}` : '';

  // ---- newest posts ----
  let posts = [];
  if (subIds.length || catRow) {
    const rows = await db.all(`${POST_SELECT} WHERE p.audience IS NULL AND p.id <> @ex AND (p.subject_id = ANY(@subs::int[]) OR p.category_id = @cat)
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = @me AND b.blocked_id = p.user_id) OR (b.blocker_id = p.user_id AND b.blocked_id = @me))
      ORDER BY p.id DESC LIMIT 10`, { me, ex: ctx.excludePostId || 0, subs: subIds, cat: catRow ? catRow.id : 0 });
    posts = await shapeRows(rows, me, { withRelated: false });
  }

  return {
    subjects: { why: subjects.length ? 'Topics this item is about — follow a topic to get its posts in your feed' : '', list: subjects, category, brand },
    sources,
    people: { why: people.length ? `People on Feedessa who post about ${catRow ? catRow.name : scopeName}, most recently active first` : '', list: people },
    places: placeOut,
    posts: { why: posts.length ? `The newest posts about ${scopeName}${catRow ? ` in ${catRow.name}` : ''}, newest first` : '', list: posts },
  };
}

module.exports = { buildRelated, nearbyPlaces, resolveWhere, sourcesLive, sourcesMod, fmtDist };
