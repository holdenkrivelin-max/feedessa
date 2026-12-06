// Sources: topic/category pages (real items from public feeds, newest first, no ranking), one source's page,
// add-by-URL with feed autodiscovery, saving items, and onboarding suggestions. Browsing never follows anything:
// a follow is only ever the user's tap on Follow (POST /api/follows { type: 'source', id }).
const { db, bad, wrap } = require('../lib');
const { z, validate, id: idSchema, encodeCursor, decodeCursor } = require('../validate');
const kb = require('../knowledge');
const CATEGORIES = require('../categories');
const S = require('../sources');
const { FetchError } = require('../sources/fetcher');

const PAGE = 20;
const idParams = validate({ params: z.object({ id: idSchema }) });
const curQuery = validate({ query: z.looseObject({ cursor: z.string().max(200).optional() }) });
const readCursor = (s) => { const c = decodeCursor(s); return c && typeof c.t === 'string' && !Number.isNaN(Date.parse(c.t)) && Number.isInteger(c.i) ? { t: c.t, i: c.i } : null; };
const nextCursor = (rows) => (rows.length > PAGE ? encodeCursor({ t: new Date(rows[PAGE - 1].published_at).toISOString(), i: Number(rows[PAGE - 1].id) }) : null);

module.exports = (app) => {
  const auth = app.locals.auth;

  // Shared: a browse page for a set of sources.
  async function browse(req, res, { sources, header }) {
    const me = req.user.id;
    const ids = sources.map((s) => s.id);
    const before = readCursor(req.valid.query.cursor);
    const fresh = before ? { refreshing: false } : await S.ensureFresh(ids);
    if (fresh.inlined) {
      // inline fetches may have filled in "latest" lines; re-read them so the row matches the list
      const again = await S.sourcesFor({ ids, me, limit: ids.length || 1 });
      const order = new Map(again.map((s) => [s.id, s]));
      sources = sources.map((s) => order.get(s.id) || s);
    }
    const rows = await S.itemsFor(ids, { before, limit: PAGE + 1, me });
    const items = rows.slice(0, PAGE).map((r) => S.shapeItem(r, { why: [`From ${r.source_name}, a source for ${header.name}`] }));
    res.json({ ...header, sources, items, next: nextCursor(rows), refreshing: !!fresh.refreshing,
      note: 'Latest posts from these public sources, newest first. Nothing here enters your feed unless you follow a source.' });
  }

  app.get('/api/sources/topic/:cat/:slug', auth, curQuery, wrap(async (req, res) => {
    const t = kb.topic(`${req.params.cat}/${req.params.slug}`);
    if (!t) return bad(res, 'No such topic.', 404);
    let sources = await S.sourcesFor({ topics: [t.key], me: req.user.id });
    let broader = false;
    if (sources.length < 3) { broader = true; sources = [...sources, ...(await S.sourcesFor({ category: t.category, me: req.user.id, limit: 8 })).filter((x) => !sources.some((y) => y.id === x.id))].slice(0, 10); }
    await browse(req, res, { sources, header: { scope: 'topic', key: t.key, name: t.name, category: { slug: t.category, name: t.categoryName }, broader } });
  }));

  app.get('/api/sources/category/:slug', auth, curQuery, wrap(async (req, res) => {
    const c = CATEGORIES.find((x) => x.slug === req.params.slug);
    if (!c) return bad(res, 'No such category.', 404);
    const sources = await S.sourcesFor({ category: c.slug, me: req.user.id, limit: 200 });
    await browse(req, res, { sources, header: { scope: 'category', key: c.slug, name: c.name } });
  }));

  // Search the catalog by name / tag / topic (Search page, helpers).
  app.get('/api/sources', auth, validate({ query: z.looseObject({ q: z.string().max(80).optional() }) }), wrap(async (req, res) => {
    const q = String(req.valid.query.q || '').trim();
    if (q.length < 2) return bad(res, 'Type at least 2 characters.');
    const { match } = require('../sources/match');
    const m = match(q, { limit: 12 });
    const bySlug = new Map((await db.all('SELECT id, slug FROM sources WHERE active AND slug = ANY(?::text[])', [m.matches.map((x) => x.slug)])).map((r) => [r.slug, r.id]));
    const ids = m.matches.map((x) => bySlug.get(x.slug)).filter(Boolean);
    const list = await S.sourcesFor({ ids, me: req.user.id, limit: 12 });
    const pos = new Map(ids.map((id, i) => [id, i]));
    list.sort((a, b) => pos.get(a.id) - pos.get(b.id));
    res.json({ q, sources: list });
  }));

  // Onboarding: a few real sources per picked interest. Suggestions only.
  app.get('/api/sources/suggest', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const picked = (await db.all("SELECT i.slug FROM user_interests ui JOIN interests i ON i.id = ui.interest_id WHERE ui.user_id = ? AND i.kind = 'category' ORDER BY i.id", [me])).map((r) => r.slug);
    const slugs = picked.length ? picked : CATEGORIES.map((c) => c.slug);
    const out = [];
    for (const slug of slugs) {
      const all = await S.sourcesFor({ category: slug, me, limit: 200 });
      // one of each kind first (outlet, video, podcast, writer...), then fill; prefers sources with posts cached.
      // Deterministic, not ranked by popularity.
      const ordered = [...all.filter((x) => x.latest), ...all.filter((x) => !x.latest)];
      const seen = new Set(); const pick = [];
      for (const x of ordered) if (!seen.has(x.kind) && pick.length < 6) { seen.add(x.kind); pick.push(x); }
      for (const x of ordered) if (pick.length < 6 && !pick.includes(x)) pick.push(x);
      out.push({ category: slug, name: CATEGORIES.find((c) => c.slug === slug).name, sources: pick });
    }
    // Make sure what we suggest has something to preview (bounded wait), then refresh the "latest" lines.
    const ids = out.flatMap((g) => g.sources.map((x) => x.id));
    const fresh = await S.ensureFresh(ids, { inline: 8, waitMs: 6000 });
    if (fresh.inlined) {
      const again = new Map((await S.sourcesFor({ ids, me, limit: ids.length || 1 })).map((x) => [x.id, x]));
      for (const g of out) g.sources = g.sources.map((x) => again.get(x.id) || x);
    }
    res.json({ groups: out, note: 'Real public sources. Nothing is followed unless you tap Follow.' });
  }));

  // Add a source by pasting a site or feed URL (autodiscovers <link rel="alternate">). Does NOT follow it.
  app.post('/api/sources/discover', auth, app.locals.limit(10, 60000), validate({ body: z.looseObject({ url: z.string().min(3, 'Paste a website or feed address.').max(500, 'That address is too long.') }) }), wrap(async (req, res) => {
    try {
      const r = await S.discover(req.body.url, req.user.id);
      const source = await S.getSource(r.id, req.user.id);
      const items = (await S.itemsFor([r.id], { limit: 5, me: req.user.id })).map((x) => S.shapeItem(x));
      res.json({ source, items, created: r.created });
    } catch (e) {
      if (e instanceof FetchError) return bad(res, e.message, 422);
      throw e;
    }
  }));

  app.get('/api/sources/:id', auth, idParams, curQuery, wrap(async (req, res) => {
    const s = await S.getSource(req.params.id, req.user.id);
    if (!s) return bad(res, 'Source not found.', 404);
    const before = readCursor(req.valid.query.cursor);
    const fresh = before ? {} : await S.ensureFresh([s.id]);
    const rows = await S.itemsFor([s.id], { before, limit: PAGE + 1, me: req.user.id });
    res.json({ source: s, items: rows.slice(0, PAGE).map((r) => S.shapeItem(r, { why: s.following ? [`You follow ${s.name}`] : [`From ${s.name}`] })), next: nextCursor(rows), refreshing: !!fresh.refreshing,
      topics: s.topics.map((k) => kb.topic(k)).filter(Boolean).map((t) => ({ key: t.key, name: t.name })) });
  }));

  // ---------- saving items (private shelf) ----------
  app.post('/api/source-items/:id/save', auth, idParams, wrap(async (req, res) => {
    if (!(await db.get('SELECT 1 AS x FROM source_items WHERE id = ?', [req.params.id]))) return bad(res, 'That item is no longer available.', 404);
    await db.run('INSERT INTO saved_items (user_id, item_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [req.user.id, req.params.id]);
    res.json({ ok: true, saved: true });
  }));
  app.delete('/api/source-items/:id/save', auth, idParams, wrap(async (req, res) => {
    await db.run('DELETE FROM saved_items WHERE user_id = ? AND item_id = ?', [req.user.id, req.params.id]);
    res.json({ ok: true, saved: false });
  }));
  app.get('/api/saved-items', auth, wrap(async (req, res) => {
    const rows = await db.all(`SELECT ${S.ITEM_COLS}, true AS saved FROM saved_items sv JOIN source_items si ON si.id = sv.item_id JOIN sources s ON s.id = si.source_id
      WHERE sv.user_id = ? ORDER BY sv.created_at DESC LIMIT 100`, [req.user.id]);
    res.json({ items: rows.map((r) => S.shapeItem(r, { why: ['You saved this'] })) });
  }));
};
