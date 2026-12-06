// Feedessa "Graphite" brand marks: simple geometry, neutral palette (graphite + off-white, a touch of slate-lavender).
// Each mark draws inside a 512x512 box. `bgTile` is the full-bleed graphite tile used for app icons.
const C = { bg: '#0f0f11', tile1: '#26262c', tile2: '#131316', ink: '#ececee', accent: '#a9acc6', muted: '#a1a3ae' };
const tile = (id = 't') => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.tile1}"/><stop offset="1" stop-color="${C.tile2}"/></linearGradient></defs><rect width="512" height="512" fill="url(#${id})"/><rect x="1" y="1" width="510" height="510" fill="none" stroke="#ffffff" stroke-opacity=".05" stroke-width="2"/>`;
const marks = {
  // A: a plain geometric monogram F
  a: { name: 'A · Monogram F', glyph: `<rect x="160" y="112" width="68" height="288" rx="34" fill="${C.ink}"/><rect x="160" y="112" width="200" height="68" rx="34" fill="${C.ink}"/><rect x="160" y="222" width="150" height="68" rx="34" fill="${C.accent}"/>` },
  // B: three feed lines, shrinking: what you follow, newest first
  b: { name: 'B · Feed lines', glyph: `<rect x="112" y="132" width="288" height="60" rx="30" fill="${C.accent}"/><rect x="112" y="226" width="212" height="60" rx="30" fill="${C.ink}"/><rect x="112" y="320" width="140" height="60" rx="30" fill="${C.ink}" fill-opacity=".72"/>` },
  // C: an F whose arms end in nodes: the things you follow
  c: { name: 'C · F of followed nodes', glyph: `<rect x="152" y="122" width="62" height="278" rx="31" fill="${C.ink}"/><rect x="152" y="122" width="166" height="62" rx="31" fill="${C.ink}"/><rect x="152" y="226" width="120" height="62" rx="31" fill="${C.ink}"/><circle cx="364" cy="153" r="44" fill="${C.accent}"/><circle cx="318" cy="257" r="44" fill="${C.accent}" fill-opacity=".75"/>` },
};
// glyph scaled around the centre (so the mark keeps a safe margin inside rounded or masked icon shapes)
const glyph = (k, s = 1) => `<g transform="translate(256 256) scale(${s}) translate(-256 -256)">${marks[k].glyph}</g>`;
const iconSvg = (k, size = 512, s = 1, rx = 0) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">${rx ? `<clipPath id="c"><rect width="512" height="512" rx="${rx}"/></clipPath><g clip-path="url(#c)">` : '<g>'}${tile()}${glyph(k, s)}</g></svg>`;
module.exports = { C, marks, glyph, tile, iconSvg };
