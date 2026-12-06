// Safe RSS 2.0 / RSS 1.0 (RDF) / Atom parser for syndication feeds (incl. YouTube and podcast feeds).
// Output is plain text only: every title/excerpt has its HTML stripped and entities decoded, lengths are capped,
// and only http(s) links survive. Nothing from a feed is ever rendered as HTML.
const { XMLParser } = require('fast-xml-parser');

const TITLE_MAX = 300;
const EXCERPT_MAX = 280;
const MAX_ITEMS = 60;

const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text',
  processEntities: true, htmlEntities: true, trimValues: true, parseTagValue: false, parseAttributeValue: false,
  isArray: (name) => ['item', 'entry', 'link', 'media:thumbnail', 'media:content', 'enclosure', 'category'].includes(name),
});

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
    return NAMED[e.toLowerCase()] ?? m;
  });
}
// Text content of a node that may be a string, a number, or { '#text': ..., '@_type': ... }
function txt(v) {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return txt(v[0]);
  if (typeof v === 'object') return txt(v['#text']);
  return String(v);
}
// HTML -> plain text (scripts/styles dropped, tags removed, entities decoded twice for double-escaped feeds)
function plain(html) {
  let s = String(html || '');
  s = s.replace(/<(script|style|iframe|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li|h\d)>/gi, ' ');
  s = s.replace(/<[^>]*>/g, ' ');
  s = decode(decode(s)).replace(/<[^>]*>/g, ' ');
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}
function cap(s, n) {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–—-]+$/, '') + '…';
}
function absUrl(u, base) {
  if (!u) return null;
  try {
    const x = new URL(String(u).trim(), base || undefined);
    if (x.protocol !== 'http:' && x.protocol !== 'https:') return null;
    if (x.username || x.password) return null;
    return x.toString().slice(0, 2000);
  } catch { return null; }
}
// Images are shown straight from the publisher, so only https (no mixed content).
const imgUrl = (u, base) => { const a = absUrl(u, base); return a && a.startsWith('https://') ? a : null; };
function date(v, now) {
  const s = txt(v).trim();
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getTime() < Date.UTC(1995, 0, 1)) return null;
  return d.getTime() > now + 36e5 ? new Date(now) : d; // clamp clock-skewed future dates
}
const first = (...vals) => { for (const v of vals) { const t = txt(v).trim(); if (t) return t; } return ''; };
const arr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function atomLink(links, base) {
  const ls = arr(links);
  const pick = ls.find((l) => typeof l === 'object' && (!l['@_rel'] || l['@_rel'] === 'alternate') && (!l['@_type'] || /html/.test(l['@_type'])))
    || ls.find((l) => typeof l === 'object' && (!l['@_rel'] || l['@_rel'] === 'alternate')) || ls[0];
  if (!pick) return null;
  return absUrl(typeof pick === 'object' ? pick['@_href'] || pick['#text'] : pick, base);
}
function imageOf(it, html, base) {
  const mg = it['media:group'] || {};
  for (const t of [...arr(it['media:thumbnail']), ...arr(mg['media:thumbnail'])]) { const u = imgUrl(t && t['@_url'], base); if (u) return u; }
  for (const c of [...arr(it['media:content']), ...arr(mg['media:content'])]) {
    if (c && (c['@_medium'] === 'image' || /^image\//.test(c['@_type'] || '') || (!c['@_type'] && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(c['@_url'] || '')))) { const u = imgUrl(c['@_url'], base); if (u) return u; }
    for (const t of arr(c && c['media:thumbnail'])) { const u = imgUrl(t && t['@_url'], base); if (u) return u; }
  }
  for (const e of arr(it.enclosure)) if (e && /^image\//.test(e['@_type'] || '')) { const u = imgUrl(e['@_url'], base); if (u) return u; }
  const ii = it['itunes:image']; if (ii && ii['@_href']) { const u = imgUrl(ii['@_href'], base); if (u) return u; }
  const m = /<img[^>]+src\s*=\s*["']([^"']+)["']/i.exec(html || '');
  if (m) { const u = imgUrl(decode(m[1]), base); if (u && !/(feedburner|pixel|tracking|1x1|gravatar|stats\.wordpress)/i.test(u)) return u; }
  return null;
}

function parseFeed(xml, { base, now = Date.now() } = {}) {
  const src = String(xml || '').replace(/^\uFEFF/, '');
  if (!/<(rss|feed|rdf:RDF)\b/i.test(src.slice(0, 4000))) throw new Error('not an RSS or Atom feed');
  let doc;
  try { doc = parser.parse(src); } catch (e) { throw new Error('feed XML could not be parsed: ' + e.message); }
  let title = '', link = null, entries = [], atom = false, image = null;
  if (doc.rss) {
    const ch = doc.rss.channel || {};
    title = first(ch.title); link = absUrl(first(arr(ch.link).map(txt).find((x) => x) || ''), base);
    image = imgUrl(ch.image && txt(ch.image.url), base) || imgUrl(ch['itunes:image'] && ch['itunes:image']['@_href'], base);
    entries = arr(ch.item);
  } else if (doc.feed) {
    atom = true; const f = doc.feed;
    title = first(f.title); link = atomLink(f.link, base); image = imgUrl(first(f.logo, f.icon), base);
    entries = arr(f.entry);
  } else if (doc['rdf:RDF']) {
    const r = doc['rdf:RDF']; const ch = r.channel || {};
    title = first(ch.title); link = absUrl(first(ch.link), base);
    entries = arr(r.item);
  } else throw new Error('not an RSS or Atom feed');
  const linkBase = link || base;
  const seen = new Set();
  const items = [];
  for (const it of entries.slice(0, MAX_ITEMS * 2)) {
    if (!it || typeof it !== 'object') continue;
    const url = atom ? atomLink(it.link, linkBase) : absUrl(first(arr(it.link).map(txt).find((x) => x) || '', it.guid && (it.guid['@_isPermaLink'] !== 'false') ? it.guid : ''), linkBase);
    if (!url) continue;
    const t = cap(plain(first(it.title)), TITLE_MAX);
    if (!t) continue;
    const mg = it['media:group'] || {};
    const html = first(it['content:encoded'], it.content, it.description, it.summary, mg['media:description'], it['itunes:summary']);
    const excerpt = cap(plain(html).replace(/^Article URL: \S+ Comments URL: \S+ ?/, '').replace(/# Comments:/, 'Comments:'), EXCERPT_MAX);
    const published = date(first(it.pubDate, it.published, it.updated, it['dc:date'], it.issued), now);
    if (!published) continue; // the original timestamp is required
    const guid = cap(first(it.guid, it.id, url), 500);
    const key = guid.toLowerCase();
    if (seen.has(key) || seen.has(url)) continue;
    seen.add(key); seen.add(url);
    items.push({ guid, url, title: t, excerpt: excerpt === t ? '' : excerpt, image: imageOf(it, html, linkBase), publishedAt: published.toISOString() });
    if (items.length >= MAX_ITEMS) break;
  }
  items.sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : 0));
  return { title: cap(plain(title), 120), link, image, items };
}

// <link rel="alternate" type="application/rss+xml|atom+xml" href="..."> in an HTML page.
function discoverFeeds(html, base) {
  const out = [];
  const re = /<link\b[^>]*>/gi;
  let m;
  const head = String(html || '').slice(0, 400000);
  while ((m = re.exec(head))) {
    const tag = m[0];
    const attr = (n) => { const r = new RegExp(`\\b${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return r ? decode(r[2] ?? r[3] ?? r[4] ?? '') : ''; };
    if (!/\balternate\b/i.test(attr('rel'))) continue;
    if (!/application\/(rss|atom)\+xml|application\/feed\+json|text\/xml|application\/xml/i.test(attr('type'))) continue;
    if (/json/i.test(attr('type'))) continue;
    const href = absUrl(attr('href'), base);
    if (href && !out.some((x) => x.url === href)) out.push({ url: href, title: plain(attr('title')).slice(0, 120) });
  }
  // prefer the main feed over comment feeds
  out.sort((a, b) => Number(/comment/i.test(a.title + a.url)) - Number(/comment/i.test(b.title + b.url)));
  return out;
}

module.exports = { parseFeed, discoverFeeds, plain, cap, absUrl, TITLE_MAX, EXCERPT_MAX };
