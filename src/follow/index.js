// "Followed means on your feed": the one place that knows what every follow type brings into the home feed,
// beyond the post branches in lib.js (feedIdsSql). Here:
//   feedSources(me, pp)   which public sources' items reach the feed, and the true "why" for each
//                         - a source you follow                              ("You follow The Verge")
//                         - a topic you follow -> catalog sources tagged with that topic
//                         - a whole category you follow -> every catalog source in that category
//                         honouring Feed Control (sources toggle, subjects/categories toggles, hidden topics)
//   afterFollow(me, ts)   right after a tap: fetch the new sources now (bounded) instead of in 20 minutes, and
//                         say what is on the feed now (and whether Feed Control is hiding it)
//   opens                 what a person keeps opening without following (for Becka's one-tap nudge)
// Nothing in this file ever writes a follow on its own; follows are written only by the routes, on a tap.
const { db } = require('../db');
const kb = require('../knowledge');
const S = require('../sources');
const CATEGORIES = require('../categories');
const log = require('../log');

const CAT_NAME = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c.name]));
// A followed subject row -> the knowledge-base topic it stands for (Beck creates subjects from topics by slug/name).
function topicOfSubject(cat, slug, name) {
  return kb.topic(`${cat}/${slug}`) || kb.topicsIn(cat).find((t) => t.name.toLowerCase() === String(name || '').toLowerCase()) || null;
}

async function followedTopics(me) {
  const rows = await db.all(`SELECT s.id, s.slug, s.name, c.slug AS cat, c.id AS cat_id FROM follows f JOIN interests s ON s.id = f.target_id AND s.kind = 'subject'
    JOIN interests c ON c.id = s.parent_id WHERE f.user_id = ? AND f.target_type = 'subject'`, [me]);
  return rows.map((r) => ({ ...r, topic: topicOfSubject(r.cat, r.slug, r.name) }));
}

// Map sourceId -> { name, why: [..], via: [{type,id}] }. pp = prefParams(me) (null = ignore Feed Control).
async function feedSources(me, pp = null) {
  const out = new Map();
  if (pp && pp.src_sources === false) return out;
  const [direct, subs, cats, hidden] = await Promise.all([
    db.all("SELECT s.id, s.name FROM follows f JOIN sources s ON s.id = f.target_id AND s.active WHERE f.user_id = ? AND f.target_type = 'source'", [me]),
    !pp || pp.src_subjects ? followedTopics(me) : [],
    !pp || pp.src_categories ? db.all("SELECT i.id, i.slug, i.name FROM follows f JOIN interests i ON i.id = f.target_id AND i.kind = 'category' WHERE f.user_id = ? AND f.target_type = 'category'", [me]) : [],
    pp ? db.all('SELECT target_type AS t, target_id AS id FROM hidden_topics WHERE user_id = ?', [me]) : [],
  ]);
  const hidSub = new Set(hidden.filter((x) => x.t === 'subject').map((x) => x.id));
  const hidCat = new Set(hidden.filter((x) => x.t === 'category').map((x) => x.id));
  const add = (id, name, why, via) => { const e = out.get(id) || { name, why: [], via: [] }; if (!e.why.includes(why)) e.why.push(why); e.via.push(via); out.set(id, e); };
  for (const s of direct) add(s.id, s.name, `You follow ${s.name}`, { type: 'source', id: s.id });
  const topics = subs.filter((s) => s.topic && !hidSub.has(s.id) && !hidCat.has(s.cat_id));
  const catList = cats.filter((c) => !hidCat.has(c.id));
  if (topics.length || catList.length) {
    const rows = await db.all('SELECT id, name, topics, categories FROM sources WHERE active AND (topics && ?::text[] OR categories && ?::text[]) ORDER BY id',
      [topics.map((t) => t.topic.key), catList.map((c) => c.slug)]);
    for (const r of rows) {
      for (const t of topics) if (r.topics.includes(t.topic.key)) add(r.id, r.name, `You follow the subject “${t.name}” · ${r.name} covers it`, { type: 'subject', id: t.id });
      for (const c of catList) if (r.categories.includes(c.slug)) add(r.id, r.name, `You follow the whole category “${c.name}” · ${r.name} is a source in it`, { type: 'category', id: c.id });
    }
  }
  return out;
}

// Sources a single follow brings in (for the immediate fetch and the confirmation).
async function sourcesOf(type, id) {
  if (type === 'source') return (await db.all('SELECT id FROM sources WHERE id = ? AND active', [id])).map((r) => r.id);
  if (type === 'subject') {
    const s = await db.get("SELECT s.slug, s.name, c.slug AS cat FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.id = ? AND s.kind = 'subject'", [id]);
    const t = s && topicOfSubject(s.cat, s.slug, s.name);
    return t ? (await db.all('SELECT id FROM sources WHERE active AND ? = ANY(topics) ORDER BY id', [t.key])).map((r) => r.id) : [];
  }
  if (type === 'category') {
    const c = await db.get("SELECT slug FROM interests WHERE id = ? AND kind = 'category'", [id]);
    return c ? (await db.all('SELECT id FROM sources WHERE active AND ? = ANY(categories) ORDER BY id', [c.slug])).map((r) => r.id) : [];
  }
  return [];
}

// Fetch now, bounded: the never-fetched/stale ones first, a few inline (so the feed has them on the next read),
// the rest queued. Never blocks longer than waitMs.
async function fetchNow(ids, { inline = 4, waitMs = 6500 } = {}) {
  if (!ids.length) return { fetched: 0, queued: 0 };
  const rows = await db.all(`SELECT s.id, s.last_fetched_at IS NULL AS never, s.next_fetch_at <= now() AS stale,
      EXISTS (SELECT 1 FROM source_items si WHERE si.source_id = s.id) AS has_items
    FROM sources s WHERE s.id = ANY(?::int[]) AND s.active`, [ids]);
  await db.run('UPDATE sources SET last_viewed_at = now() WHERE id = ANY(?::int[])', [ids]).catch(() => {}); // keeps them on the fast refresh lane
  const need = rows.filter((r) => !r.has_items || r.stale).sort((a, b) => Number(b.has_items === false) - Number(a.has_items === false) || a.id - b.id);
  const now = need.slice(0, inline).map((r) => r.id);
  await Promise.race([Promise.allSettled(now.map((id) => S.refresh(id, { timeoutMs: waitMs - 500 }))), new Promise((r) => setTimeout(r, waitMs))]);
  const later = need.slice(inline);
  if (later.length) S.ensureFresh(later.map((r) => r.id), { inline: 0 }).catch(() => {});
  return { fetched: now.length, queued: later.length };
}

const TOGGLE = { user: 'src_users', subject: 'src_subjects', product: 'src_subjects', community: 'src_communities', category: 'src_categories', center: 'src_centers', source: 'src_sources' };
const TOGGLE_LABEL = { src_users: 'Creators & publishers', src_subjects: 'Subjects', src_communities: 'Communities', src_categories: 'Whole categories', src_centers: 'Places', src_sources: 'Public sources' };
async function nameOf(type, id) {
  const q = {
    user: 'SELECT display_name AS n FROM users WHERE id = ?', subject: "SELECT name AS n FROM interests WHERE id = ? AND kind = 'subject'", category: "SELECT name AS n FROM interests WHERE id = ? AND kind = 'category'",
    community: 'SELECT name AS n FROM communities WHERE id = ?', center: 'SELECT name AS n FROM centers WHERE id = ?', source: 'SELECT name AS n FROM sources WHERE id = ?', product: 'SELECT name AS n FROM products WHERE id = ?',
  }[type];
  const r = q && await db.get(q, [id]);
  return r ? r.n : null;
}
// How many of a followed thing's posts the feed can show right now (bounded counts, newest 200).
async function postsOf(type, id) {
  const col = { user: 'user_id', subject: 'subject_id', category: 'category_id', community: 'community_id', product: 'product_id' }[type];
  if (col) return Number((await db.get(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM posts p WHERE p.${col} = ? AND p.audience IS NULL LIMIT 200) x`, [id])).n);
  if (type === 'center') {
    return Number((await db.get(`WITH RECURSIVE sub(id) AS (SELECT CAST(? AS INTEGER) UNION ALL SELECT c.id FROM centers c JOIN sub ON c.parent_id = sub.id)
      SELECT COUNT(*) AS n FROM (SELECT 1 FROM posts p WHERE p.center_id IN (SELECT id FROM sub) LIMIT 200) x`, [id])).n);
  }
  return 0;
}

// After one or more follows (already written): fetch their sources now and describe what's on the feed.
async function afterFollow(me, targets, { prefParams } = {}) {
  const pp = prefParams ? await prefParams(me) : null;
  const srcIds = [...new Set((await Promise.all(targets.map((t) => sourcesOf(t.type, t.id)))).flat())];
  let fetched = { fetched: 0, queued: 0 };
  try { fetched = await fetchNow(srcIds); } catch (e) { log.warn('follow.fetch_now_failed', { err: e.message }); }
  let items = 0;
  if (srcIds.length) items = Number((await db.get('SELECT COUNT(*) AS n FROM source_items si JOIN sources s ON s.id = si.source_id AND s.active WHERE si.source_id = ANY(?::int[])', [srcIds])).n);
  let posts = 0;
  for (const t of targets.slice(0, 12)) posts += await postsOf(t.type, t.id);
  const first = targets[0];
  const label = targets.length === 1 && first ? await nameOf(first.type, first.id) : null;
  const off = new Set();
  if (pp) {
    for (const t of targets) { const k = TOGGLE[t.type]; if (k && pp[k] === false) off.add(k); }
    if (srcIds.length && pp.src_sources === false) off.add('src_sources');
  }
  return {
    label, posts, items, sources: srcIds.length, fetchedNow: fetched.fetched, refreshing: fetched.queued > 0,
    sourcesOff: off.has('src_sources'), hiddenBy: [...off].map((k) => ({ key: k.replace(/^src_/, ''), label: TOGGLE_LABEL[k] })),
  };
}

// ---------- opens ("you keep opening X") ----------
const OPEN_ROUTES = [
  [/^\/beck\/topic\/([a-z0-9-]+)\/([a-z0-9-]+)$/, (m) => (kb.topic(`${m[1]}/${m[2]}`) ? `topic:${m[1]}/${m[2]}` : null)],
  [/^\/categories\/([a-z0-9-]+)$/, (m) => (CAT_NAME[m[1]] ? `category:${m[1]}` : null)],
  [/^\/sources\/([1-9][0-9]{0,8})$/, (m) => `source:${m[1]}`],
  [/^\/centers\/([1-9][0-9]{0,8})$/, (m) => `center:${m[1]}`],
  [/^\/places\/([1-9][0-9]{0,8})$/, (m) => `center:${m[1]}`],
  [/^\/communities\/([1-9][0-9]{0,8})$/, (m) => `community:${m[1]}`],
  [/^\/users\/([A-Za-z0-9_.-]{2,40})$/, (m) => (m[1] === 'lookup' ? null : `user:${m[1].toLowerCase()}`)],
  [/^\/products\/([A-Za-z0-9-]{1,120})$/, (m) => (m[1] === 'lookup' ? null : `product:${m[1]}`)],
];
const PAGING = ['before', 'cursor', 'captures'];
function refFor(req) {
  if (req.method !== 'GET' || !req.user) return null;
  if (PAGING.some((k) => req.query && req.query[k] !== undefined)) return null; // scrolling further isn't another open
  for (const [re, fn] of OPEN_ROUTES) { const m = req.path.match(re); if (m) return fn(m); }
  return null;
}
// One open per thing per few minutes (reloads and back/forward don't count again).
const DEDUPE_MIN = Number(process.env.FOLLOW_OPEN_DEDUPE_MIN ?? 3);
async function recordOpen(userId, ref) {
  await db.run(`INSERT INTO follow_opens (user_id, ref, day, n, last_at) VALUES (?, ?, (now() AT TIME ZONE 'America/New_York')::date, 1, now())
    ON CONFLICT (user_id, ref, day) DO UPDATE SET n = follow_opens.n + 1, last_at = now() WHERE follow_opens.last_at < now() - (? || ' minutes')::interval`, [userId, ref, String(DEDUPE_MIN)]);
}
function openMiddleware() {
  return (req, res, next) => {
    const ref = refFor(req);
    if (ref) res.on('finish', () => { if (res.statusCode === 200) recordOpen(req.user.id, ref).catch((e) => log.warn('follow.open_failed', { err: e.message })); });
    next();
  };
}
async function pruneOpens() { return db.run("DELETE FROM follow_opens WHERE day < (now() - interval '30 days')::date"); }

const OPEN_MIN = Number(process.env.FOLLOW_NUDGE_OPENS) || 3;
const OPEN_DAYS = Number(process.env.FOLLOW_NUDGE_DAYS) || 14;
// Resolve a ref to something followable (or null if it no longer exists).
async function resolveRef(me, ref) {
  const i = ref.indexOf(':'); const kind = ref.slice(0, i); const key = ref.slice(i + 1);
  if (kind === 'topic') {
    const t = kb.topic(key); if (!t) return null;
    const sub = await db.get(`SELECT s.id FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.kind = 'subject' AND c.slug = ? AND (s.slug = ? OR lower(s.name) = lower(?))`, [t.category, t.slug, t.name]);
    const following = !!(sub && await db.get("SELECT 1 AS x FROM follows WHERE user_id = ? AND target_type = 'subject' AND target_id = ?", [me, sub.id]));
    return { ref, kind: 'topic', name: t.name, href: `#/topic/${t.key}`, follow: { topic: t.key }, following };
  }
  let row = null; let type = kind; let href = '';
  if (kind === 'category') { row = await db.get("SELECT id, name, slug FROM interests WHERE kind = 'category' AND slug = ?", [key]); href = row && '#/cat/' + row.slug; }
  else if (kind === 'source') { row = await db.get('SELECT id, name FROM sources WHERE id = ? AND active', [Number(key)]); href = row && '#/source/' + row.id; }
  else if (kind === 'center') { row = await db.get('SELECT id, name FROM centers WHERE id = ?', [Number(key)]); href = row && '#/center/' + row.id; }
  else if (kind === 'community') { row = await db.get('SELECT id, name FROM communities WHERE id = ?', [Number(key)]); href = row && '#/c/' + row.id; }
  else if (kind === 'user') { row = await db.get("SELECT id, display_name AS name, username FROM users WHERE lower(username) = ? AND standing <> 'banned' AND onboarded", [key]); href = row && '#/u/' + row.username; if (row && row.id === me) return null; }
  else if (kind === 'product') { row = /^\d+$/.test(key) ? await db.get('SELECT id, name, slug FROM products WHERE id = ?', [Number(key)]) : await db.get('SELECT id, name, slug FROM products WHERE slug = ? OR barcode = ?', [key, key.slice(0, 14)]); href = row && '#/product/' + (row.slug || row.id); }
  else return null;
  if (!row) return null;
  if (type === 'user' && await db.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', [me, row.id, row.id, me])) return null;
  const following = !!(await db.get('SELECT 1 AS x FROM follows WHERE user_id = ? AND target_type = ? AND target_id = ?', [me, type, row.id]));
  return { ref, kind, name: row.name, href, follow: { type, id: row.id }, following };
}
const KIND_WORD = { topic: 'topic', category: 'interest', source: 'source', center: 'place', community: 'community', user: 'person', product: 'product' };
// Becka's "you keep opening X" nudges: opened OPEN_MIN+ times in OPEN_DAYS days, not followed, not dismissed.
async function nudges(me, { ref = null, limit = 3 } = {}) {
  const rows = await db.all(`SELECT o.ref, SUM(o.n)::int AS opens, COUNT(*)::int AS days FROM follow_opens o
    WHERE o.user_id = @me AND o.day >= (now() AT TIME ZONE 'America/New_York')::date - @days::int AND (@ref::text IS NULL OR o.ref = @ref)
      AND NOT EXISTS (SELECT 1 FROM becka_dismissals d WHERE d.user_id = @me AND d.key = 'becka:open:' || o.ref)
    GROUP BY o.ref HAVING SUM(o.n) >= @min ORDER BY MAX(o.last_at) DESC LIMIT 20`, { me, days: OPEN_DAYS - 1, ref, min: OPEN_MIN });
  const out = [];
  for (const r of rows) {
    const x = await resolveRef(me, r.ref);
    if (!x || x.following) continue;
    out.push({ ...x, opens: r.opens, key: 'becka:open:' + r.ref, kindWord: KIND_WORD[x.kind] || x.kind,
      line: `You keep opening ${x.name} — follow it?`, reason: `You opened it ${r.opens} times in the last ${OPEN_DAYS} days without following it.` });
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { feedSources, followedTopics, topicOfSubject, sourcesOf, fetchNow, afterFollow, openMiddleware, recordOpen, refFor, nudges, resolveRef, pruneOpens, nameOf, OPEN_MIN, OPEN_DAYS, CAT_NAME };
