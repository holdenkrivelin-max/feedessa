const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { db, nowIso } = require('./db');
const storage = require('./storage');

const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60);
const cleanName = (s) => String(s || '').trim().replace(/\s+/g, ' ');
const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name, bio: u.bio, accountType: u.account_type, founderNo: u.founder_no || undefined, avatar: require('./profilekit/avatars').avatarOf(u) });
const likeEsc = (s) => s.replace(/[\\%_]/g, (m) => '\\' + m);
// Strict: only canonical positive int32 strings/numbers ("12abc" used to parse as 12).
const intParam = (v) => { const s = String(v ?? '').trim(); if (!/^[1-9][0-9]{0,9}$/.test(s)) return 0; const n = Number(s); return n < 2147483647 ? n : 0; };
const MAX_ID = 2147483647;

// ---------- prefs ----------
// Read first; only insert the defaults row the first time (every feed read used to attempt a write).
async function feedPrefs(uid) {
  const row = await db.get('SELECT * FROM feed_prefs WHERE user_id = ?', [uid]);
  if (row) return row;
  await db.run('INSERT OR IGNORE INTO feed_prefs (user_id) VALUES (?)', [uid]);
  return db.get('SELECT * FROM feed_prefs WHERE user_id = ?', [uid]);
}
async function notifPrefs(uid) {
  const row = await db.get('SELECT * FROM notification_prefs WHERE user_id = ?', [uid]);
  if (row) return row;
  await db.run('INSERT OR IGNORE INTO notification_prefs (user_id) VALUES (?)', [uid]);
  return db.get('SELECT * FROM notification_prefs WHERE user_id = ?', [uid]);
}
async function notify(userId, type, actorId, postId = null) {
  if (userId === actorId) return;
  const p = await notifPrefs(userId);
  if (!p['on_' + type]) return;
  // Check-then-insert under a per (recipient, actor, type) transaction lock: parallel like/unlike/like or
  // double-tapped follows used to slip duplicate notifications past the dedupe check.
  await db.tx(async (t) => {
    await t.get('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', [`notify:${type}:${userId}:${actorId}`]);
    if (type === 'like' && await t.get("SELECT 1 AS x FROM notifications WHERE user_id=? AND type='like' AND actor_id=? AND post_id=?", [userId, actorId, postId])) return;
    if (type === 'follow' && await t.get("SELECT 1 AS x FROM notifications WHERE user_id=? AND type='follow' AND actor_id=? AND read_at IS NULL", [userId, actorId])) return;
    await t.run('INSERT INTO notifications (user_id, type, actor_id, post_id) VALUES (?,?,?,?)', [userId, type, actorId, postId]);
  });
}

// ---------- visibility (the follow rule) ----------
// A post reaches a viewer's home feed / expansion threads ONLY through: their own posts, a followed
// creator/publisher, a followed subject, a followed community, a followed whole category, a followed product
// (Digital Tag), or a followed place. A claimed place's own updates/offers (audience='place') reach ONLY that
// place's followers.
const VISIBLE_SQL = `(
  p.user_id = @me
  OR (p.product_id IS NOT NULL AND p.audience IS NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='product' AND f.target_id = p.product_id))
  OR (p.audience IS NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='user' AND f.target_id = p.user_id))
  OR (p.audience IS NULL AND p.subject_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='subject' AND f.target_id = p.subject_id))
  OR (p.audience IS NULL AND p.community_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='community' AND f.target_id = p.community_id))
  OR (p.audience IS NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = p.category_id))
  OR (p.center_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='center' AND f.target_id IN (
      SELECT p.center_id
      UNION SELECT parent_id FROM centers WHERE id = p.center_id AND parent_id IS NOT NULL
      UNION SELECT c2.parent_id FROM centers c1 JOIN centers c2 ON c2.id = c1.parent_id WHERE c1.id = p.center_id AND c2.parent_id IS NOT NULL
    )
  ))
)`;
// Same, honoring the viewer's Feed Control (source toggles, post types, hidden topics). Home feed only.
const PREFS_SQL = `(
  (
    (p.user_id = @me AND @src_own)
    OR (@src_users AND p.audience IS NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='user' AND f.target_id = p.user_id))
    OR (@src_subjects AND p.audience IS NULL AND p.subject_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='subject' AND f.target_id = p.subject_id))
    OR (@src_subjects AND p.audience IS NULL AND p.product_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='product' AND f.target_id = p.product_id))
    OR (@src_communities AND p.audience IS NULL AND p.community_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='community' AND f.target_id = p.community_id))
    OR (@src_categories AND p.audience IS NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = p.category_id))
    OR (@src_centers AND (p.center_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='center' AND f.target_id IN (
      SELECT p.center_id
      UNION SELECT parent_id FROM centers WHERE id = p.center_id AND parent_id IS NOT NULL
      UNION SELECT c2.parent_id FROM centers c1 JOIN centers c2 ON c2.id = c1.parent_id WHERE c1.id = p.center_id AND c2.parent_id IS NOT NULL
    )
  )))
  )
  AND ((p.kind='text' AND @show_text) OR (p.kind='image' AND @show_image) OR (p.kind='video' AND @show_video) OR (p.kind='link' AND @show_link))
  AND (p.user_id = @me OR NOT EXISTS (SELECT 1 FROM hidden_topics h WHERE h.user_id=@me AND (
        (h.target_type='subject' AND h.target_id = p.subject_id) OR (h.target_type='category' AND h.target_id = p.category_id))))
)`;
async function prefParams(uid) {
  const p = await feedPrefs(uid);
  return { me: uid, src_own: p.src_own, src_users: p.src_users, src_subjects: p.src_subjects, src_communities: p.src_communities, src_categories: p.src_categories, src_centers: p.src_centers, show_text: p.show_text, show_image: p.show_image, show_video: p.show_video, show_link: p.show_link, src_sources: p.src_sources !== false };
}

// Explicit column list (never p.*: keeps the search tsvector and future wide columns off the wire).
const POST_COLS = `p.id, p.user_id, p.kind, p.body, p.media_path, p.media_type, p.media_variants, p.link_url, p.category_id, p.subject_id,
  p.community_id, p.is_capture, p.place_name, p.place_lat, p.place_lng, p.place_type, p.center_id, p.created_at, p.like_count, p.comment_count, p.product_id, p.audience, p.place_post_kind`;
const POST_SELECT = `
  SELECT ${POST_COLS}, u.username, u.display_name, u.account_type, u.founder_no, ${require('./profilekit/avatars').avatarCols('u')},
    c.name AS category_name, c.slug AS category_slug, s.name AS subject_name, co.name AS community_name,
    ce.name AS center_name, ce.parent_id AS center_parent_id,
    EXISTS(SELECT 1 FROM likes l WHERE l.user_id = @me AND l.post_id = p.id) AS liked,
    EXISTS(SELECT 1 FROM saved_posts sp WHERE sp.user_id = @me AND sp.post_id = p.id) AS saved,
    (p.user_id = @me) AS own,
    (p.audience IS NULL AND EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='user' AND f.target_id = p.user_id)) AS via_user,
    (p.product_id IS NOT NULL AND p.audience IS NULL AND EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='product' AND f.target_id = p.product_id)) AS via_product,
    pr.name AS product_name, pr.brand AS product_brand, pr.image_url AS product_image, pr.barcode AS product_barcode, pr.slug AS product_slug, pt.id AS tag_id, pt.precision AS tag_precision,
    (p.audience IS NULL AND p.subject_id IS NOT NULL AND EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='subject' AND f.target_id = p.subject_id)) AS via_subject,
    (p.audience IS NULL AND p.community_id IS NOT NULL AND EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='community' AND f.target_id = p.community_id)) AS via_community,
    (p.audience IS NULL AND EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = p.category_id)) AS via_category,
    (p.center_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='center' AND f.target_id IN (
      SELECT p.center_id UNION SELECT parent_id FROM centers WHERE id = p.center_id AND parent_id IS NOT NULL
      UNION SELECT c2.parent_id FROM centers c1 JOIN centers c2 ON c2.id = c1.parent_id WHERE c1.id = p.center_id AND c2.parent_id IS NOT NULL
    ))) AS via_center
  FROM posts p JOIN users u ON u.id = p.user_id
    -- safety: banned accounts' posts disappear; people who blocked each other never see each other's posts
    AND (p.user_id = @me OR (u.standing <> 'banned' AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = @me AND b.blocked_id = p.user_id) OR (b.blocker_id = p.user_id AND b.blocked_id = @me))))
  JOIN interests c ON c.id = p.category_id
  LEFT JOIN interests s ON s.id = p.subject_id
  LEFT JOIN communities co ON co.id = p.community_id
  LEFT JOIN centers ce ON ce.id = p.center_id
  LEFT JOIN products pr ON pr.id = p.product_id
  LEFT JOIN product_tags pt ON pt.post_id = p.id`;

// ---------- the home feed query (fan-out on read, bounded) ----------
// Instead of scanning every post and testing the follow rule row by row, take the newest `lim` post ids
// from EACH followed source through its own index (posts(user_id,id), (subject_id,id), (community_id,id),
// (category_id,id), (center_id,id)) with a LATERAL top-N, then merge. Cost is O(sources x page size),
// independent of how many posts exist. Exactly the same sources as VISIBLE_SQL; still newest-first only.
//   mode 'prefs' -> honours Feed Control (source toggles, post types, hidden topics)
//   mode 'all'   -> every followed source, no filters (used to count what Feed Control hides)
function feedIdsSql(mode = 'prefs') {
  const P = mode === 'prefs';
  const FILT = P ? `AND ((p.kind='text' AND @show_text) OR (p.kind='image' AND @show_image) OR (p.kind='video' AND @show_video) OR (p.kind='link' AND @show_link))
      AND (p.user_id = @me OR NOT EXISTS (SELECT 1 FROM hidden_topics h WHERE h.user_id=@me AND (
        (h.target_type='subject' AND h.target_id = p.subject_id) OR (h.target_type='category' AND h.target_id = p.category_id))))` : '';
  const g = (flag) => (P ? `@${flag}` : 'true');
  // Muted people never reach the home feed (blocks and bans are enforced in POST_SELECT as well).
  const RANGE = `p.id < @before AND p.id > @after AND (p.user_id = @me OR NOT EXISTS (SELECT 1 FROM user_mutes m WHERE m.user_id = @me AND m.muted_id = p.user_id))`;
  // aud: a place's own updates/offers (audience='place') only travel through the place branch.
  const lat = (col, from, flag, extra = '', aud = 'AND p.audience IS NULL') => `(SELECT q.id FROM ${from}, LATERAL (SELECT p.id FROM posts p WHERE p.${col} = src.id ${aud} AND ${RANGE} ${FILT} ORDER BY p.id DESC LIMIT @lim) q WHERE ${g(flag)} ${extra})`;
  return `WITH fl AS (SELECT target_type, target_id FROM follows WHERE user_id = @me),
  cen AS (
    SELECT target_id AS id FROM fl WHERE target_type = 'center'
    UNION SELECT c1.id FROM centers c1 JOIN fl ON fl.target_type = 'center' AND c1.parent_id = fl.target_id
    UNION SELECT c2.id FROM centers c2 JOIN centers c1 ON c2.parent_id = c1.id JOIN fl ON fl.target_type = 'center' AND c1.parent_id = fl.target_id
  ),
  cand AS (
    (SELECT p.id FROM posts p WHERE ${g('src_own')} AND p.user_id = @me AND ${RANGE} ${FILT} ORDER BY p.id DESC LIMIT @lim)
    UNION ALL ${lat('user_id', "(SELECT target_id AS id FROM fl WHERE target_type = 'user') src", 'src_users')}
    UNION ALL ${lat('subject_id', "(SELECT target_id AS id FROM fl WHERE target_type = 'subject') src", 'src_subjects')}
    UNION ALL ${lat('community_id', "(SELECT target_id AS id FROM fl WHERE target_type = 'community') src", 'src_communities')}
    UNION ALL ${lat('category_id', "(SELECT target_id AS id FROM fl WHERE target_type = 'category') src", 'src_categories')}
    UNION ALL ${lat('product_id', "(SELECT target_id AS id FROM fl WHERE target_type = 'product') src", 'src_subjects')}
    UNION ALL ${lat('center_id', 'cen src', 'src_centers', '', '')}
  ),
  top AS (SELECT DISTINCT id FROM cand ORDER BY id DESC LIMIT @lim)`;
}
const FEED_SQL = `${feedIdsSql('prefs')} ${POST_SELECT} WHERE p.id IN (SELECT id FROM top) ORDER BY p.id DESC`;

// ---------- post search (newest-first, never ranked) ----------
// Each way a post can match is its own index-backed branch with its own top-N, merged afterwards.
// (One big OR made Postgres walk posts_pkey backwards and filter every row: ~400 ms on 400k posts
// for a search with no hits. Branches keep it to a few ms.) Params: @tsq @hasts @like @before @lim
function searchIdsSql(trgm) {
  const R = 'p.id < @before';
  const name = (col, from) => `(SELECT q.id FROM ${from} src, LATERAL (SELECT p.id FROM posts p WHERE p.${col} = src.id AND ${R} ORDER BY p.id DESC LIMIT @lim) q)`;
  return `WITH cand AS (
    (SELECT p.id FROM posts p WHERE @hasts AND p.search_tsv @@ to_tsquery('simple', @tsq) AND ${R} ORDER BY p.id DESC LIMIT @lim)
    UNION ALL ${name('center_id', "(SELECT id FROM centers WHERE name LIKE @like ESCAPE '\\' LIMIT 200)")}
    UNION ALL ${name('subject_id', "(SELECT id FROM interests WHERE kind = 'subject' AND name LIKE @like ESCAPE '\\' LIMIT 200)")}
    UNION ALL ${name('category_id', "(SELECT id FROM interests WHERE kind = 'category' AND name LIKE @like ESCAPE '\\')")}
    ${trgm ? `UNION ALL (SELECT p.id FROM posts p WHERE p.body LIKE @like ESCAPE '\\' AND ${R} ORDER BY p.id DESC LIMIT @lim)
    UNION ALL (SELECT p.id FROM posts p WHERE p.place_name LIKE @like ESCAPE '\\' AND ${R} ORDER BY p.id DESC LIMIT @lim)` : ''}
  ),
  top AS (SELECT DISTINCT c.id FROM cand c JOIN posts p ON p.id = c.id WHERE p.audience IS NULL ORDER BY c.id DESC LIMIT @lim)`;
}

// ---------- centers ----------
async function centerChains(ids) {
  const out = new Map();
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return out;
  const rows = await db.all(`WITH RECURSIVE ch AS (
      SELECT c.id AS leaf, c.id, c.name, c.parent_id, 0 AS depth FROM centers c WHERE c.id = ANY(@ids::int[])
      UNION ALL SELECT ch.leaf, pc.id, pc.name, pc.parent_id, ch.depth + 1 FROM centers pc JOIN ch ON pc.id = ch.parent_id WHERE ch.depth < 10)
    SELECT leaf, id, name, depth FROM ch ORDER BY leaf, depth DESC`, { ids: list });
  for (const r of rows) { if (!out.has(r.leaf)) out.set(r.leaf, []); out.get(r.leaf).push({ id: r.id, name: r.name }); }
  return out; // leaf -> [root ... leaf]
}
async function centerChain(id) { return (await centerChains([id])).get(id) || []; }
// names = [larger whole, whole, attraction] (any may be empty); returns id of the deepest center.
// Race-safe: concurrent captures of the same attraction converge on one row (unique (parent, slug)).
async function findOrCreateCenter(names, userId) {
  const levels = names.map(cleanName).filter(Boolean).slice(0, 3);
  let parent = null;
  for (const name of levels) {
    if (name.length > 80) throw new Error('Center names are limited to 80 characters.');
    const slug = slugify(name) || crypto.createHash('sha1').update(name).digest('hex').slice(0, 8);
    const find = () => (parent === null
      ? db.get('SELECT id FROM centers WHERE slug = ? AND parent_id IS NULL ORDER BY id LIMIT 1', [slug])
      : db.get('SELECT id FROM centers WHERE slug = ? AND parent_id = ? ORDER BY id LIMIT 1', [slug, parent]));
    let row = await find();
    if (!row) {
      const id = await db.insert('INSERT OR IGNORE INTO centers (name, slug, parent_id, created_by) VALUES (?,?,?,?)', [name, slug, parent, userId]);
      row = id ? { id } : await find();
    }
    parent = row.id;
  }
  return parent;
}
const SUBTREE = `WITH RECURSIVE sub(id) AS (SELECT CAST(@root AS INTEGER) UNION ALL SELECT c.id FROM centers c JOIN sub ON c.parent_id = sub.id)`;
async function relatedScope(centerId) { // the "whole": the parent if there is one, else the center itself
  const c = await db.get('SELECT c.id, c.parent_id, COALESCE(pc.name, c.name) AS root_name FROM centers c LEFT JOIN centers pc ON pc.id = c.parent_id WHERE c.id = ?', [centerId]);
  if (!c) return null;
  return { rootId: c.parent_id || c.id, name: c.root_name };
}
async function relatedCount(centerId, me, excludePostId) {
  const sc = await relatedScope(centerId);
  if (!sc) return { count: 0, scope: null };
  const r = await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub) AND p.id != @ex AND ${VISIBLE_SQL}`, { root: sc.rootId, ex: excludePostId || 0, me });
  return { count: r.n, scope: { id: sc.rootId, name: sc.name } };
}
// Visible posts under each scope root, for a whole page of posts in ONE query.
async function relatedCountsByRoot(roots, me) {
  const list = [...new Set(roots)];
  if (!list.length) return new Map();
  const rows = await db.all(`WITH RECURSIVE sub(root, id) AS (
      SELECT r, r FROM unnest(@roots::int[]) AS r
      UNION ALL SELECT sub.root, c.id FROM centers c JOIN sub ON c.parent_id = sub.id)
    SELECT sub.root, COUNT(p.id) AS n FROM sub JOIN posts p ON p.center_id = sub.id WHERE ${VISIBLE_SQL} GROUP BY sub.root`, { roots: list, me });
  return new Map(rows.map((r) => [r.root, r.n]));
}

// ---------- post shaping (batched: a page of N posts costs a constant number of queries) ----------
const isVisibleRow = (r) => !!(r.own || r.via_user || r.via_product || r.via_subject || r.via_community || r.via_category || r.via_center);
function mediaOf(r, signedMap) {
  if (!r.media_path) return null;
  const m = { url: '/uploads/' + r.media_path, type: r.media_type };
  if (signedMap[r.media_path]) m.direct = signedMap[r.media_path];
  const v = r.media_variants;
  if (v && typeof v === 'object') {
    if (v.width && v.height) { m.width = v.width; m.height = v.height; }
    const vv = {};
    for (const k of ['thumb', 'display', 'avif']) if (v[k] && v[k].name) {
      vv[k] = { url: '/uploads/' + v[k].name, w: v[k].w, h: v[k].h, type: v[k].type };
      if (signedMap[v[k].name]) vv[k].direct = signedMap[v[k].name];
    }
    if (Object.keys(vv).length) m.variants = vv;
  }
  return m;
}
function shapeOne(r, chains, related, signedMap) {
  const why = [];
  if (r.own) why.push('Your post');
  if (r.via_user) why.push(r.account_type === 'publisher' ? `You follow the publisher @${r.username}` : `You follow @${r.username}`);
  if (r.via_subject) why.push(`You follow the subject “${r.subject_name}”`);
  if (r.via_community) why.push(`You follow the community “${r.community_name}”`);
  if (r.via_category) why.push(`You follow the whole category “${r.category_name}”`);
  if (r.via_product) why.push(`You follow the product “${r.product_name}”`);
  if (r.via_center && !r.via_user && !r.own) why.push(r.audience === 'place' ? `You follow “${r.center_name}” — places only reach their own followers` : `You follow the place or attraction “${r.center_name}”`);
  const post = {
    id: r.id, kind: r.kind, body: r.body, link: r.link_url, isCapture: !!r.is_capture,
    media: mediaOf(r, signedMap),
    author: { id: r.user_id, username: r.username, displayName: r.display_name, accountType: r.account_type, founderNo: r.founder_no || undefined, avatar: require('./profilekit/avatars').avatarOf(r, { id: r.user_id }) },
    category: { id: r.category_id, slug: r.category_slug, name: r.category_name },
    subject: r.subject_id ? { id: r.subject_id, name: r.subject_name } : null,
    community: r.community_id ? { id: r.community_id, name: r.community_name } : null,
    place: r.place_name ? { name: r.place_name, type: r.place_type, lat: r.place_lat, lng: r.place_lng } : null,
    center: null,
    createdAt: r.created_at, likes: r.like_count, liked: !!r.liked, saved: !!r.saved, comments: r.comment_count, own: !!r.own,
    why,
    productTag: r.tag_id ? { id: r.tag_id, productId: r.product_id, name: r.product_name, brand: r.product_brand, image: r.product_image, barcode: r.product_barcode, slug: r.product_slug, precision: r.tag_precision } : null,
    placePost: r.audience === 'place' ? { kind: r.place_post_kind || 'update' } : null,
  };
  if (r.center_id) {
    const chain = chains.get(r.center_id) || [{ id: r.center_id, name: r.center_name }];
    post.center = { id: r.center_id, name: r.center_name, chain: chain.map((c) => c.name) };
    if (related) {
      const root = chain.length > 1 ? chain[chain.length - 2] : chain[chain.length - 1];
      const n = related.get(root.id) || 0;
      post.center.related = Math.max(0, n - (isVisibleRow(r) ? 1 : 0));
      post.center.scope = { id: root.id, name: root.name };
    }
  }
  return post;
}
async function shapeRows(rows, me, { withRelated = true } = {}) {
  if (!rows.length) return [];
  const chains = await centerChains(rows.map((r) => r.center_id));
  let related = null;
  if (withRelated) {
    const roots = [];
    for (const r of rows) if (r.center_id) { const ch = chains.get(r.center_id) || []; if (ch.length) roots.push((ch.length > 1 ? ch[ch.length - 2] : ch[ch.length - 1]).id); }
    related = await relatedCountsByRoot(roots, me);
  }
  const names = [];
  for (const r of rows) if (r.media_path) { names.push(r.media_path); const v = r.media_variants; if (v) for (const k of ['thumb', 'display', 'avif']) if (v[k] && v[k].name) names.push(v[k].name); }
  const signedMap = names.length ? await storage.signMany(names) : {};
  return rows.map((r) => shapeOne(r, chains, related, signedMap));
}
async function shapePost(r, me, opts) { return (await shapeRows([r], me, opts))[0]; }
const getPost = (id, me) => db.get(`${POST_SELECT} WHERE p.id = @id`, { me, id });

// ---------- uploads ----------
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
const VIDEO_TYPES = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' };
const MAX_IMAGE_MB = Number(process.env.MAX_IMAGE_MB) || 10;
const MAX_VIDEO_MB = Number(process.env.MAX_VIDEO_MB) || 50;
const TMP_DIR = process.env.UPLOAD_TMP_DIR || path.join(os.tmpdir(), 'feedessa-uploads');
fs.mkdirSync(TMP_DIR, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: TMP_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + (IMAGE_TYPES[file.mimetype] || VIDEO_TYPES[file.mimetype] || '')),
  }),
  limits: { fileSize: Math.max(MAX_IMAGE_MB, MAX_VIDEO_MB) * 1024 * 1024, files: 1, fields: 20, fieldSize: 20000 },
  fileFilter: (req, file, cb) => (IMAGE_TYPES[file.mimetype] || VIDEO_TYPES[file.mimetype] ? cb(null, true) : cb(new Error('Only JPEG, PNG, GIF, WebP images or MP4, WebM, MOV videos are allowed.'))),
});
const uploadOne = (req, res, next) => upload.single('media')(req, res, (err) => {
  if (err) return bad(res, err.code === 'LIMIT_FILE_SIZE' ? `File is too large (images ${MAX_IMAGE_MB} MB, videos ${MAX_VIDEO_MB} MB max).` : err.message);
  if (req.file && req.file.mimetype.startsWith('image/') && req.file.size > MAX_IMAGE_MB * 1024 * 1024) {
    fs.rm(req.file.path, { force: true }, () => {});
    return bad(res, `Images can be up to ${MAX_IMAGE_MB} MB.`);
  }
  next();
});
const rmTmp = (f) => f && f.path && fs.rm(f.path, { force: true }, () => {});

module.exports = {
  db, nowIso, bad, wrap, slugify, cleanName, publicUser, likeEsc, intParam, MAX_ID, feedPrefs, notifPrefs, notify,
  VISIBLE_SQL, PREFS_SQL, prefParams, POST_SELECT, POST_COLS, FEED_SQL, feedIdsSql, searchIdsSql, shapePost, shapeRows, getPost,
  centerChain, centerChains, relatedCountsByRoot, findOrCreateCenter, relatedCount, relatedScope, SUBTREE,
  IMAGE_TYPES, VIDEO_TYPES, uploadOne, rmTmp, storage, MAX_IMAGE_MB, MAX_VIDEO_MB,
};
