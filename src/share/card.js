// Open Graph / Twitter card images for the public share pages: 1200x630 PNG in the app's dark palette.
// The image URL carries its own text, signed with a keyed hash, so only text the server itself put in a page can
// ever be rendered on our domain (nobody can mint a "Feedessa" card that says something else).
const path = require('path');
const sc = require('../safety/crypto');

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
  };
}
const sigOf = (n) => sc.hmac('og-card', JSON.stringify([n.k, n.t, n.s, n.l])).slice(0, 32);

function cardUrl(origin, card) {
  const n = normalize(card);
  const q = new URLSearchParams();
  if (n.k) q.set('k', n.k); if (n.t) q.set('t', n.t); if (n.s) q.set('s', n.s);
  if (n.l.length) q.set('l', n.l.join('\n'));
  q.set('sig', sigOf(n));
  return `${origin}/og/card.png?${q.toString()}`;
}
function fromQuery(query) {
  const n = normalize({ kicker: query.k, title: query.t, subtitle: query.s, lines: String(query.l || '').split('\n') });
  const sig = String(query.sig || '');
  // normalize() is idempotent, so a card that was signed once verifies after the round trip through the URL.
  return sig.length === 32 && sig === sigOf(n) ? n : null;
}

async function render(n) {
  const sharp = require('sharp');
  const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><radialGradient id="g" cx="50%" cy="-10%" r="80%"><stop offset="0" stop-color="#2a2a31"/><stop offset="1" stop-color="#0f0f11"/></radialGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="28" fill="#17171a" stroke="#3d3d46" stroke-width="2"/>
    <rect x="80" y="86" width="56" height="56" rx="14" fill="#0a0a0c" stroke="#3d3d46"/>
    <path d="M98 100h22v6h-15v8h12v6h-12v12h-7z" fill="#ececee"/><rect x="98" y="134" width="22" height="3" rx="1.5" fill="#a9acc6"/>
    <rect x="${W - 360}" y="${H - 118}" width="256" height="48" rx="24" fill="#ececee"/>
  </svg>`);
  const text = (t, { size = 28, bold = false, color = '#ececee', width } = {}) => sharp({ text: { text: `<span foreground="${color}">${xml(t)}</span>`, fontfile: bold ? FONT_B : FONT, font: (bold ? 'DejaVu Sans Bold ' : 'DejaVu Sans ') + size, rgba: true, dpi: 72, width, height: undefined, wrap: 'word' } }).png().toBuffer();
  const layers = [{ input: await text('FEEDESSA', { size: 22, bold: true, color: '#a1a3ae' }), top: 92, left: 156 }];
  layers.push({ input: await text(n.k || 'Shared on Feedessa', { size: 22, color: '#a9acc6' }), top: 118, left: 156 });
  let y = 188;
  if (n.t) {
    const big = await text(n.t, { size: n.t.length > 46 ? 38 : 46, bold: true, width: 1040 });
    layers.push({ input: big, top: y, left: 80 });
    y += (await sharp(big).metadata()).height + 14;
  }
  if (n.s) {
    const sub = await text(n.s, { size: 24, color: '#a1a3ae', width: 1040 });
    layers.push({ input: sub, top: y, left: 80 });
    y += (await sharp(sub).metadata()).height + 18;
  }
  for (const line of n.l) {
    if (y > H - 150) break;
    layers.push({ input: await text('•  ' + line, { size: 26, width: 1040 }), top: y, left: 80 });
    y += 40;
  }
  layers.push({ input: await text('Your Interests. Your Feed.', { size: 22, color: '#a9acc6' }), top: H - 86, left: 80 });
  layers.push({ input: await text('Join Feedessa', { size: 22, bold: true, color: '#0f0f11' }), top: H - 106, left: W - 306 });
  return sharp(bg).composite(layers).png({ compressionLevel: 9 }).toBuffer();
}

module.exports = { cardUrl, fromQuery, render, normalize, clip };
