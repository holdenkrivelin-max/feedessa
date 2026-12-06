// "Who should I follow for X?" -> real catalog sources, each with a specific reason.
// Order of evidence: Beck's knowledge-base topics that X matches, then source tags, then source names.
// Pure function over the in-memory catalog (fast; the DB is only asked for ids and follow state).
const kb = require('../knowledge');
const CATALOG = require('./catalog.json');
const CATEGORIES = require('../categories');

const norm = kb.norm;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (t) => new RegExp(`(^|[^a-z0-9])${esc(norm(t))}s?($|[^a-z0-9])`);
const SRC = (CATALOG.sources || []).map((s) => ({ ...s, nname: norm(s.name.replace(/\(.*?\)/g, '')), ntags: (s.tags || []).map(norm).filter((t) => t.length >= 2) }));
const STOP = new Set(['who', 'what', 'should', 'follow', 'for', 'about', 'the', 'and', 'best', 'good', 'great', 'people', 'sources', 'source', 'accounts', 'to', 'in', 'on', 'me', 'i', 'a', 'an', 'of', 'news', 'some', 'any', 'recommend', 'suggest', 'want', 'like', 'into', 'is', 'are', 'get', 'find', 'show', 'more', 'channels', 'creators', 'outlets', 'blogs', 'podcasts', 'please', 'can', 'you', 'give', 'top', 'latest']);
const cleanAsk = (text) => norm(text).split(' ').filter((w) => w && !STOP.has(w)).join(' ');

function match(text, { limit = 12, topicKeys = null } = {}) {
  const n = norm(text);
  const ask = cleanAsk(text);
  const out = new Map();
  const add = (s, score, reason, via) => { const cur = out.get(s.slug); if (!cur || cur.score < score) out.set(s.slug, { slug: s.slug, score, reason, via }); };
  const hits = topicKeys ? topicKeys.map((k) => ({ topic: kb.topic(k), term: '' })).filter((h) => h.topic) : kb.match(text, { limit: 4 });
  hits.forEach((h, i) => {
    for (const s of SRC) if (s.topics.includes(h.topic.key)) add(s, 100 - i * 10, `${s.why} It covers ${h.topic.name}.`, { topic: h.topic.key });
  });
  if (ask) {
    for (const s of SRC) {
      const tag = s.ntags.find((t) => word(t).test(n) || (ask.length >= 3 && t === ask));
      if (tag) add(s, 120, `${s.why} It’s a go-to for “${tag}”.`, { tag });
      else if (ask.length >= 3 && (word(ask).test(s.nname) || (s.nname.length >= 4 && word(s.nname).test(n)))) add(s, 130, `${s.why} You asked for it by name.`, { name: true });
    }
  }
  // a bare category word ("food", "sports") -> that category's sources
  if (!out.size) for (const c of CATEGORIES) if (word(c.slug).test(n) || n.includes(norm(c.name))) for (const s of SRC) if (s.categories.includes(c.slug)) add(s, 40, `${s.why} It’s a strong source for ${c.name}.`, { category: c.slug });
  // Spread kinds a little so one answer isn't ten newspapers: stable sort by score, then interleave by kind.
  const ranked = [...out.values()].sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  const byKind = new Map(); const kindOf = Object.fromEntries(SRC.map((s) => [s.slug, s.kind]));
  for (const r of ranked) { const k = kindOf[r.slug]; if (!byKind.has(k)) byKind.set(k, []); byKind.get(k).push(r); }
  const top = ranked.length ? ranked[0].score : 0;
  const strong = ranked.filter((r) => r.score >= top - 10);
  const mixed = []; const pools = [...byKind.values()].map((l) => l.filter((r) => strong.includes(r)));
  while (mixed.length < strong.length) for (const p of pools) if (p.length) mixed.push(p.shift());
  const rest = ranked.filter((r) => !strong.includes(r));
  return { matches: [...mixed, ...rest].slice(0, limit), topics: hits.map((h) => h.topic) };
}

// A domain or URL in the question ("theverge.com", "https://example.org/blog") -> try to autodiscover it.
function urlIn(text) {
  const m = /\b((https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/[^\s]*)?)/i.exec(String(text || ''));
  return m ? m[1] : null;
}

module.exports = { match, urlIn, cleanAsk };
