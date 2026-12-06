// Beck's built-in topic knowledge base (src/knowledge/topics.json): the 10 categories, their subtopics,
// related topics, short explainers, what kinds of sources to look for, and which OpenStreetMap place types fit.
// It is general knowledge only: no accounts, people or posts live here, so it is safe to show a brand-new user.
const KB = require('./knowledge/topics.json');
const CATEGORIES = require('./categories');

const NAME = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c.name]));
const TOPICS = []; // flat list
const BY_KEY = new Map(); // 'food/coffee' -> topic
for (const c of CATEGORIES) {
  const cat = KB.categories[c.slug];
  if (!cat) throw new Error(`knowledge base is missing category ${c.slug}`);
  for (const t of cat.topics) {
    const topic = { ...t, category: c.slug, categoryName: c.name, key: `${c.slug}/${t.slug}` };
    topic.related = (t.related || []).map((r) => (r.includes('/') ? r : `${c.slug}/${r}`));
    topic.terms = [t.name, ...(t.aka || [])].map((x) => x.toLowerCase());
    TOPICS.push(topic);
    BY_KEY.set(topic.key, topic);
  }
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9+#&' -]+/g, ' ').replace(/\s+/g, ' ').trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reCache = new Map();
const wordRe = (term) => { let r = reCache.get(term); if (!r) { r = new RegExp(`(^|[^a-z0-9])${esc(norm(term))}s?($|[^a-z0-9])`); reCache.set(term, r); } return r; };

function category(slug) {
  const c = KB.categories[slug];
  if (!c) return null;
  return { slug, name: NAME[slug], intro: c.intro, people: c.people, places: c.places, topics: TOPICS.filter((t) => t.category === slug) };
}
const topic = (key) => BY_KEY.get(key) || null;
const topicsIn = (slug) => TOPICS.filter((t) => t.category === slug);
const related = (t) => (t.related || []).map((k) => BY_KEY.get(k)).filter(Boolean);

// Match free text against topic names and aliases. Whole-word matches only; longer phrases score higher.
function match(text, { limit = 8 } = {}) {
  const n = norm(text);
  if (!n) return [];
  const out = [];
  for (const t of TOPICS) {
    let best = 0; let hit = '';
    for (const term of t.terms) {
      if (term.length < 2) continue;
      if (wordRe(term).test(n)) { const s = 10 + norm(term).length; if (s > best) { best = s; hit = term; } }
    }
    if (!best) { // a word from the name itself (e.g. "noodles" in "Ramen and noodles")
      for (const w of norm(t.name).split(' ')) if (w.length >= 4 && !STOP.has(w) && wordRe(w).test(n)) { best = 5 + w.length; hit = w; break; }
    }
    if (best) out.push({ topic: t, score: best, term: hit });
  }
  out.sort((a, b) => b.score - a.score || a.topic.name.localeCompare(b.topic.name));
  return out.slice(0, limit);
}
const STOP = new Set(['and', 'the', 'news', 'with', 'your', 'learning', 'local', 'travel', 'business', 'industry', 'tech']);

// Does the text ask about places? Returns { wants, near, city }.
const PLACE_WORDS = /\b(near(by| me| here)?|around (here|me)|close to|places?|spots?|where (to|can|should)|venues?|restaurants?|cafes?|caf[eé]s|bars?|museums?|galleries|parks?|shops?|stores?|landmarks?|visit|go to|things to do)\b/i;
const NEAR_ME = /\b(near me|nearby|around (here|me)|close by|close to me|near here|my area|where i am)\b/i;
function placeIntent(text) {
  const raw = String(text || '');
  const wants = PLACE_WORDS.test(raw);
  const near = NEAR_ME.test(raw);
  // "... in Lisbon", "... in New York City", "... around Paris"
  const m = raw.match(/\b(?:in|around|near|at|to)\s+([A-Z][\p{L}'.-]+(?:[ ,]+[A-Z][\p{L}'.-]+){0,3})/u);
  let city = m ? m[1].replace(/[ ,]+$/, '').trim() : '';
  if (/^(me|here|my|the|a)$/i.test(city)) city = '';
  return { wants: wants || !!city, near, city };
}
// Does the text ask about people / accounts to follow?
const PEOPLE_WORDS = /\b(who (should|to|can)|people|person|creators?|chefs?|cooks?|artists?|friends?|companies|company|brands?|publishers?|accounts?|experts?|influencers?|communit(y|ies)|follow (who|whom))\b/i;
const peopleIntent = (text) => PEOPLE_WORDS.test(String(text || ''));

// Starter topics for a category (cold start): the first few, in the knowledge base's curated order.
const starters = (slug, n = 3) => topicsIn(slug).slice(0, n);

const card = (t) => t && ({ key: t.key, slug: t.slug, name: t.name, category: t.category, categoryName: t.categoryName, about: t.about, sources: t.sources || [], related: related(t).map((r) => ({ key: r.key, name: r.name, category: r.category })), placeable: !!(t.osm && t.osm.length) });

module.exports = { KB, TOPICS, category, topic, topicsIn, related, match, placeIntent, peopleIntent, starters, card, norm };
