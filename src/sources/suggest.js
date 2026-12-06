// Turn "who should I follow for X" into real, followable source cards (shared by Becka and Beck).
// Cards are proposals only: nothing is followed until the user taps Follow.
const { db } = require('../db');
const { match, urlIn } = require('./match');
const { KIND_LABEL } = require('./index');

async function sourceCards(text, me, { limit = 8, topicKeys = null, skipFollowed = false } = {}) {
  const m = match(text, { limit: limit * 2, topicKeys });
  if (!m.matches.length) return { cards: [], topics: m.topics };
  const rows = await db.all(`SELECT s.id, s.slug, s.name, s.kind, s.homepage,
      EXISTS (SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type = 'source' AND f.target_id = s.id) AS following,
      li.title AS latest_title, li.published_at AS latest_at
    FROM sources s LEFT JOIN LATERAL (SELECT title, published_at FROM source_items si WHERE si.source_id = s.id ORDER BY published_at DESC, id DESC LIMIT 1) li ON true
    WHERE s.active AND s.slug = ANY(@slugs::text[])`, { me, slugs: m.matches.map((x) => x.slug) });
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const cards = [];
  for (const x of m.matches) {
    const r = bySlug.get(x.slug);
    if (!r || (skipFollowed && r.following)) continue;
    const label = KIND_LABEL[r.kind] || 'Source';
    cards.push({
      key: `source:${r.id}`, kind: 'source', title: `Follow ${r.name}?`, reason: `Why: ${x.reason}`,
      source: { id: r.id, name: r.name, kind: r.kind, kindLabel: label, homepage: r.homepage, latest: r.latest_title ? { title: r.latest_title, at: new Date(r.latest_at).toISOString() } : null },
      following: !!r.following,
      accept: { label: 'Follow', action: 'follow', type: 'source', id: r.id },
    });
    if (cards.length >= limit) break;
  }
  // Warm the suggested sources in the background so "Preview" has posts (never blocks the answer).
  const cold = cards.filter((c) => !c.source.latest).map((c) => c.source.id);
  if (cold.length) require('./index').ensureFresh(cold, { inline: 0 }).catch(() => {});
  return { cards, topics: m.topics };
}

function answerLine(text, cards, who = 'becka') {
  const q = String(text).slice(0, 60);
  if (cards.length) {
    const names = cards.slice(0, 3).map((c) => c.source.name);
    return `For “${q}”, follow ${names.join(', ')}${cards.length > 3 ? ` and ${cards.length - 3} more` : ''}. They’re real public sources; tap one to preview its latest posts before you follow.`;
  }
  const url = urlIn(text);
  if (url) return `I don’t have “${url}” in the catalog yet. Paste it into “Add a source by link” and I’ll look for its feed.`;
  return who === 'beck'
    ? `I don’t have a source I can vouch for on “${q}” yet. Try a broader word, or paste a site’s address under “Add a source by link”.`
    : `I couldn’t find a real source or person for “${q}” yet, and I won’t make one up. Try a broader word, or paste a site’s address under “Add a source by link”.`;
}

module.exports = { sourceCards, answerLine };
