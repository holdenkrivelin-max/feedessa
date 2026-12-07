// Follow with Beck & Becka (mounted by src/app.js):
//   GET  /api/follow/map[?strip=1]   Beck's map: topics, news sources, public figures, publishers, people, places + bundles
//   POST /api/follow/all             Becka's "Follow all" on a bundle the person is looking at (only what they tapped)
//   GET  /api/follow/nudges[?ref=]   "You keep opening Film - follow it?"
//   POST /api/follow/dismiss         Not now (remembered; Becka never asks about it again)
//   GET  /api/follow/manage          the Following screen: Becka's tidy-ups + Beck's gaps
// Every write here is the direct result of a tap. Nothing is ever followed automatically.
const { db, bad, wrap, slugify, MAX_ID, prefParams } = require('../lib');
const kb = require('../knowledge');
const guard = require('../safety/guard');
const jobs = require('../jobs');
const log = require('../log');
const F = require('./index');
const M = require('./map');

const FOLLOW_LIMIT = Number(process.env.FOLLOW_LIMIT) || 2000;
const TARGETS = {
  user: "SELECT id FROM users WHERE id = ? AND standing <> 'banned'",
  subject: "SELECT id FROM interests WHERE kind='subject' AND id = ?",
  category: "SELECT id FROM interests WHERE kind='category' AND id = ?",
  community: 'SELECT id FROM communities WHERE id = ?',
  center: 'SELECT id FROM centers WHERE id = ?',
  source: 'SELECT id FROM sources WHERE id = ? AND active',
  product: 'SELECT id FROM products WHERE id = ?',
};

// A Beck topic -> its real subject row (created on first follow, exactly like /api/beck/follow-topic).
async function topicSubject(t, me) {
  const find = () => db.get(`SELECT s.id FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.kind = 'subject' AND c.slug = ? AND (s.slug = ? OR lower(s.name) = lower(?))`, [t.category, t.slug, t.name]);
  let sub = await find();
  if (!sub) {
    const cat = await db.get("SELECT id FROM interests WHERE kind = 'category' AND slug = ?", [t.category]);
    await db.run('INSERT OR IGNORE INTO interests (kind, slug, name, parent_id, created_by) VALUES (?,?,?,?,?)', ['subject', slugify(t.slug) || t.slug, t.name, cat.id, me]);
    sub = await find();
  }
  return sub;
}

module.exports = (app) => {
  const auth = app.locals.auth;

  app.get('/api/follow/map', auth, wrap(async (req, res) => {
    const strip = req.query.strip === '1';
    const [map, nudges] = await Promise.all([M.beckMap(req.user.id, { strip }), F.nudges(req.user.id, { limit: strip ? 1 : 3 })]);
    res.json({ ...map, nudges });
  }));

  // Follow several things the person chose in one tap (a Beck bundle, or "Follow" on a nudge/map card).
  app.post('/api/follow/all', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const list = Array.isArray(req.body?.items) ? req.body.items.slice(0, 13) : [];
    if (!list.length || list.length > 12) return bad(res, 'Pick between 1 and 12 things to follow.');
    try { await guard.checkFollow(req.user); } catch (e) { return guard.answer(res, e); }
    const targets = [];
    for (const it of list) {
      if (it && typeof it.topic === 'string') {
        const t = kb.topic(it.topic); if (!t) return bad(res, 'Unknown topic.');
        targets.push({ type: 'subject', id: (await topicSubject(t, me)).id, topic: t.key });
        continue;
      }
      const type = it && it.type; const id = it && it.id;
      if (!TARGETS[type] || !Number.isInteger(id) || id < 1 || id > MAX_ID) return bad(res, 'Invalid follow target.');
      if (!(await db.get(TARGETS[type], [id]))) return bad(res, 'One of those no longer exists.', 404);
      if (type === 'user' && id === me) return bad(res, 'Your own posts always show in your feed.');
      if (type === 'user' && await db.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', [me, id, id, me])) return bad(res, "You can't follow this account.", 403);
      targets.push({ type, id });
    }
    const added = await db.tx(async (t) => {
      await t.get('SELECT pg_advisory_xact_lock(hashtext(?)) AS x', ['follow:' + me]);
      const have = Number((await t.get('SELECT COUNT(*) AS n FROM follows WHERE user_id = ?', [me])).n);
      if (have + targets.length > FOLLOW_LIMIT) return null;
      let n = 0;
      for (const x of targets) n += (await t.run('INSERT OR IGNORE INTO follows (user_id, target_type, target_id) VALUES (?,?,?)', [me, x.type, x.id])).changes;
      return n;
    });
    if (added === null) return bad(res, `You can follow up to ${FOLLOW_LIMIT} things. Unfollow something first.`, 409);
    const { notify } = require('../lib');
    for (const x of targets) if (x.type === 'user') await notify(x.id, 'follow', me).catch(() => {});
    if (added) jobs.enqueue('becka.refresh', { userId: me }, { dedupeKey: 'becka:' + me, delayMs: 2000, maxAttempts: 2 }).catch(() => {});
    const feed = await F.afterFollow(me, targets, { prefParams });
    const name = typeof req.body?.name === 'string' ? req.body.name.slice(0, 60) : null;
    res.json({ ok: true, added, followed: targets.map((x) => ({ type: x.type, id: x.id, topic: x.topic })), feed: { ...feed, label: name || feed.label } });
  }));

  app.get('/api/follow/nudges', auth, wrap(async (req, res) => {
    const ref = typeof req.query.ref === 'string' && /^[a-z]+:[A-Za-z0-9/_.-]{1,120}$/.test(req.query.ref) ? req.query.ref : null;
    res.json({ nudges: await F.nudges(req.user.id, { ref, limit: ref ? 1 : 3 }) });
  }));

  app.post('/api/follow/dismiss', auth, wrap(async (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.slice(0, 160) : '';
    if (!/^(map:(topic|source|user|center|bundle|gap):|becka:open:|tidy:)[A-Za-z0-9:/_.-]+$/.test(key)) return bad(res, 'Nothing to dismiss.');
    await db.run('INSERT OR IGNORE INTO becka_dismissals (user_id, key) VALUES (?,?)', [req.user.id, key]);
    res.json({ ok: true });
  }));

  app.get('/api/follow/manage', auth, wrap(async (req, res) => {
    const [tidy, gaps] = await Promise.all([M.tidy(req.user.id), M.gaps(req.user.id)]);
    res.json({ tidy, gaps, note: 'Becka and Beck only suggest. Nothing is followed or unfollowed unless you tap it.' });
  }));

  const prune = () => F.pruneOpens().catch((e) => log.warn('follow.prune_failed', { err: e.message }));
  setTimeout(prune, 60e3).unref();
  setInterval(prune, 12 * 3600e3).unref();
};
