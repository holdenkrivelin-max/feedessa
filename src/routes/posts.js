// Home feed, posts, likes, comments, saves, centers (expansion threads).
const { db, bad, wrap, cleanName, notify, intParam, MAX_ID, VISIBLE_SQL, PREFS_SQL, prefParams, POST_SELECT, shapePost, shapeRows, getPost,
  findOrCreateCenter, centerChain, relatedScope, SUBTREE, likeEsc, uploadOne, rmTmp, storage, IMAGE_TYPES } = require('../lib');
const { processUpload } = require('../media');

module.exports = (app) => {
  const auth = app.locals.auth;

  // ---------- home feed: reverse-chronological, followed sources only ----------
  app.get('/api/feed', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const before = intParam(req.query.before) || MAX_ID;
    const pp = await prefParams(me);
    const rows = await db.all(`${POST_SELECT} WHERE ${VISIBLE_SQL} AND ${PREFS_SQL} AND p.id < @before ORDER BY p.id DESC LIMIT 21`, { ...pp, before });
    const posts = await shapeRows(rows.slice(0, 20), me);
    const f = Object.fromEntries((await db.all('SELECT target_type AS t, COUNT(*) AS n FROM follows WHERE user_id = ? GROUP BY target_type', [me])).map((x) => [x.t, x.n]));
    // Transparency: how many posts from followed sources your own Feed Control is keeping out of view.
    const total = (await db.get(`SELECT COUNT(*) AS n FROM posts p WHERE ${VISIBLE_SQL}`, { me })).n;
    const shown = (await db.get(`SELECT COUNT(*) AS n FROM posts p WHERE ${VISIBLE_SQL} AND ${PREFS_SQL}`, pp)).n;
    const hiddenTopics = (await db.get('SELECT COUNT(*) AS n FROM hidden_topics WHERE user_id = ?', [me])).n;
    res.json({ posts, next: rows.length > 20 ? posts[posts.length - 1].id : null, followCounts: f, filteredOut: total - shown, hiddenTopics });
  }));

  // ---------- create / delete ----------
  async function resolveTags(body, userId) {
    const cat = await db.get("SELECT id FROM interests WHERE kind='category' AND slug = ?", [String(body.category || '')]);
    if (!cat) throw new Error('Choose a category for your post.');
    let subjectId = null;
    if (body.subject) {
      const s = await db.get("SELECT id FROM interests WHERE kind='subject' AND id = ? AND parent_id = ?", [intParam(body.subject), cat.id]);
      if (!s) throw new Error('That subject does not belong to the chosen category.');
      subjectId = s.id;
    }
    let communityId = null;
    if (body.community) {
      const c = await db.get('SELECT id FROM communities WHERE id = ? AND category_id = ?', [intParam(body.community), cat.id]);
      if (!c) throw new Error('That community does not belong to the chosen category.');
      communityId = c.id;
    }
    let centerId = null;
    let center = body.center;
    if (typeof center === 'string') { try { center = JSON.parse(center); } catch { center = null; } }
    if (center && typeof center === 'object') {
      const names = [center.larger, center.whole, center.attraction].map((x) => (typeof x === 'string' ? x : ''));
      if (names.some((n) => n.trim())) centerId = await findOrCreateCenter(names, userId);
    }
    return { categoryId: cat.id, subjectId, communityId, centerId };
  }
  app.locals.resolveTags = resolveTags;

  app.post('/api/posts', auth, uploadOne, wrap(async (req, res) => {
    const f = req.file;
    const fail = (m) => { rmTmp(f); return bad(res, m); };
    const body = typeof req.body.body === 'string' ? req.body.body.trim() : '';
    let link = typeof req.body.link === 'string' ? req.body.link.trim() : '';
    if (body.length > 2000) return fail('Posts are limited to 2000 characters.');
    if (f && link) return fail('Attach either a photo/video or a link, not both.');
    if (link) {
      let url;
      try { url = new URL(link); } catch { return fail('That link is not a valid URL.'); }
      if (!['http:', 'https:'].includes(url.protocol)) return fail('Links must start with http:// or https://');
      if (link.length > 2000) return fail('That link is too long.');
      link = url.toString();
    }
    if (!body && !f && !link) return fail('Write something, or add a photo, video or link.');
    let tags;
    try { tags = await resolveTags(req.body, req.user.id); } catch (e) { return fail(e.message); }
    if (f) {
      try { await processUpload(f); await storage.save(f.path, f.filename, f.mimetype); } catch (e) { return fail(e.message); }
    }
    const kind = f ? (IMAGE_TYPES[f.mimetype] ? 'image' : 'video') : link ? 'link' : 'text';
    const id = await db.insert('INSERT INTO posts (user_id, kind, body, media_path, media_type, link_url, category_id, subject_id, community_id, center_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [req.user.id, kind, body, f ? f.filename : null, f ? f.mimetype : null, link || null, tags.categoryId, tags.subjectId, tags.communityId, tags.centerId]);
    await db.run('INSERT OR IGNORE INTO creator_categories (user_id, interest_id) VALUES (?,?)', [req.user.id, tags.categoryId]);
    res.json({ post: await shapePost(await getPost(id, req.user.id), req.user.id) });
  }));

  app.delete('/api/posts/:id', auth, wrap(async (req, res) => {
    const p = await db.get('SELECT * FROM posts WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    if (!p) return bad(res, 'Post not found.', 404);
    await db.run('DELETE FROM posts WHERE id = ?', [p.id]);
    if (p.media_path) await storage.remove(p.media_path);
    res.json({ ok: true });
  }));

  // ---------- interactions (any post you can read: feed, profile, search, category pages) ----------
  const readable = async (req, res) => {
    const row = await getPost(intParam(req.params.id), req.user.id);
    if (!row) { bad(res, 'Post not found.', 404); return null; }
    return row;
  };
  const likeCount = async (id) => (await db.get('SELECT COUNT(*) AS n FROM likes WHERE post_id=?', [id])).n;
  app.get('/api/posts/:id', auth, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    res.json({ post: await shapePost(p, req.user.id) });
  }));
  app.post('/api/posts/:id/like', auth, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    const r = await db.run('INSERT OR IGNORE INTO likes (user_id, post_id) VALUES (?,?)', [req.user.id, p.id]);
    if (r.changes) await notify(p.user_id, 'like', req.user.id, p.id);
    res.json({ liked: true, likes: await likeCount(p.id) });
  }));
  app.delete('/api/posts/:id/like', auth, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    await db.run('DELETE FROM likes WHERE user_id=? AND post_id=?', [req.user.id, p.id]);
    res.json({ liked: false, likes: await likeCount(p.id) });
  }));
  app.post('/api/posts/:id/save', auth, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    await db.run('INSERT OR IGNORE INTO saved_posts (user_id, post_id) VALUES (?,?)', [req.user.id, p.id]);
    res.json({ saved: true });
  }));
  app.delete('/api/posts/:id/save', auth, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    await db.run('DELETE FROM saved_posts WHERE user_id=? AND post_id=?', [req.user.id, p.id]);
    res.json({ saved: false });
  }));
  app.get('/api/saved', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const rows = await db.all(`${POST_SELECT} JOIN saved_posts sv ON sv.post_id = p.id AND sv.user_id = @me ORDER BY sv.created_at DESC, p.id DESC LIMIT 100`, { me });
    res.json({ posts: await shapeRows(rows, me) });
  }));

  app.get('/api/posts/:id/comments', auth, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    const rows = await db.all('SELECT c.id, c.body, c.created_at, c.user_id, u.username, u.display_name FROM comments c JOIN users u ON u.id = c.user_id WHERE c.post_id = ? ORDER BY c.id ASC LIMIT 500', [p.id]);
    res.json({ comments: rows.map((c) => ({ id: c.id, body: c.body, createdAt: c.created_at, own: c.user_id === req.user.id, author: { username: c.username, displayName: c.display_name } })) });
  }));
  app.post('/api/posts/:id/comments', auth, app.locals.limit(30, 60000), wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (!body) return bad(res, 'Write a comment first.');
    if (body.length > 1000) return bad(res, 'Comments are limited to 1000 characters.');
    const id = await db.insert('INSERT INTO comments (post_id, user_id, body) VALUES (?,?,?)', [p.id, req.user.id, body]);
    await notify(p.user_id, 'comment', req.user.id, p.id);
    const c = await db.get('SELECT created_at FROM comments WHERE id = ?', [id]);
    res.json({ comment: { id, body, createdAt: c.created_at, own: true, author: { username: req.user.username, displayName: req.user.display_name } } });
  }));
  app.delete('/api/comments/:id', auth, wrap(async (req, res) => {
    const r = await db.run('DELETE FROM comments WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    if (!r.changes) return bad(res, 'Comment not found.', 404);
    res.json({ ok: true });
  }));

  // ---------- centers / expansion ----------
  // Autocomplete for the center fields (so a new capture of the same attraction lands in the same thread).
  app.get('/api/centers/search', auth, wrap(async (req, res) => {
    const q = cleanName(req.query.q);
    if (q.length < 2) return res.json({ centers: [] });
    const rows = await db.all("SELECT id, name FROM centers WHERE name LIKE ? ESCAPE '\\' ORDER BY lower(name) LIMIT 8", [`%${likeEsc(q)}%`]);
    const out = [];
    for (const r of rows) out.push({ id: r.id, name: r.name, chain: (await centerChain(r.id)).map((c) => c.name) });
    res.json({ centers: out });
  }));

  // The expanding thread around a center: its whole subtree, filtered by the follow rule (+ your own posts).
  app.get('/api/centers/:id', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const c = await db.get('SELECT id, name, parent_id FROM centers WHERE id = ?', [intParam(req.params.id)]);
    if (!c) return bad(res, 'Center not found.', 404);
    const before = intParam(req.query.before) || MAX_ID;
    const rows = await db.all(`${SUBTREE} ${POST_SELECT} WHERE p.center_id IN (SELECT id FROM sub) AND ${VISIBLE_SQL} AND p.id < @before ORDER BY p.id DESC LIMIT 21`, { root: c.id, me, before });
    const posts = await shapeRows(rows.slice(0, 20), me, { withRelated: false });
    const kidRows = await db.all('SELECT id, name FROM centers WHERE parent_id = ? ORDER BY lower(name)', [c.id]);
    const children = [];
    for (const k of kidRows) {
      const n = (await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub) AND ${VISIBLE_SQL}`, { root: k.id, me })).n;
      if (n > 0) children.push({ id: k.id, name: k.name, n });
    }
    const total = (await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub) AND ${VISIBLE_SQL}`, { root: c.id, me })).n;
    const all = (await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub)`, { root: c.id })).n;
    const following = !!(await db.get("SELECT 1 AS x FROM follows WHERE user_id=? AND target_type='center' AND target_id=?", [me, c.id]));
    res.json({ center: { id: c.id, name: c.name, chain: await centerChain(c.id), following }, total, notFollowed: all - total, children, posts, next: rows.length > 20 ? posts[posts.length - 1].id : null });
  }));

  // Related items for one post (shown expandable in the feed).
  app.get('/api/posts/:id/related', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const p = await readable(req, res); if (!p) return;
    if (!p.center_id) return res.json({ posts: [], count: 0, scope: null });
    const sc = await relatedScope(p.center_id);
    const rows = await db.all(`${SUBTREE} ${POST_SELECT} WHERE p.center_id IN (SELECT id FROM sub) AND p.id != @ex AND ${VISIBLE_SQL} ORDER BY p.id DESC LIMIT 12`, { root: sc.rootId, me, ex: p.id });
    const count = (await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub) AND p.id != @ex AND ${VISIBLE_SQL}`, { root: sc.rootId, me, ex: p.id })).n;
    res.json({ posts: await shapeRows(rows, me, { withRelated: false }), count, scope: { id: sc.rootId, name: sc.name } });
  }));

  // Edit a post's center (user-owned tags).
  app.put('/api/posts/:id/center', auth, wrap(async (req, res) => {
    const p = await db.get('SELECT id FROM posts WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    if (!p) return bad(res, 'Post not found.', 404);
    const c = req.body?.center || {};
    let id = null;
    try { id = await findOrCreateCenter([c.larger, c.whole, c.attraction].map((x) => (typeof x === 'string' ? x : '')), req.user.id); } catch (e) { return bad(res, e.message); }
    await db.run('UPDATE posts SET center_id = ? WHERE id = ?', [id, p.id]);
    res.json({ post: await shapePost(await getPost(p.id, req.user.id), req.user.id) });
  }));
};
