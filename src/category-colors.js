// The ONE map of category signature colours. Every surface that shows a category (chips, tiles, headers, post bands,
// buttons, share cards, OG PNGs) takes its colour from here, directly or through public/css/categories.css, which is
// generated from this file by `node tools/make-category-css.js` (test/theme.test.js fails if they drift apart).
//   bg  = bold surface colour       ink = text ON that surface (white or near-black, chosen so contrast >= 4.5:1)
//   Names are the jewel each colour is. Keys are the stable slugs in src/categories.js.
const INK_DARK = '#1f1a17';
const INK_LIGHT = '#ffffff';
const CATEGORY_COLORS = {
  technology:    { jewel: 'sapphire',  bg: '#1d5fd6', ink: INK_LIGHT },
  business:      { jewel: 'emerald',   bg: '#0a7a47', ink: INK_LIGHT },
  food:          { jewel: 'coral',     bg: '#ff7b5c', ink: INK_DARK },
  entertainment: { jewel: 'amethyst',  bg: '#8b47d6', ink: INK_LIGHT },
  sports:        { jewel: 'topaz',     bg: '#f5a60b', ink: INK_DARK },
  travel:        { jewel: 'teal',      bg: '#0b7f8c', ink: INK_LIGHT },
  fashion:       { jewel: 'ruby',      bg: '#d11f68', ink: INK_LIGHT },
  news:          { jewel: 'garnet',    bg: '#8c1c26', ink: INK_LIGHT },
  education:     { jewel: 'indigo',    bg: '#2b2c93', ink: INK_LIGHT },
  lifestyle:     { jewel: 'peridot',   bg: '#a8cf3f', ink: INK_DARK },
};
// Page palette the colours sit on (cream paper, warm ink). Gold is for the logo and wordmark only.
const PAPER = { bg: '#fbf6ea', surface: '#fffdf7', ink: INK_DARK, gold: '#946a00', goldBright: '#d4a72c' };

const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (a) => '#' + a.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const lum = (h) => { const [r, g, b] = rgb(h); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); };

// Derived shades per category (so nothing is hand-picked per screen):
//   soft = pale wash of the colour on cream (chip fills, highlights); text = the colour darkened until it reads as text on the wash
//   deep = darker edge of the colour for borders/shadows
function shades(slug) {
  const c = CATEGORY_COLORS[slug];
  const soft = mix(c.bg, PAPER.surface, 0.86);
  let text = c.bg; let k = 0;
  while (contrast(text, soft) < 4.6 && k < 40) { text = mix(text, INK_DARK, 0.06); k++; }
  return { ...c, soft, text, deep: mix(c.bg, '#000000', 0.22) };
}
module.exports = { CATEGORY_COLORS, PAPER, INK_DARK, INK_LIGHT, shades, contrast, mix, lum };
