// Sources service: catalog seeding, polite feed ingestion on the Postgres job queue, a stale-while-revalidate
// read path for topic pages, pruning, and the queries/shapes the routes use.
//
// Refresh policy (Render free sleeps when idle, so nothing assumes a long-lived timer):
//  - followed sources, and sources someone viewed on a topic page in the last day: every ~20 minutes
//  - every other catalog source: a light warm-up at most every 12 hours, a few per tick
//  - failures back off exponentially (30 min, 1 h, 2 h ... max 24 h); 304 Not Modified costs almost nothing
//  - a topic page that opens with nothing cached fetches a handful of its feeds inline (bounded wait)
const { db } = require('../db');
const log = require('../log');
const jobs = require('../jobs');
const fetcher = require('./fetcher');
const { parseFeed, discoverFeeds, absUrl, cap, plain } = require('./parse');
const CATALOG = require('./catalog.json');

const FRESH_MIN = Number(process.env.SOURCE_REFRESH_MIN) || 20;
const WARM_HOURS = Number(process.env.SOURCE_WARM_HOURS) || 12;
const KEEP_PER_SOURCE = Number(process.env.SOURCE_KEEP_ITEMS) || 40;
const KEEP_DAYS = Number(process.env.SOURCE_KEEP_DAYS) || 30;
const TICK_MS = Number(process.env.SOURCE_TICK_MS) || 5 * 60e3;
const DISABLED = process.env.SOURCES_FETCH_DISABLED === '1';

const KIND_LABEL = { outlet: 'News outlet', blog: 'Writer', video: 'Video creator', podcast: 'Podcast', company: 'Company', agency: 'Organization', community: 'Community', reference: 'Reference', figure: 'Public figure' };

// ---------- catalog ----------
async function seedCatalog() {
  const v = CATALOG.version || 1;
  const list = CATALOG.sources || [];
  if (!list.length) return 0;
  // One statement for the whole catalog (the pooler is far away; per-row round trips would take seconds).
  await db.run(`INSERT INTO sources (slug, name, kind, homepage, feed_url, why, topics, categories, tags, catalog_version, user_added, active)
    SELECT x.slug, x.name, x.kind, x.homepage, x.feed, x.why,
      ARRAY(SELECT jsonb_array_elements_text(x.topics)), ARRAY(SELECT jsonb_array_elements_text(x.categories)), ARRAY(SELECT jsonb_array_elements_text(x.tags)), ?, false, true
    FROM jsonb_to_recordset(?::jsonb) AS x(slug text, name text, kind text, homepage text, feed text, why text, topics jsonb, categories jsonb, tags jsonb)
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, homepage = EXCLUDED.homepage, feed_url = EXCLUDED.feed_url, why = EXCLUDED.why,
      topics = EXCLUDED.topics, categories = EXCLUDED.categories, tags = EXCLUDED.tags, catalog_version = EXCLUDED.catalog_version, active = true,
      etag = CASE WHEN sources.feed_url = EXCLUDED.feed_url THEN sources.etag END, last_modified = CASE WHEN sources.feed_url = EXCLUDED.feed_url THEN sources.last_modified END`,
  [v, JSON.stringify(list)]);
  // Catalog entries that were removed from the file stop being fetched or shown (follows stay harmless).
  await db.run('UPDATE sources SET active = false WHERE NOT user_added AND active AND NOT (slug = ANY(?::text[]))', [list.map((s) => s.slug)]);
  return list.length;
}

// ---------- ingestion ----------
const inflight = new Map();
function refresh(id, opts) {
  if (inflight.has(id)) return inflight.get(id);
  const p = doRefresh(id, opts).finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}
async function doRefresh(id, { timeoutMs } = {}) {
  const s = await db.get('SELECT id, feed_url, etag, last_modified, fail_count, active FROM sources WHERE id = ?', [id]);
  if (!s || !s.active) return { ok: false, skipped: true };
  if (DISABLED) return { ok: false, skipped: true };
  const t0 = Date.now();
  try {
    const r = await fetcher.get(s.feed_url, { etag: s.etag, lastModified: s.last_modified, timeoutMs });
    if (r.status === 304) {
      await db.run(`UPDATE sources SET last_fetched_at = now(), last_ok_at = now(), fail_count = 0, last_error = NULL,
        next_fetch_at = now() + (? || ' minutes')::interval WHERE id = ?`, [String(FRESH_MIN + Math.floor(Math.random() * 8)), id]);
      return { ok: true, notModified: true, added: 0 };
    }
    const f = parseFeed(r.text, { base: r.url });
    const items = f.items.slice(0, KEEP_PER_SOURCE);
    let added = 0;
    if (items.length) {
      const res = await db.run(`INSERT INTO source_items (source_id, guid, url, title, excerpt, image_url, published_at)
        SELECT ?, x.guid, x.url, x.title, x.excerpt, x.image, x.published_at::timestamptz
        FROM jsonb_to_recordset(?::jsonb) AS x(guid text, url text, title text, excerpt text, image text, published_at text)
        WHERE NOT EXISTS (SELECT 1 FROM source_items si WHERE si.source_id = ? AND si.url = x.url AND si.guid <> x.guid)
        ON CONFLICT (source_id, guid) DO UPDATE SET title = EXCLUDED.title, excerpt = EXCLUDED.excerpt, image_url = COALESCE(EXCLUDED.image_url, source_items.image_url)
          WHERE (source_items.title, source_items.excerpt) IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.excerpt)`,
      [id, JSON.stringify(items.map((x) => ({ guid: x.guid, url: x.url, title: x.title, excerpt: x.excerpt, image: x.image, published_at: x.publishedAt }))), id]);
      added = res.changes;
    }
    await db.run(`UPDATE sources SET etag = ?, last_modified = ?, last_fetched_at = now(), last_ok_at = now(), fail_count = 0, last_error = NULL,
      next_fetch_at = now() + (? || ' minutes')::interval WHERE id = ?`,
    [r.etag ? r.etag.slice(0, 300) : null, r.lastModified ? r.lastModified.slice(0, 100) : null, String(FRESH_MIN + Math.floor(Math.random() * 8)), id]);
    await pruneSource(id);
    // Live: tell viewers whose feed includes this source that it has new items (they get the "new posts" pill).
    if (added > 0) db.run('SELECT pg_notify(?, ?)', ['feedessa_events', JSON.stringify({ t: 'items', src: id, n: added })]).catch(() => {});
    log.debug('source.refreshed', { id, items: items.length, added, ms: Date.now() - t0 });
    return { ok: true, added, items: items.length };
  } catch (e) {
    const fails = (s.fail_count || 0) + 1;
    const backoffMin = Math.min(24 * 60, 30 * 2 ** Math.min(fails - 1, 6));
    await db.run(`UPDATE sources SET last_fetched_at = now(), fail_count = ?, last_error = ?, next_fetch_at = now() + (? || ' minutes')::interval WHERE id = ?`,
      [fails, String(e.message || e).slice(0, 300), String(backoffMin), id]).catch(() => {});
    log.warn('source.fetch_failed', { id, err: e.message, fails });
    return { ok: false, error: e.message };
  }
}
async function pruneSource(id) {
  await db.run(`DELETE FROM source_items si WHERE si.source_id = ? AND si.id IN (
      SELECT id FROM source_items WHERE source_id = ? ORDER BY published_at DESC, id DESC OFFSET ?)
    AND NOT EXISTS (SELECT 1 FROM saved_items sv WHERE sv.item_id = si.id)`, [id, id, KEEP_PER_SOURCE]);
}
async function pruneAll() {
  const r = await db.run(`DELETE FROM source_items si WHERE si.published_at < now() - (? || ' days')::interval
    AND NOT EXISTS (SELECT 1 FROM saved_items sv WHERE sv.item_id = si.id)`, [String(KEEP_DAYS)]);
  // user-added sources nobody follows any more are dropped after a week (their items go with them)
  const g = await db.run(`DELETE FROM sources s WHERE s.user_added AND s.created_at < now() - interval '7 days'
    AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.target_type = 'source' AND f.target_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM source_items si JOIN saved_items sv ON sv.item_id = si.id WHERE si.source_id = s.id)`);
  return { items: r.changes, sources: g.changes };
}

// ---------- scheduler ----------
const enqueue = (id, delayMs) => jobs.enqueue('source.refresh', { id }, { dedupeKey: 'src:' + id, maxAttempts: 1, delayMs }).catch(() => null);
let lastPrune = 0;
async function tick() {
  if (DISABLED) return;
  try {
    const hot = await db.all(`SELECT s.id FROM sources s WHERE s.active AND s.next_fetch_at <= now()
        AND (s.last_viewed_at > now() - interval '1 day' OR EXISTS (SELECT 1 FROM follows f WHERE f.target_type = 'source' AND f.target_id = s.id))
      ORDER BY s.next_fetch_at LIMIT 60`);
    const warm = await db.all(`SELECT s.id FROM sources s WHERE s.active AND s.next_fetch_at <= now()
        AND (s.last_fetched_at IS NULL OR s.last_fetched_at < now() - (? || ' hours')::interval)
      ORDER BY s.last_fetched_at NULLS FIRST, s.id LIMIT 25`, [String(WARM_HOURS)]);
    const ids = [...new Set([...hot, ...warm].map((r) => r.id))];
    ids.forEach((id, i) => enqueue(id, i * 1500)); // spread out: never a burst
    if (Date.now() - lastPrune > 6 * 3600e3) { lastPrune = Date.now(); const p = await pruneAll(); if (p.items || p.sources) log.info('sources.pruned', p); }
  } catch (e) { log.warn('sources.tick_failed', { err: e.message }); }
}
let timer = null;
function start() {
  if (timer || DISABLED || process.env.SOURCES_SCHEDULER === '0') return;
  setTimeout(tick, 15e3).unref(); // on wake: refresh soon after boot
  timer = setInterval(tick, TICK_MS); timer.unref();
}
function stop() { if (timer) clearInterval(timer); timer = null; }
jobs.register('source.refresh', async ({ id }) => { await refresh(Number(id)); });

// Stale-while-revalidate for a set of sources a person is looking at. Marks them viewed, queues refreshes for
// stale ones, and - only when nothing at all is cached yet - fetches up to `inline` of them right now (bounded).
async function ensureFresh(ids, { inline = 6, waitMs = 7000 } = {}) {
  if (!ids.length) return { refreshing: false };
  const rows = await db.all(`UPDATE sources s SET last_viewed_at = now() WHERE s.id = ANY(?::int[]) AND s.active
    RETURNING s.id, s.next_fetch_at <= now() AS stale, s.last_fetched_at IS NULL AS never,
      EXISTS (SELECT 1 FROM source_items si WHERE si.source_id = s.id) AS has_items`, [ids]);
  const stale = rows.filter((r) => r.stale);
  if (DISABLED) return { refreshing: false };
  const anyCached = rows.some((r) => r.has_items);
  if (!anyCached) {
    const now = stale.slice(0, inline).map((r) => r.id);
    await Promise.race([Promise.allSettled(now.map((id) => refresh(id, { timeoutMs: waitMs - 500 }))), new Promise((r) => setTimeout(r, waitMs))]);
    stale.slice(inline).forEach((r, i) => enqueue(r.id, i * 1000));
    return { refreshing: stale.length > inline, inlined: now.length > 0 };
  }
  stale.forEach((r, i) => enqueue(r.id, i * 700));
  return { refreshing: stale.length > 0 };
}

// ---------- reads ----------
const SOURCE_COLS = `s.id, s.slug, s.name, s.kind, s.homepage, s.why, s.topics, s.categories, s.tags, s.user_added AS "userAdded", s.last_ok_at AS "lastOkAt"`;
function shapeSource(r) {
  return { id: r.id, slug: r.slug, name: r.name, kind: r.kind, kindLabel: KIND_LABEL[r.kind] || 'Source', homepage: r.homepage, why: r.why,
    topics: r.topics || [], categories: r.categories || [], following: !!r.following, followers: r.followers === undefined ? undefined : Number(r.followers),
    latest: r.latest_title ? { title: r.latest_title, publishedAt: iso(r.latest_at) } : null, userAdded: !!r.userAdded };
}
const iso = (d) => (d instanceof Date ? d.toISOString() : d ? new Date(d).toISOString() : null);
const FOLLOWING = (me) => (me ? `EXISTS (SELECT 1 FROM follows f WHERE f.user_id = ${Number(me)} AND f.target_type = 'source' AND f.target_id = s.id) AS following` : 'false AS following');
const LATEST = `(SELECT si.title FROM source_items si WHERE si.source_id = s.id ORDER BY si.published_at DESC, si.id DESC LIMIT 1) AS latest_title,
  (SELECT si.published_at FROM source_items si WHERE si.source_id = s.id ORDER BY si.published_at DESC, si.id DESC LIMIT 1) AS latest_at`;

// Sources tagged with any of these topic keys (or, for a category, any source in it). Display order is neutral:
// sources that have items first (so the row isn't full of empty cards), then alphabetical. Never by popularity.
async function sourcesFor({ topics = [], category = null, ids = null, me = null, limit = 24 }) {
  const where = ids ? 's.id = ANY(@ids::int[])' : category ? '@cat = ANY(s.categories)' : 's.topics && @topics::text[]';
  const rows = await db.all(`SELECT ${SOURCE_COLS}, ${FOLLOWING(me)}, ${LATEST} FROM sources s WHERE s.active AND ${where}
    ORDER BY (s.last_ok_at IS NULL), lower(s.name) LIMIT @lim`, { ids: ids || [], cat: category || '', topics, lim: limit });
  return rows.map(shapeSource);
}
async function getSource(id, me) {
  const r = await db.get(`SELECT ${SOURCE_COLS}, ${FOLLOWING(me)}, ${LATEST}, (SELECT COUNT(*) FROM follows f WHERE f.target_type = 'source' AND f.target_id = s.id) AS followers
    FROM sources s WHERE s.id = ?`, [id]);
  return r ? shapeSource(r) : null;
}

// Items newest first. Keyset cursor = { t: ISO time, i: item id }.
const ITEM_COLS = `si.id, si.title, si.excerpt, si.url, si.image_url, si.published_at, s.id AS source_id, s.name AS source_name, s.kind AS source_kind, s.homepage AS source_homepage`;
async function itemsFor(sourceIds, { before = null, limit = 20, me = null } = {}) {
  if (!sourceIds.length) return [];
  const rows = await db.all(`SELECT ${ITEM_COLS}, ${me ? `EXISTS (SELECT 1 FROM saved_items sv WHERE sv.user_id = ${Number(me)} AND sv.item_id = si.id)` : 'false'} AS saved
    FROM source_items si JOIN sources s ON s.id = si.source_id
    WHERE si.source_id = ANY(@ids::int[]) AND s.active AND (@bt::timestamptz IS NULL OR (si.published_at, si.id) < (@bt::timestamptz, @bi::bigint))
    ORDER BY si.published_at DESC, si.id DESC LIMIT @lim`, { ids: sourceIds, bt: before ? before.t : null, bi: before ? before.i : 0, lim: limit });
  return rows;
}
function shapeItem(r, { why } = {}) {
  return {
    type: 'item', id: Number(r.id), title: r.title, excerpt: r.excerpt, url: r.url, image: r.image_url || null, publishedAt: iso(r.published_at),
    source: { id: r.source_id, name: r.source_name, kind: r.source_kind, kindLabel: KIND_LABEL[r.source_kind] || 'Source', homepage: r.source_homepage },
    saved: !!r.saved, why: why || [`From ${r.source_name}`],
  };
}

// ---------- user-pasted URLs: find the feed, create (or reuse) a source ----------
async function discover(rawUrl, userId) {
  let input = String(rawUrl || '').trim();
  if (!input) throw new fetcher.FetchError('Paste a website or feed address.', 'bad_url');
  if (!/^https?:\/\//i.test(input)) input = 'https://' + input;
  const start = absUrl(input);
  if (!start) throw new fetcher.FetchError('That is not a valid web address.', 'bad_url');
  const existing = await db.get('SELECT id FROM sources WHERE feed_url = ? OR homepage = ? OR homepage = ? ORDER BY user_added LIMIT 1', [start, start, start.replace(/\/$/, '')]);
  if (existing) return { id: existing.id, created: false };
  const yt = /^https:\/\/(www\.)?youtube\.com\/channel\/(UC[\w-]{22})/.exec(start);
  const candidates = yt ? [{ url: `https://www.youtube.com/feeds/videos.xml?channel_id=${yt[2]}` }] : [{ url: start }];
  let page = null; let feed = null; let feedUrl = null; let homepage = start;
  for (let round = 0; round < 2 && !feed; round++) {
    for (const c of candidates.splice(0)) {
      let r;
      try { r = await fetcher.get(c.url, { timeoutMs: 10000 }); } catch (e) { if (round === 0 && !yt) throw e; continue; }
      try { feed = parseFeed(r.text, { base: r.url }); feedUrl = r.url; break; } catch {
        if (round === 0) { page = r; const found = discoverFeeds(r.text, r.url); candidates.push(...found.slice(0, 3)); if (!found.length) candidates.push({ url: new URL('/feed', r.url).toString() }, { url: new URL('/rss', r.url).toString() }); }
      }
    }
  }
  if (!feed) throw new fetcher.FetchError('I couldn’t find a public RSS or Atom feed on that site.', 'no_feed');
  if (!feed.items.length) throw new fetcher.FetchError('That feed has no dated posts to show.', 'empty');
  homepage = feed.link || (page && page.url) || homepage;
  const dup = await db.get('SELECT id FROM sources WHERE feed_url = ?', [feedUrl]);
  if (dup) return { id: dup.id, created: false };
  const name = cap(plain(feed.title || new URL(homepage).hostname.replace(/^www\./, '')), 80) || new URL(homepage).hostname;
  const host = new URL(homepage).hostname.replace(/^www\./, '');
  const slug = ('u-' + host.replace(/[^a-z0-9]+/gi, '-') + '-' + Math.random().toString(36).slice(2, 7)).toLowerCase().slice(0, 60);
  const id = await db.insert(`INSERT INTO sources (slug, name, kind, homepage, feed_url, why, user_added, added_by, active)
    VALUES (?, ?, ?, ?, ?, ?, true, ?, true) ON CONFLICT (feed_url) DO UPDATE SET active = true`,
  [slug, name, yt ? 'video' : 'blog', homepage, feedUrl, `Added by URL from ${host}.`, userId || null]);
  await refresh(id);
  return { id, created: true };
}

module.exports = { seedCatalog, refresh, ensureFresh, tick, start, stop, pruneAll, sourcesFor, getSource, itemsFor, shapeItem, shapeSource, discover, ITEM_COLS, KIND_LABEL, CATALOG };
