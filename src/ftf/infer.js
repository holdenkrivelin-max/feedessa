// Feed the Feed: work out what an item is about - its Feedessa category and Beck topics - from real signals only:
// the capture's own auto-tags, the words in the post/caption, a link's Open Graph metadata and domain, and an
// open-database product's categories. Every topic carries a plain "why" naming the signal that matched.
// Pure functions (no I/O) so they are unit-tested with fixtures.
const kb = require('../knowledge');
const CATEGORIES = require('../categories');
const { KEYWORDS } = require('../suggest');

const CAT_NAME = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c.name]));

// Open*Facts category labels -> Beck topics. Order matters (first match wins per rule; several rules may match).
const PRODUCT_RULES = [
  [/\b(coffee|espresso|cappuccino|latte)/i, 'food/coffee'],
  [/\b(colas?|sodas?|soft drinks?|carbonated|beverages?|juices?|waters?|teas?|energy drinks?|beers?|wines?|spirits?|cocktails?)\b/i, 'food/drinks-cocktails'],
  [/\b(spreads?|desserts?|chocolates?|confection\w*|candies|candy|sweets?|ice creams?|biscuits?|cookies|cakes?|pastr\w+)\b/i, 'food/desserts'],
  [/\b(breads?|flours?|bak(ed|ery|ing)|croissants?)\b/i, 'food/baking'],
  [/\bpizzas?\b/i, 'food/pizza'],
  [/\b(noodles?|ramen|instant noodles)\b/i, 'food/ramen-noodles'],
  [/\b(plant[- ]based|vegan|vegetarian|tofu|meat analogues?)\b/i, 'food/plant-based'],
  [/\b(fruits?|vegetables?|fresh produce)\b/i, 'food/farm-markets'],
  [/\b(sauces?|condiments?|pastas?|cereals?|rice|meals?|soups?|groceries|canned)\b/i, 'food/home-cooking'],
  [/\b(skin ?care|creams?|lotions?|moisturi[sz]\w*|sunscreens?|serums?|cleansers?)\b/i, 'fashion/skincare'],
  [/\b(make-?up|lipsticks?|mascaras?|foundations?|eyeliners?|nail polish)\b/i, 'fashion/makeup'],
  [/\b(shampoos?|conditioners?|hair)\b/i, 'fashion/hair'],
  [/\b(perfumes?|fragrances?|eau de|colognes?|deodorants?)\b/i, 'fashion/fragrance'],
  [/\b(pet ?foods?|dog foods?|cat foods?|for dogs|for cats|pet)\b/i, 'lifestyle/pets'],
  [/\b(electronics?|phones?|chargers?|batter(y|ies)|headphones?|cables?)\b/i, 'technology/gadgets'],
];
// Where a product like this is usually found, beyond its topic's own place types (shops that sell it).
const SHOP_FILTERS = {
  openfoodfacts: ['shop~^(supermarket|convenience|grocery|deli|greengrocer|health_food)$'],
  openbeautyfacts: ['shop~^(cosmetics|chemist|beauty|perfumery)$'],
  openpetfoodfacts: ['shop~^(pet|supermarket)$'],
  openproductsfacts: ['shop~^(department_store|variety_store|hardware|doityourself|supermarket)$'],
  user: [],
};
const SOURCE_DEFAULT = { openfoodfacts: 'food', openbeautyfacts: 'fashion', openpetfoodfacts: 'lifestyle', openproductsfacts: 'lifestyle' };

// A few well-known domains whose subject is unambiguous (others are read from their Open Graph text).
const DOMAIN_TOPICS = [
  [/(^|\.)github\.com$|(^|\.)gitlab\.com$|(^|\.)stackoverflow\.com$/, 'technology/programming'],
  [/(^|\.)arxiv\.org$/, 'news/science-news'],
  [/(^|\.)allrecipes\.com$|(^|\.)seriouseats\.com$|(^|\.)bonappetit\.com$|(^|\.)epicurious\.com$/, 'food/home-cooking'],
  [/(^|\.)strava\.com$/, 'sports/running'],
  [/(^|\.)letterboxd\.com$|(^|\.)imdb\.com$/, 'entertainment/film'],
  [/(^|\.)goodreads\.com$/, 'entertainment/books-literature'],
  [/(^|\.)bandcamp\.com$|(^|\.)soundcloud\.com$/, 'entertainment/music'],
  [/(^|\.)nasa\.gov$/, 'technology/space'],
  [/(^|\.)nps\.gov$/, 'travel/national-parks'],
];
const domainOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };

/**
 * @param {object} s
 *  s.text      post body / note / typed words
 *  s.autoTags  { category: slug, subject: name } from the existing capture auto-tagger or the post's own tags
 *  s.link      { url, title, description, siteName }
 *  s.product   { name, brand, categories: [], source }
 *  s.placeName
 */
function infer(s = {}) {
  const scores = new Map(); // topic key -> { t, n, why: [] }
  const add = (t, n, why) => { if (!t) return; const cur = scores.get(t.key) || { t, n: 0, why: [] }; cur.n += n; if (why && !cur.why.includes(why)) cur.why.push(why); scores.set(t.key, cur); };
  const catVotes = new Map();
  const vote = (slug, n, why) => { if (!CAT_NAME[slug]) return; const c = catVotes.get(slug) || { n: 0, why: [] }; c.n += n; if (why && !c.why.includes(why)) c.why.push(why); catVotes.set(slug, c); };

  // 1. the item's own tags (strongest: the user confirmed them, or the auto-tagger proposed them)
  if (s.autoTags && s.autoTags.subject) for (const m of kb.match(s.autoTags.subject, { limit: 2 })) add(m.topic, 40, `It’s tagged “${s.autoTags.subject}”`);
  if (s.autoTags && s.autoTags.category) vote(s.autoTags.category, 30, `It’s tagged ${CAT_NAME[s.autoTags.category] || s.autoTags.category}`);

  // 2. open-database product facts
  const p = s.product;
  if (p) {
    const cats = (p.categories || []).join(' , ');
    const seen = new Set();
    for (const [re, key] of PRODUCT_RULES) {
      if (seen.has(key)) continue;
      const label = (p.categories || []).find((c) => re.test(c));
      if (label) { seen.add(key); add(kb.topic(key), 35 - seen.size, `The product is listed as “${label}”`); }
    }
    for (const m of kb.match(cats, { limit: 4 })) add(m.topic, 12, `The product is listed under “${m.term}”`);
    for (const m of kb.match(p.name || '', { limit: 2 })) add(m.topic, 10, `The product name mentions “${m.term}”`);
    if (SOURCE_DEFAULT[p.source]) vote(SOURCE_DEFAULT[p.source], 20, `It’s in ${p.source === 'openfoodfacts' ? 'Open Food Facts' : p.source === 'openbeautyfacts' ? 'Open Beauty Facts' : p.source === 'openpetfoodfacts' ? 'Open Pet Food Facts' : 'Open Products Facts'}`);
  }

  // 3. link metadata
  const L = s.link;
  if (L && L.url) {
    const d = domainOf(L.url);
    for (const [re, key] of DOMAIN_TOPICS) if (re.test(d)) add(kb.topic(key), 25, `The link is from ${d}`);
    const meta = [L.title, L.description, L.siteName].filter(Boolean).join(' . ');
    for (const m of kb.match(meta, { limit: 4 })) add(m.topic, 18, `The linked page talks about “${m.term}”`);
  }

  // 4. the words
  const text = String(s.text || '');
  if (text) {
    for (const m of kb.match(text, { limit: 5 })) add(m.topic, 20 + Math.min(10, m.term.length), `The words mention “${m.term}”`);
    for (const [slug, re] of KEYWORDS) { const mm = text.match(re); if (mm) vote(slug, 6, `The words mention “${mm[0]}”`); }
  }
  if (s.placeName) for (const m of kb.match(s.placeName, { limit: 1 })) add(m.topic, 8, `The place is called “${s.placeName}”`);

  const topics = [...scores.values()].sort((a, b) => b.n - a.n || a.t.name.localeCompare(b.t.name)).slice(0, 6);
  for (const x of topics) vote(x.t.category, x.n / 2, null);
  const cv = [...catVotes.entries()].sort((a, b) => b[1].n - a[1].n);
  let category = null;
  if (cv.length) {
    const [slug, v] = cv[0];
    const why = v.why[0] || (topics.find((x) => x.t.category === slug)?.why[0]) || '';
    category = { slug, name: CAT_NAME[slug], why };
  }
  // keep topics consistent with the winning category first (others stay as "also related")
  const ordered = category ? [...topics.filter((x) => x.t.category === category.slug), ...topics.filter((x) => x.t.category !== category.slug)] : topics;
  return {
    category,
    topics: ordered.map((x) => ({ key: x.t.key, slug: x.t.slug, name: x.t.name, category: x.t.category, categoryName: x.t.categoryName, why: x.why.slice(0, 2), osm: x.t.osm || null })),
  };
}

// OSM filters for "places tied to this": the best topics' place types, then the category's, plus (for products)
// the kinds of shops that sell such a thing. At most 4 filters keeps the Overpass query small.
function placeFilters(inf, { product } = {}) {
  const out = []; const why = [];
  for (const t of inf.topics.slice(0, 2)) if (t.osm) { for (const f of t.osm) if (!out.includes(f)) out.push(f); why.push(`places that fit “${t.name}”`); }
  if (product && SHOP_FILTERS[product.source]) for (const f of SHOP_FILTERS[product.source]) if (!out.includes(f)) { out.push(f); why.push('shops that sell products like this'); }
  if (!out.length && inf.category) { const c = kb.category(inf.category.slug); if (c) { out.push(...c.places.slice(0, 3)); why.push(`places that fit ${c.name}`); } }
  return { filters: out.slice(0, 4), why: [...new Set(why)] };
}

module.exports = { infer, placeFilters, PRODUCT_RULES, SHOP_FILTERS, domainOf };
