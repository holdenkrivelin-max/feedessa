// Becka: a rule-based helper. She PROPOSES; nothing changes until the user taps Accept, which calls the
// ordinary follow/unfollow/interest endpoints from the browser. Every suggestion is derived only from the
// user's own profile (interests, searches, likes, saves, comments, captures, follows, and who those follows
// follow) and carries a plain-language "Why". No generated accounts or content.
const { db, bad, wrap } = require('../lib');
const jobs = require('../jobs');
const log = require('../log');
const { buildProfile, ids } = require('../profile');
const { categoriesForText, tokenizeAsk } = require('../keywords');
const CATEGORIES = require('../categories');
const { expandTerms } = require('../helperai');
const kb = require('../knowledge');
const { sourceCards, answerLine } = require('../sources/suggest');

const DAY = 864e5;

function whyFrom(signals, extra = []) {
  const bits = [...extra, ...signals.filter((s) => s.kind === 'search' || s.kind.startsWith('like') || s.kind === 'interest' || s.kind.startsWith('save') || s.kind.startsWith('capture') || s.kind === 'network').slice(0, 4).map((s) => s.reason.replace(/\.$/, ''))];
  // Prefer compact "you searched X and liked N posts in Y"
  const searches = signals.filter((s) => s.kind === 'search').slice(0, 2).map((s) => `you searched “${s.label}”`);
  const likes = signals.filter((s) => s.kind === 'like-cat').slice(0, 2).map((s) => `liked ${s.count} post${s.count > 1 ? 's' : ''} in ${s.label}`);
  const compact = [...searches, ...likes];
  if (compact.length) return 'Why: ' + compact.join(' and ') + '.';
  const first = bits[0] || 'This matches things you already follow or engage with';
  return 'Why: ' + first.charAt(0).toLowerCase() + first.slice(1) + (first.endsWith('.') ? '' : '.');
}

// Plain role label for a proposal card (no guessing about who someone is beyond what the records say).
function roleOf(x) {
  if (x.kind === 'friend') return 'Friend · follows you';
  if (x.kind === 'publisher') return 'Company or publisher';
  if (x.kind === 'creator') return /food|hospitality/i.test(x.reason || '') ? 'Creator · food and chefs' : 'Creator';
  if (x.kind === 'community') return 'Community';
  if (x.kind === 'source') return x.source ? `${x.source.kindLabel} · public feed` : 'Public source';
  return null;
}

module.exports = (app) => {
  const auth = app.locals.auth;

  async function beckaPayload(me) {
    const { signals } = await buildProfile(me);
    const dismissed = new Set((await db.all('SELECT key FROM becka_dismissals WHERE user_id = ?', [me])).map((r) => r.key));
    const out = [];
    const add = (s) => { if (!dismissed.has(s.key) && out.length < 30) out.push(s); };

    const followedCats = signals.filter((s) => s.key.startsWith('follow-category:')).map((s) => s.id);
    const pickedCats = signals.filter((s) => s.kind === 'interest').map((s) => s.id);
    const followedSubs = signals.filter((s) => s.key.startsWith('follow-subject:')).map((s) => s.id);
    const followedUsers = signals.filter((s) => s.key.startsWith('follow-user:')).map((s) => s.id);
    const followedComms = signals.filter((s) => s.key.startsWith('follow-community:')).map((s) => s.id);
    const followedCenters = signals.filter((s) => s.key.startsWith('follow-center:')).map((s) => s.id);

    const play = new Set([...followedCats, ...pickedCats]);
    signals.filter((s) => s.kind === 'like-cat' || s.kind === 'save-cat' || s.kind === 'comment-cat' || s.kind === 'capture-cat').forEach((s) => play.add(s.id));
    if (followedSubs.length) (await db.all(`SELECT DISTINCT parent_id AS id FROM interests WHERE id IN (${ids(followedSubs)})`)).forEach((r) => play.add(r.id));
    if (followedComms.length) (await db.all(`SELECT DISTINCT category_id AS id FROM communities WHERE id IN (${ids(followedComms)})`)).forEach((r) => play.add(r.id));
    if (followedUsers.length) (await db.all(`SELECT DISTINCT interest_id AS id FROM creator_categories WHERE user_id IN (${ids(followedUsers)})`)).forEach((r) => play.add(r.id));
    const searchText = signals.filter((s) => s.kind === 'search').map((s) => s.label).join(' ');
    categoriesForText(searchText).forEach((slug) => {
      // resolve later
      play._slugs = play._slugs || new Set(); play._slugs.add(slug);
    });
    if (play._slugs && play._slugs.size) {
      const rows = await db.all("SELECT id, slug FROM interests WHERE kind='category'");
      for (const r of rows) if (play._slugs.has(r.slug)) play.add(r.id);
      delete play._slugs;
    }
    const playArr = [...play].filter((n) => typeof n === 'number');

    const relatedSignals = (pred) => signals.filter(pred);

    // Interests not yet picked
    for (const id of playArr.filter((id) => !pickedCats.includes(id))) {
      const c = await db.get('SELECT id, slug, name FROM interests WHERE id = ?', [id]);
      if (!c) continue;
      const rel = relatedSignals((s) => (s.slug === c.slug && s.kind !== 'interest') || (s.kind === 'search' && categoriesForText(s.label).includes(c.slug)));
      if (!rel.length && !followedSubs.length && !followedUsers.length) continue;
      add({ key: `interest:${id}`, kind: 'interest', title: `Add “${c.name}” to your interests?`, reason: whyFrom(rel, rel.length ? [] : [`you already follow people or topics there`]), score: 8 + rel.reduce((a, s) => a + (s.weight || 1), 0), accept: { label: 'Add interest', action: 'addInterest', id } });
    }

    // Subjects
    if (playArr.length) {
      const subs = await db.all(`SELECT s.id, s.name, c.name AS cat, c.slug AS catSlug, c.id AS catId FROM interests s JOIN interests c ON c.id = s.parent_id
        WHERE s.kind='subject' AND s.parent_id IN (${ids(playArr)}) AND s.id NOT IN (${ids(followedSubs)})
        ORDER BY lower(s.name) LIMIT 40`);
      for (const s of subs) {
        const rel = relatedSignals((x) => x.kind === 'search' && s.name.toLowerCase().includes(x.label.toLowerCase()) || (x.label && x.label.toLowerCase() === s.name.toLowerCase()) || (x.kind === 'like-sub' && x.id === s.id) || (x.kind === 'interest' && x.id === s.catId) || (x.kind === 'like-cat' && x.id === s.catId));
        const searchHit = signals.some((x) => x.kind === 'search' && s.name.toLowerCase().includes(x.label.toLowerCase()));
        const score = (searchHit ? 20 : 0) + 6 + rel.reduce((a, x) => a + (x.weight || 1), 0);
        add({ key: `subject:${s.id}`, kind: 'subject', title: `Follow the subject “${s.name}”?`, reason: whyFrom(rel, searchHit ? [] : [`it's in ${s.cat}, which you're into`]), score, accept: { label: 'Follow', action: 'follow', type: 'subject', id: s.id } });
      }
    }

    // Creators & publishers (FoF + in your categories)
    const seenUser = new Set(followedUsers);
    // Friends: real people who already follow you and you don't follow back
    for (const u of await db.all(`SELECT u.id, u.username, u.display_name, u.account_type FROM follows f JOIN users u ON u.id = f.user_id
        WHERE f.target_type='user' AND f.target_id = @me AND u.onboarded AND u.id NOT IN (${ids(followedUsers)}) ORDER BY f.created_at DESC LIMIT 10`, { me })) {
      if (seenUser.has(u.id)) continue; seenUser.add(u.id);
      add({ key: `user:${u.id}`, kind: 'friend', title: `Follow back ${u.display_name} (@${u.username})?`, reason: `Why: @${u.username} follows you. Follow back to see their posts in your feed.`, score: 11, accept: { label: 'Follow back', action: 'follow', type: 'user', id: u.id } });
    }

    if (followedUsers.length) {
      const fof = signals.filter((s) => s.kind === 'network');
      for (const u of fof) {
        if (seenUser.has(u.id)) continue; seenUser.add(u.id);
        add({ key: `user:${u.id}`, kind: u.accountType === 'publisher' ? 'publisher' : 'creator', title: `Follow ${u.label} (@${u.slug})?`, reason: whyFrom([u]), score: 12 + (u.weight || 0), accept: { label: 'Follow', action: 'follow', type: 'user', id: u.id } });
      }
    }
    if (playArr.length) {
      const cr = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type, MIN(i.name) AS cat, MIN(i.id) AS catId FROM creator_categories cc
        JOIN users u ON u.id = cc.user_id JOIN interests i ON i.id = cc.interest_id
        WHERE cc.interest_id IN (${ids(playArr)}) AND u.id != @me AND u.id NOT IN (${ids(followedUsers)}) AND u.onboarded
        GROUP BY u.id, u.username, u.display_name, u.account_type ORDER BY lower(u.display_name) LIMIT 20`, { me });
      for (const u of cr) {
        if (seenUser.has(u.id)) continue; seenUser.add(u.id);
        const rel = relatedSignals((s) => (s.kind === 'like-user' && s.id === u.id) || (s.kind === 'like-cat' && s.id === u.catId) || (s.kind === 'interest' && s.id === u.catId) || (s.kind === 'search' && (`${u.display_name} ${u.username} ${u.cat}`.toLowerCase().includes(s.label.toLowerCase()))));
        const kind = u.account_type === 'publisher' ? 'publisher' : 'creator';
        add({ key: `user:${u.id}`, kind, title: `Follow ${u.display_name} (@${u.username})?`, reason: whyFrom(rel, rel.length ? [] : [`${kind === 'publisher' ? 'Publisher' : 'Creator'} in ${u.cat}, one of your interests`]), score: 7 + rel.reduce((a, s) => a + (s.weight || 1), 0), accept: { label: 'Follow', action: 'follow', type: 'user', id: u.id } });
      }
    }

    // Communities
    if (playArr.length) {
      const comms = await db.all(`SELECT co.id, co.name, c.name AS cat, c.id AS catId FROM communities co JOIN interests c ON c.id = co.category_id
        WHERE c.id IN (${ids(playArr)}) AND co.id NOT IN (${ids(followedComms)}) ORDER BY lower(co.name) LIMIT 15`);
      for (const c of comms) {
        const rel = relatedSignals((s) => (s.kind === 'interest' && s.id === c.catId) || (s.kind === 'like-cat' && s.id === c.catId) || (s.kind === 'search' && c.name.toLowerCase().includes(s.label.toLowerCase())));
        add({ key: `community:${c.id}`, kind: 'community', title: `Follow the community “${c.name}”?`, reason: whyFrom(rel, [`it's in ${c.cat}, which you're into`]), score: 7 + rel.reduce((a, s) => a + (s.weight || 1), 0), accept: { label: 'Follow', action: 'follow', type: 'community', id: c.id } });
      }
    }

    // Centers (places / exhibits) matching profile — not already followed
    const centerCands = await db.all(`SELECT ce.id, ce.name, COUNT(*) AS n FROM centers ce JOIN posts p ON p.center_id = ce.id
      GROUP BY ce.id, ce.name ORDER BY n DESC LIMIT 40`);
    for (const c of centerCands) {
      if (followedCenters.includes(c.id)) continue;
      const rel = relatedSignals((s) => (s.id === c.id && (s.kind.endsWith('-cen') || s.key.includes('-cen:'))) || (s.kind === 'search' && c.name.toLowerCase().includes(s.label.toLowerCase())) || (s.kind === 'capture-place' && c.name.toLowerCase().includes(String(s.label).toLowerCase())));
      const searchHit = signals.some((s) => s.kind === 'search' && c.name.toLowerCase().includes(s.label.toLowerCase()));
      if (!rel.length && !searchHit) continue;
      add({ key: `center:${c.id}`, kind: 'center', title: `Follow “${c.name}”?`, reason: whyFrom(rel, [`posts gather around this place or attraction`]), score: (searchHit ? 18 : 8) + rel.reduce((a, s) => a + (s.weight || 1), 0), accept: { label: 'Follow', action: 'follow', type: 'center', id: c.id } });
    }

    // Tidy: quiet follows (30 days) and hide/follow conflicts — keep existing behaviour, lower priority
    const cutoff = new Date(Date.now() - 30 * DAY).toISOString();
    const quiet = [];
    for (const id of followedUsers) {
      const u = await db.get('SELECT display_name FROM users WHERE id=?', [id]);
      const l = (await db.get('SELECT MAX(created_at) AS t FROM posts WHERE user_id=?', [id])).t;
      if (!l || l < cutoff) quiet.push({ type: 'user', id, name: u.display_name, l });
    }
    for (const id of followedSubs) { const l = (await db.get('SELECT MAX(created_at) AS t FROM posts WHERE subject_id=?', [id])).t; if (!l || l < cutoff) quiet.push({ type: 'subject', id, name: (await db.get('SELECT name FROM interests WHERE id=?', [id])).name, l }); }
    for (const id of followedComms) { const l = (await db.get('SELECT MAX(created_at) AS t FROM posts WHERE community_id=?', [id])).t; if (!l || l < cutoff) quiet.push({ type: 'community', id, name: (await db.get('SELECT name FROM communities WHERE id=?', [id])).name, l }); }
    for (const q of quiet) {
      const since = (await db.get('SELECT created_at FROM follows WHERE user_id=? AND target_type=? AND target_id=?', [me, q.type, q.id])).created_at;
      if (since > cutoff) continue;
      add({ key: `quiet:${q.type}:${q.id}`, kind: 'tidy', title: `Unfollow ${q.name}?`, reason: q.l ? `No posts in the last 30 days (last: ${q.l.slice(0, 10)}).` : 'They have never posted.', score: 1, accept: { label: 'Unfollow', action: 'unfollow', type: q.type, id: q.id } });
    }
    for (const h of await db.all(`SELECT h.target_type AS type, h.target_id AS id, i.name FROM hidden_topics h JOIN interests i ON i.id = h.target_id
      WHERE h.user_id = ? AND ((h.target_type='subject' AND h.target_id IN (${ids(followedSubs)})) OR (h.target_type='category' AND h.target_id IN (${ids(followedCats)})))`, [me])) {
      add({ key: `conflict:${h.type}:${h.id}`, kind: 'tidy', title: `“${h.name}” is followed and hidden`, reason: 'You follow it but also hide it in Feed Control, so it never shows. Choose one.', score: 2, accept: { label: 'Stop hiding it', action: 'unhide', type: h.type, id: h.id }, alt: { label: 'Unfollow it', action: 'unfollow', type: h.type, id: h.id } });
    }
    // Count + the single oldest save (used to load every saved post just to read the first one).
    const savedN = (await db.get('SELECT COUNT(*) AS n FROM saved_posts WHERE user_id = ?', [me])).n;
    const saved = savedN ? [await db.get('SELECT sv.post_id AS id, sv.created_at, p.body, p.kind, u.display_name FROM saved_posts sv JOIN posts p ON p.id = sv.post_id JOIN users u ON u.id = p.user_id WHERE sv.user_id = ? ORDER BY sv.created_at ASC, sv.post_id ASC LIMIT 1', [me])] : [];
    if (savedN) {
      const old = saved[0];
      const days = Math.floor((Date.now() - new Date(old.created_at).getTime()) / DAY);
      const what = old.body ? `“${old.body.slice(0, 50)}${old.body.length > 50 ? '…' : ''}”` : `a ${old.kind} post`;
      add({ key: `saved:${old.id}`, kind: 'reminder', title: `You saved ${savedN} post${savedN > 1 ? 's' : ''}`, reason: `The oldest, ${what} by ${old.display_name}, was saved ${days < 1 ? 'today' : days + ' day' + (days > 1 ? 's' : '') + ' ago'}.`, score: 3, accept: { label: 'Open saved', action: 'goto', href: '#/profile/saved' } });
    }

    // Real public sources for each interest you picked (catalog feeds), proposals only.
    {
      const pickedSlugs = pickedCats.length ? (await db.all(`SELECT slug, name FROM interests WHERE id IN (${ids(pickedCats)}) ORDER BY id`)) : [];
      for (const c of pickedSlugs.slice(0, 6)) {
        const { cards } = await sourceCards(c.name, me, { limit: 2, skipFollowed: true, topicKeys: kb.starters(c.slug, 3).map((t) => t.key) });
        for (const card of cards) if (!dismissed.has(card.key)) add({ ...card, reason: `${card.reason} You picked ${c.name}.`, score: 7 });
      }
    }
    // Extra proposal sources registered by other modules (e.g. weekly poll winners). Proposals only.
    const seenKeys = new Set(out.map((s) => s.accept && s.accept.type ? `${s.accept.type}:${s.accept.id}` : s.key));
    for (const extra of app.locals.beckaExtras || []) {
      try {
        await extra(me, (s) => { const k = s.accept && s.accept.type ? `${s.accept.type}:${s.accept.id}` : s.key; if (!seenKeys.has(k)) { seenKeys.add(k); add(s); } });
      } catch (e) { console.error('[becka] extra source failed', e.message); }
    }
    out.sort((a, b) => (b.score || 0) - (a.score || 0));
    const suggestions = out.slice(0, 20).map(({ score, ...rest }) => rest);
    const profile = signals.slice(0, 60).map((s) => ({ key: s.key, kind: s.kind, label: s.label, source: s.source, reason: s.reason, count: s.count || null, removable: true }));
    // Teach from the knowledge base: which KINDS of people and accounts are worth finding in your interests.
    // These are descriptions, never accounts — Becka does not invent people.
    const teachCats = pickedCats.length ? (await db.all(`SELECT slug FROM interests WHERE id IN (${ids(pickedCats)}) ORDER BY id`)).map((r) => r.slug) : CATEGORIES.map((c) => c.slug);
    const coldStart = teachCats.slice(0, pickedCats.length ? 10 : 4).map((slug) => { const c = kb.category(slug); return c && { category: slug, name: c.name, people: c.people, topics: kb.starters(slug, 3).map((t) => ({ key: t.key, name: t.name })) }; }).filter(Boolean);
    for (const x of suggestions) x.role = roleOf(x);
    const prefRow = await db.get('SELECT record_searches FROM feed_prefs WHERE user_id=?', [me]);
    // Keep the badge cache warm whenever the full list is computed.
    await db.run(`INSERT INTO becka_cache (user_id, total, computed_at) VALUES (?, ?, now())
      ON CONFLICT (user_id) DO UPDATE SET total = EXCLUDED.total, computed_at = now()`, [me, suggestions.length]).catch(() => {});
    return { profile, suggestions, total: suggestions.length, coldStart, handoff: { to: 'beck', label: 'Ask Beck about topics and places', text: '' }, recordSearches: prefRow ? !!prefRow.record_searches : true };
  }
  app.locals.beckaPayload = beckaPayload;
  jobs.register('becka.refresh', async ({ userId }) => {
    if (await db.get('SELECT 1 AS x FROM users WHERE id = ?', [userId])) await beckaPayload(userId);
  });

  app.get('/api/becka', auth, wrap(async (req, res) => res.json(await beckaPayload(req.user.id))));

  // Badge count only: served from a cache that a background job refreshes, so rendering any screen doesn't
  // recompute Becka's whole profile on the request path.
  app.get('/api/becka/count', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const row = await db.get("SELECT total, computed_at > now() - interval '10 minutes' AS fresh FROM becka_cache WHERE user_id = ?", [me]);
    if (!row || !row.fresh) await jobs.enqueue('becka.refresh', { userId: me }, { dedupeKey: 'becka:' + me, maxAttempts: 2 });
    res.json({ total: row ? row.total : null, fresh: !!(row && row.fresh) });
  }));

  app.post('/api/becka/dismiss', auth, wrap(async (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.slice(0, 80) : '';
    if (!key) return bad(res, 'Nothing to dismiss.');
    await db.run('INSERT OR IGNORE INTO becka_dismissals (user_id, key) VALUES (?,?)', [req.user.id, key]);
    res.json({ ok: true });
  }));

  // Remove a signal from "What I know you like". Searches are deleted; other signals are hidden (likes/follows stay).
  app.post('/api/becka/forget', auth, wrap(async (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.slice(0, 80) : '';
    if (!key) return bad(res, 'Nothing to remove.');
    const me = req.user.id;
    if (key.startsWith('search:')) {
      const id = Number(key.slice(7));
      if (Number.isInteger(id)) await db.run('DELETE FROM search_queries WHERE id = ? AND user_id = ?', [id, me]);
    }
    await db.run('INSERT OR IGNORE INTO becka_hidden_signals (user_id, key) VALUES (?,?)', [me, key]);
    res.json({ ok: true });
  }));

  // Ask Becka: search real records only. Optional AI expands the user's words into related topics.
  app.post('/api/becka/ask', auth, app.locals.limit(20, 60000), wrap(async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.replace(/\s+/g, ' ').trim() : '';
    if (text.length < 2) return bad(res, 'Tell Becka a little more about what you like (at least 2 characters).');
    if (text.length > 280) return bad(res, 'Keep it to 280 characters.');
    const me = req.user.id;
    const userTerms = tokenizeAsk(text);
    const ai = await expandTerms(text);
    const terms = [...userTerms];
    const seenT = new Set(userTerms.map((t) => t.toLowerCase()));
    for (const t of ai.terms) { if (!seenT.has(t.toLowerCase())) { seenT.add(t.toLowerCase()); terms.push(t); } }
    // Knowledge base: "espresso" belongs to Coffee, so also look for real records about Coffee.
    const kbHits = kb.match([text, ...ai.terms].join(' , '), { limit: 4 });
    for (const m of kbHits) { const nm = m.topic.name.split(' and ')[0]; if (!seenT.has(nm.toLowerCase())) { seenT.add(nm.toLowerCase()); terms.push(nm); } }

    const { signals } = await buildProfile(me);
    const followedUsers = new Set(signals.filter((s) => s.key.startsWith('follow-user:')).map((s) => s.id));
    const followedSubs = new Set(signals.filter((s) => s.key.startsWith('follow-subject:')).map((s) => s.id));
    const followedComms = new Set(signals.filter((s) => s.key.startsWith('follow-community:')).map((s) => s.id));
    const followedCenters = new Set(signals.filter((s) => s.key.startsWith('follow-center:')).map((s) => s.id));
    const picked = new Set(signals.filter((s) => s.kind === 'interest').map((s) => s.slug));

    const suggestions = [];
    const push = (s) => { if (!suggestions.some((x) => x.key === s.key)) suggestions.push(s); };
    const likeFor = (term) => `%${term.replace(/[\\%_]/g, (m) => '\\' + m)}%`;

    for (const term of terms.slice(0, 16)) {
      const like = likeFor(term);
      const why = userTerms.some((t) => t.toLowerCase() === term.toLowerCase())
        ? `Why: you asked Becka about “${term}”.`
        : `Why: related to what you asked (“${text.slice(0, 60)}”) — topic “${term}”.`;

      for (const s of await db.all("SELECT s.id, s.name, c.name AS cat FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.kind='subject' AND s.name LIKE ? ESCAPE '\\' LIMIT 8", [like])) {
        if (followedSubs.has(s.id)) continue;
        push({ key: `subject:${s.id}`, kind: 'subject', title: `Follow the subject “${s.name}”?`, reason: why + ` It's in ${s.cat}.`, accept: { label: 'Follow', action: 'follow', type: 'subject', id: s.id } });
      }
      for (const c of await db.all("SELECT co.id, co.name, i.name AS cat FROM communities co JOIN interests i ON i.id = co.category_id WHERE (co.name LIKE ? ESCAPE '\\' OR co.description LIKE ? ESCAPE '\\') LIMIT 8", [like, like])) {
        if (followedComms.has(c.id)) continue;
        push({ key: `community:${c.id}`, kind: 'community', title: `Follow the community “${c.name}”?`, reason: why + ` It's in ${c.cat}.`, accept: { label: 'Follow', action: 'follow', type: 'community', id: c.id } });
      }
      for (const u of await db.all("SELECT id, username, display_name, account_type FROM users WHERE onboarded AND id != ? AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' OR bio LIKE ? ESCAPE '\\') LIMIT 8", [me, like, like, like])) {
        if (followedUsers.has(u.id)) continue;
        const kind = u.account_type === 'publisher' ? 'publisher' : 'creator';
        push({ key: `user:${u.id}`, kind, title: `Follow ${u.display_name} (@${u.username})?`, reason: why, accept: { label: 'Follow', action: 'follow', type: 'user', id: u.id } });
      }
      for (const c of await db.all("SELECT id, name FROM centers WHERE name LIKE ? ESCAPE '\\' LIMIT 8", [like])) {
        if (followedCenters.has(c.id)) continue;
        push({ key: `center:${c.id}`, kind: 'center', title: `Follow “${c.name}”?`, reason: why + ' Posts gather around this place or attraction.', accept: { label: 'Follow', action: 'follow', type: 'center', id: c.id } });
      }
      // Posts matching the term → suggest their author / subject / center (real records only)
      for (const p of await db.all(`SELECT p.user_id, p.subject_id, p.center_id, u.username, u.display_name, u.account_type, s.name AS sname, ce.name AS cname
          FROM posts p JOIN users u ON u.id = p.user_id LEFT JOIN interests s ON s.id = p.subject_id LEFT JOIN centers ce ON ce.id = p.center_id
          WHERE p.user_id != ? AND (p.body LIKE ? ESCAPE '\\' OR p.place_name LIKE ? ESCAPE '\\') LIMIT 10`, [me, like, like])) {
        if (!followedUsers.has(p.user_id)) {
          const kind = p.account_type === 'publisher' ? 'publisher' : 'creator';
          push({ key: `user:${p.user_id}`, kind, title: `Follow ${p.display_name} (@${p.username})?`, reason: why + ' They posted about it.', accept: { label: 'Follow', action: 'follow', type: 'user', id: p.user_id } });
        }
        if (p.subject_id && !followedSubs.has(p.subject_id) && p.sname) push({ key: `subject:${p.subject_id}`, kind: 'subject', title: `Follow the subject “${p.sname}”?`, reason: why, accept: { label: 'Follow', action: 'follow', type: 'subject', id: p.subject_id } });
        if (p.center_id && !followedCenters.has(p.center_id) && p.cname) push({ key: `center:${p.center_id}`, kind: 'center', title: `Follow “${p.cname}”?`, reason: why, accept: { label: 'Follow', action: 'follow', type: 'center', id: p.center_id } });
      }
    }

    const slugs = new Set();
    categoriesForText(text).forEach((x) => slugs.add(x));
    for (const term of terms) categoriesForText(term).forEach((x) => slugs.add(x));
    const interests = [];
    for (const c of CATEGORIES) {
      if (slugs.has(c.slug) && !picked.has(c.slug)) {
        const row = await db.get("SELECT id, slug, name FROM interests WHERE kind='category' AND slug = ?", [c.slug]);
        if (row) interests.push({ key: `interest:${row.id}`, kind: 'interest', title: `Add “${row.name}” to your interests?`, reason: `Why: your words map to ${row.name}.`, accept: { label: 'Add interest', action: 'addInterest', id: row.id } });
      }
    }

    // What kinds of people to look for (from the knowledge base) when real matches are thin, plus a handoff.
    const teach = kbHits.slice(0, 2).map((m) => ({ key: m.topic.key, topic: m.topic.name, category: m.topic.categoryName, lookFor: [...(m.topic.sources || []), ...(kb.category(m.topic.category).people || []).slice(0, 2)].slice(0, 5) }));
    const pi = kb.placeIntent(text);
    const handoff = pi.wants || kbHits.some((m) => m.topic.osm)
      ? { to: 'beck', label: pi.wants ? 'Ask Beck about places for this' : 'Ask Beck about topics and places for this', text }
      : { to: 'beck', label: 'Ask Beck to explain this topic', text };
    const src = await sourceCards(text, me, { limit: 8, topicKeys: kb.match(text, { limit: 4 }).length ? null : (kbHits.length ? kbHits.map((m) => m.topic.key) : null) });
    const people = suggestions.filter((x) => x.kind === 'creator' || x.kind === 'publisher').length;
    const answer = answerLine(text, src.cards, 'becka') + (people ? ` I also found ${people} ${people === 1 ? 'person' : 'people'} on Feedessa who post about it.` : '');
    res.json({
      text, terms: userTerms, expanded: ai.terms, aiUsed: ai.used, teach, handoff, placeQuestion: pi.wants, answer,
      sources: src.cards,
      suggestions: [...src.cards, ...suggestions].slice(0, 30),
      interests,
      note: 'These are only suggestions. Nothing enters your feed unless you tap Follow or Add interest.',
    });
  }));
};
