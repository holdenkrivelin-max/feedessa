// Fair exposure for places. Nothing is ranked by popularity, ratings, size or money (there is no paid placement):
//  1. places are grouped into distance bands (500 m, 1 km, 3 km, further);
//  2. inside a band the order is a seeded shuffle - seeded per viewer, per day and per page - so every place in
//     the band takes equal turns at the top across people and days, and the order is stable within a day.
const crypto = require('crypto');

const BANDS = [
  { max: 500, label: 'Within 500 m' },
  { max: 1000, label: 'Within 1 km' },
  { max: 3000, label: 'Within 3 km' },
  { max: Infinity, label: 'A bit further' },
];
const ORDER_NOTE = 'How places are ordered: closest distance band first (500 m, 1 km, 3 km). Inside each band the order is a fair shuffle that changes every day and is different for each person, so every place gets equal turns at the top. Nothing is boosted for being a chain, popular, highly rated or followed, and no place can pay for position — there is no paid placement on Feedessa.';

function seedOf(...parts) { return crypto.createHash('sha256').update(parts.join('|')).digest().readUInt32LE(0); }
function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffle(items, seed) {
  const out = items.slice(); const r = rng(seed);
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
// places need .distance (m) and a stable .ref. Returns [{ band, label, places }] (empty bands dropped) and the flat order.
function fairOrder(places, { viewer = 0, context = '', day = dayKey() } = {}) {
  const groups = BANDS.map((b) => ({ band: b.max, label: b.label, places: [] }));
  for (const p of places) groups[BANDS.findIndex((b) => (p.distance ?? Infinity) <= b.max)].places.push(p);
  for (const g of groups) {
    // sort by ref first so the shuffle depends only on the seed, not on the order the map service returned
    g.places = shuffle(g.places.slice().sort((a, b) => String(a.ref).localeCompare(String(b.ref))), seedOf(viewer, day, context, g.band));
  }
  const bands = groups.filter((g) => g.places.length);
  return { bands, flat: bands.flatMap((g) => g.places.map((p) => ({ ...p, band: g.label }))) };
}

// ~500 m privacy grid: snap to the centre of a cell (lat step 0.0045°, lng step scaled by latitude).
function coarsen(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const step = 0.0045;
  const c = (v, s) => +(Math.floor(v / s) * s + s / 2).toFixed(4);
  const clat = c(lat, step);
  const lngStep = step / Math.max(0.2, Math.cos(clat * Math.PI / 180)); // from the cell's latitude, so re-coarsening is a no-op
  return { lat: clat, lng: c(lng, lngStep) };
}

module.exports = { fairOrder, shuffle, seedOf, coarsen, BANDS, ORDER_NOTE, dayKey };
