// Open Graph / Twitter card images for the public share pages: 1200x630 PNG in the Bright palette (cream paper, ink text, the
// category's own colour as a band when the card is about a category, the ten-colour spectrum otherwise, gold wordmark, the gold spiral).
// The image URL carries its own text, signed with a keyed hash, so only text the server itself put in a page can
// ever be rendered on our domain (nobody can mint a "Feedessa" card that says something else).
const path = require('path');
const sc = require('../safety/crypto');
const { CATEGORY_COLORS, PAPER, shades } = require('../category-colors');

const FONT = path.join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const FONT_B = path.join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');
const W = 1200, H = 630;
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

// Normalised, length-bounded card content (also what gets signed).
function normalize(c) {
  return {
    k: clip(c.kicker, 40),
    t: clip(c.title, 90),
    s: clip(c.subtitle, 140),
    l: (c.lines || []).map((x) => clip(x, 70)).filter(Boolean).slice(0, 5),
    c: Object.prototype.hasOwnProperty.call(CATEGORY_COLORS, c.cat) ? c.cat : '',   // category slug: picks the colour band
    a: typeof c.avatar === 'string' && /^[a-zA-Z0-9_]{3,20}$/.test(c.avatar) ? c.avatar : '',   // username whose avatar is drawn on the card
  };
}
// The category joins the signed text only when present, so every card URL signed before it existed still verifies.
// Later additions (category, avatar) join the signed text only when present, so card URLs signed before them still verify.
const sigOf = (n) => sc.hmac('og-card', JSON.stringify([n.k, n.t, n.s, n.l, ...(n.c || n.a ? [n.c] : []), ...(n.a ? [n.a] : [])])).slice(0, 32);

function cardUrl(origin, card) {
  const n = normalize(card);
  const q = new URLSearchParams();
  if (n.k) q.set('k', n.k); if (n.t) q.set('t', n.t); if (n.s) q.set('s', n.s);
  if (n.l.length) q.set('l', n.l.join('\n'));
  if (n.c) q.set('c', n.c);
  if (n.a) q.set('a', n.a);
  q.set('sig', sigOf(n));
  return `${origin}/og/card.png?${q.toString()}`;
}
function fromQuery(query) {
  const n = normalize({ kicker: query.k, title: query.t, subtitle: query.s, lines: String(query.l || '').split('\n'), cat: String(query.c || ''), avatar: typeof query.a === 'string' ? query.a : '' });
  const sig = String(query.sig || '');
  // normalize() is idempotent, so a card that was signed once verifies after the round trip through the URL.
  return sig.length === 32 && sig === sigOf(n) ? n : null;
}

const SPECTRUM = Object.keys(CATEGORY_COLORS).map((k) => CATEGORY_COLORS[k].bg);
let avatarPng = null; // set by the OG route: username -> circular PNG buffer
const setAvatarRenderer = (fn) => { avatarPng = fn; };
async function render(n) {
  const sharp = require('sharp');
  const sh = n.c ? shades(n.c) : null;
  const band = sh ? sh.bg : null, bandInk = sh ? sh.ink : PAPER.surface, bandText = sh ? sh.text : PAPER.ink;
  const bg = frameSvg({ band, joinPill: true });
  const text = (t, { size = 28, bold = false, color = PAPER.ink, width } = {}) => sharp({ text: { text: `<span foreground="${color}">${xml(t)}</span>`, fontfile: bold ? FONT_B : FONT, font: (bold ? 'DejaVu Sans Bold ' : 'DejaVu Sans ') + size, rgba: true, dpi: 72, width, height: undefined, wrap: 'word' } }).png().toBuffer();
  const mark = await markPng();   // the gold spiral, in its rounded black tile
  const layers = [{ input: mark, top: 86, left: 80 }, { input: await text('FEEDESSA', { size: 22, bold: true, color: PAPER.gold }), top: 92, left: 156 }];
  layers.push({ input: await text(n.k || 'Shared on Feedessa', { size: 22, color: bandText === PAPER.ink ? '#5b5249' : bandText }), top: 118, left: 156 });
  let y = 188;
  if (n.t) {
    const big = await text(n.t, { size: n.t.length > 46 ? 38 : 46, bold: true, width: 1040 });
    layers.push({ input: big, top: y, left: 80 });
    y += (await sharp(big).metadata()).height + 14;
  }
  if (n.s) {
    const sub = await text(n.s, { size: 24, color: '#5b5249', width: 1040 });
    layers.push({ input: sub, top: y, left: 80 });
    y += (await sharp(sub).metadata()).height + 18;
  }
  for (const line of n.l) {
    if (y > H - 150) break;
    layers.push({ input: await text('•  ' + line, { size: 26, width: 1040 }), top: y, left: 80 });
    y += 40;
  }
  if (n.a && avatarPng) {
    // Top-right of the card, clear of the brand (top-left), the text column and the "Join Feedessa" pill (bottom-right).
    try { const av = await avatarPng(n.a, 160); if (av) layers.push({ input: av, top: 84, left: W - 80 - 160 }); } catch { /* card without avatar */ }
  }
  layers.push({ input: await text('Your Interests. Your Feed.', { size: 22, color: '#5b5249' }), top: H - 86, left: 80 });
  layers.push({ input: await text('Join Feedessa', { size: 22, bold: true, color: bandInk }), top: H - 106, left: W - 306 });
  return sharp(bg).composite(layers).png({ compressionLevel: 9 }).toBuffer();
}

// Shared frame for every generated 1200x630 card (these cards and the week-in-review image): paper, rail, spiral mark.
const inkMuted = '#5b5249';
function frameSvg({ band = null, joinPill = false } = {}) {
  const rail = band ? `<rect x="40" y="40" width="${W - 80}" height="22" fill="${band}"/>` : SPECTRUM.map((c, i) => `<rect x="${40 + i * (W - 80) / 10}" y="40" width="${(W - 80) / 10 + 1}" height="22" fill="${c}"/>`).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><clipPath id="c"><rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="28"/></clipPath></defs>
    <rect width="${W}" height="${H}" fill="${PAPER.bg}"/>
    <rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="28" fill="${PAPER.surface}" stroke="#cdbf9f" stroke-width="2"/>
    <g clip-path="url(#c)">${rail}</g>
    ${joinPill ? `<rect x="${W - 360}" y="${H - 118}" width="256" height="48" rx="24" fill="${band || PAPER.ink}"/>` : ''}
  </svg>`);
}
async function markPng() {
  const sharp = require('sharp');
  return sharp(path.join(__dirname, '..', '..', 'public', 'brand', 'icon-192.png')).resize(56, 56)
    .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56"><rect width="56" height="56" rx="14"/></svg>'), blend: 'dest-in' }]).png().toBuffer();
}
module.exports = { setAvatarRenderer, cardUrl, fromQuery, render, normalize, clip, frameSvg, markPng, inkMuted, W, H };
