// Discover, Search, Following manager, categories/subjects/communities, profiles, follows.
const { db, bad, wrap, slugify, cleanName, publicUser, likeEsc, notify, intParam, MAX_ID, POST_SELECT, shapeRows, feedPrefs, nowIso } = require('../lib');

module.exports = (app) => {
  const auth = app.locals.auth;
  const FOLLOW_TYPES = ['user', 'subject', 'category', 'community', 'center'];
  const TARGETS = {
    user: 'SELECT id FROM users WHERE id = ?',
    subject: "SELECT id FROM interests WHERE kind='subject' AND id = ?",
    category: "SELECT id FROM interests WHERE kind='category' AND id = ?",
    community: 'SELECT id FROM communities WHERE id = ?',
    center: 'SELECT id FROM centers WHERE id = ?',
  };
  const isF = async (me, type, id) => !!(await db.get('SELECT 1 AS x FROM follows WHERE user_id=? AND target_type=? AND target_id=?', [me, type, id]));
  const catBySlug = (slug) => db.get("SELECT id, slug, name FROM interests WHERE kind='category' AND slug = ?", [String(slug || '')]);

  const userCard = (u, me) => ({ id: u.id, username: u.username, displayName: u.display_name, bio: u.bio, accountType: u.account_type, following: !!u.following, isMe: u.id === me });
  const USER_FOLLOW = `EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='user' AND f.target_id = u.id) AS following`;
  const SUBJ_COLS = `s.id, s.slug, s.name, c.slug AS "categorySlug", c.name AS "categoryName",
    (SELECT COUNT(*) FROM follows f WHERE f.target_type='subject' AND f.target_id = s.id) AS followers,
    EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='subject' AND f.target_id = s.id) AS following`;
  const COMM_COLS = `co.id, co.name, co.description, c.slug AS "categorySlug", c.name AS "categoryName",
    (SELECT COUNT(*) FROM follows f WHERE f.target_type='community' AND f.target_id = co.id) AS followers,
    EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='community' AND f.target_id = co.id) AS following`;
  const subjShape = (s) => ({ id: s.id, slug: s.slug, name: s.name, categorySlug: s.categorySlug, categoryName: s.categoryName, followers: s.followers, following: !!s.following });
  const commShape = (c) => ({ id: c.id, name: c.name, description: c.description, categorySlug: c.categorySlug, categoryName: c.categoryName, followers: c.followers, following: !!c.following });
  const SEARCH_USER = "AND (u.username LIKE @like ESCAPE '\\' OR u.display_name LIKE @like ESCAPE '\\' OR u.bio LIKE @like ESCAPE '\\')";

  async function lists(me, catId, searching = false, like = '') {
    const p = { me, cat: catId || 0, like };
    const creatorsSql = (type) => `SELECT u.*, ${USER_FOLLOW} FROM users u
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
        WHERE (@cat = 0 OR c.id = @cat) ${searching ? "AND (co.name LIKE @like ESCAPE '\\' OR co.description LIKE @like ESCAPE '\\')" : ''} ORDER BY lower(co.name) LIMIT 60`, p)).map(commShape),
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
    const posts = await shapeRows(await db.all(`${POST_SELECT} WHERE p.category_id = @cat ORDER BY p.id DESC LIMIT 10`, { me, cat: cat.id }), me);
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
  app.get('/api/communities/:id', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const c = await db.get(`SELECT ${COMM_COLS} FROM communities co JOIN interests c ON c.id = co.category_id WHERE co.id = @id`, { me, id: intParam(req.params.id) });
    if (!c) return bad(res, 'Community not found.', 404);
    const before = intParam(req.query.before) || MAX_ID;
    const rows = await db.all(`${POST_SELECT} WHERE p.community_id = @cid AND p.id < @before ORDER BY p.id DESC LIMIT 21`, { me, cid: c.id, before });
    const posts = await shapeRows(rows.slice(0, 20), me);
    res.json({ community: commShape(c), posts, next: rows.length > 20 ? posts[posts.length - 1].id : null });
  }));

  // ---------- profiles ----------
  app.get('/api/users/lookup', auth, wrap(async (req, res) => {
    const u = await db.get(`SELECT u.*, ${USER_FOLLOW} FROM users u WHERE lower(u.username) = lower(@un)`, { me: req.user.id, un: String(req.query.username || '').replace(/^@/, '') });
    if (!u) return bad(res, 'No creator with that username.', 404);
    res.json({ user: userCard(u, req.user.id) });
  }));
  app.get('/api/users/:username', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const u = await db.get(`SELECT u.*, ${USER_FOLLOW} FROM users u WHERE lower(u.username) = lower(@un)`, { me, un: req.params.username });
    if (!u) return bad(res, 'No such user.', 404);
    const before = intParam(req.query.before) || MAX_ID;
    const capOnly = req.query.captures === '1';
    const rows = await db.all(`${POST_SELECT} WHERE p.user_id = @uid ${capOnly ? 'AND p.is_capture' : ''} AND p.id < @before ORDER BY p.id DESC LIMIT 21`, { me, uid: u.id, before });
    const posts = await shapeRows(rows.slice(0, 20), me);
    const stat = async (sql) => (await db.get(sql, [u.id])).n;
    res.json({
      user: userCard(u, me),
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
    const r = await db.run('INSERT OR IGNORE INTO follows (user_id, target_type, target_id) VALUES (?,?,?)', [req.user.id, type, id]);
    if (r.changes && type === 'user') await notify(id, 'follow', req.user.id);
    res.json({ ok: true });
  }));
  app.delete('/api/follows', auth, wrap(async (req, res) => {
    const { type, id } = req.body || {};
    if (!FOLLOW_TYPES.includes(type) || !Number.isInteger(id)) return bad(res, 'Invalid follow target.');
    await db.run('DELETE FROM follows WHERE user_id=? AND target_type=? AND target_id=?', [req.user.id, type, id]);
    res.json({ ok: true });
  }));

  // ---------- Following manager ----------
  app.get('/api/following', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const f = (type) => db.all('SELECT target_id AS id, created_at FROM follows WHERE user_id=? AND target_type=? ORDER BY created_at DESC, id DESC', [me, type]);
    const lastAt = (col, id) => db.get(`SELECT MAX(created_at) AS t, COUNT(*) AS n FROM posts WHERE ${col} = ?`, [id]); // col is a fixed literal below
    const users = [];
    for (const r of await f('user')) {
      const u = await db.get('SELECT * FROM users WHERE id = ?', [r.id]);
      const l = await lastAt('user_id', r.id);
      users.push({ ...userCard({ ...u, following: true }, me), since: r.created_at, lastPostAt: l.t, posts: l.n });
    }
    const subjects = [];
    for (const r of await f('subject')) {
      const s = await db.get(`SELECT ${SUBJ_COLS} FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.id = @id`, { me, id: r.id });
      const l = await lastAt('subject_id', r.id);
      subjects.push({ ...subjShape(s), since: r.created_at, lastPostAt: l.t, posts: l.n });
    }
    const communities = [];
    for (const r of await f('community')) {
      const c = await db.get(`SELECT ${COMM_COLS} FROM communities co JOIN interests c ON c.id = co.category_id WHERE co.id = @id`, { me, id: r.id });
      const l = await lastAt('community_id', r.id);
      communities.push({ ...commShape(c), since: r.created_at, lastPostAt: l.t, posts: l.n });
    }
    const categories = [];
    for (const r of await f('category')) {
      const c = await db.get('SELECT id, slug, name FROM interests WHERE id = ?', [r.id]);
      const l = await lastAt('category_id', r.id);
      categories.push({ ...c, since: r.created_at, lastPostAt: l.t, posts: l.n });
    }
    const centers = [];
    for (const r of await f('center')) {
      const c = await db.get('SELECT id, name FROM centers WHERE id = ?', [r.id]);
      if (!c) continue;
      const l = await lastAt('center_id', r.id);
      centers.push({ ...c, since: r.created_at, lastPostAt: l.t, posts: l.n });
    }
    res.json({ creators: users.filter((u) => u.accountType === 'person'), publishers: users.filter((u) => u.accountType === 'publisher'), subjects, communities, categories, centers });
  }));

  // ---------- Search ----------
  app.get('/api/search', auth, wrap(async (req, res) => {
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
    } catch (e) { console.warn('[search] record failed', e.message); }
    const like = `%${likeEsc(q)}%`;
    const interests = await db.all(`SELECT i.id, i.slug, i.name,
        EXISTS(SELECT 1 FROM follows f WHERE f.user_id=@me AND f.target_type='category' AND f.target_id = i.id) AS following
      FROM interests i WHERE i.kind='category' AND i.name LIKE @like ESCAPE '\\' ORDER BY i.id`, { me, like });
    const L = await lists(me, null, true, like);
    const rows = await db.all(`${POST_SELECT} WHERE (p.body LIKE @like ESCAPE '\\' OR p.place_name LIKE @like ESCAPE '\\' OR p.link_url LIKE @like ESCAPE '\\'
        OR ce.name LIKE @like ESCAPE '\\' OR s.name LIKE @like ESCAPE '\\' OR c.name LIKE @like ESCAPE '\\') ORDER BY p.id DESC LIMIT 20`, { me, like });
    const centers = await db.all("SELECT id, name FROM centers WHERE name LIKE ? ESCAPE '\\' ORDER BY lower(name) LIMIT 20", [like]);
    const followedC = new Set((await db.all("SELECT target_id AS id FROM follows WHERE user_id=? AND target_type='center'", [me])).map((r) => r.id));
    res.json({ q, interests, ...L, posts: await shapeRows(rows, me), centers: centers.map((c) => ({ ...c, following: followedC.has(c.id) })) });
  }));
};
