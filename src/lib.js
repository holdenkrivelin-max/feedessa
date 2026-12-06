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
const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name, bio: u.bio, accountType: u.account_type });
const likeEsc = (s) => s.replace(/[\\%_]/g, (m) => '\\' + m);
const intParam = (v) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) && n > 0 && n < 2147483647 ? n : 0; };
const MAX_ID = 2147483647;

// ---------- prefs ----------
async function feedPrefs(uid) {
  await db.run('INSERT OR IGNORE INTO feed_prefs (user_id) VALUES (?)', [uid]);
  return db.get('SELECT * FROM feed_prefs WHERE user_id = ?', [uid]);
}
async function notifPrefs(uid) {
  await db.run('INSERT OR IGNORE INTO notification_prefs (user_id) VALUES (?)', [uid]);
  return db.get('SELECT * FROM notification_prefs WHERE user_id = ?', [uid]);
}
async function notify(userId, type, actorId, postId = null) {
  if (userId === actorId) return;
  const p = await notifPrefs(userId);
  if (!p['on_' + type]) return;
  if (type === 'like' && await db.get("SELECT 1 AS x FROM notifications WHERE user_id=? AND type='like' AND actor_id=? AND post_id=?", [userId, actorId, postId])) return;
  if (type === 'follow' && await db.get("SELECT 1 AS x FROM notifications WHERE user_id=? AND type='follow' AND actor_id=? AND read_at IS NULL", [userId, actorId])) return;
  await db.run('INSERT INTO notifications (user_id, type, actor_id, post_id) VALUES (?,?,?,?)', [userId, type, actorId, postId]);
}

// ---------- visibility (the follow rule) ----------
// A post reaches a viewer's home feed / expansion threads ONLY through: their own posts, a followed
// creator/publisher, a followed subject, a followed community, or a followed whole category.
const VISIBLE_SQL = `(
  p.user_id = @me
  OR EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='user' AND f.target_id = p.user_id)
  OR (p.subject_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='subject' AND f.target_id = p.subject_id))
  OR (p.community_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='community' AND f.target_id = p.community_id))
  OR EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = p.category_id)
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
    OR (@src_users AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='user' AND f.target_id = p.user_id))
    OR (@src_subjects AND p.subject_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='subject' AND f.target_id = p.subject_id))
    OR (@src_communities AND p.community_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='community' AND f.target_id = p.community_id))
    OR (@src_categories AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = p.category_id))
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
  return { me: uid, src_own: p.src_own, src_users: p.src_users, src_subjects: p.src_subjects, src_communities: p.src_communities, src_categories: p.src_categories, src_centers: p.src_centers, show_text: p.show_text, show_image: p.show_image, show_video: p.show_video, show_link: p.show_link };
}

const POST_SELECT = `
  SELECT p.*, u.username, u.display_name, u.account_type,
    c.name AS category_name, c.slug AS category_slug, s.name AS subject_name, co.name AS community_name,
    ce.name AS center_name, ce.parent_id AS center_parent_id,
    (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS like_count,
    EXISTS(SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.user_id = @me) AS liked,
    EXISTS(SELECT 1 FROM saved_posts sp WHERE sp.post_id = p.id AND sp.user_id = @me) AS saved,
    (SELECT COUNT(*) FROM comments cm WHERE cm.post_id = p.id) AS comment_count,
    (p.user_id = @me) AS own,
    EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='user' AND f.target_id = p.user_id) AS via_user,
    (p.subject_id IS NOT NULL AND EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='subject' AND f.target_id = p.subject_id)) AS via_subject,
    (p.community_id IS NOT NULL AND EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='community' AND f.target_id = p.community_id)) AS via_community,
    EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = p.category_id) AS via_category,
    (p.center_id IS NOT NULL AND EXISTS (SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='center' AND f.target_id IN (
      SELECT p.center_id UNION SELECT parent_id FROM centers WHERE id = p.center_id AND parent_id IS NOT NULL
      UNION SELECT c2.parent_id FROM centers c1 JOIN centers c2 ON c2.id = c1.parent_id WHERE c1.id = p.center_id AND c2.parent_id IS NOT NULL
    ))) AS via_center
  FROM posts p JOIN users u ON u.id = p.user_id
  JOIN interests c ON c.id = p.category_id
  LEFT JOIN interests s ON s.id = p.subject_id
  LEFT JOIN communities co ON co.id = p.community_id
  LEFT JOIN centers ce ON ce.id = p.center_id`;

// ---------- centers ----------
async function centerChain(id) {
  const chain = [];
  let cur = id;
  for (let i = 0; cur && i < 10; i++) {
    const c = await db.get('SELECT id, name, parent_id FROM centers WHERE id = ?', [cur]);
    if (!c) break;
    chain.unshift({ id: c.id, name: c.name });
    cur = c.parent_id;
  }
  return chain; // root first ... center last
}
// names = [larger whole, whole, attraction] (any may be empty); returns id of the deepest center
async function findOrCreateCenter(names, userId) {
  const levels = names.map(cleanName).filter(Boolean).slice(0, 3);
  let parent = null;
  for (const name of levels) {
    if (name.length > 80) throw new Error('Center names are limited to 80 characters.');
    const slug = slugify(name) || crypto.createHash('sha1').update(name).digest('hex').slice(0, 8);
    let row = parent === null
      ? await db.get('SELECT id FROM centers WHERE slug = ? AND parent_id IS NULL', [slug])
      : await db.get('SELECT id FROM centers WHERE slug = ? AND parent_id = ?', [slug, parent]);
    if (!row) row = { id: await db.insert('INSERT INTO centers (name, slug, parent_id, created_by) VALUES (?,?,?,?)', [name, slug, parent, userId]) };
    parent = row.id;
  }
  return parent;
}
const SUBTREE = `WITH RECURSIVE sub(id) AS (SELECT CAST(@root AS INTEGER) UNION ALL SELECT c.id FROM centers c JOIN sub ON c.parent_id = sub.id)`;
async function relatedScope(centerId) { // the "whole": the parent if there is one, else the center itself
  const c = await db.get('SELECT id, parent_id FROM centers WHERE id = ?', [centerId]);
  if (!c) return null;
  const rootId = c.parent_id || c.id;
  const name = (await db.get('SELECT name FROM centers WHERE id = ?', [rootId])).name;
  return { rootId, name };
}
async function relatedCount(centerId, me, excludePostId) {
  const sc = await relatedScope(centerId);
  if (!sc) return { count: 0, scope: null };
  const r = await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub) AND p.id != @ex AND ${VISIBLE_SQL}`, { root: sc.rootId, ex: excludePostId || 0, me });
  return { count: r.n, scope: { id: sc.rootId, name: sc.name } };
}

// ---------- post shaping ----------
async function shapePost(r, me, { withRelated = true } = {}) {
  const why = [];
  if (r.own) why.push('Your post');
  if (r.via_user) why.push(r.account_type === 'publisher' ? `You follow the publisher @${r.username}` : `You follow @${r.username}`);
  if (r.via_subject) why.push(`You follow the subject “${r.subject_name}”`);
  if (r.via_community) why.push(`You follow the community “${r.community_name}”`);
  if (r.via_category) why.push(`You follow the whole category “${r.category_name}”`);
  if (r.via_center && !r.via_user && !r.own) why.push(`You follow the place or attraction “${r.center_name}”`);
  const post = {
    id: r.id, kind: r.kind, body: r.body, link: r.link_url, isCapture: !!r.is_capture,
    media: r.media_path ? { url: '/uploads/' + r.media_path, type: r.media_type } : null,
    author: { id: r.user_id, username: r.username, displayName: r.display_name, accountType: r.account_type },
    category: { id: r.category_id, slug: r.category_slug, name: r.category_name },
    subject: r.subject_id ? { id: r.subject_id, name: r.subject_name } : null,
    community: r.community_id ? { id: r.community_id, name: r.community_name } : null,
    place: r.place_name ? { name: r.place_name, type: r.place_type, lat: r.place_lat, lng: r.place_lng } : null,
    center: null,
    createdAt: r.created_at, likes: r.like_count, liked: !!r.liked, saved: !!r.saved, comments: r.comment_count, own: !!r.own,
    why,
  };
  if (r.center_id) {
    post.center = { id: r.center_id, name: r.center_name, chain: (await centerChain(r.center_id)).map((c) => c.name) };
    if (withRelated) {
      const rel = await relatedCount(r.center_id, me, r.id);
      post.center.related = rel.count;
      post.center.scope = rel.scope;
    }
  }
  return post;
}
const getPost = (id, me) => db.get(`${POST_SELECT} WHERE p.id = @id`, { me, id });
const shapeRows = async (rows, me, opts) => { const out = []; for (const r of rows) out.push(await shapePost(r, me, opts)); return out; };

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
  VISIBLE_SQL, PREFS_SQL, prefParams, POST_SELECT, shapePost, shapeRows, getPost,
  centerChain, findOrCreateCenter, relatedCount, relatedScope, SUBTREE,
  IMAGE_TYPES, VIDEO_TYPES, uploadOne, rmTmp, storage, MAX_IMAGE_MB, MAX_VIDEO_MB,
};
