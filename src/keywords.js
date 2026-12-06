// Keyword → interest-category mapping. Used by tag suggestions and by Ask Becka.
// A term maps to a category only when a word/phrase clearly belongs there — never a guess from thin air.
const MAP = [
  ['entertainment', /\b(art|arts|painting|sculpture|museum|gallery|exhibit\w*|film|films|movie|movies|poster|cinema|theat(er|re)|concert|music|jazz|blues|rock|hip-?hop|show|festival|album|band|opera|ballet|culture|photography|photo|street photography|comedy)\b/i],
  ['food', /\b(food|dish|meal|dinner|lunch|breakfast|brunch|restaurant|ramen|sushi|pizza|burger|taco|pasta|coffee|cafe|café|dessert|cocktail|chef|menu|recipe|bakery|baking|sourdough|bread|noodle|bbq|barbecue|wine|beer|vegan)\b/i],
  ['travel', /\b(travel|trip|hotel|beach|hike|hiking|flight|vacation|view|sunset|landmark|city|island|mountain|resort|tour|camping)\b/i],
  ['sports', /\b(game|match|workout|gym|run|running|marathon|team|stadium|fitness|yoga|soccer|football|basketball|tennis|score|baseball)\b/i],
  ['fashion', /\b(fashion|outfit|style|makeup|beauty|dress|shoes|sneakers|jewelry|skincare|boutique|streetwear)\b/i],
  ['technology', /\b(tech|gadget|app|software|code|coding|ai|robot|startup|device|phone|laptop|innovation|programming)\b/i],
  ['business', /\b(business|startup|founder|store|shop|product|market|sale|brand|office|entrepreneur|investing)\b/i],
  ['news', /\b(news|breaking|election|report|headline|protest|announcement|politics)\b/i],
  ['education', /\b(learn|class|course|school|study|book|library|lesson|workshop|diy|craft|draw|drawing|design|photography course)\b/i],
  ['lifestyle', /\b(home|garden|pet|dog|cat|family|morning|routine|daily|weekend|interior|parenting)\b/i],
];

function categoriesForText(text) {
  const t = String(text || '');
  if (!t.trim()) return [];
  return MAP.filter(([, re]) => re.test(t)).map(([slug]) => slug);
}

function tokenizeAsk(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  const phrases = raw.split(/[,;/]+/).map((s) => s.trim()).filter((s) => s.length >= 2);
  const words = raw.toLowerCase().split(/[^a-z0-9+#.-]+/i).filter((w) => w.length >= 3 && !STOP.has(w));
  const out = [];
  const seen = new Set();
  for (const p of [...phrases, ...words]) {
    const k = p.toLowerCase();
    if (!seen.has(k) && k.length >= 2 && k.length <= 80) { seen.add(k); out.push(p.trim()); }
  }
  return out.slice(0, 16);
}
const STOP = new Set('the and for with you your that this from are was were been have has had but not just more all any into about than then also very can how what when where who why'.split(' '));

module.exports = { MAP, categoriesForText, tokenizeAsk };
