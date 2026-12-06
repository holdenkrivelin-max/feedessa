// Becka: a rule-based helper. She PROPOSES; nothing changes until the user taps Accept, which calls the
// ordinary follow/unfollow/interest endpoints from the browser. Every suggestion is derived only from what the
// user already follows/picked (plus saved posts) and carries a plain-language reason. No generated content.
const { db, bad, wrap } = require('../lib');

module.exports = (app) => {
  const auth = app.locals.auth;
  const DAY = 864e5;
  const col = async (sql, params) => (await db.all(sql, params)).map((r) => r.id);
  // all interpolated lists are integers read from our own DB
  const ids = (a) => (a.length ? a.join(',') : '-1');

  app.get('/api/becka', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const dismissed = new Set((await db.all('SELECT key FROM becka_dismissals WHERE user_id = ?', [me])).map((r) => r.key));
    const out = [];
    const add = (s) => { if (!dismissed.has(s.key)) out.push(s); };

    const fol = (type) => col('SELECT target_id AS id FROM follows WHERE user_id=? AND target_type=?', [me, type]);
    const followedCats = await fol('category');
    const followedSubs = await fol('subject');
    const followedUsers = await fol('user');
    const followedComms = await fol('community');
    const pickedCats = await col('SELECT interest_id AS id FROM user_interests WHERE user_id=?', [me]);

    // categories "in play": picked, followed, or the category of anything followed
    const play = new Set([...followedCats, ...pickedCats]);
    (await col(`SELECT DISTINCT parent_id AS id FROM interests WHERE id IN (${ids(followedSubs)})`)).forEach((x) => play.add(x));
    (await col(`SELECT DISTINCT category_id AS id FROM communities WHERE id IN (${ids(followedComms)})`)).forEach((x) => play.add(x));
    (await col(`SELECT DISTINCT interest_id AS id FROM creator_categories WHERE user_id IN (${ids(followedUsers)})`)).forEach((x) => play.add(x));
    const playArr = [...play];

    // 1) Suggest INTERESTS you haven't picked, from what you follow (followed subjects / creators / communities live there)
    for (const id of playArr.filter((x) => !pickedCats.includes(x))) {
      const c = await db.get('SELECT id, slug, name FROM interests WHERE id = ?', [id]);
      const nSub = followedSubs.length ? (await db.get(`SELECT COUNT(*) AS n FROM interests WHERE id IN (${ids(followedSubs)}) AND parent_id = ?`, [id])).n : 0;
      const nCr = followedUsers.length ? (await db.get(`SELECT COUNT(*) AS n FROM creator_categories WHERE user_id IN (${ids(followedUsers)}) AND interest_id = ?`, [id])).n : 0;
      const nCo = followedComms.length ? (await db.get(`SELECT COUNT(*) AS n FROM communities WHERE id IN (${ids(followedComms)}) AND category_id = ?`, [id])).n : 0;
      const bits = [];
      if (nCr) bits.push(`${nCr} creator${nCr > 1 ? 's' : ''}`);
      if (nSub) bits.push(`${nSub} subject${nSub > 1 ? 's' : ''}`);
      if (nCo) bits.push(`${nCo} communit${nCo > 1 ? 'ies' : 'y'}`);
      if (!bits.length) continue;
      add({ key: `interest:${id}`, kind: 'interest', title: `Add “${c.name}” to your interests?`, reason: `You already follow ${bits.join(' and ')} there.`, accept: { label: 'Add interest', action: 'addInterest', id } });
    }

    // 2) Subjects inside your categories you don't follow yet
    if (playArr.length) {
      const subs = await db.all(`SELECT s.id, s.name, c.name AS cat FROM interests s JOIN interests c ON c.id = s.parent_id
        WHERE s.kind='subject' AND s.parent_id IN (${ids(playArr)}) AND s.id NOT IN (${ids(followedSubs)})
        ORDER BY lower(s.name) LIMIT 6`);
      for (const s of subs) add({ key: `subject:${s.id}`, kind: 'subject', title: `Follow the subject “${s.name}”?`, reason: `It's in ${s.cat}, which you're into.`, accept: { label: 'Follow', action: 'follow', type: 'subject', id: s.id } });
    }

    // 3) Creators followed by people you follow (not yet followed by you)
    if (followedUsers.length) {
      const fof = await db.all(`SELECT u.id, u.username, u.display_name, COUNT(*) AS n,
          (SELECT x.display_name FROM follows f2 JOIN users x ON x.id = f2.user_id WHERE f2.target_type='user' AND f2.target_id = u.id AND f2.user_id IN (${ids(followedUsers)}) LIMIT 1) AS via
        FROM follows f JOIN users u ON u.id = f.target_id
        WHERE f.target_type='user' AND f.user_id IN (${ids(followedUsers)}) AND f.target_id != @me AND f.target_id NOT IN (${ids(followedUsers)}) AND u.onboarded
        GROUP BY u.id ORDER BY n DESC, lower(u.display_name) LIMIT 5`, { me });
      for (const u of fof) add({ key: `user:${u.id}`, kind: 'creator', title: `Follow ${u.display_name} (@${u.username})?`, reason: u.n > 1 ? `${u.n} people you follow follow them.` : `${u.via} follows them.`, accept: { label: 'Follow', action: 'follow', type: 'user', id: u.id } });
    }
    // 4) Creators who post in your followed categories/subjects
    if (playArr.length) {
      const cr = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type, MIN(i.name) AS cat FROM creator_categories cc
        JOIN users u ON u.id = cc.user_id JOIN interests i ON i.id = cc.interest_id
        WHERE cc.interest_id IN (${ids(playArr)}) AND u.id != @me AND u.id NOT IN (${ids(followedUsers)}) AND u.onboarded
        GROUP BY u.id ORDER BY lower(u.display_name) LIMIT 5`, { me });
      for (const u of cr) add({ key: `user:${u.id}`, kind: 'creator', title: `Follow ${u.display_name} (@${u.username})?`, reason: `${u.account_type === 'publisher' ? 'Publisher' : 'Creator'} in ${u.cat}, one of your interests.`, accept: { label: 'Follow', action: 'follow', type: 'user', id: u.id } });
    }

    // 5) Tidy: follows with no posts in 30 days (or never), once the follow itself is 30+ days old
    const cutoff = new Date(Date.now() - 30 * DAY).toISOString();
    const quiet = [];
    for (const id of followedUsers) { const u = await db.get('SELECT display_name FROM users WHERE id=?', [id]); const l = (await db.get('SELECT MAX(created_at) AS t FROM posts WHERE user_id=?', [id])).t; if (!l || l < cutoff) quiet.push({ type: 'user', id, name: u.display_name, l }); }
    for (const id of followedSubs) { const l = (await db.get('SELECT MAX(created_at) AS t FROM posts WHERE subject_id=?', [id])).t; if (!l || l < cutoff) quiet.push({ type: 'subject', id, name: (await db.get('SELECT name FROM interests WHERE id=?', [id])).name, l }); }
    for (const id of followedComms) { const l = (await db.get('SELECT MAX(created_at) AS t FROM posts WHERE community_id=?', [id])).t; if (!l || l < cutoff) quiet.push({ type: 'community', id, name: (await db.get('SELECT name FROM communities WHERE id=?', [id])).name, l }); }
    for (const q of quiet) {
      const since = (await db.get('SELECT created_at FROM follows WHERE user_id=? AND target_type=? AND target_id=?', [me, q.type, q.id])).created_at;
      if (since > cutoff) continue;
      add({ key: `quiet:${q.type}:${q.id}`, kind: 'tidy', title: `Unfollow ${q.name}?`, reason: q.l ? `No posts in the last 30 days (last: ${q.l.slice(0, 10)}).` : 'They have never posted.', accept: { label: 'Unfollow', action: 'unfollow', type: q.type, id: q.id } });
    }

    // 6) Tidy: followed subjects/categories that are also hidden by Feed Control (contradiction)
    for (const h of await db.all(`SELECT h.target_type AS type, h.target_id AS id, i.name FROM hidden_topics h JOIN interests i ON i.id = h.target_id
      WHERE h.user_id = ? AND ((h.target_type='subject' AND h.target_id IN (${ids(followedSubs)})) OR (h.target_type='category' AND h.target_id IN (${ids(followedCats)})))`, [me])) {
      add({ key: `conflict:${h.type}:${h.id}`, kind: 'tidy', title: `“${h.name}” is followed and hidden`, reason: 'You follow it but also hide it in Feed Control, so it never shows. Choose one.', accept: { label: 'Stop hiding it', action: 'unhide', type: h.type, id: h.id }, alt: { label: 'Unfollow it', action: 'unfollow', type: h.type, id: h.id } });
    }

    // 7) Reminder: saved posts
    const saved = await db.all('SELECT sv.post_id AS id, sv.created_at, p.body, p.kind, u.display_name FROM saved_posts sv JOIN posts p ON p.id = sv.post_id JOIN users u ON u.id = p.user_id WHERE sv.user_id = ? ORDER BY sv.created_at ASC', [me]);
    if (saved.length) {
      const old = saved[0];
      const days = Math.floor((Date.now() - new Date(old.created_at).getTime()) / DAY);
      const what = old.body ? `“${old.body.slice(0, 50)}${old.body.length > 50 ? '…' : ''}”` : `a ${old.kind} post`;
      add({ key: `saved:${old.id}`, kind: 'reminder', title: `You saved ${saved.length} post${saved.length > 1 ? 's' : ''}`, reason: `The oldest, ${what} by ${old.display_name}, was saved ${days < 1 ? 'today' : days + ' day' + (days > 1 ? 's' : '') + ' ago'}.`, accept: { label: 'Open saved', action: 'goto', href: '#/profile/saved' } });
    }
    res.json({ suggestions: out.slice(0, 20), total: out.length });
  }));

  app.post('/api/becka/dismiss', auth, wrap(async (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.slice(0, 80) : '';
    if (!key) return bad(res, 'Nothing to dismiss.');
    await db.run('INSERT OR IGNORE INTO becka_dismissals (user_id, key) VALUES (?,?)', [req.user.id, key]);
    res.json({ ok: true });
  }));
};
