// Discover, Search, Following manager, categories/subjects/communities, profiles, follows.
const { db, bad, wrap, slugify, cleanName, publicUser, likeEsc, notify, intParam, MAX_ID, POST_SELECT, searchIdsSql, shapeRows, feedPrefs, nowIso } = require('../lib');
const { features } = require('../db');
const { z, validate, id: idSchema, before: beforeSchema } = require('../validate');
const jobs = require('../jobs');
const log = require('../log');

const FOLLOW_LIMIT = Number(process.env.FOLLOW_LIMIT) || 2000; // bounds feed fan-out per user
const pageQuery = validate({ query: z.looseObject({ before: beforeSchema }) });
// Full-text query from user input: letters/digits only, each term prefix-matched ("sour" finds "sourdough").
const tsQuery = (q) => q.split(/\s+/).map((t) => t.replace(/[^\p{L}\p{N}_]/gu, '')).filter(Boolean).slice(0, 8).map((t) => t.toLowerCase() + ':*').join(' & ');

const guard = require('../safety/guard');
const follow = require('../follow');
const { prefParams } = require('../lib');
module.exports = (app) => {
  const auth = app.locals.auth;
  const FOLLOW_TYPES = ['user', 'subject', 'category', 'community', 'center', 'source', 'product'];
  const TARGETS = {
    user: 'SELECT id FROM users WHERE id = ?',
    subject: "SELECT id FROM interests WHERE kind='subject' AND id = ?",
    category: "SELECT id FROM interests WHERE kind='category' AND id = ?",
    community: 'SELECT id FROM communities WHERE id = ?',
    center: 'SELECT id FROM centers WHERE id = ?',
    source: 'SELECT id FROM sources WHERE id = ? AND active',
    product: 'SELECT id FROM products WHERE id = ?',
  };
  const isF = async (me, type, id) => !!(await db.get('SELECT 1 AS x FROM follows WHERE user_id=? AND target_type=? AND target_id=?', [me, type, id]));
  const catBySlug = (slug) => db.get("SELECT id, slug, name FROM interests WHERE kind='category' AND slug = ?", [String(slug || '')]);

  const userCard = (u, me) => ({ id: u.id, username: u.username, displayName: u.display_name, bio: u.bio, accountType: u.account_type, founderNo: u.founder_no || undefined, following: !!u.following, isMe: u.id === me, avatar: require('../profilekit/avatars').avatarOf(u) });
  const USER_FOLLOW = `EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='user' AND f.target_id = u.id) AS following`;
  const SUBJ_COLS = `s.id, s.slug, s.name, c.slug AS "categorySlug", c.name AS "categoryName",
    (SELECT COUNT(*) FROM follows f WHERE f.target_type='subject' AND f.target_id = s.id) AS followers,
    EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='subject' AND f.target_id = s.id) AS following`;
  const COMM_COLS = `co.id, co.name, co.description, c.slug AS "categorySlug", c.name AS "categoryName",
    (SELECT COUNT(*) FROM follows f WHERE f.target_type='community' AND f.target_id = co.id) AS followers,
    EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='community' AND f.target_id = co.id) AS following`;
  const subjShape = (s) => ({ id: s.id, slug: s.slug, name: s.name, categorySlug: s.categorySlug, categoryName: s.categoryName, followers: s.followers, following: !!s.following });
  const commShape = (c) => ({ id: c.id, name: c.name, description: c.description, categorySlug: c.categorySlug, categoryName: c.categoryName, followers: c.followers, following: !!c.following });
  // Single expressions so the pg_trgm GIN indexes from migration 009 can serve them.
  const SEARCH_USER = "AND (u.username || ' ' || u.display_name || ' ' || u.bio) LIKE @like ESCAPE '\\'";

  async function lists(me, catId, searching = false, like = '') {
    const p = { me, cat: catId || 0, like };
    const creatorsSql = (type) => `SELECT u.*, ${require('../profilekit/avatars').avatarCols('u')}, ${USER_FOLLOW} FROM users u
      WHERE u.account_type = '${type}' AND u.id != @me AND u.onboarded
        AND EXISTS (SELECT 1 FROM creator_categories cc WHERE cc.user_id = u.id AND (@cat = 0 OR cc.interest_id = @cat))
        ${searching ? SEARCH_USER : ''}
      ORDER BY lower(u.display_name) LIMIT 60`;
    return {
      creators: (await db.all(creatorsSql('person'), p)).map((u) => userCard(u, me)),
      publishers: (await db.all(creatorsSql('publisher'), p)).map((u) => userCard(u, me)),
      subjects: (await db.all(`SELECT ${SUBJ_COLS} FROM interests s JOIN interests c ON c.id = s.parent_id
        WHERE s.kind='subject' AND (@cat = 0 OR c.id = @cat) ${searching ? "AND s.name LIKE @like ESCAPE '\\'" : ''} ORDER BY lower(s.name) LIMIT 60`, p)).map(subjShape),
      communities: (await db.all(`SELECT ${COMM_COLS} FROM communities co JOIN interests c ON c.id = co.category_id
        WHERE (@cat = 0 OR c.id = @cat) ${searching ? "AND (co.name || ' ' || co.description) LIKE @like ESCAPE '\\'" : ''} ORDER BY lower(co.name) LIMIT 60`, p)).map(commShape),
    };
  }

  // ---------- categories ----------
  app.get('/api/categories', auth, wrap(async (req, res) => {
    const rows = await db.all(`
      SELECT i.id, i.slug, i.name,
        (SELECT COUNT(*) FROM interests s WHERE s.kind='subject' AND s.parent_id = i.id) AS subjects,
        (SELECT COUNT(*) FROM communities co WHERE co.category_id = i.id) AS communities,
        (SELECT COUNT(*) FROM creator_categories cc WHERE cc.interest_id = i.id) AS creators,
        EXISTS(SELECT 1 FROM user_interests ui WHERE ui.user_id = @me AND ui.interest_id = i.id) AS picked,
        EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='category' AND f.target_id = i.id) AS following
      FROM interests i WHERE i.kind='category' ORDER BY i.id`, { me: req.user.id });
    res.json({ categories: rows });
  }));

  app.get('/api/categories/:slug', auth, wrap(async (req, res) => {
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such category.', 404);
    const me = req.user.id;
    const L = await lists(me, cat.id);
    const posts = await shapeRows(await db.all(`${POST_SELECT} WHERE p.category_id = @cat AND p.audience IS NULL ORDER BY p.id DESC LIMIT 10`, { me, cat: cat.id }), me);
    const hidden = !!(await db.get("SELECT 1 AS x FROM hidden_topics WHERE user_id=? AND target_type='category' AND target_id=?", [me, cat.id]));
    res.json({ category: { ...cat, following: await isF(me, 'category', cat.id), hidden }, ...L, posts });
  }));

  app.get('/api/discover', auth, wrap(async (req, res) => {
    const cat = req.query.category ? await catBySlug(req.query.category) : null;
    if (req.query.category && !cat) return bad(res, 'No such category.', 404);
    res.json({ category: cat, ...(await lists(req.user.id, cat && cat.id)) });
  }));

  // ---------- subjects / communities ----------
  app.post('/api/subjects', auth, wrap(async (req, res) => {
    const cat = await catBySlug(req.body?.categorySlug);
    if (!cat) return bad(res, 'Pick a category for the subject.');
    const nm = cleanName(req.body?.name);
    if (nm.length < 2 || nm.length > 60) return bad(res, 'Subject name must be 2–60 characters.');
    const slug = slugify(nm);
    if (!slug) return bad(res, 'Subject name needs letters or numbers.');
    if (await db.get("SELECT 1 AS x FROM interests WHERE kind='subject' AND parent_id=? AND slug=?", [cat.id, slug])) return bad(res, 'That subject already exists in this category — you can follow it instead.', 409);
    let id;
    try { id = await db.insert("INSERT INTO interests (kind, slug, name, parent_id, created_by) VALUES ('subject', ?, ?, ?, ?)", [slug, nm, cat.id, req.user.id]); }
    catch (e) { if (e.code === '23505') return bad(res, 'That subject already exists in this category.', 409); throw e; }
    res.json({ subject: { id, slug, name: nm, categorySlug: cat.slug, categoryName: cat.name, followers: 0, following: false } });
  }));
  app.get('/api/subjects', auth, wrap(async (req, res) => {
    const rows = await db.all(`SELECT ${SUBJ_COLS} FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.kind='subject' AND (@c = '' OR c.slug = @c) ORDER BY lower(s.name) LIMIT 500`, { me: req.user.id, c: String(req.query.category || '') });
    res.json({ subjects: rows.map(subjShape) });
  }));
  app.post('/api/communities', auth, wrap(async (req, res) => {
    const cat = await catBySlug(req.body?.categorySlug);
    if (!cat) return bad(res, 'Pick a category for the community.');
    const nm = cleanName(req.body?.name);
    const desc = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    if (nm.length < 3 || nm.length > 60) return bad(res, 'Community name must be 3–60 characters.');
    if (desc.length > 280) return bad(res, 'Description must be 280 characters or fewer.');
    const slug = slugify(nm);
    if (!slug) return bad(res, 'Community name needs letters or numbers.');
    if (await db.get('SELECT 1 AS x FROM communities WHERE category_id=? AND slug=?', [cat.id, slug])) return bad(res, 'That community already exists in this category.', 409);
    let id;
    try { id = await db.insert('INSERT INTO communities (category_id, slug, name, description, created_by) VALUES (?,?,?,?,?)', [cat.id, slug, nm, desc, req.user.id]); }
    catch (e) { if (e.code === '23505') return bad(res, 'That community already exists in this category.', 409); throw e; }
    res.json({ community: { id, name: nm, description: desc, categorySlug: cat.slug, categoryName: cat.name, followers: 0, following: false } });
  }));
  app.get('/api/communities/:id', auth, validate({ params: z.object({ id: idSchema }) }), pageQuery, wrap(async (req, res) => {
    const me = req.user.id;
    const c = await db.get(`SELECT ${COMM_COLS} FROM communities co JOIN interests c ON c.id = co.category_id WHERE co.id = @id`, { me, id: req.params.id });
    if (!c) return bad(res, 'Community not found.', 404);
    const before = req.valid.query.before;
    const rows = await db.all(`${POST_SELECT} WHERE p.community_id = @cid AND p.audience IS NULL AND p.id < @before ORDER BY p.id DESC LIMIT 21`, { me, cid: c.id, before });
    const posts = await shapeRows(rows.slice(0, 20), me);
    res.json({ community: commShape(c), posts, next: rows.length > 20 ? posts[posts.length - 1].id : null });
  }));

  // ---------- profiles ----------
  app.get('/api/users/lookup', auth, wrap(async (req, res) => {
    const u = await db.get(`SELECT u.*, ${require('../profilekit/avatars').avatarCols('u')}, ${USER_FOLLOW} FROM users u WHERE lower(u.username) = lower(@un)`, { me: req.user.id, un: String(req.query.username || '').replace(/^@/, '') });
    if (!u) return bad(res, 'No creator with that username.', 404);
    res.json({ user: userCard(u, req.user.id) });
  }));
  app.get('/api/users/:username', auth, pageQuery, wrap(async (req, res) => {
    const me = req.user.id;
    const u = await db.get(`SELECT u.*, ${require('../profilekit/avatars').avatarCols('u')}, ${USER_FOLLOW} FROM users u WHERE lower(u.username) = lower(@un)`, { me, un: String(req.params.username).slice(0, 40) });
    if (!u || (u.standing === 'banned' && u.id !== me && req.user.role !== 'admin')) return bad(res, 'No such user.', 404);
    const before = req.valid.query.before;
    const capOnly = req.query.captures === '1';
    const rows = await db.all(`${POST_SELECT} WHERE p.user_id = @uid AND (p.audience IS NULL OR p.user_id = @me) ${capOnly ? 'AND p.is_capture' : ''} AND p.id < @before ORDER BY p.id DESC LIMIT 21`, { me, uid: u.id, before });
    const posts = await shapeRows(rows.slice(0, 20), me);
    const stat = async (sql) => (await db.get(sql, [u.id])).n;
    const prof = require('../profilekit');
    res.json({
      user: userCard(u, me),
      profile: await prof.profileExtras(u.id),
      pinnedPost: await prof.pinnedPost(u.id, me),
      relationship: u.id === me ? null : {
        blocked: !!(await db.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [me, u.id])),
        muted: !!(await db.get('SELECT 1 AS x FROM user_mutes WHERE user_id = ? AND muted_id = ?', [me, u.id])),
      },
      postsIn: await db.all('SELECT i.slug, i.name FROM creator_categories cc JOIN interests i ON i.id = cc.interest_id WHERE cc.user_id = ? ORDER BY i.id', [u.id]),
      stats: {
        posts: await stat('SELECT COUNT(*) AS n FROM posts WHERE user_id = ?'),
        captures: await stat('SELECT COUNT(*) AS n FROM posts WHERE user_id = ? AND is_capture'),
        followers: await stat("SELECT COUNT(*) AS n FROM follows WHERE target_type='user' AND target_id = ?"),
      },
      posts, next: rows.length > 20 ? posts[posts.length - 1].id : null,
    });
  }));

  // ---------- follows (polymorphic) ----------
  app.post('/api/follows', auth, wrap(async (req, res) => {
    const { type, id } = req.body || {};
    if (!FOLLOW_TYPES.includes(type) || !Number.isInteger(id) || id < 1 || id > MAX_ID) return bad(res, 'Invalid follow target.');
    if (!(await db.get(TARGETS[type], [id]))) return bad(res, 'That does not exist.', 404);
    if (type === 'user' && id === req.user.id) return bad(res, "You can't follow yourself — your own posts always show in your feed.");
    if (type === 'user' && await db.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', [req.user.id, id, id, req.user.id])) return bad(res, "You can't follow this account.", 403);
    try { await guard.checkFollow(req.user); } catch (e) { return guard.answer(res, e); }
    // Limit check + insert under a per-user transaction lock, so parallel follows can't overshoot the limit.
    // INSERT ... ON CONFLICT DO NOTHING keeps double taps to one row (and so one notification).
    const r = await db.tx(async (t) => {
      await t.get('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', ['follow:' + req.user.id]);
      if ((await t.get('SELECT COUNT(*) AS n FROM follows WHERE user_id = ?', [req.user.id])).n >= FOLLOW_LIMIT) return null;
      return t.run('INSERT OR IGNORE INTO follows (user_id, target_type, target_id) VALUES (?,?,?)', [req.user.id, type, id]);
    });
    if (!r) return bad(res, `You can follow up to ${FOLLOW_LIMIT} sources. Unfollow something first.`, 409);
    if (r.changes && type === 'user') await notify(id, 'follow', req.user.id);
    if (r.changes) jobs.enqueue('becka.refresh', { userId: req.user.id }, { dedupeKey: 'becka:' + req.user.id, delayMs: 2000, maxAttempts: 2 }).catch(() => {});
    // Followed means on your feed: fetch its sources now (bounded) and say what is on the feed.
    res.json({ ok: true, feed: await follow.afterFollow(req.user.id, [{ type, id }], { prefParams }) });
  }));
  app.delete('/api/follows', auth, wrap(async (req, res) => {
    const { type, id } = req.body || {};
    if (!FOLLOW_TYPES.includes(type) || !Number.isInteger(id) || id < 1 || id > MAX_ID) return bad(res, 'Invalid follow target.');
    const r = await db.run('DELETE FROM follows WHERE user_id=? AND target_type=? AND target_id=?', [req.user.id, type, id]);
    if (r.changes) jobs.enqueue('becka.refresh', { userId: req.user.id }, { dedupeKey: 'becka:' + req.user.id, delayMs: 2000, maxAttempts: 2 }).catch(() => {});
    res.json({ ok: true });
  }));

  // ---------- Following manager ----------
  app.get('/api/following', auth, wrap(async (req, res) => {
    const me = req.user.id;
    // One set-based query per follow type (this used to issue 2 queries per followed source).
    const last = (col, ref) => `(SELECT pp.created_at FROM posts pp WHERE pp.${col} = ${ref} ORDER BY pp.id DESC LIMIT 1) AS "lastPostAt",
      (SELECT COUNT(*) FROM posts pp WHERE pp.${col} = ${ref}) AS "postCount"`; // col/ref are fixed literals below
    const users = (await db.all(`SELECT u.*, ${require('../profilekit/avatars').avatarCols('u')}, fw.created_at AS since, ${last('user_id', 'u.id')} FROM follows fw JOIN users u ON u.id = fw.target_id
      WHERE fw.user_id = @me AND fw.target_type = 'user' ORDER BY fw.created_at DESC, fw.id DESC`, { me }))
      .map((u) => ({ ...userCard({ ...u, following: true }, me), since: u.since, lastPostAt: u.lastPostAt, posts: u.postCount }));
    const subjects = (await db.all(`SELECT ${SUBJ_COLS}, fw.created_at AS since, ${last('subject_id', 's.id')} FROM follows fw JOIN interests s ON s.id = fw.target_id JOIN interests c ON c.id = s.parent_id
      WHERE fw.user_id = @me AND fw.target_type = 'subject' ORDER BY fw.created_at DESC, fw.id DESC`, { me })).map((r) => ({ ...subjShape(r), since: r.since, lastPostAt: r.lastPostAt, posts: r.postCount }));
    const communities = (await db.all(`SELECT ${COMM_COLS}, fw.created_at AS since, ${last('community_id', 'co.id')} FROM follows fw JOIN communities co ON co.id = fw.target_id JOIN interests c ON c.id = co.category_id
      WHERE fw.user_id = @me AND fw.target_type = 'community' ORDER BY fw.created_at DESC, fw.id DESC`, { me })).map((r) => ({ ...commShape(r), since: r.since, lastPostAt: r.lastPostAt, posts: r.postCount }));
    const categories = (await db.all(`SELECT i.id, i.slug, i.name, fw.created_at AS since, ${last('category_id', 'i.id')} FROM follows fw JOIN interests i ON i.id = fw.target_id AND i.kind = 'category'
      WHERE fw.user_id = @me AND fw.target_type = 'category' ORDER BY fw.created_at DESC, fw.id DESC`, { me })).map((r) => ({ id: r.id, slug: r.slug, name: r.name, since: r.since, lastPostAt: r.lastPostAt, posts: r.postCount }));
    const centers = (await db.all(`SELECT ce.id, ce.name, fw.created_at AS since, ${last('center_id', 'ce.id')} FROM follows fw JOIN centers ce ON ce.id = fw.target_id
      WHERE fw.user_id = @me AND fw.target_type = 'center' ORDER BY fw.created_at DESC, fw.id DESC`, { me })).map((r) => ({ id: r.id, name: r.name, since: r.since, lastPostAt: r.lastPostAt, posts: r.postCount }));
    const sources = (await db.all(`SELECT s.id, s.name, s.kind, s.homepage, fw.created_at AS since,
        (SELECT si.published_at FROM source_items si WHERE si.source_id = s.id ORDER BY si.published_at DESC LIMIT 1) AS "lastPostAt",
        (SELECT COUNT(*) FROM source_items si WHERE si.source_id = s.id) AS "postCount"
      FROM follows fw JOIN sources s ON s.id = fw.target_id WHERE fw.user_id = @me AND fw.target_type = 'source' ORDER BY fw.created_at DESC, fw.id DESC`, { me }))
      .map((r) => ({ id: r.id, name: r.name, kind: r.kind, homepage: r.homepage, since: r.since, lastPostAt: r.lastPostAt ? new Date(r.lastPostAt).toISOString() : null, posts: r.postCount }));
    const products = (await db.all(`SELECT pr.id, pr.name, pr.brand, pr.image_url AS image, pr.slug, fw.created_at AS since, ${last('product_id', 'pr.id')} FROM follows fw JOIN products pr ON pr.id = fw.target_id
      WHERE fw.user_id = @me AND fw.target_type = 'product' ORDER BY fw.created_at DESC, fw.id DESC`, { me })).map((r) => ({ id: r.id, name: r.name, brand: r.brand, image: r.image, slug: r.slug, since: r.since, lastPostAt: r.lastPostAt, posts: r.postCount }));
    res.json({ creators: users.filter((u) => u.accountType === 'person'), publishers: users.filter((u) => u.accountType === 'publisher'), subjects, communities, categories, centers, sources, products });
  }));

  // ---------- Search ----------
  app.get('/api/search', auth, pageQuery, wrap(async (req, res) => {
    const q = cleanName(req.query.q);
    if (q.length < 2) return bad(res, 'Type at least 2 characters.');
    if (q.length > 80) return bad(res, 'Search is limited to 80 characters.');
    const me = req.user.id;
    try {
      const prefs = await feedPrefs(me);
      if (prefs.record_searches) {
        await db.run(`INSERT INTO search_queries (user_id, query, count, last_at) VALUES (?,?,1,?)
          ON CONFLICT (user_id, lower(query)) DO UPDATE SET count = search_queries.count + 1, last_at = EXCLUDED.last_at`, [me, q, nowIso()]);
      }
    } catch (e) { log.warn('search.record_failed', { err: e.message }); }
    const like = `%${likeEsc(q)}%`;
    const interests = await db.all(`SELECT i.id, i.slug, i.name,
        EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = i.id) AS following
      FROM interests i WHERE i.kind='category' AND i.name LIKE @like ESCAPE '\\' ORDER BY i.id`, { me, like });
    const L = await lists(me, null, true, like);
    // Posts: full-text (GIN on posts.search_tsv, prefix terms) OR the post's subject/category/center name matches
    // (small tables, trigram-indexed) OR - when pg_trgm is installed - an indexed substring match on body/place.
    // Still newest-first, never ranked by engagement. Keyset-paged with ?before=<post id>.
    const tsq = tsQuery(q);
    const before = req.valid.query.before;
    const rows = await db.all(`${searchIdsSql(features.trgm)} ${POST_SELECT} WHERE p.id IN (SELECT id FROM top) ORDER BY p.id DESC`,
      { me, like, before, lim: 21, hasts: !!tsq, tsq: tsq || 'x' });
    const page = rows.slice(0, 20);
    const centers = await db.all("SELECT id, name FROM centers WHERE name LIKE ? ESCAPE '\\' ORDER BY lower(name) LIMIT 20", [like]);
    const followedC = new Set((await db.all("SELECT target_id AS id FROM follows WHERE user_id=? AND target_type='center'", [me])).map((r) => r.id));
    const posts = await shapeRows(page, me);
    res.json({ q, interests, ...L, posts, next: rows.length > 20 ? posts[posts.length - 1].id : null, centers: centers.map((c) => ({ ...c, following: followedC.has(c.id) })) });
  }));
};
