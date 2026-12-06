// Transparent per-user interest profile for Becka. Every signal carries its source.
// Nothing here changes the feed — it only informs suggestions the user can accept or dismiss.
const { db } = require('./db');
const { cleanName } = require('./lib');

const col = async (sql, params) => (await db.all(sql, params)).map((r) => r.id);
const ids = (a) => (a.length ? a.join(',') : '-1');

async function hiddenSet(uid) {
  return new Set((await db.all('SELECT key FROM becka_hidden_signals WHERE user_id = ?', [uid])).map((r) => r.key));
}

async function buildProfile(uid) {
  const hidden = await hiddenSet(uid);
  const signals = [];
  const add = (s) => { if (!hidden.has(s.key)) signals.push(s); };

  const interests = await db.all('SELECT i.id, i.slug, i.name FROM user_interests ui JOIN interests i ON i.id = ui.interest_id WHERE ui.user_id = ? ORDER BY i.id', [uid]);
  for (const c of interests) add({ key: `interest:${c.id}`, kind: 'interest', label: c.name, slug: c.slug, id: c.id, source: 'Your interests', reason: 'You chose this interest.', weight: 4 });

  const searches = await db.all('SELECT id, query, count, last_at FROM search_queries WHERE user_id = ? ORDER BY last_at DESC LIMIT 40', [uid]);
  for (const q of searches) add({ key: `search:${q.id}`, kind: 'search', label: q.query, id: q.id, count: q.count, source: 'Your searches', reason: q.count > 1 ? `You searched “${q.query}” ${q.count} times.` : `You searched “${q.query}”.`, weight: 5 });

  const group = async (kind, sql, params, source, phrase) => {
    const rows = await db.all(sql, params);
    for (const r of rows) {
      if (!r.n) continue;
      add({ key: `${kind}:${r.k}`, kind, label: r.label, id: r.id, slug: r.slug, count: r.n, source, reason: phrase(r), weight: Math.min(6, 2 + Number(r.n)) });
    }
  };

  // Likes / saves / comments, grouped by category, subject, center, author
  for (const [table, kind, source, verb] of [
    ['likes l JOIN posts p ON p.id = l.post_id', 'like', 'Likes', 'liked'],
    ['saved_posts sv JOIN posts p ON p.id = sv.post_id', 'save', 'Saved posts', 'saved'],
    ['comments cm JOIN posts p ON p.id = cm.post_id', 'comment', 'Comments', 'commented on'],
  ]) {
    const where = table.startsWith('likes') ? 'l.user_id' : table.startsWith('saved') ? 'sv.user_id' : 'cm.user_id';
    await group(kind + '-cat', `SELECT 'cat-' || c.id AS k, c.id, c.slug, c.name AS label, COUNT(*) AS n FROM ${table} JOIN interests c ON c.id = p.category_id WHERE ${where} = ? GROUP BY c.id, c.slug, c.name HAVING COUNT(*) >= 1 ORDER BY n DESC LIMIT 8`, [uid], source, (r) => `You ${verb} ${r.n} post${r.n > 1 ? 's' : ''} in ${r.label}.`);
    await group(kind + '-sub', `SELECT 'sub-' || s.id AS k, s.id, s.name AS label, COUNT(*) AS n FROM ${table} JOIN interests s ON s.id = p.subject_id WHERE ${where} = ? AND p.subject_id IS NOT NULL GROUP BY s.id, s.name HAVING COUNT(*) >= 1 ORDER BY n DESC LIMIT 6`, [uid], source, (r) => `You ${verb} ${r.n} post${r.n > 1 ? 's' : ''} about “${r.label}”.`);
    await group(kind + '-cen', `SELECT 'cen-' || ce.id AS k, ce.id, ce.name AS label, COUNT(*) AS n FROM ${table} JOIN centers ce ON ce.id = p.center_id WHERE ${where} = ? AND p.center_id IS NOT NULL GROUP BY ce.id, ce.name HAVING COUNT(*) >= 1 ORDER BY n DESC LIMIT 6`, [uid], source, (r) => `You ${verb} ${r.n} post${r.n > 1 ? 's' : ''} at “${r.label}”.`);
    await group(kind + '-user', `SELECT 'user-' || u.id AS k, u.id, u.username AS slug, u.display_name AS label, COUNT(*) AS n FROM ${table} JOIN users u ON u.id = p.user_id WHERE ${where} = ? AND p.user_id != ? GROUP BY u.id, u.username, u.display_name HAVING COUNT(*) >= 1 ORDER BY n DESC LIMIT 6`, [uid, uid], source, (r) => `You ${verb} ${r.n} of ${r.label}’s posts.`);
  }

  // Captures (your own): category, place, center, subject
  await group('capture-cat', `SELECT 'cat-' || c.id AS k, c.id, c.slug, c.name AS label, COUNT(*) AS n FROM posts p JOIN interests c ON c.id = p.category_id WHERE p.user_id = ? AND p.is_capture GROUP BY c.id, c.slug, c.name ORDER BY n DESC LIMIT 8`, [uid], 'Your captures', (r) => `You captured ${r.n} time${r.n > 1 ? 's' : ''} in ${r.label}.`);
  await group('capture-place', `SELECT 'place-' || lower(p.place_name) AS k, 0 AS id, p.place_name AS label, COUNT(*) AS n FROM posts p WHERE p.user_id = ? AND p.is_capture AND p.place_name IS NOT NULL GROUP BY lower(p.place_name), p.place_name ORDER BY n DESC LIMIT 6`, [uid], 'Your captures', (r) => `You captured at “${r.label}” ${r.n} time${r.n > 1 ? 's' : ''}.`);
  await group('capture-cen', `SELECT 'cen-' || ce.id AS k, ce.id, ce.name AS label, COUNT(*) AS n FROM posts p JOIN centers ce ON ce.id = p.center_id WHERE p.user_id = ? AND p.is_capture GROUP BY ce.id, ce.name ORDER BY n DESC LIMIT 6`, [uid], 'Your captures', (r) => `You captured “${r.label}” ${r.n} time${r.n > 1 ? 's' : ''}.`);
  await group('capture-sub', `SELECT 'sub-' || s.id AS k, s.id, s.name AS label, COUNT(*) AS n FROM posts p JOIN interests s ON s.id = p.subject_id WHERE p.user_id = ? AND p.is_capture AND p.subject_id IS NOT NULL GROUP BY s.id, s.name ORDER BY n DESC LIMIT 6`, [uid], 'Your captures', (r) => `You captured ${r.n} time${r.n > 1 ? 's' : ''} in “${r.label}”.`);

  // Follows
  const followedUsers = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type FROM follows f JOIN users u ON u.id = f.target_id WHERE f.user_id = ? AND f.target_type='user' ORDER BY u.display_name`, [uid]);
  for (const u of followedUsers) add({ key: `follow-user:${u.id}`, kind: 'follow', label: u.display_name, slug: u.username, id: u.id, accountType: u.account_type, source: 'You follow them', reason: u.account_type === 'publisher' ? `You follow the publisher @${u.username}.` : `You follow @${u.username}.`, weight: 3 });
  const followedSubs = await db.all(`SELECT s.id, s.name, c.name AS cat FROM follows f JOIN interests s ON s.id = f.target_id JOIN interests c ON c.id = s.parent_id WHERE f.user_id = ? AND f.target_type='subject'`, [uid]);
  for (const s of followedSubs) add({ key: `follow-subject:${s.id}`, kind: 'follow', label: s.name, id: s.id, source: 'You follow this subject', reason: `You follow “${s.name}” in ${s.cat}.`, weight: 3 });
  const followedComms = await db.all(`SELECT co.id, co.name FROM follows f JOIN communities co ON co.id = f.target_id WHERE f.user_id = ? AND f.target_type='community'`, [uid]);
  for (const c of followedComms) add({ key: `follow-community:${c.id}`, kind: 'follow', label: c.name, id: c.id, source: 'You follow this community', reason: `You follow the community “${c.name}”.`, weight: 3 });
  const followedCats = await db.all(`SELECT i.id, i.slug, i.name FROM follows f JOIN interests i ON i.id = f.target_id WHERE f.user_id = ? AND f.target_type='category'`, [uid]);
  for (const c of followedCats) add({ key: `follow-category:${c.id}`, kind: 'follow', label: c.name, id: c.id, slug: c.slug, source: 'You follow this category', reason: `You follow the whole category “${c.name}”.`, weight: 3 });
  const followedCenters = await db.all(`SELECT c.id, c.name FROM follows f JOIN centers c ON c.id = f.target_id WHERE f.user_id = ? AND f.target_type='center'`, [uid]);
  for (const c of followedCenters) add({ key: `follow-center:${c.id}`, kind: 'follow', label: c.name, id: c.id, source: 'You follow this place', reason: `You follow the place or attraction “${c.name}”.`, weight: 3 });

  // Who your follows follow (top, not already followed by you)
  const fu = followedUsers.map((u) => u.id);
  if (fu.length) {
    const fof = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type, COUNT(*) AS n,
        (SELECT x.display_name FROM follows f2 JOIN users x ON x.id = f2.user_id WHERE f2.target_type='user' AND f2.target_id = u.id AND f2.user_id IN (${ids(fu)}) LIMIT 1) AS via
      FROM follows f JOIN users u ON u.id = f.target_id
      WHERE f.target_type='user' AND f.user_id IN (${ids(fu)}) AND f.target_id != ? AND f.target_id NOT IN (${ids(fu)}) AND u.onboarded
      GROUP BY u.id, u.username, u.display_name, u.account_type ORDER BY n DESC, lower(u.display_name) LIMIT 8`, [uid]);
    for (const u of fof) add({ key: `fof:${u.id}`, kind: 'network', label: u.display_name, slug: u.username, id: u.id, count: u.n, source: 'People you follow', reason: u.n > 1 ? `${u.n} people you follow follow ${u.display_name}.` : `${u.via} follows ${u.display_name}.`, weight: 2 + Math.min(3, Number(u.n)) });
  }

  return { signals, hidden };
}

// Category slugs this profile is "into", with accumulated weight (for ranking).
function categoryWeights(signals) {
  const w = {};
  for (const s of signals) {
    if (s.slug && (s.kind === 'interest' || s.key.includes('-cat:') || s.kind === 'follow' && s.key.startsWith('follow-category'))) {
      const slug = s.slug;
      if (slug) w[slug] = (w[slug] || 0) + (s.weight || 1);
    }
  }
  return w;
}

function searchesOf(signals) { return signals.filter((s) => s.kind === 'search').map((s) => s.label.toLowerCase()); }

module.exports = { buildProfile, categoryWeights, searchesOf, hiddenSet, ids, col };
