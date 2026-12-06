// Beck, the explorer: topics, subtopics and places. Like Becka he only PROPOSES — the GET/ask endpoints never
// write a follow. A follow happens only when the user taps Follow, which calls POST /api/beck/follow-topic or
// /api/beck/follow-place (or the ordinary /api/follows). Topics come from the built-in knowledge base
// (general knowledge, no accounts); places come from OpenStreetMap and are cached. Nothing is invented.
const log = require('../log');
const { db, bad, wrap, slugify, findOrCreateCenter } = require('../lib');
const { buildProfile } = require('../profile');
const { expandTerms } = require('../helperai');
const kb = require('../knowledge');
const { sourceCards, answerLine } = require('../sources/suggest');
const places = require('../places');
const CATEGORIES = require('../categories');

const NOTE = 'Only suggestions. Nothing enters your feed unless you tap Follow.';
const num = (v) => (v === undefined || v === '' || v === null ? NaN : Number(v));
const okCoord = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
const fmtDist = (m) => (m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`);

module.exports = (app) => {
  const auth = app.locals.auth;

  async function context(me) {
    const { signals } = await buildProfile(me);
    const dismissed = new Set((await db.all("SELECT key FROM becka_dismissals WHERE user_id = ? AND key LIKE 'beck:%'", [me])).map((r) => r.key));
    const subs = await db.all(`SELECT s.id, s.slug, s.name, c.slug AS cat FROM follows f JOIN interests s ON s.id = f.target_id JOIN interests c ON c.id = s.parent_id
      WHERE f.user_id = ? AND f.target_type = 'subject'`, [me]);
    const picked = signals.filter((s) => s.kind === 'interest').map((s) => s.slug);
    const followedCats = signals.filter((s) => s.key.startsWith('follow-category:')).map((s) => s.slug);
    const engagedCats = signals.filter((s) => /-cat$/.test(s.kind) && s.slug).map((s) => s.slug);
    const searches = signals.filter((s) => s.kind === 'search').map((s) => s.label);
    const followedCenters = await db.all("SELECT c.id, c.name, c.osm_ref FROM follows f JOIN centers c ON c.id = f.target_id WHERE f.user_id = ? AND f.target_type = 'center'", [me]);
    return { signals, dismissed, subs, picked, followedCats, engagedCats, searches, followedCenters };
  }
  const subjectFor = (t) => db.get(`SELECT s.id FROM interests s JOIN interests c ON c.id = s.parent_id
    WHERE s.kind = 'subject' AND c.slug = ? AND (s.slug = ? OR lower(s.name) = lower(?))`, [t.category, t.slug, t.name]);
  const isFollowedTopic = (ctx, t) => ctx.subs.some((s) => s.cat === t.category && (s.slug === t.slug || s.name.toLowerCase() === t.name.toLowerCase()));

  // A topic proposal card. `why` must always be a plain, true sentence.
  const topicCard = (t, why) => ({
    key: `beck:topic:${t.key}`, kind: 'topic', title: `Follow “${t.name}”?`, topic: kb.card(t), reason: why,
    accept: { label: 'Follow', action: 'followTopic', topic: t.key },
  });

  // ---------- proposals ----------
  app.get('/api/beck', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const ctx = await context(me);
    const scores = new Map();
    const bump = (t, n, why) => { if (!t || isFollowedTopic(ctx, t) || ctx.dismissed.has(`beck:topic:${t.key}`)) return; const cur = scores.get(t.key) || { t, n: 0, whys: [] }; cur.n += n; if (why && !cur.whys.includes(why)) cur.whys.push(why); scores.set(t.key, cur); };

    for (const q of ctx.searches) for (const m of kb.match(q, { limit: 3 })) bump(m.topic, 30, `you searched “${q}”`);
    for (const s of ctx.subs) {
      const own = kb.match(s.name, { limit: 1 })[0];
      if (own) for (const r of kb.related(own.topic)) bump(r, 14, `it's related to “${s.name}”, which you follow`);
    }
    for (const sig of ctx.signals.filter((x) => /-sub$/.test(x.kind))) for (const m of kb.match(sig.label, { limit: 1 })) bump(m.topic, 16, sig.reason.replace(/\.$/, '').replace(/^You/, 'you'));
    const catName = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c.name]));
    const play = [...new Set([...ctx.picked, ...ctx.followedCats, ...ctx.engagedCats])];
    for (const slug of play) kb.starters(slug, 4).forEach((t, i) => bump(t, 8 - i, ctx.picked.includes(slug) ? `you chose ${catName[slug]}` : `you're into ${catName[slug]}`));

    const coldStart = !play.length && !scores.size;
    if (coldStart) for (const c of CATEGORIES) kb.starters(c.slug, 1).forEach((t) => bump(t, 1, `it's a good first topic in ${c.name}`));

    const ranked = [...scores.values()].sort((a, b) => b.n - a.n || a.t.name.localeCompare(b.t.name)).slice(0, 14);
    const suggestions = ranked.map(({ t, whys }) => topicCard(t, 'Why: ' + whys.slice(0, 2).join(' and ') + '.'));

    // Where Beck would look for places (never shown to anyone else)
    const pref = await db.get('SELECT city, city_lat, city_lng FROM helper_prefs WHERE user_id = ?', [me]);
    const lastCap = await db.get('SELECT place_name, place_lat, place_lng FROM posts WHERE user_id = ? AND is_capture AND place_lat IS NOT NULL ORDER BY id DESC LIMIT 1', [me]);
    const explore = (play.length ? play : CATEGORIES.map((c) => c.slug)).map((slug) => { const c = kb.category(slug); return { slug, name: c.name, intro: c.intro, topics: kb.topicsIn(slug).length, starters: kb.starters(slug, 4).map((t) => ({ key: t.key, name: t.name })) }; });
    res.json({
      suggestions, coldStart, explore,
      place: { city: pref?.city || null, hasCapture: !!lastCap, captureName: lastCap?.place_name || null },
      followingPlaces: ctx.followedCenters.filter((c) => c.osm_ref).map((c) => ({ id: c.id, name: c.name })),
      handoff: { to: 'becka', label: 'Ask Becka who to follow', text: '' },
      aiAvailable: !!process.env.BECKA_AI_API_KEY, note: NOTE,
    });
  }));

  // ---------- one topic (explainer page) ----------
  app.get('/api/beck/topic/:cat/:slug', auth, wrap(async (req, res) => {
    const t = kb.topic(`${req.params.cat}/${req.params.slug}`);
    if (!t) return bad(res, 'Beck doesn’t know that topic.', 404);
    const ctx = await context(req.user.id);
    const sub = await subjectFor(t);
    const stat = sub ? await db.get("SELECT COUNT(*) AS n FROM follows WHERE target_type = 'subject' AND target_id = ?", [sub.id]) : null;
    const posts = sub ? await db.get('SELECT COUNT(*) AS n FROM posts WHERE subject_id = ?', [sub.id]) : null;
    const cat = kb.category(t.category);
    res.json({
      topic: kb.card(t), category: { slug: t.category, name: t.categoryName, intro: cat.intro },
      following: isFollowedTopic(ctx, t), subject: sub ? { id: sub.id, followers: Number(stat.n), posts: Number(posts.n) } : null,
      lookFor: { sources: t.sources || [], people: cat.people },
      sources: (await sourceCards(t.name, req.user.id, { limit: 8, topicKeys: [t.key] })).cards,
      related: kb.related(t).map((r) => ({ ...kb.card(r), following: isFollowedTopic(ctx, r), dismissed: ctx.dismissed.has(`beck:topic:${r.key}`) })),
      handoff: { to: 'becka', label: `Ask Becka who to follow for ${t.name}`, text: t.name },
      note: NOTE,
    });
  }));

  // All of Beck's topics in one category (for category pages and cold start)
  app.get('/api/beck/topic-list/:cat', auth, wrap(async (req, res) => {
    const c = kb.category(String(req.params.cat));
    if (!c) return bad(res, 'Unknown interest.', 404);
    const ctx = await context(req.user.id);
    res.json({ category: c.slug, name: c.name, intro: c.intro, people: c.people, topics: c.topics.map((t) => ({ key: t.key, name: t.name, following: isFollowedTopic(ctx, t), placeable: !!(t.osm && t.osm.length) })) });
  }));

  // ---------- places ----------
  async function resolveWhere(me, q) {
    const lat = num(q.lat), lng = num(q.lng);
    if (okCoord(lat, lng)) return { lat, lng, name: q.label ? String(q.label).slice(0, 80) : 'where you are', source: 'device' };
    if (q.post) {
      const p = await db.get('SELECT place_name, place_lat, place_lng FROM posts WHERE id = ? AND user_id = ?', [Number(q.post) || 0, me]);
      if (p && okCoord(p.place_lat, p.place_lng)) return { lat: p.place_lat, lng: p.place_lng, name: p.place_name || 'your capture', source: 'capture' };
      if (p && p.place_name) { const g = await places.geocode(p.place_name); if (g) return { ...g, name: p.place_name, source: 'capture' }; }
    }
    if (typeof q.city === 'string' && q.city.trim()) {
      const g = await places.geocode(q.city);
      if (!g) return { notFound: q.city.trim().slice(0, 80) };
      if (q.save === '1' || q.save === true) {
        await db.run(`INSERT INTO helper_prefs (user_id, city, city_lat, city_lng) VALUES (?,?,?,?)
          ON CONFLICT (user_id) DO UPDATE SET city = EXCLUDED.city, city_lat = EXCLUDED.city_lat, city_lng = EXCLUDED.city_lng, updated_at = to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`, [me, g.name, g.lat, g.lng]);
      }
      return { ...g, source: 'city' };
    }
    const pref = await db.get('SELECT city, city_lat, city_lng FROM helper_prefs WHERE user_id = ?', [me]);
    if (pref && okCoord(pref.city_lat, pref.city_lng)) return { lat: pref.city_lat, lng: pref.city_lng, name: pref.city, source: 'saved city' };
    const cap = await db.get('SELECT place_name, place_lat, place_lng FROM posts WHERE user_id = ? AND is_capture AND place_lat IS NOT NULL ORDER BY id DESC LIMIT 1', [me]);
    if (cap) return { lat: cap.place_lat, lng: cap.place_lng, name: cap.place_name || 'your last capture', source: 'capture' };
    return null;
  }

  // Which OSM place types to look for, and the plain reason for each.
  function placeTopics(ctx, q) {
    const out = [];
    const t = q.topic ? kb.topic(String(q.topic)) : null;
    if (t && t.osm) out.push({ filters: t.osm, why: `it fits “${t.name}”` });
    const cat = q.category && kb.category(String(q.category));
    if (!t && cat) out.push({ filters: cat.places, why: `it fits ${cat.name}` });
    if (!out.length) {
      for (const s of ctx.subs) { const m = kb.match(s.name, { limit: 1 })[0]; if (m && m.topic.osm) out.push({ filters: m.topic.osm, why: `you follow “${s.name}”` }); }
      for (const slug of [...new Set([...ctx.picked, ...ctx.followedCats])]) { const c = kb.category(slug); out.push({ filters: c.places, why: `you chose ${c.name}` }); }
    }
    if (!out.length) out.push({ filters: [...kb.category('travel').places.slice(0, 2), ...kb.category('entertainment').places.slice(0, 1), ...kb.category('food').places.slice(0, 1)], why: 'it’s a well-known spot to start exploring' });
    return out.slice(0, 3);
  }

  async function lookPlaces(me, ctx, q) {
    let where;
    try { where = await resolveWhere(me, q); } catch (e) { if (!e.unavailable) log.warn('beck.where_failed', { err: e.message }); return { places: [], unavailable: true, message: e.unavailable ? e.message : 'Place search is unavailable right now.' }; }
    if (!where) return { places: [], needLocation: true, message: 'Tell me a city, or share your location, and I’ll look for places.' };
    if (where.notFound) return { places: [], needLocation: true, message: `I couldn’t find “${where.notFound}” on the map. Try a nearby city name.` };
    const groups = placeTopics(ctx, q);
    const followedRefs = new Map(ctx.followedCenters.filter((c) => c.osm_ref).map((c) => [c.osm_ref, c.id]));
    const out = []; const seen = new Set();
    try {
      // The (up to 3) topic groups are looked up in parallel; results keep the group order.
      const radius = Math.min(5000, Math.max(800, Number(q.radius) || 2500));
      const lists = await Promise.all(groups.map((g) => places.nearby({ lat: where.lat, lng: where.lng, filters: g.filters, radius })));
      for (const [gi, g] of groups.entries()) {
        for (const p of lists[gi]) {
          if (seen.has(p.ref)) continue; seen.add(p.ref);
          const key = `beck:place:${p.ref}`;
          if (ctx.dismissed.has(key)) continue;
          out.push({
            key, kind: 'place', place: p, following: followedRefs.has(p.ref), title: `Follow ${p.name}?`,
            reason: `Why: ${g.why}, and it’s a ${p.kind}${p.cuisine ? ` (${p.cuisine})` : ''} ${fmtDist(p.distance)} from ${/city/.test(where.source || "") ? `central ${where.name}` : where.name}.`,
            accept: { label: 'Follow place', action: 'followPlace', ref: p.ref },
          });
        }
      }
    } catch (e) {
      if (!e.unavailable) throw e;
      return { places: [], unavailable: true, where: { name: where.name, source: where.source }, message: 'OpenStreetMap place search is unavailable right now. Try again in a minute.' };
    }
    out.sort((a, b) => a.place.distance - b.place.distance);
    return { places: out.slice(0, 15), where: { name: where.name, source: where.source }, attribution: 'Place data © OpenStreetMap contributors', note: NOTE };
  }

  app.get('/api/beck/places', auth, app.locals.limit(30, 60000), wrap(async (req, res) => {
    const ctx = await context(req.user.id);
    res.json(await lookPlaces(req.user.id, ctx, req.query || {}));
  }));

  // ---------- Ask Beck ----------
  app.post('/api/beck/ask', auth, app.locals.limit(20, 60000), wrap(async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.replace(/\s+/g, ' ').trim() : '';
    if (text.length < 2) return bad(res, 'Ask Beck about a topic or a place (at least 2 characters).');
    if (text.length > 280) return bad(res, 'Keep it to 280 characters.');
    const me = req.user.id;
    const ctx = await context(me);
    let hits = kb.match(text, { limit: 6 });
    const ai = await expandTerms(text, { who: 'beck' });
    if (ai.terms.length) {
      const extra = kb.match(ai.terms.join(' , '), { limit: 6 }).filter((m) => !hits.some((h) => h.topic.key === m.topic.key));
      hits = [...hits, ...extra.map((m) => ({ ...m, viaAi: true }))].slice(0, 8);
    }
    // A bare category word ("food", "sports") → that category's starter topics
    if (!hits.length) for (const c of CATEGORIES) if (new RegExp(`\\b${c.slug}\\b`, 'i').test(text) || text.toLowerCase().includes(c.name.toLowerCase())) kb.starters(c.slug, 4).forEach((t) => hits.push({ topic: t, term: c.slug, cat: true }));
    const suggestions = [];
    for (const m of hits) {
      const t = m.topic;
      if (ctx.dismissed.has(`beck:topic:${t.key}`)) continue;
      const why = m.viaAi ? `Why: it’s closely related to what you asked (“${text.slice(0, 60)}”).`
        : m.cat ? `Why: it’s a core topic in ${t.categoryName}, which you asked about.`
          : `Why: you asked Beck about “${m.term}”, which is part of ${t.name}.`;
      suggestions.push({ ...topicCard(t, why), following: isFollowedTopic(ctx, t) });
    }
    // Related topics of the best match (to go deeper)
    const top = hits[0] && hits[0].topic;
    const deeper = top ? kb.related(top).filter((r) => !suggestions.some((s) => s.topic.key === r.key) && !ctx.dismissed.has(`beck:topic:${r.key}`)).slice(0, 4).map((r) => ({ ...topicCard(r, `Why: it’s related to ${top.name}.`), following: isFollowedTopic(ctx, r) })) : [];

    // Places, when the question is about places (or the topic is a place-type topic and the user gave a city)
    const pi = kb.placeIntent(text);
    let placeAnswer = null;
    const lat = num(req.body?.lat), lng = num(req.body?.lng);
    if (pi.wants) {
      const q = { topic: top && top.osm ? top.key : undefined, category: !top && hits[0] ? hits[0].topic.category : undefined };
      if (pi.city) q.city = pi.city; else if (okCoord(lat, lng)) { q.lat = lat; q.lng = lng; }
      placeAnswer = await lookPlaces(me, ctx, q);
    }
    const reply = top
      ? `${top.name}: ${top.about}${top.sources && top.sources.length ? ` Look for ${top.sources.slice(0, 2).join(' and ')}.` : ''}`
      : pi.wants ? 'Let me look at the map for you.'
        : 'I don’t know that one yet. Try a broader word — like “coffee”, “museums”, “running” or “startups” — or pick an interest below.';
    // Best sources: the real public feeds for the matched topics (or the asked words), each with a reason.
    const src = await sourceCards(text, me, { limit: 6, topicKeys: hits.some((h) => h.viaAi || h.cat) ? hits.slice(0, 3).map((h) => h.topic.key) : null });
    const sourcesLine = src.cards.length ? ` Best sources to follow: ${src.cards.slice(0, 3).map((c) => c.source.name).join(', ')}.` : '';
    res.json({
      text, reply: top ? reply + sourcesLine : src.cards.length ? answerLine(text, src.cards, 'beck') : pi.wants ? reply : `${reply} I don’t have a public source for it either — paste a site’s address under “Add a source by link” and I’ll look for its feed.`, aiUsed: ai.used, expanded: ai.terms,
      sources: src.cards,
      suggestions, deeper, places: placeAnswer, placeQuestion: pi.wants,
      handoff: top || kb.peopleIntent(text)
        ? { to: 'becka', label: top ? `Ask Becka who posts about ${top.name}` : 'Ask Becka who to follow', text: top ? top.name.split(' and ')[0] : text }
        : null,
      note: NOTE,
    });
  }));

  // ---------- user taps Follow ----------
  // Topic → the matching real subject in that category (created on first follow, like any user-created subject).
  app.post('/api/beck/follow-topic', auth, wrap(async (req, res) => {
    const t = kb.topic(String(req.body?.topic || ''));
    if (!t) return bad(res, 'Unknown topic.');
    const me = req.user.id;
    const cat = await db.get("SELECT id FROM interests WHERE kind = 'category' AND slug = ?", [t.category]);
    let sub = await subjectFor(t);
    if (!sub) {
      await db.run('INSERT OR IGNORE INTO interests (kind, slug, name, parent_id, created_by) VALUES (?,?,?,?,?)', ['subject', slugify(t.slug) || t.slug, t.name, cat.id, me]);
      sub = await subjectFor(t);
    }
    await db.run('INSERT OR IGNORE INTO follows (user_id, target_type, target_id) VALUES (?,?,?)', [me, 'subject', sub.id]);
    res.json({ ok: true, following: true, subject: { id: sub.id, name: t.name, category: t.category } });
  }));
  app.delete('/api/beck/follow-topic', auth, wrap(async (req, res) => {
    const t = kb.topic(String(req.body?.topic || ''));
    if (!t) return bad(res, 'Unknown topic.');
    const sub = await subjectFor(t);
    if (sub) await db.run("DELETE FROM follows WHERE user_id = ? AND target_type = 'subject' AND target_id = ?", [req.user.id, sub.id]);
    res.json({ ok: true, following: false });
  }));

  // Place → a center (the app's existing followable place). Only places Beck actually showed can be followed.
  app.post('/api/beck/follow-place', auth, wrap(async (req, res) => {
    const p = await places.placeByRef(req.body?.ref);
    if (!p) return bad(res, 'Beck can’t find that place any more. Ask him again.', 404);
    const me = req.user.id;
    let c = await db.get('SELECT id, name FROM centers WHERE osm_ref = ?', [p.ref]);
    if (!c) {
      const slug = slugify(p.name);
      const free = slug && await db.get('SELECT id, name FROM centers WHERE slug = ? AND parent_id IS NULL AND osm_ref IS NULL', [slug]);
      if (free) { await db.run('UPDATE centers SET osm_ref = ?, lat = ?, lng = ?, place_kind = ? WHERE id = ? AND osm_ref IS NULL', [p.ref, p.lat, p.lng, p.kind, free.id]); c = free; }
      else if (slug && !(await db.get('SELECT 1 AS x FROM centers WHERE slug = ? AND parent_id IS NULL', [slug]))) {
        const id = await findOrCreateCenter([p.name], me);
        await db.run('UPDATE centers SET osm_ref = ?, lat = ?, lng = ?, place_kind = ? WHERE id = ?', [p.ref, p.lat, p.lng, p.kind, id]);
        c = { id, name: p.name };
      } else {
        const id = await db.insert('INSERT INTO centers (name, slug, parent_id, created_by, osm_ref, lat, lng, place_kind) VALUES (?,?,?,?,?,?,?,?)',
          [p.name.slice(0, 80), `${slug || 'place'}-${p.ref.replace(/\D+/g, '').slice(-8)}`, null, me, p.ref, p.lat, p.lng, p.kind]);
        c = { id, name: p.name };
      }
    }
    await db.run('INSERT OR IGNORE INTO follows (user_id, target_type, target_id) VALUES (?,?,?)', [me, 'center', c.id]);
    res.json({ ok: true, following: true, center: { id: c.id, name: c.name } });
  }));

  // Not now: hide a Beck proposal for this user (same private table Becka uses, keys prefixed "beck:").
  app.post('/api/beck/dismiss', auth, wrap(async (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.slice(0, 120) : '';
    if (!/^beck:(topic|place):/.test(key)) return bad(res, 'Nothing to dismiss.');
    await db.run('INSERT OR IGNORE INTO becka_dismissals (user_id, key) VALUES (?,?)', [req.user.id, key]);
    res.json({ ok: true });
  }));

  app.delete('/api/beck/city', auth, wrap(async (req, res) => {
    await db.run('DELETE FROM helper_prefs WHERE user_id = ?', [req.user.id]);
    res.json({ ok: true });
  }));
};
