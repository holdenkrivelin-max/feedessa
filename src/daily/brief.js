// "Since you were last here": a short, honest summary built ONLY from what the person follows.
// Counts per followed source (person, subject, community, place, whole category, public source) plus the newest
// few items. Ordered newest-first by each group's latest item - never ranked by engagement.
const { db, MAX_ID, prefParams, feedIdsSql, POST_SELECT, feedPrefs } = require('../lib');
const { hasTable } = require('./core');

const VISIT_GAP_MIN = 30;     // a new visit starts after this many idle minutes
const MAX_LOOKBACK_DAYS = 14; // the brief never reaches further back than this
const POST_CAP = 300;

// Moves the visit window forward and returns { since, firstVisit }.
// visit_since = when the previous visit ended (the person's last-seen point).
async function touchVisit(uid, tz) {
  const r = await db.get(`INSERT INTO user_daily (user_id, tz, last_active_at, visit_since) VALUES (@me, @tz, now(), NULL)
    ON CONFLICT (user_id) DO UPDATE SET
      visit_since = CASE WHEN user_daily.last_active_at IS NOT NULL AND now() - user_daily.last_active_at > make_interval(mins => @gap)
        THEN user_daily.last_active_at ELSE user_daily.visit_since END,
      last_active_at = now(), updated_at = now()
    RETURNING visit_since, (xmax = 0) AS inserted`, { me: uid, tz, gap: VISIT_GAP_MIN });
  return r;
}

const titleOf = (p) => {
  const body = String(p.body || '').replace(/\s+/g, ' ').trim();
  if (body) return body.length > 110 ? body.slice(0, 108) + '…' : body;
  if (p.kind === 'link' && p.link_url) { try { return new URL(p.link_url).hostname.replace(/^www\./, ''); } catch { return 'A link'; } }
  return p.kind === 'image' ? (p.place_name ? `A photo at ${p.place_name}` : 'A photo') : p.kind === 'video' ? 'A video' : 'A post';
};

// Which followed thing brought this post in (first match wins, most specific first).
function groupOf(r) {
  if (r.via_user) return { key: 'user:' + r.user_id, type: 'person', name: r.display_name, sub: '@' + r.username, href: '#/u/' + r.username };
  if (r.via_subject) return { key: 'subject:' + r.subject_id, type: 'subject', name: r.subject_name, sub: r.category_name, href: '#/cat/' + r.category_slug };
  if (r.via_community) return { key: 'community:' + r.community_id, type: 'community', name: r.community_name, sub: 'Community', href: '#/c/' + r.community_id };
  if (r.via_center) return { key: 'center:' + r.center_id, type: 'place', name: r.center_name, sub: 'Place', href: '#/center/' + r.center_id };
  if (r.via_category) return { key: 'category:' + r.category_id, type: 'topic', name: r.category_name, sub: 'Whole category', href: '#/cat/' + r.category_slug };
  return null;
}

async function buildBrief(uid, sinceIso) {
  const pp = await prefParams(uid);
  const rows = await db.all(`${feedIdsSql('prefs')} ${POST_SELECT} WHERE p.id IN (SELECT id FROM top) AND p.created_at > @since AND p.user_id <> @me ORDER BY p.id DESC`,
    { ...pp, before: MAX_ID, after: 0, lim: POST_CAP, since: sinceIso });
  const groups = new Map();
  const add = (g, at, n = 1) => {
    const cur = groups.get(g.key);
    if (cur) { cur.count += n; if (at > cur.newestAt) cur.newestAt = at; } else groups.set(g.key, { ...g, count: n, newestAt: at });
  };
  const newest = [];
  for (const r of rows) {
    const g = groupOf(r);
    if (!g) continue;
    add(g, r.created_at);
    if (newest.length < 6) newest.push({ kind: 'post', id: r.id, title: titleOf(r), by: r.display_name, via: g.name, at: r.created_at, href: '#/post/' + r.id });
  }
  let itemCount = 0;
  // Public sources the person follows (when that feature is installed and switched on in Feed Control).
  const fp = await feedPrefs(uid);
  if (fp.src_sources !== false && await hasTable('source_items') && await hasTable('sources')) {
    const srcs = await db.all(`SELECT s.id, s.name, s.homepage, COUNT(i.id)::int AS n, MAX(i.published_at) AS newest
      FROM follows f JOIN sources s ON s.id = f.target_id AND s.active
      JOIN source_items i ON i.source_id = s.id AND i.published_at > @since AND i.published_at <= now()
      WHERE f.user_id = @me AND f.target_type = 'source' GROUP BY s.id, s.name, s.homepage`, { me: uid, since: sinceIso });
    const items = srcs.length ? await db.all(`SELECT i.id, i.title, i.url, i.published_at, s.name AS source_name
      FROM follows f JOIN sources s ON s.id = f.target_id AND s.active
      JOIN source_items i ON i.source_id = s.id AND i.published_at > @since AND i.published_at <= now()
      WHERE f.user_id = @me AND f.target_type = 'source' ORDER BY i.published_at DESC, i.id DESC LIMIT 6`, { me: uid, since: sinceIso }) : [];
    for (const s of srcs) { add({ key: 'source:' + s.id, type: 'source', name: s.name, sub: 'Source', href: s.homepage, external: true }, new Date(s.newest).toISOString(), s.n); itemCount += s.n; }
    for (const i of items) newest.push({ kind: 'item', id: Number(i.id), title: i.title, by: i.source_name, via: i.source_name, at: new Date(i.published_at).toISOString(), href: i.url, external: true });
  }
  newest.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const list = [...groups.values()].sort((a, b) => (a.newestAt < b.newestAt ? 1 : a.newestAt > b.newestAt ? -1 : 0));
  return {
    total: rows.length + itemCount, posts: rows.length, items: itemCount, capped: rows.length >= POST_CAP,
    groups: list.slice(0, 8).map(({ key, ...g }) => g), moreGroups: Math.max(0, list.length - 8),
    newest: newest.slice(0, 3),
  };
}

module.exports = { touchVisit, buildBrief, VISIT_GAP_MIN, MAX_LOOKBACK_DAYS };
