// Tag suggestions for a capture: category + subject + center. Every suggestion carries its SOURCE so the UI can
// show why; with no signal at all the result is empty — we never fabricate tags.
const { db } = require('./db');
const { categoryForPlace } = require('./geo');

const KEYWORDS = [
  ['entertainment', /\b(art|painting|sculpture|museum|gallery|exhibit\w*|film|movie|poster|cinema|theat(er|re)|concert|music|show|festival|album|band|opera|ballet|culture)\b/i],
  ['food', /\b(food|dish|meal|dinner|lunch|breakfast|brunch|restaurant|cafe|café|coffee|pizza|burger|sushi|dessert|cocktail|chef|menu|recipe|bakery|taco|pasta)\b/i],
  ['travel', /\b(travel|trip|hotel|beach|hike|hiking|flight|vacation|view|sunset|landmark|city|island|mountain|resort|tour)\b/i],
  ['sports', /\b(game|match|workout|gym|run|running|marathon|team|stadium|fitness|yoga|soccer|football|basketball|tennis|score)\b/i],
  ['fashion', /\b(fashion|outfit|style|makeup|beauty|dress|shoes|sneakers|jewelry|skincare|boutique)\b/i],
  ['technology', /\b(tech|gadget|app|software|code|coding|ai|robot|startup|device|phone|laptop|innovation)\b/i],
  ['business', /\b(business|startup|founder|store|shop|product|market|sale|brand|office|entrepreneur)\b/i],
  ['news', /\b(news|breaking|election|report|headline|protest|announcement)\b/i],
  ['education', /\b(learn|class|course|school|study|book|library|lesson|workshop|diy|craft|draw|drawing|design)\b/i],
  ['lifestyle', /\b(home|garden|pet|dog|cat|family|morning|routine|daily|weekend|diy)\b/i],
];

async function suggest({ userId, note = '', place = null, vision = null }) {
  const out = { category: null, categoryAlt: [], subjects: [], center: null, placeCategory: null };
  const text = String(note || '');
  const lower = text.toLowerCase();
  const cats = await db.all("SELECT id, slug, name FROM interests WHERE kind='category'");
  const bySlug = Object.fromEntries(cats.map((c) => [c.slug, c]));
  const cands = []; // ordered by trust: place > vision > explicit hashtag > keywords > history

  const pc = categoryForPlace(place);
  if (pc) { cands.push({ slug: pc.slug, source: 'place', reason: `Place looks like ${pc.reason}` }); out.placeCategory = pc.slug; }
  if (vision?.category) cands.push({ slug: vision.category, source: 'vision', reason: 'Recognised in the photo' });
  const tags = [...lower.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((m) => m[1]);
  for (const c of cats) {
    const first = c.slug;
    if (tags.includes(first)) cands.push({ slug: c.slug, source: 'note', reason: 'Hashtag in your note' });
  }
  for (const [slug, re] of KEYWORDS) if (text && re.test(text)) cands.push({ slug, source: 'note', reason: 'Words in your note' });

  // history: category used in most of your recent posts (needs a clear pattern)
  const hist = await db.all('SELECT category_id, subject_id FROM posts WHERE user_id = ? ORDER BY id DESC LIMIT 30', [userId]);
  let histCat = null;
  if (hist.length >= 3) {
    const n = {};
    hist.forEach((h) => (n[h.category_id] = (n[h.category_id] || 0) + 1));
    const [id, cnt] = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
    if (cnt / hist.length >= 0.5) histCat = cats.find((c) => c.id === Number(id));
  }
  if (histCat) cands.push({ slug: histCat.slug, source: 'history', reason: 'You mostly post here' });

  const seen = new Set();
  const uniq = cands.filter((c) => bySlug[c.slug] && !seen.has(c.slug) && seen.add(c.slug));
  if (uniq.length) {
    out.category = uniq[0];
    out.categoryAlt = uniq.slice(1, 4);
  }

  // subjects (existing ones only; they are user-created topics)
  const subs = await db.all("SELECT s.id, s.name, s.slug, c.slug AS cat FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.kind='subject'");
  const found = [];
  for (const s of subs) {
    const nm = s.name.toLowerCase();
    if (tags.includes(s.slug) || tags.includes(nm.replace(/\s+/g, '')) || (nm.length >= 3 && new RegExp('(^|[^\\p{L}\\p{N}])' + nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\p{L}\\p{N}])', 'u').test(lower))) {
      found.push({ id: s.id, name: s.name, category: s.cat, source: 'note', reason: 'Named in your note' });
    }
  }
  const placeName = (place?.name || '').toLowerCase();
  if (placeName) for (const s of subs) if (s.name.length >= 3 && placeName.includes(s.name.toLowerCase()) && !found.some((f) => f.id === s.id)) found.push({ id: s.id, name: s.name, category: s.cat, source: 'place', reason: 'Matches the place name' });
  if (histCat) { // most-used subject within the history category
    const n = {};
    hist.filter((h) => h.subject_id && h.category_id === histCat.id).forEach((h) => (n[h.subject_id] = (n[h.subject_id] || 0) + 1));
    const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 2) { const s = subs.find((x) => x.id === Number(top[0])); if (s && !found.some((f) => f.id === s.id)) found.push({ id: s.id, name: s.name, category: s.cat, source: 'history', reason: 'You often post here' }); }
  }
  out.subjects = found.slice(0, 4);
  if (!out.category && found.length) out.category = { slug: found[0].category, source: found[0].source, reason: found[0].reason };

  // center: whole = the venue/place, attraction = vision, a hashtag-free subject match, or left for the user
  const whole = vision?.whole || (place && out.placeCategory ? place.name : null);
  const attraction = vision?.attraction || vision?.subject || (found[0]?.name || null);
  if (whole || attraction) {
    out.center = {
      attraction: attraction && attraction !== whole ? attraction : '',
      whole: whole || '',
      source: vision?.whole || vision?.attraction ? 'vision' : (place && out.placeCategory && whole === place.name ? 'place' : 'note'),
    };
    if (!out.center.attraction && !out.center.whole) out.center = null;
  }
  // an existing center at this very place is the strongest "widen it" hint
  if (place?.name) {
    const ex = await db.get('SELECT c.id, c.name FROM centers c WHERE lower(c.name) = lower(?) ORDER BY c.id LIMIT 1', [place.name]);
    if (ex) out.existingCenter = { id: ex.id, name: ex.name };
  }
  return out;
}
module.exports = { suggest, KEYWORDS };
