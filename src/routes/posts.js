// Home feed, posts, likes, comments, saves, centers (expansion threads).
const { db, bad, wrap, cleanName, notify, intParam, MAX_ID, VISIBLE_SQL, PREFS_SQL, prefParams, POST_SELECT, FEED_SQL, feedIdsSql, shapePost, shapeRows, getPost,
  findOrCreateCenter, centerChain, centerChains, relatedCountsByRoot, relatedScope, SUBTREE, likeEsc, uploadOne, rmTmp, storage, IMAGE_TYPES } = require('../lib');
const { processUpload, variantName, VARIANTS } = require('../media');
const { z, validate, id: idSchema, before: beforeSchema, encodeCursor, decodeCursor } = require('../validate');
const jobs = require('../jobs');
const guard = require('../safety/guard');
const sources = require('../sources');
const follow = require('../follow');

const PAGE = 20;
const idParams = validate({ params: z.object({ id: idSchema }) });
const pageQuery = validate({ query: z.looseObject({ before: beforeSchema }) });
// Image variants (thumb/display/AVIF) are produced by a background job so the upload request returns fast.
const enqueueVariants = (postId, name, mime) => (name && /^image\/(jpeg|png|webp)$/.test(mime || '')
  ? jobs.enqueue('media.variants', { postId, name }, { dedupeKey: 'variants:' + name }) : null);

module.exports = (app) => {
  const auth = app.locals.auth;

  // ---------- home feed: reverse-chronological, followed sources only ----------
  // Items from followed public sources are merged in by time (publisher's timestamp vs. post time), still
  // newest first, still only from what you follow. Keyset cursor: { p: post id, t/i: item time + id }.
  const feedQuery = validate({ query: z.looseObject({ before: beforeSchema, cursor: z.string().max(300).optional() }) });
  app.get('/api/feed', auth, feedQuery, wrap(async (req, res) => {
    const me = req.user.id;
    const cur = decodeCursor(req.valid.query.cursor);
    const before = cur && Number.isInteger(cur.p) && cur.p > 0 ? Math.min(cur.p, MAX_ID) : req.valid.query.before;
    const pp = await prefParams(me);
    const first = before === MAX_ID && !cur;
    // Source items: on the first page, or when the client pages with a cursor (legacy ?before= paging is posts-only).
    const withItems = (first || cur) && pp.src_sources !== false;
    const itemBefore = cur && typeof cur.t === 'string' && !Number.isNaN(Date.parse(cur.t)) && Number.isInteger(cur.i) ? { t: cur.t, i: cur.i } : null;
    // Every source whose items reach this feed: followed directly, or through a followed topic or whole category.
    const srcMap = withItems ? await follow.feedSources(me, pp) : new Map();
    const srcIds = [...srcMap.keys()];
    // First page only: header facts, fetched in parallel with the page (they used to be recomputed on every page).
    const [rows, itemRows, fc, hidden] = await Promise.all([
      db.all(FEED_SQL, { ...pp, before, after: 0, lim: PAGE + 1 }),
      srcIds.length && !(cur && cur.idone) ? sources.itemsFor(srcIds, { before: itemBefore, limit: PAGE + 1, me }) : [],
      first ? db.all('SELECT target_type AS t, COUNT(*) AS n FROM follows WHERE user_id = ? GROUP BY target_type', [me]) : null,
      first ? db.get('SELECT COUNT(*) AS n FROM hidden_topics WHERE user_id = ?', [me]) : null,
    ]);
    if (first && srcIds.length) sources.ensureFresh(srcIds, { inline: 0 }).catch(() => {}); // queue refreshes; never block the feed
    // merge newest-first by time
    const merged = [
      ...rows.map((r) => ({ k: 'p', t: Date.parse(r.created_at), r })),
      ...itemRows.map((r) => ({ k: 'i', t: new Date(r.published_at).getTime(), r })),
    ].sort((a, b) => b.t - a.t || (a.k === b.k ? Number(b.r.id) - Number(a.r.id) : a.k === 'p' ? -1 : 1));
    const taken = merged.slice(0, PAGE);
    const tp = taken.filter((x) => x.k === 'p').map((x) => x.r);
    const ti = taken.filter((x) => x.k === 'i').map((x) => x.r);
    const posts = await shapeRows(tp, me);
    const byId = new Map(posts.map((p) => [p.id, p]));
    const entries = taken.map((x) => (x.k === 'p' ? { type: 'post', ...byId.get(x.r.id) } : sources.shapeItem(x.r, { why: (srcMap.get(x.r.source_id) || { why: [`You follow ${x.r.source_name}`] }).why })));
    const morePosts = rows.length > tp.length;
    const moreItems = itemRows.length > ti.length;
    const lastP = tp.length ? tp[tp.length - 1].id : before;
    const lastI = ti.length ? { t: new Date(ti[ti.length - 1].published_at).toISOString(), i: Number(ti[ti.length - 1].id) } : itemBefore;
    const out = { posts, entries, next: morePosts || moreItems ? (tp.length ? lastP : (morePosts ? before : null)) : null,
      cursor: morePosts || moreItems ? encodeCursor({ p: lastP, ...(lastI ? lastI : {}), ...(srcIds.length && !moreItems ? { idone: 1 } : {}) }) : null };
    if (!srcIds.length && rows.length <= PAGE) out.cursor = null;
    if (first) {
      out.followCounts = Object.fromEntries(fc.map((x) => [x.t, x.n]));
      out.hiddenTopics = hidden.n;
      out.sourcesInFeed = pp.src_sources !== false;
      // Transparency: how many of the newest posts from followed sources your own Feed Control keeps out of view
      // (bounded to the newest 500 so it stays cheap at any size). With every toggle on and nothing hidden the
      // answer is 0 by definition, so skip the query (most people never change Feed Control).
      const filtering = out.hiddenTopics > 0 || Object.entries(pp).some(([k, v]) => /^(src|show)_/.test(k) && k !== 'src_sources' && v === false);
      out.filteredOut = filtering ? (await db.get(`${feedIdsSql('all')} SELECT COUNT(*) AS n FROM posts p WHERE p.id IN (SELECT id FROM top) AND NOT ${PREFS_SQL}`, { ...pp, before: MAX_ID, after: 0, lim: 500 })).n : 0;
    }
    res.json(out);
  }));
  // Freshness check (polling fallback when live updates are off): how many feed posts are newer than `after`.
  // ?since=<ISO time of the newest source item shown> also counts new items from sources that reach the feed.
  app.get('/api/feed/updates', auth, validate({ query: z.looseObject({ after: idSchema, since: z.string().max(40).optional() }) }), wrap(async (req, res) => {
    const pp = await prefParams(req.user.id);
    const r = await db.get(`${feedIdsSql('prefs')} SELECT COUNT(*) AS n, MAX(id) AS newest FROM top`, { ...pp, before: MAX_ID, after: req.valid.query.after, lim: 100 });
    let items = 0;
    const since = req.valid.query.since && !Number.isNaN(Date.parse(req.valid.query.since)) ? new Date(req.valid.query.since).toISOString() : null;
    if (since && pp.src_sources !== false) {
      const ids = [...(await follow.feedSources(req.user.id, pp)).keys()];
      if (ids.length) items = Number((await db.get('SELECT COUNT(*) AS n FROM (SELECT 1 FROM source_items si WHERE si.source_id = ANY(?::int[]) AND si.published_at > ?::timestamptz AND si.published_at <= now() + interval \'5 minutes\' LIMIT 100) x', [ids, since])).n);
    }
    res.set('Cache-Control', 'private, no-store');
    const n = Number(r.n) + items;
    res.json({ count: n, posts: Number(r.n), items, newest: r.newest || null, capped: n >= 100 });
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

  app.post('/api/posts', auth, app.locals.limit(Number(process.env.POST_RATE_PER_MIN) || 30, 60000), uploadOne, wrap(async (req, res) => {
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
    try { await guard.checkContent(req.user, { kind: 'post', text: body, link }); } catch (e) { rmTmp(f); return guard.answer(res, e); }
    let tags;
    try { tags = await resolveTags(req.body, req.user.id); } catch (e) { return fail(e.message); }
    if (f) {
      try { await processUpload(f); await storage.save(f.path, f.filename, f.mimetype); } catch (e) { return fail(e.message); }
    }
    const kind = f ? (IMAGE_TYPES[f.mimetype] ? 'image' : 'video') : link ? 'link' : 'text';
    let id;
    try {
      id = await db.tx(async (t) => {
        const pid = await t.insert('INSERT INTO posts (user_id, kind, body, media_path, media_type, link_url, category_id, subject_id, community_id, center_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
          [req.user.id, kind, body, f ? f.filename : null, f ? f.mimetype : null, link || null, tags.categoryId, tags.subjectId, tags.communityId, tags.centerId]);
        await t.run('INSERT OR IGNORE INTO creator_categories (user_id, interest_id) VALUES (?,?)', [req.user.id, tags.categoryId]);
        return pid;
      });
    } catch (e) { if (f) await storage.remove(f.filename); throw e; } // don't orphan the stored file
    if (f) await enqueueVariants(id, f.filename, f.mimetype);
    await guard.record(req.user, { kind: 'post', text: body, link });
    if (tags.centerId) require('../daily/nearby').onNewPost(id); // opt-in "near you" alerts (only posts tied to a place)
    res.json({ post: await shapePost(await getPost(id, req.user.id), req.user.id) });
  }));

  app.delete('/api/posts/:id', auth, idParams, wrap(async (req, res) => {
    // Single atomic statement: two concurrent deletes can't both "succeed" and double-remove media.
    const p = await db.get('DELETE FROM posts WHERE id = ? AND user_id = ? RETURNING id, media_path', [req.params.id, req.user.id]);
    if (!p) return bad(res, 'Post not found.', 404);
    if (p.media_path) {
      await storage.remove(p.media_path);
      for (const v of VARIANTS) await storage.remove(variantName(p.media_path, v.suffix));
    }
    res.json({ ok: true });
  }));

  // ---------- interactions (any post you can read: feed, profile, search, category pages) ----------
  const readable = async (req, res) => {
    const row = await getPost(intParam(req.params.id), req.user.id);
    if (!row) { bad(res, 'Post not found.', 404); return null; }
    return row;
  };
  const likeCount = async (id) => (await db.get('SELECT like_count AS n FROM posts WHERE id=?', [id]))?.n ?? 0; // trigger-maintained counter
  app.get('/api/posts/:id', auth, idParams, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    res.json({ post: await shapePost(p, req.user.id) });
  }));
  app.post('/api/posts/:id/like', auth, idParams, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    const r = await db.run('INSERT OR IGNORE INTO likes (user_id, post_id) VALUES (?,?)', [req.user.id, p.id]);
    if (r.changes) await notify(p.user_id, 'like', req.user.id, p.id);
    res.json({ liked: true, likes: await likeCount(p.id) });
  }));
  app.delete('/api/posts/:id/like', auth, idParams, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    await db.run('DELETE FROM likes WHERE user_id=? AND post_id=?', [req.user.id, p.id]);
    res.json({ liked: false, likes: await likeCount(p.id) });
  }));
  app.post('/api/posts/:id/save', auth, idParams, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    await db.run('INSERT OR IGNORE INTO saved_posts (user_id, post_id) VALUES (?,?)', [req.user.id, p.id]);
    res.json({ saved: true });
  }));
  app.delete('/api/posts/:id/save', auth, idParams, wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    await db.run('DELETE FROM saved_posts WHERE user_id=? AND post_id=?', [req.user.id, p.id]);
    res.json({ saved: false });
  }));
  // Saved posts, newest save first. Keyset cursor on (saved_at, post_id) - opaque to the client.
  app.get('/api/saved', auth, validate({ query: z.looseObject({ cursor: z.string().max(200).optional() }) }), wrap(async (req, res) => {
    const me = req.user.id;
    const c = decodeCursor(req.valid.query.cursor);
    const ok = c && typeof c.t === 'string' && Number.isInteger(c.id);
    const rows = await db.all(`${POST_SELECT} JOIN saved_posts sv ON sv.post_id = p.id AND sv.user_id = @me
      WHERE (@noc OR (sv.created_at, sv.post_id) < (@ct, @cid)) ORDER BY sv.created_at DESC, sv.post_id DESC LIMIT ${PAGE + 1}`.replace('SELECT ', 'SELECT sv.created_at AS saved_at, '),
    { me, noc: !ok, ct: ok ? c.t : '', cid: ok ? c.id : 0 });
    const page = rows.slice(0, PAGE);
    const last = page[page.length - 1];
    res.json({ posts: await shapeRows(page, me), next: rows.length > PAGE ? encodeCursor({ t: last.saved_at, id: last.id }) : null });
  }));

  // Oldest first, keyset-paged with ?after=<comment id>.
  app.get('/api/posts/:id/comments', auth, idParams, validate({ query: z.looseObject({ after: z.union([z.literal(''), idSchema]).optional() }) }), wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    const after = req.valid.query.after || 0;
    const LIM = 100;
    const rows = await db.all(`SELECT c.id, c.body, c.created_at, c.user_id, u.username, u.display_name, ${require('../profilekit/avatars').avatarCols('u')} FROM comments c JOIN users u ON u.id = c.user_id
      WHERE c.post_id = ? AND c.id > ? AND u.standing <> 'banned'
        AND NOT EXISTS (SELECT 1 FROM user_mutes m WHERE m.user_id = ? AND m.muted_id = c.user_id)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ? AND b.blocked_id = c.user_id) OR (b.blocker_id = c.user_id AND b.blocked_id = ?))
      ORDER BY c.id ASC LIMIT ?`, [p.id, after, req.user.id, req.user.id, req.user.id, LIM + 1]);
    const page = rows.slice(0, LIM);
    res.json({ comments: page.map((c) => ({ id: c.id, body: c.body, createdAt: c.created_at, own: c.user_id === req.user.id, author: { id: c.user_id, username: c.username, displayName: c.display_name, avatar: require('../profilekit/avatars').avatarOf(c, { id: c.user_id }) } })), next: rows.length > LIM ? page[page.length - 1].id : null });
  }));
  const commentBody = z.object({ body: z.string({ error: 'Write a comment first.' }).trim().min(1, 'Write a comment first.').max(1000, 'Comments are limited to 1000 characters.') });
  app.post('/api/posts/:id/comments', auth, idParams, app.locals.limit(Number(process.env.COMMENT_RATE_PER_MIN) || 30, 60000), validate({ body: commentBody }), wrap(async (req, res) => {
    const p = await readable(req, res); if (!p) return;
    const body = req.body.body;
    if (await db.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', [p.user_id, req.user.id, req.user.id, p.user_id])) return bad(res, "You can't comment on this person's posts.", 403);
    try { await guard.checkContent(req.user, { kind: 'comment', text: body }); } catch (e) { return guard.answer(res, e); }
    const id = await db.insert('INSERT INTO comments (post_id, user_id, body) VALUES (?,?,?)', [p.id, req.user.id, body]);
    await notify(p.user_id, 'comment', req.user.id, p.id);
    await guard.record(req.user, { kind: 'comment', text: body });
    const c = await db.get('SELECT created_at FROM comments WHERE id = ?', [id]);
    res.json({ comment: { id, body, createdAt: c.created_at, own: true, author: { id: req.user.id, username: req.user.username, displayName: req.user.display_name, avatar: (await require('../profilekit/avatars').attachAvatars([{ id: req.user.id }]))[0].avatar } } });
  }));
  app.delete('/api/comments/:id', auth, idParams, wrap(async (req, res) => {
    const r = await db.run('DELETE FROM comments WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!r.changes) return bad(res, 'Comment not found.', 404);
    res.json({ ok: true });
  }));

  // ---------- centers / expansion ----------
  // Autocomplete for the center fields (so a new capture of the same attraction lands in the same thread).
  app.get('/api/centers/search', auth, wrap(async (req, res) => {
    const q = cleanName(req.query.q);
    if (q.length < 2) return res.json({ centers: [] });
    if (q.length > 80) return bad(res, 'Search is limited to 80 characters.');
    const rows = await db.all("SELECT id, name FROM centers WHERE name LIKE ? ESCAPE '\\' ORDER BY lower(name), id LIMIT 8", [`%${likeEsc(q)}%`]);
    const chains = await centerChains(rows.map((r) => r.id));
    res.json({ centers: rows.map((r) => ({ id: r.id, name: r.name, chain: (chains.get(r.id) || []).map((c) => c.name) })) });
  }));

  // The expanding thread around a center: its whole subtree, filtered by the follow rule (+ your own posts).
  app.get('/api/centers/:id', auth, idParams, pageQuery, wrap(async (req, res) => {
    const me = req.user.id;
    const c = await db.get('SELECT id, name, parent_id FROM centers WHERE id = ?', [req.params.id]);
    if (!c) return bad(res, 'Center not found.', 404);
    const before = req.valid.query.before;
    const rows = await db.all(`${SUBTREE} ${POST_SELECT} WHERE p.center_id IN (SELECT id FROM sub) AND ${VISIBLE_SQL} AND p.id < @before ORDER BY p.id DESC LIMIT 21`, { root: c.id, me, before });
    const posts = await shapeRows(rows.slice(0, 20), me, { withRelated: false });
    const kidRows = await db.all('SELECT id, name FROM centers WHERE parent_id = ? ORDER BY lower(name), id LIMIT 200', [c.id]);
    const counts = await relatedCountsByRoot([c.id, ...kidRows.map((k) => k.id)], me); // one query for all children
    const children = kidRows.map((k) => ({ id: k.id, name: k.name, n: counts.get(k.id) || 0 })).filter((k) => k.n > 0);
    const total = counts.get(c.id) || 0;
    const all = (await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub)`, { root: c.id })).n;
    const following = !!(await db.get("SELECT 1 AS x FROM follows WHERE user_id=? AND target_type='center' AND target_id=?", [me, c.id]));
    res.json({ center: { id: c.id, name: c.name, chain: await centerChain(c.id), following }, total, notFollowed: all - total, children, posts, next: rows.length > 20 ? posts[posts.length - 1].id : null });
  }));

  // Related items for one post (shown expandable in the feed).
  app.get('/api/posts/:id/related', auth, idParams, wrap(async (req, res) => {
    const me = req.user.id;
    const p = await readable(req, res); if (!p) return;
    if (!p.center_id) return res.json({ posts: [], count: 0, scope: null });
    const sc = await relatedScope(p.center_id);
    const rows = await db.all(`${SUBTREE} ${POST_SELECT} WHERE p.center_id IN (SELECT id FROM sub) AND p.id != @ex AND ${VISIBLE_SQL} ORDER BY p.id DESC LIMIT 12`, { root: sc.rootId, me, ex: p.id });
    const count = (await db.get(`${SUBTREE} SELECT COUNT(*) AS n FROM posts p WHERE p.center_id IN (SELECT id FROM sub) AND p.id != @ex AND ${VISIBLE_SQL}`, { root: sc.rootId, me, ex: p.id })).n;
    res.json({ posts: await shapeRows(rows, me, { withRelated: false }), count, scope: { id: sc.rootId, name: sc.name } });
  }));

  // Edit a post's center (user-owned tags).
  app.put('/api/posts/:id/center', auth, idParams, wrap(async (req, res) => {
    const p = await db.get('SELECT id FROM posts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    if (!p) return bad(res, 'Post not found.', 404);
    const c = req.body?.center && typeof req.body.center === 'object' ? req.body.center : {};
    let id = null;
    try { id = await findOrCreateCenter([c.larger, c.whole, c.attraction].map((x) => (typeof x === 'string' ? x : '')), req.user.id); } catch (e) { return bad(res, e.message); }
    await db.run('UPDATE posts SET center_id = ? WHERE id = ?', [id, p.id]);
    res.json({ post: await shapePost(await getPost(p.id, req.user.id), req.user.id) });
  }));
};
