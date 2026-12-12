// The Feed tab: real articles about exactly what a person follows, strictly newest first. No ranking, no mixing
// weights, no demo content. Separate from Home (Home keeps its own overview).
//   - every followed subject, category, place (center) and product -> a Google News RSS search for that exact name
//   - every followed news source -> that source's own items (the existing sources layer: fetch, parse, store)
// Results are cached per term for a few minutes in memory; an unfollow drops the term at once (the follow list is
// read fresh on every request) and a new follow is fetched inline on the next open.
const { db } = require('./db');
const log = require('./log');
const fetcher = require('./sources/fetcher');
const { parseFeed } = require('./sources/parse');
const S = require('./sources');

const TTL_MS = Number(process.env.FEEDTAB_TTL_MS) || 10 * 60e3;
const MAX_TERMS = 40;
const LIMIT = 150;
const cache = new Map(); // key -> { at, items, error }
const inflight = new Map();

function newsUrl(term) {
  const q = `"${term.replace(/"/g, '')}"`;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
}
// Google News titles end in " - Publisher"; split it out so the card can name the real outlet.
function splitPublisher(title) {
  const i = title.lastIndexOf(' - ');
  if (i > 10 && title.length - i < 70) return { title: title.slice(0, i).trim(), publisher: title.slice(i + 3).trim() };
  return { title, publisher: null };
}
async function fetchTerm(term) {
  const key = term.toLowerCase();
  const c = cache.get(key);
  if (c && Date.now() - c.at < TTL_MS) return c;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const r = await fetcher.get(newsUrl(term), { timeoutMs: 9000 });
      const f = parseFeed(r.text, { base: r.url });
      const items = f.items.map((x) => { const t = splitPublisher(x.title); return { url: x.url, title: t.title, publisher: t.publisher, excerpt: '', image: x.image || null, publishedAt: x.publishedAt }; });
      const v = { at: Date.now(), items, error: null };
      cache.set(key, v);
      return v;
    } catch (e) {
      log.warn('feedtab.fetch_failed', { term, err: e.message });
      const v = { at: Date.now() - TTL_MS + 60e3, items: (c && c.items) || [], error: e.message }; // retry in a minute
      cache.set(key, v);
      return v;
    } finally { inflight.delete(key); }
  })();
  inflight.set(key, p);
  return p;
}

async function followedTerms(me) {
  const rows = await db.all(`
    SELECT f.target_type AS type, f.target_id AS id, i.name AS name, f.created_at AS since FROM follows f JOIN interests i ON i.id = f.target_id
      WHERE f.user_id = ? AND f.target_type IN ('subject','category')
    UNION ALL SELECT 'center', c.id, c.name, f.created_at FROM follows f JOIN centers c ON c.id = f.target_id WHERE f.user_id = ? AND f.target_type = 'center'
    UNION ALL SELECT 'product', p.id, TRIM(CONCAT(CASE WHEN p.brand IS NOT NULL AND position(lower(p.brand) in lower(p.name)) = 0 THEN p.brand || ' ' ELSE '' END, p.name)), f.created_at
      FROM follows f JOIN products p ON p.id = f.target_id WHERE f.user_id = ? AND f.target_type = 'product'
    ORDER BY since DESC`, [me, me, me]);
  const seen = new Set();
  return rows.filter((r) => { const k = String(r.name || '').trim().toLowerCase(); if (!k || seen.has(k)) return false; seen.add(k); return true; }).slice(0, MAX_TERMS);
}

async function followedSources(me) {
  return db.all("SELECT s.id, s.name, s.homepage, s.last_fetched_at FROM follows f JOIN sources s ON s.id = f.target_id AND s.active WHERE f.user_id = ? AND f.target_type = 'source'", [me]);
}

const LABEL = { subject: 'topic', category: 'category', center: 'place', product: 'product', source: 'source' };

async function feed(me) {
  const [terms, sources] = await Promise.all([followedTerms(me), followedSources(me)]);
  // Sources never fetched yet (a brand-new follow) get one bounded inline fetch so they show up right away.
  await Promise.all(sources.filter((s) => !s.last_fetched_at).slice(0, 6).map((s) => S.refresh(s.id, { timeoutMs: 6000 }).catch(() => null)));
  const [termResults, srcItems] = await Promise.all([
    Promise.all(terms.map((t) => fetchTerm(t.name))),
    sources.length ? db.all(`SELECT si.url, si.title, si.excerpt, si.image_url AS image, si.published_at AS "publishedAt", s.id AS sid, s.name AS sname
      FROM source_items si JOIN sources s ON s.id = si.source_id WHERE si.source_id = ANY(?::int[]) ORDER BY si.published_at DESC LIMIT ?`, [sources.map((s) => s.id), LIMIT]) : [],
  ]);
  const byUrl = new Map();
  const add = (it, via) => {
    const k = it.url;
    const e = byUrl.get(k);
    if (e) { if (!e.via.some((v) => v.type === via.type && v.id === via.id)) e.via.push(via); return; }
    byUrl.set(k, { ...it, via: [via] });
  };
  terms.forEach((t, i) => { for (const it of termResults[i].items) add(it, { type: t.type, id: t.id, name: t.name, label: LABEL[t.type] }); });
  for (const r of srcItems) add({ url: r.url, title: r.title, publisher: r.sname, excerpt: r.excerpt || '', image: r.image || null, publishedAt: new Date(r.publishedAt).toISOString() }, { type: 'source', id: r.sid, name: r.sname, label: 'source' });
  // Same story syndicated under several links: keep one per title (the earliest-seen is fine; order is by time anyway).
  const seenTitle = new Set();
  const items = [...byUrl.values()]
    .sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : 0))
    .filter((x) => { const k = x.title.toLowerCase().replace(/\W+/g, ' ').trim(); if (seenTitle.has(k)) return false; seenTitle.add(k); return true; })
    .slice(0, LIMIT);
  const following = [...terms.map((t) => ({ type: t.type, id: t.id, name: t.name, label: LABEL[t.type] })), ...sources.map((s) => ({ type: 'source', id: s.id, name: s.name, label: 'source' }))];
  const failed = terms.filter((t, i) => termResults[i].error && !termResults[i].items.length).map((t) => t.name);
  return { items, following, failed, order: 'newest-first' };
}

module.exports = (app) => {
  const auth = app.locals.auth;
  app.get('/api/feedtab', auth, async (req, res, next) => {
    try { res.set('Cache-Control', 'private, no-store'); res.json(await feed(req.user.id)); } catch (e) { next(e); }
  });
};
module.exports.splitPublisher = splitPublisher;
