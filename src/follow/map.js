// Beck draws the map: what a person could follow next, chosen ONLY from their own interests and follows, using
// real catalog sources and real Feedessa accounts/places. Every card carries a plain, true "because" line.
// Order inside the same strength of reason is a fair daily shuffle (per person, per day) - never popularity.
// Becka walks it: bundles ("Follow all"), tidy-ups and gaps. Everything here only PROPOSES; follows are taps.
const { db } = require('../db');
const kb = require('../knowledge');
const CATEGORIES = require('../categories');
const { KIND_LABEL } = require('../sources');
const { seedOf } = require('../ftf/fair');
const { followedTopics, CAT_NAME, feedSources } = require('./index');

const short = (slug) => (CAT_NAME[slug] || slug).split(' and ')[0];
const BUNDLE = { technology: 'Tech News', business: 'Business News', food: 'Food News', entertainment: 'Entertainment News', sports: 'Sports News', travel: 'Travel News', fashion: 'Fashion & Beauty News', news: 'Headlines', education: 'Learning', lifestyle: 'Lifestyle' };
const NEWS_KINDS = ['outlet', 'agency'];
const day = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

async function context(me) {
  const [picked, cats, topics, srcs, users, centers, dis] = await Promise.all([
    db.all("SELECT i.id, i.slug FROM user_interests ui JOIN interests i ON i.id = ui.interest_id AND i.kind = 'category' WHERE ui.user_id = ?", [me]),
    db.all("SELECT i.id, i.slug FROM follows f JOIN interests i ON i.id = f.target_id AND i.kind = 'category' WHERE f.user_id = ? AND f.target_type = 'category'", [me]),
    followedTopics(me),
    db.all("SELECT s.id, s.name, s.kind, s.topics, s.categories FROM follows f JOIN sources s ON s.id = f.target_id WHERE f.user_id = ? AND f.target_type = 'source'", [me]),
    db.all("SELECT target_id AS id FROM follows WHERE user_id = ? AND target_type = 'user'", [me]),
    db.all("SELECT c.id, c.name, c.parent_id FROM follows f JOIN centers c ON c.id = f.target_id WHERE f.user_id = ? AND f.target_type = 'center'", [me]),
    db.all('SELECT key FROM becka_dismissals WHERE user_id = ?', [me]),
  ]);
  const followedCats = new Set(cats.map((c) => c.slug));
  const pickedCats = new Set(picked.map((c) => c.slug));
  const topicKeys = new Map(topics.filter((t) => t.topic).map((t) => [t.topic.key, t.name]));
  const srcTopic = new Map(); for (const s of srcs) for (const k of s.topics || []) if (!srcTopic.has(k)) srcTopic.set(k, s.name);
  const related = new Map(); for (const [k, name] of topicKeys) { const t = kb.topic(k); if (t) for (const r of kb.related(t)) if (!topicKeys.has(r.key) && !related.has(r.key)) related.set(r.key, name); }
  const topicCats = new Set([...topicKeys.keys()].map((k) => k.split('/')[0]));
  const srcCats = new Set(srcs.flatMap((s) => s.categories || []));
  const newsIn = new Map(); for (const s of srcs) if (NEWS_KINDS.includes(s.kind)) for (const c of s.categories || []) newsIn.set(c, (newsIn.get(c) || 0) + 1);
  // categories in play, strongest first: followed whole category > followed topics > picked interests > followed sources
  const play = [...new Set([...followedCats, ...topicCats, ...pickedCats, ...srcCats])];
  return { me, picked: pickedCats, followedCats, topicKeys, srcTopic, related, play, srcIds: new Set(srcs.map((s) => s.id)), userIds: new Set(users.map((u) => u.id)),
    centers, newsIn, dismissed: new Set(dis.map((d) => d.key)), cold: !play.length };
}

// The strongest true reason a thing with these topics/categories fits this person, or null.
function reasonFor(ctx, topics = [], cats = []) {
  for (const k of topics) if (ctx.topicKeys.has(k)) return [5, `Because you follow ${ctx.topicKeys.get(k)}`];
  for (const k of topics) if (ctx.srcTopic.has(k)) return [4, `Because you follow ${ctx.srcTopic.get(k)}`];
  for (const k of topics) if (ctx.related.has(k)) return [3, `Because you follow ${ctx.related.get(k)}, which it’s close to`];
  for (const c of cats) if (ctx.followedCats.has(c)) return [3, `Because you follow ${CAT_NAME[c]}`];
  for (const c of cats) if (ctx.picked.has(c)) return [2, `Because you chose ${CAT_NAME[c]}`];
  if (ctx.cold && cats[0]) return [1, `A place to start in ${CAT_NAME[cats[0]]}`];
  return null;
}
const fair = (ctx, list, tag) => list.map((x) => ({ x, s: seedOf(ctx.me, day(), tag, x.key) })).sort((a, b) => b.x.score - a.x.score || a.s - b.s).map((a) => a.x);
// Round-robin by category so one interest doesn't fill a whole row.
function spread(list, n) {
  const by = new Map(); for (const x of list) { const k = x.cat || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
  const out = []; const qs = [...by.values()];
  while (out.length < n && qs.some((q) => q.length)) for (const q of qs) { if (q.length && out.length < n) out.push(q.shift()); }
  return out;
}

async function sourceCandidates(ctx) {
  const cats = ctx.cold ? CATEGORIES.map((c) => c.slug) : ctx.play;
  const rows = await db.all(`SELECT s.id, s.slug, s.name, s.kind, s.why, s.topics, s.categories, s.tags, s.last_ok_at IS NOT NULL AS ok,
      li.title AS latest_title, li.published_at AS latest_at
    FROM sources s LEFT JOIN LATERAL (SELECT title, published_at FROM source_items si WHERE si.source_id = s.id ORDER BY published_at DESC, id DESC LIMIT 1) li ON true
    WHERE s.active AND NOT s.user_added AND s.categories && ?::text[]
      AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.user_id = ? AND f.target_type = 'source' AND f.target_id = s.id)`, [cats, ctx.me]);
  const out = [];
  for (const r of rows) {
    const key = `map:source:${r.id}`;
    if (ctx.dismissed.has(key)) continue;
    const why = reasonFor(ctx, r.topics, r.categories);
    if (!why) continue;
    const figure = r.kind === 'figure' || (r.tags || []).includes('public-figure') || (r.tags || []).includes('celebrity');
    const section = figure ? 'figures' : NEWS_KINDS.includes(r.kind) ? 'news' : 'publishers';
    out.push({ key, type: 'source', id: r.id, name: r.name, section, cat: r.categories.find((c) => ctx.play.includes(c)) || r.categories[0],
      sub: figure ? ((r.tags || []).includes('celebrity') ? 'Celebrity · official channel' : 'Public figure · official channel') : KIND_LABEL[r.kind] || 'Source', about: r.why,
      reason: why[1], score: why[0] + (r.ok ? 0.1 : 0), latest: r.latest_title ? { title: r.latest_title, at: new Date(r.latest_at).toISOString() } : null,
      categories: r.categories, topics: r.topics, kind: r.kind, follow: { type: 'source', id: r.id } });
  }
  return out;
}

function topicCandidates(ctx) {
  const out = []; const seen = new Set();
  const push = (t, score, reason) => {
    if (!t || seen.has(t.key) || ctx.topicKeys.has(t.key) || ctx.dismissed.has(`map:topic:${t.key}`) || ctx.dismissed.has(`beck:topic:${t.key}`)) return;
    seen.add(t.key);
    out.push({ key: `map:topic:${t.key}`, type: 'topic', topic: t.key, name: t.name, sub: `Topic · ${t.categoryName}`, about: (t.about || '').split('. ')[0] + '.', cat: t.category, reason, score, follow: { topic: t.key } });
  };
  for (const [k, from] of ctx.related) push(kb.topic(k), 3, `Because you follow ${from}, which it’s close to`);
  for (const [k, from] of ctx.srcTopic) push(kb.topic(k), 4, `Because you follow ${from}`);
  for (const c of ctx.cold ? CATEGORIES.map((x) => x.slug) : ctx.play) {
    const r = reasonFor({ ...ctx, topicKeys: new Map(), srcTopic: new Map(), related: new Map() }, [], [c]);
    if (r) for (const t of kb.starters(c, 6)) push(t, r[0] - 0.5, r[1]);
  }
  return out;
}

async function peopleCandidates(ctx) {
  const cats = ctx.cold ? [] : ctx.play;
  const rows = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type, u.bio,
      ARRAY(SELECT i.slug FROM creator_categories cc JOIN interests i ON i.id = cc.interest_id WHERE cc.user_id = u.id) AS cats,
      (SELECT x.display_name FROM follows f2 JOIN users x ON x.id = f2.user_id WHERE f2.target_type = 'user' AND f2.target_id = u.id
         AND f2.user_id IN (SELECT target_id FROM follows WHERE user_id = @me AND target_type = 'user') ORDER BY x.id LIMIT 1) AS via
    FROM users u WHERE u.id <> @me AND u.onboarded AND u.standing <> 'banned'
      AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type = 'user' AND f.target_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = @me AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = @me))
      AND NOT EXISTS (SELECT 1 FROM user_mutes m WHERE m.user_id = @me AND m.muted_id = u.id)
      AND (EXISTS (SELECT 1 FROM creator_categories cc JOIN interests i ON i.id = cc.interest_id WHERE cc.user_id = u.id AND i.slug = ANY(@cats::text[]))
        OR EXISTS (SELECT 1 FROM follows f3 WHERE f3.target_type = 'user' AND f3.target_id = u.id AND f3.user_id IN (SELECT target_id FROM follows WHERE user_id = @me AND target_type = 'user')))
    ORDER BY u.id LIMIT 80`, { me: ctx.me, cats });
  const out = [];
  for (const u of rows) {
    const key = `map:user:${u.id}`;
    if (ctx.dismissed.has(key)) continue;
    const c = (u.cats || []).find((x) => ctx.followedCats.has(x)) || (u.cats || []).find((x) => ctx.play.includes(x));
    const reason = u.via ? `Because you follow ${u.via}, who follows them` : c ? `Because they post in ${CAT_NAME[c]}, which you ${ctx.followedCats.has(c) ? 'follow' : 'chose'}` : null;
    if (!reason) continue;
    out.push({ key, type: 'user', id: u.id, name: u.display_name, sub: `@${u.username}${u.account_type === 'publisher' ? ' · publisher' : ''}`, username: u.username, about: u.bio || '', cat: c || '',
      section: u.account_type === 'publisher' ? 'publishers' : 'people', reason, score: u.via ? 4 : 3, follow: { type: 'user', id: u.id } });
  }
  return out;
}

async function placeCandidates(ctx) {
  const cats = ctx.cold ? [] : ctx.play;
  const parents = ctx.centers.map((c) => c.parent_id).filter(Boolean);
  const rows = await db.all(`SELECT ce.id, ce.name, ce.place_kind, ce.parent_id, COUNT(p.id)::int AS n, ARRAY_AGG(DISTINCT i.slug) AS cats
    FROM centers ce JOIN posts p ON p.center_id = ce.id AND p.audience IS NULL JOIN users u ON u.id = p.user_id AND u.standing <> 'banned'
    JOIN interests i ON i.id = p.category_id
    WHERE NOT EXISTS (SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type = 'center' AND f.target_id = ce.id)
      AND (i.slug = ANY(@cats::text[]) OR ce.parent_id = ANY(@parents::int[]) OR ce.parent_id = ANY(@followed::int[]))
    GROUP BY ce.id ORDER BY ce.id LIMIT 60`, { me: ctx.me, cats, parents, followed: ctx.centers.map((c) => c.id) });
  const out = [];
  for (const r of rows) {
    const key = `map:center:${r.id}`;
    if (ctx.dismissed.has(key)) continue;
    const near = ctx.centers.find((c) => (c.parent_id && c.parent_id === r.parent_id) || c.id === r.parent_id);
    const c = (r.cats || []).find((x) => ctx.followedCats.has(x)) || (r.cats || []).find((x) => ctx.play.includes(x));
    const reason = near ? `Because you follow ${near.name}, and it’s part of the same place` : c ? `Because you ${ctx.followedCats.has(c) ? 'follow' : 'chose'} ${CAT_NAME[c]} · ${r.n === 1 ? '1 post' : r.n + ' posts'} from here` : null;
    if (!reason) continue;
    out.push({ key, type: 'center', id: r.id, name: r.name, sub: r.place_kind ? `Place · ${r.place_kind}` : 'Place or attraction', cat: c || '', reason, score: near ? 4 : 3, follow: { type: 'center', id: r.id } });
  }
  return out;
}

const SECTIONS = [
  ['topics', 'Topics', 'Subjects to follow — people’s posts and the sources that cover them'],
  ['news', 'News sources', 'Real outlets, read from their own public feeds'],
  ['figures', 'Public figures & celebrities', 'Their own official channels only — never fan or parody accounts'],
  ['publishers', 'Publishers & creators', 'Writers, channels, podcasts and companies'],
  ['people', 'People on Feedessa', 'Real accounts that post in what you’re into'],
  ['places', 'Places', 'Real places people here have posted from'],
];

// The whole map (Discover), or a compact strip (Home: { strip: true }).
async function beckMap(me, { strip = false, per = strip ? 3 : 6 } = {}) {
  const ctx = await context(me);
  const [src, people, places] = await Promise.all([sourceCandidates(ctx), peopleCandidates(ctx), placeCandidates(ctx)]);
  const topics = topicCandidates(ctx);
  const all = [...topics.map((t) => ({ ...t, section: 'topics' })), ...src, ...people, ...places.map((p) => ({ ...p, section: 'places' }))];
  const sections = SECTIONS.map(([id, title, note]) => ({ id, title, note, items: spread(fair(ctx, all.filter((x) => x.section === id), id), per) }));
  // Becka's bundles: a category's news outlets, followable in one tap ("Follow all").
  const bundles = [];
  for (const c of ctx.play.slice(0, strip ? 2 : 3)) {
    const items = fair(ctx, src.filter((x) => x.section === 'news' && (x.categories.includes(c) || (c === 'technology' && x.topics.includes('news/tech-news')))), 'bundle:' + c).slice(0, 6);
    if (items.length < 3 || ctx.dismissed.has(`map:bundle:${c}`)) continue;
    if ((ctx.newsIn.get(c) || 0) >= 3) continue; // they already follow a news bundle's worth here
    const r = reasonFor({ ...ctx, topicKeys: new Map(), srcTopic: new Map(), related: new Map() }, [], [c]) || [0, `Because you follow ${CAT_NAME[c]}`];
    bundles.push({ key: `map:bundle:${c}`, id: c, name: BUNDLE[c] || `${short(c)} News`, reason: r[1], items: items.map((x) => ({ type: 'source', id: x.id, name: x.name })),
      line: `${items.slice(0, 3).map((x) => x.name).join(', ')}${items.length > 3 ? ` and ${items.length - 3} more` : ''}` });
  }
  return { sections: sections.filter((s) => s.items.length || !strip), bundles, cold: ctx.cold,
    basis: ctx.cold ? 'You haven’t picked interests or followed anything yet, so these are starting points from every interest.'
      : `Chosen from what you picked and follow: ${ctx.play.slice(0, 4).map(short).join(', ')}${ctx.play.length > 4 ? '…' : ''}.`,
    note: 'Beck only suggests. Nothing reaches your feed unless you tap Follow.' };
}

// ---------- Following screen ----------
// Becka tidies: follows that duplicate another follow, and follows never opened. Unfollow is still a tap.
async function tidy(me) {
  const dis = new Set((await db.all("SELECT key FROM becka_dismissals WHERE user_id = ? AND key LIKE 'tidy:%'", [me])).map((r) => r.key));
  const out = [];
  const add = (x) => { if (!dis.has(x.key)) out.push(x); };
  const topics = await followedTopics(me);
  const cats = await db.all("SELECT i.id, i.slug, i.name FROM follows f JOIN interests i ON i.id = f.target_id AND i.kind = 'category' WHERE f.user_id = ? AND f.target_type = 'category'", [me]);
  const catIds = new Set(cats.map((c) => c.id));
  for (const t of topics) if (catIds.has(t.cat_id)) add({ key: `tidy:subject-in-category:${t.id}`, kind: 'duplicate', line: `“${t.name}” is already covered — you follow all of ${CAT_NAME[t.cat]}.`, reason: 'Following the whole category already brings every post tagged with this subject.', action: { label: `Unfollow “${t.name}”`, type: 'subject', id: t.id } });
  const byName = new Map(); for (const t of topics) { const k = t.name.toLowerCase(); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(t); }
  for (const [, list] of byName) if (list.length > 1) for (const t of list.slice(1)) add({ key: `tidy:same-name:${t.id}`, kind: 'duplicate', line: `You follow “${t.name}” twice, in ${list.map((x) => CAT_NAME[x.cat] || x.cat).join(' and ')}.`, reason: 'Two subjects with the same name in different interests. Keep the one that fits.', action: { label: `Unfollow the ${CAT_NAME[t.cat] || t.cat} one`, type: 'subject', id: t.id } });
  const fs = await feedSources(me, null);
  for (const [id, e] of fs) {
    if (!e.via.some((v) => v.type === 'source') || e.via.length < 2) continue;
    const other = e.why.filter((w) => !w.startsWith('You follow ' + e.name)).map((w) => w.replace(/ · .*$/, '').replace(/^You follow (the subject |the whole category )?/, ''));
    add({ key: `tidy:source-covered:${id}`, kind: 'duplicate', line: `${e.name} already reaches your feed through ${other.join(' and ')}.`, reason: `You also follow ${e.name} directly. Unfollowing it directly changes nothing while you follow ${other.join(' and ')}.`, action: { label: `Unfollow ${e.name} directly`, type: 'source', id } });
  }
  // Never opened: followed 14+ days ago, never opened in the last 30 days (opens are counted from 7 Dec 2026).
  const old = await db.all(`SELECT f.target_type AS t, f.target_id AS id, f.created_at FROM follows f WHERE f.user_id = ? AND f.created_at < to_char((now() - interval '14 days') AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    AND f.target_type IN ('source','center','community','user','category','subject','product')`, [me]);
  if (old.length) {
    const opened = new Set((await db.all("SELECT DISTINCT ref FROM follow_opens WHERE user_id = ? AND day >= (now() - interval '30 days')::date", [me])).map((r) => r.ref));
    const { nameOf } = require('./index');
    for (const f of old.slice(0, 200)) {
      let ref = `${f.t}:${f.id}`; let name = await nameOf(f.t, f.id);
      if (f.t === 'subject') { const t = topics.find((x) => x.id === f.id); if (t && t.topic) ref = `topic:${t.topic.key}`; }
      if (f.t === 'category') { const c = cats.find((x) => x.id === f.id); if (c) ref = `category:${c.slug}`; }
      if (f.t === 'user') { const u = await db.get('SELECT username FROM users WHERE id = ?', [f.id]); if (u) ref = `user:${u.username.toLowerCase()}`; }
      if (!name || opened.has(ref)) continue;
      add({ key: `tidy:never-opened:${f.t}:${f.id}`, kind: 'unopened', line: `You haven’t opened ${name} since you followed it.`, reason: 'Its posts still reach your feed. If you never look at it, unfollowing keeps your feed lighter.', action: { label: `Unfollow ${name}`, type: f.t, id: f.id } });
      if (out.length > 30) break;
    }
  }
  return out.slice(0, 30);
}

// Beck's gaps: interests you picked (or categories you're into) where nothing you follow reaches your feed.
async function gaps(me) {
  const ctx = await context(me);
  const touched = new Set([...ctx.followedCats, ...[...ctx.topicKeys.keys()].map((k) => k.split('/')[0])]);
  const srcCats = await db.all("SELECT DISTINCT unnest(s.categories) AS c FROM follows f JOIN sources s ON s.id = f.target_id WHERE f.user_id = ? AND f.target_type = 'source'", [me]);
  for (const r of srcCats) touched.add(r.c);
  const missing = [...ctx.picked].filter((c) => !touched.has(c));
  if (!missing.length) return [];
  const src = await sourceCandidates(ctx);
  const out = [];
  for (const c of missing.slice(0, 4)) {
    if (ctx.dismissed.has(`map:gap:${c}`)) continue;
    const topics = kb.starters(c, 6).filter((t) => !ctx.dismissed.has(`map:topic:${t.key}`)).slice(0, 2).map((t) => ({ key: `map:topic:${t.key}`, type: 'topic', topic: t.key, name: t.name, sub: 'Topic', reason: `Because you chose ${CAT_NAME[c]}`, follow: { topic: t.key } }));
    const s = fair(ctx, src.filter((x) => x.categories.includes(c)), 'gap:' + c).slice(0, 3);
    out.push({ key: `map:gap:${c}`, category: { slug: c, name: CAT_NAME[c] }, line: `You chose ${CAT_NAME[c]}, but nothing you follow brings it to your feed yet.`, items: [...topics, ...s] });
  }
  return out;
}

module.exports = { beckMap, tidy, gaps, context, reasonFor, BUNDLE };
