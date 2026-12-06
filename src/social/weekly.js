// Weekly "What's In" predictions (free points only) and "Best of the Week" polls.
//
// Points: everyone gets WEEKLY_ALLOWANCE free points each week. Points cannot be bought, sold, cashed
// out or transferred; there is no endpoint that adds points other than the allowance and payouts.
//
// "Hottest topic" is measured from real activity in the week, with a public formula:
//   score = 3 × new follows of the topic (the category, its subjects or communities)
//         + 2 × new posts in the topic
//         + 1 × new likes on posts in the topic
// The week resolves Monday 00:00 America/New_York. Each winning stake pays back 2× (stake + equal winnings).
// If nothing happened at all (every score 0) stakes are refunded. Resolution is idempotent and runs
// on startup and lazily on requests, because the free host sleeps.
const { db, bad, wrap, intParam } = require('../lib');
const { weekInfo, bounds, WEEK_RE } = require('./week');

const WEEKLY_ALLOWANCE = 100;
const PAYOUT_MULTIPLIER = 2;
const WEIGHTS = { follows: 3, posts: 2, likes: 1 };
const FORMULA = `score = ${WEIGHTS.follows} × new follows + ${WEIGHTS.posts} × new posts + ${WEIGHTS.likes} × new likes (this week, Monday 12:00 AM ET to the next Monday)`;
const MAX_NOMINATIONS_PER_USER = 3;

async function balance(uid, t = db) { return Number((await t.get('SELECT COALESCE(SUM(delta), 0) AS b FROM points_ledger WHERE user_id = ?', [uid])).b) || 0; }
async function ensureAllowance(uid, week) {
  await db.run("INSERT INTO points_ledger (user_id, delta, reason, week_start) VALUES (?,?, 'allowance', ?) ON CONFLICT (user_id, week_start) WHERE reason = 'allowance' DO NOTHING", [uid, WEEKLY_ALLOWANCE, week]);
}

// Real counts per category for one week.
async function weekScores(week) {
  const b = await bounds(week);
  const rows = await db.all(`SELECT c.id, c.slug, c.name,
      (SELECT COUNT(*) FROM follows f WHERE f.created_at >= @s AND f.created_at < @e AND (
          (f.target_type = 'category' AND f.target_id = c.id)
          OR (f.target_type = 'subject' AND f.target_id IN (SELECT id FROM interests WHERE kind = 'subject' AND parent_id = c.id))
          OR (f.target_type = 'community' AND f.target_id IN (SELECT id FROM communities WHERE category_id = c.id)))) AS follows,
      (SELECT COUNT(*) FROM posts p WHERE p.category_id = c.id AND p.created_at >= @s AND p.created_at < @e) AS posts,
      (SELECT COUNT(*) FROM likes l JOIN posts p ON p.id = l.post_id WHERE p.category_id = c.id AND l.created_at >= @s AND l.created_at < @e) AS likes
    FROM interests c WHERE c.kind = 'category' ORDER BY c.id`, { s: b.start, e: b.end });
  return rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, follows: r.follows, posts: r.posts, likes: r.likes, score: WEIGHTS.follows * r.follows + WEIGHTS.posts * r.posts + WEIGHTS.likes * r.likes }));
}

// Resolve every finished week that has stakes and no result yet. Safe to call any number of times,
// from any number of processes: the prediction_weeks insert is the once-only guard, inside a transaction
// with an advisory lock, and payouts have a unique (ref_id, reason) index as a second guard.
let lastCheck = 0; let running = null;
async function resolveDue({ force = false } = {}) {
  if (running) return running;
  if (!force && Date.now() - lastCheck < 60000) return 0;
  lastCheck = Date.now();
  running = (async () => {
    const w = await weekInfo();
    const due = await db.all('SELECT DISTINCT p.week_start FROM predictions p WHERE p.week_start < ? AND NOT EXISTS (SELECT 1 FROM prediction_weeks pw WHERE pw.week_start = p.week_start) ORDER BY p.week_start', [w.current]);
    let n = 0;
    for (const { week_start: week } of due) if (await resolveWeek(week)) n++;
    return n;
  })().finally(() => { running = null; });
  return running;
}
async function resolveWeek(week) {
  const scores = await weekScores(week);
  const max = Math.max(...scores.map((s) => s.score));
  const winners = max > 0 ? scores.filter((s) => s.score === max).map((s) => s.id) : [];
  return db.tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(727275)');
    const ins = await t.run('INSERT INTO prediction_weeks (week_start, scores, winners) VALUES (?, ?, ?) ON CONFLICT (week_start) DO NOTHING', [week, JSON.stringify({ formula: FORMULA, weights: WEIGHTS, scores }), winners]);
    if (!ins.changes) return false;
    const preds = await t.all('SELECT id, user_id, category_id, stake FROM predictions WHERE week_start = ? AND payout IS NULL', [week]);
    for (const p of preds) {
      let payout = 0; let reason = null;
      if (!winners.length) { payout = p.stake; reason = 'refund'; } else if (winners.includes(p.category_id)) { payout = p.stake * PAYOUT_MULTIPLIER; reason = 'payout'; }
      await t.run('UPDATE predictions SET payout = ? WHERE id = ?', [payout, p.id]);
      if (reason) await t.run("INSERT INTO points_ledger (user_id, delta, reason, week_start, ref_id) VALUES (?,?,?,?,?) ON CONFLICT (ref_id, reason) WHERE reason IN ('payout','refund') DO NOTHING", [p.user_id, payout, reason, week, p.id]);
    }
    return true;
  });
}

async function leaderboard(week) {
  const rows = await db.all(`SELECT u.id, u.username, u.display_name, SUM(p.stake) AS staked, SUM(COALESCE(p.payout, 0)) AS won
    FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.week_start = ? GROUP BY u.id, u.username, u.display_name
    ORDER BY SUM(COALESCE(p.payout, 0)) - SUM(p.stake) DESC, SUM(p.stake) DESC, u.id LIMIT 25`, [week]);
  return rows.map((r, i) => ({ rank: i + 1, user: { id: r.id, username: r.username, displayName: r.display_name }, staked: Number(r.staked), won: Number(r.won), net: Number(r.won) - Number(r.staked) }));
}

// ---------- polls ----------
const NOM_TYPES = ['post', 'user', 'subject', 'community'];
async function catBySlug(slug) { return db.get("SELECT id, slug, name FROM interests WHERE kind='category' AND slug = ?", [String(slug || '')]); }
// Shape nominations with their real targets; anything whose target was deleted drops out.
async function shapeNominations(week, catId, me, withCounts) {
  const rows = await db.all(`SELECT n.*, nu.username AS by_username,
      (SELECT COUNT(*) FROM poll_votes v WHERE v.nomination_id = n.id) AS votes
    FROM poll_nominations n LEFT JOIN users nu ON nu.id = n.nominated_by
    WHERE n.week_start = ? AND n.category_id = ? ORDER BY n.id`, [week, catId]);
  const out = [];
  for (const n of rows) {
    let target = null;
    if (n.target_type === 'post') {
      const p = await db.get('SELECT p.id, p.body, p.kind, p.media_path, p.media_type, p.link_url, p.user_id, u.username, u.display_name FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?', [n.target_id]);
      if (p) target = { id: p.id, title: p.body ? p.body.slice(0, 140) : (p.kind === 'link' ? p.link_url : `A ${p.kind} post`), subtitle: `Post by ${p.display_name} (@${p.username})`, href: '#/post/' + p.id, authorId: p.user_id, media: p.media_path && p.media_type.startsWith('image/') ? '/uploads/' + p.media_path : null };
    } else if (n.target_type === 'user') {
      const u = await db.get('SELECT id, username, display_name, account_type FROM users WHERE id = ?', [n.target_id]);
      if (u) target = { id: u.id, title: u.display_name, subtitle: `@${u.username} · ${u.account_type === 'publisher' ? 'Publisher' : 'Creator'}`, href: '#/u/' + u.username };
    } else if (n.target_type === 'subject') {
      const s = await db.get("SELECT id, name FROM interests WHERE kind='subject' AND id = ?", [n.target_id]);
      if (s) target = { id: s.id, title: s.name, subtitle: 'Subject', href: null };
    } else {
      const c = await db.get('SELECT id, name FROM communities WHERE id = ?', [n.target_id]);
      if (c) target = { id: c.id, title: c.name, subtitle: 'Community', href: '#/c/' + c.id };
    }
    if (!target) continue;
    const followType = n.target_type === 'post' ? 'user' : n.target_type;
    const followId = n.target_type === 'post' ? target.authorId : target.id;
    const following = !!(await db.get('SELECT 1 AS x FROM follows WHERE user_id = ? AND target_type = ? AND target_id = ?', [me, followType, followId]));
    out.push({ id: n.id, type: n.target_type, target, nominatedBy: n.by_username, createdAt: n.created_at, votes: withCounts ? n.votes : null, follow: { type: followType, id: followId, following, isMe: followType === 'user' && followId === me } });
  }
  if (withCounts) out.sort((a, b) => b.votes - a.votes || a.id - b.id); // ties: earliest nomination first
  return out;
}

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;

  // Lazy, throttled resolution on any signed-in request (the free host sleeps; there's no cron).
  app.use('/api', (req, res, next) => { if (req.user) resolveDue().catch((e) => console.error('[weekly] resolve failed', e.message)); next(); });

  // ---------- predictions ----------
  app.get('/api/predictions', auth, wrap(async (req, res) => {
    const me = req.user.id;
    await resolveDue({ force: true });
    const w = await weekInfo();
    await ensureAllowance(me, w.current);
    const live = await weekScores(w.current);
    const mine = await db.all('SELECT category_id, SUM(stake) AS stake FROM predictions WHERE user_id = ? AND week_start = ? GROUP BY category_id', [me, w.target]);
    const pool = await db.all('SELECT category_id, SUM(stake) AS stake, COUNT(DISTINCT user_id) AS people FROM predictions WHERE week_start = ? GROUP BY category_id', [w.target]);
    const last = await db.get('SELECT * FROM prediction_weeks ORDER BY week_start DESC LIMIT 1');
    const history = await db.all(`SELECT p.week_start, c.name, SUM(p.stake) AS stake, SUM(p.payout) AS payout, BOOL_OR(p.payout IS NULL) AS open
      FROM predictions p JOIN interests c ON c.id = p.category_id WHERE p.user_id = ? GROUP BY p.week_start, c.name ORDER BY p.week_start DESC, c.name LIMIT 30`, [me]);
    res.json({
      balance: await balance(me), allowance: WEEKLY_ALLOWANCE, multiplier: PAYOUT_MULTIPLIER, formula: FORMULA, weights: WEIGHTS,
      week: { current: w.current, target: w.target, endsAt: w.current_ends_at, picksLockAt: w.picks_lock_at, targetIsNext: w.target !== w.current },
      topics: live.map((s) => {
        const m = mine.find((x) => x.category_id === s.id); const p = pool.find((x) => x.category_id === s.id);
        return { ...s, myStake: m ? Number(m.stake) : 0, poolStake: p ? Number(p.stake) : 0, people: p ? p.people : 0 };
      }),
      lastResult: last ? { week: last.week_start, winners: last.winners, scores: last.scores.scores, leaderboard: await leaderboard(last.week_start) } : null,
      history: history.map((h) => ({ week: h.week_start, topic: h.name, stake: Number(h.stake), payout: h.open ? null : Number(h.payout) })),
    });
  }));

  app.post('/api/predictions', auth, limit(30, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const stake = Number(req.body?.stake);
    if (!Number.isInteger(stake) || stake < 1) return bad(res, 'Stake a whole number of points (at least 1).');
    if (stake > 100000) return bad(res, 'That is more points than anyone has.');
    const cat = await catBySlug(req.body?.topic);
    if (!cat) return bad(res, 'Pick a topic.');
    const w = await weekInfo();
    await ensureAllowance(me, w.current);
    // Per-user advisory lock + balance check in one transaction: points can never go negative,
    // even with simultaneous requests.
    const result = await db.tx(async (t) => {
      await t.run('SELECT pg_advisory_xact_lock(727276, ?)', [me]);
      const bal = await balance(me, t);
      if (stake > bal) return { error: `You have ${bal} points. Stake ${bal} or less.` };
      const pid = await t.insert('INSERT INTO predictions (user_id, week_start, category_id, stake) VALUES (?,?,?,?)', [me, w.target, cat.id, stake]);
      await t.run("INSERT INTO points_ledger (user_id, delta, reason, week_start, ref_id) VALUES (?,?, 'stake', ?, ?)", [me, -stake, w.target, pid]);
      return { id: pid, balance: bal - stake };
    });
    if (result.error) return bad(res, result.error);
    res.json({ ok: true, prediction: { id: result.id, topic: cat.slug, stake, week: w.target }, balance: result.balance });
  }));

  app.get('/api/predictions/leaderboard', auth, wrap(async (req, res) => {
    const week = String(req.query.week || '');
    if (!WEEK_RE.test(week)) return bad(res, 'Pick a week.');
    const r = await db.get('SELECT * FROM prediction_weeks WHERE week_start = ?', [week]);
    res.json({ week, resolved: !!r, winners: r ? r.winners : [], scores: r ? r.scores.scores : await weekScores(week), leaderboard: await leaderboard(week) });
  }));

  // ---------- polls ----------
  app.get('/api/polls', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const w = await weekInfo();
    const rows = await db.all(`SELECT c.id, c.slug, c.name,
        (SELECT COUNT(*) FROM poll_nominations n WHERE n.category_id = c.id AND n.week_start = @w) AS nominations,
        (SELECT COUNT(*) FROM poll_votes v WHERE v.category_id = c.id AND v.week_start = @w) AS votes,
        EXISTS(SELECT 1 FROM poll_votes v WHERE v.category_id = c.id AND v.week_start = @w AND v.user_id = @me) AS voted,
        EXISTS(SELECT 1 FROM user_interests ui WHERE ui.user_id = @me AND ui.interest_id = c.id) AS mine
      FROM interests c WHERE c.kind = 'category' ORDER BY c.id`, { w: w.current, me });
    res.json({ week: { current: w.current, endsAt: w.current_ends_at }, polls: rows });
  }));

  app.get('/api/polls/:slug', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such topic.', 404);
    const w = await weekInfo();
    const week = req.query.week && WEEK_RE.test(String(req.query.week)) ? String(req.query.week) : w.current;
    if (week > w.current) return bad(res, 'That week has not started.');
    const ended = week < w.current;
    const myVote = await db.get('SELECT nomination_id FROM poll_votes WHERE week_start = ? AND category_id = ? AND user_id = ?', [week, cat.id, me]);
    const showResults = ended || !!myVote; // results only after you vote, or once the week is over
    const noms = await shapeNominations(week, cat.id, me, showResults);
    const total = showResults ? noms.reduce((a, n) => a + n.votes, 0) : null;
    const myNoms = (await db.get('SELECT COUNT(*) AS n FROM poll_nominations WHERE week_start = ? AND category_id = ? AND nominated_by = ?', [week, cat.id, me])).n;
    res.json({ topic: cat, week, ended, endsAt: ended ? null : w.current_ends_at, myVote: myVote ? myVote.nomination_id : null, showResults, totalVotes: total, nominations: noms, nominationsLeft: ended ? 0 : Math.max(0, MAX_NOMINATIONS_PER_USER - myNoms) });
  }));

  // Real candidates in this topic to nominate: posts, creators who post here, subjects, communities.
  app.get('/api/polls/:slug/candidates', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such topic.', 404);
    const q = String(req.query.q || '').trim().slice(0, 60);
    const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    const p = { cat: cat.id, me, q, like };
    const posts = await db.all(`SELECT p.id, p.body, p.kind, p.link_url, u.username, u.display_name FROM posts p JOIN users u ON u.id = p.user_id
      WHERE p.category_id = @cat AND p.user_id <> @me AND (@q = '' OR p.body LIKE @like ESCAPE '\\') ORDER BY p.id DESC LIMIT 15`, p);
    const users = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type FROM creator_categories cc JOIN users u ON u.id = cc.user_id
      WHERE cc.interest_id = @cat AND u.id <> @me AND u.onboarded AND (@q = '' OR u.username LIKE @like ESCAPE '\\' OR u.display_name LIKE @like ESCAPE '\\') ORDER BY lower(u.display_name) LIMIT 15`, p);
    const subjects = await db.all(`SELECT id, name FROM interests WHERE kind = 'subject' AND parent_id = @cat AND (@q = '' OR name LIKE @like ESCAPE '\\') ORDER BY lower(name) LIMIT 15`, p);
    const communities = await db.all(`SELECT id, name FROM communities WHERE category_id = @cat AND (@q = '' OR name LIKE @like ESCAPE '\\') ORDER BY lower(name) LIMIT 15`, p);
    res.json({
      candidates: [
        ...posts.map((x) => ({ type: 'post', id: x.id, title: x.body ? x.body.slice(0, 120) : (x.link_url || `A ${x.kind} post`), subtitle: `Post by ${x.display_name} (@${x.username})` })),
        ...users.map((x) => ({ type: 'user', id: x.id, title: x.display_name, subtitle: `@${x.username} · ${x.account_type === 'publisher' ? 'Publisher' : 'Creator'}` })),
        ...subjects.map((x) => ({ type: 'subject', id: x.id, title: x.name, subtitle: 'Subject' })),
        ...communities.map((x) => ({ type: 'community', id: x.id, title: x.name, subtitle: 'Community' })),
      ],
    });
  }));

  app.post('/api/polls/:slug/nominate', auth, limit(20, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such topic.', 404);
    const type = String(req.body?.type || '');
    const id = intParam(req.body?.id);
    if (!NOM_TYPES.includes(type) || !id) return bad(res, 'Pick something to nominate.');
    // Only real things that belong to this topic; no self-promotion.
    let ok = false;
    if (type === 'post') { const p = await db.get('SELECT user_id FROM posts WHERE id = ? AND category_id = ?', [id, cat.id]); if (p && p.user_id === me) return bad(res, "You can't nominate your own post."); ok = !!p; }
    else if (type === 'user') { if (id === me) return bad(res, "You can't nominate yourself."); ok = !!(await db.get('SELECT 1 AS x FROM creator_categories cc JOIN users u ON u.id = cc.user_id WHERE cc.user_id = ? AND cc.interest_id = ? AND u.onboarded', [id, cat.id])); }
    else if (type === 'subject') ok = !!(await db.get("SELECT 1 AS x FROM interests WHERE kind = 'subject' AND id = ? AND parent_id = ?", [id, cat.id]));
    else ok = !!(await db.get('SELECT 1 AS x FROM communities WHERE id = ? AND category_id = ?', [id, cat.id]));
    if (!ok) return bad(res, `That isn't part of ${cat.name}.`);
    const w = await weekInfo();
    const out = await db.tx(async (t) => {
      await t.run('SELECT pg_advisory_xact_lock(727277, ?)', [me]);
      const n = (await t.get('SELECT COUNT(*) AS n FROM poll_nominations WHERE week_start = ? AND category_id = ? AND nominated_by = ?', [w.current, cat.id, me])).n;
      if (n >= MAX_NOMINATIONS_PER_USER) return { error: `You can nominate up to ${MAX_NOMINATIONS_PER_USER} things per poll each week.` };
      const nid = await t.insert('INSERT INTO poll_nominations (week_start, category_id, target_type, target_id, nominated_by) VALUES (?,?,?,?,?) ON CONFLICT (week_start, category_id, target_type, target_id) DO NOTHING', [w.current, cat.id, type, id, me]);
      return { id: nid };
    });
    if (out.error) return bad(res, out.error);
    if (!out.id) return bad(res, 'Someone already nominated that this week. Vote for it instead.', 409);
    res.json({ ok: true, nominationId: out.id });
  }));

  app.post('/api/polls/:slug/vote', auth, limit(30, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such topic.', 404);
    const w = await weekInfo();
    const nom = await db.get('SELECT * FROM poll_nominations WHERE id = ? AND category_id = ? AND week_start = ?', [intParam(req.body?.nominationId), cat.id, w.current]);
    if (!nom) return bad(res, 'That choice is not in this week\'s poll.', 404);
    if ((nom.target_type === 'user' && nom.target_id === me) || (nom.target_type === 'post' && (await db.get('SELECT 1 AS x FROM posts WHERE id = ? AND user_id = ?', [nom.target_id, me])))) return bad(res, "You can't vote for yourself.");
    const r = await db.run('INSERT OR IGNORE INTO poll_votes (week_start, category_id, user_id, nomination_id) VALUES (?,?,?,?)', [w.current, cat.id, me, nom.id]);
    if (!r.changes) return bad(res, 'You already voted in this poll. One vote per person.', 409);
    res.json({ ok: true });
  }));

  // Past weeks: winners per topic (most votes; ties go to the earliest nomination).
  app.get('/api/polls/:slug/archive', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such topic.', 404);
    const w = await weekInfo();
    const weeks = await db.all('SELECT DISTINCT week_start FROM poll_nominations WHERE category_id = ? AND week_start < ? ORDER BY week_start DESC LIMIT 12', [cat.id, w.current]);
    const out = [];
    for (const { week_start: week } of weeks) {
      const noms = await shapeNominations(week, cat.id, me, true);
      out.push({ week, totalVotes: noms.reduce((a, n) => a + n.votes, 0), top: noms.slice(0, 3) });
    }
    res.json({ topic: cat, weeks: out });
  }));

  // Becka (proposals only): suggest following last week's poll winners you don't follow yet.
  app.locals.beckaExtras = app.locals.beckaExtras || [];
  app.locals.beckaExtras.push(async (me, add) => {
    const w = await weekInfo();
    const wins = await db.all(`SELECT DISTINCT ON (n.category_id) n.*, c.name AS cat_name,
        (SELECT COUNT(*) FROM poll_votes v WHERE v.nomination_id = n.id) AS votes
      FROM poll_nominations n JOIN interests c ON c.id = n.category_id
      WHERE n.week_start = ? AND EXISTS (SELECT 1 FROM poll_votes v WHERE v.nomination_id = n.id)
      ORDER BY n.category_id, (SELECT COUNT(*) FROM poll_votes v WHERE v.nomination_id = n.id) DESC, n.id`, [w.previous]);
    for (const n of wins) {
      let type = n.target_type; let id = n.target_id; let label;
      if (type === 'post') { const p = await db.get('SELECT p.user_id, u.username, u.display_name FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?', [id]); if (!p) continue; type = 'user'; id = p.user_id; label = `${p.display_name} (@${p.username})`; }
      else if (type === 'user') { const u = await db.get('SELECT username, display_name FROM users WHERE id = ?', [id]); if (!u) continue; label = `${u.display_name} (@${u.username})`; }
      else if (type === 'subject') { const s = await db.get('SELECT name FROM interests WHERE id = ?', [id]); if (!s) continue; label = `the subject “${s.name}”`; }
      else { const c = await db.get('SELECT name FROM communities WHERE id = ?', [id]); if (!c) continue; label = `the community “${c.name}”`; }
      if (type === 'user' && id === me) continue;
      if (await db.get('SELECT 1 AS x FROM follows WHERE user_id = ? AND target_type = ? AND target_id = ?', [me, type, id])) continue;
      const what = n.target_type === 'post' ? 'a post that won' : 'won';
      add({ key: `pollwin:${w.previous}:${type}:${id}`, kind: type === 'user' ? 'creator' : type, title: `Follow ${label}?`, reason: `Why: ${what} “Best of the Week” in ${n.cat_name} with ${n.votes} vote${n.votes === 1 ? '' : 's'} from real people (week of ${w.previous}). Nothing changes unless you tap Follow.`, score: 11, accept: { label: 'Follow', action: 'follow', type, id } });
    }
  });
};
module.exports.resolveDue = resolveDue;
module.exports.resolveWeek = resolveWeek;
module.exports.weekScores = weekScores;
module.exports.FORMULA = FORMULA;
