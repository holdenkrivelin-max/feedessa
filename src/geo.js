// Reverse geocoding via OpenStreetMap Nominatim (usage policy: identifying User-Agent, <=1 req/s, cache).
// Always degrades gracefully: on any failure the capture simply has no auto place (user can type one).
const { db } = require('./db');
const BASE = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';
const UA = `Feedessa/1.0 (+${process.env.GEOCODER_CONTACT || 'https://github.com/feedessa'})`;
const DISABLED = process.env.GEOCODER_DISABLED === '1';
const TTL = 90 * 864e5;

let chain = Promise.resolve();
let last = 0;
function serialized(fn) {
  const run = chain.then(async () => {
    const wait = Math.max(0, last + 1100 - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    return fn();
  });
  chain = run.catch(() => {});
  return run;
}
const negative = new Map(); // key -> expiry (don't hammer on failures)

function shape(j) {
  if (!j || j.error) return null;
  const a = j.address || {};
  const type = j.type || '';
  const category = j.category || j.class || '';
  const name = j.name || a[type] || a.amenity || a.tourism || a.shop || a.leisure || a.building || a.road || (j.display_name || '').split(',')[0] || '';
  if (!name) return null;
  const locality = a.city || a.town || a.village || a.suburb || a.county || '';
  return { name: String(name).slice(0, 120), locality: String(locality).slice(0, 80), category, type, display: String(j.display_name || '').slice(0, 250) };
}

async function reverse(lat, lng) {
  if (DISABLED || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const hit = await db.get('SELECT response, created_at FROM geocache WHERE key = ?', [key]);
  if (hit && Date.now() - hit.created_at < TTL) { try { return JSON.parse(hit.response); } catch { /* fallthrough */ } }
  if ((negative.get(key) || 0) > Date.now()) return null;
  try {
    const res = await serialized(async () => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 5000);
      try {
        const r = await fetch(`${BASE}/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' }, signal: ctl.signal });
        if (!r.ok) throw new Error('geocoder ' + r.status);
        return r.json();
      } finally { clearTimeout(t); }
    });
    const place = shape(res);
    if (!place) { negative.set(key, Date.now() + 5 * 60e3); return null; }
    await db.run('INSERT INTO geocache (key, response, created_at) VALUES (?,?,?) ON CONFLICT (key) DO UPDATE SET response = EXCLUDED.response, created_at = EXCLUDED.created_at', [key, JSON.stringify(place), Date.now()]);
    return place;
  } catch (e) {
    negative.set(key, Date.now() + 2 * 60e3);
    return null;
  }
}

// Place type -> interest category (+ human reason). Returns null when the place type says nothing.
const MAP = [
  [/museum|gallery|artwork|arts_centre|theatre|cinema|attraction.*art|zoo|aquarium|nightclub|music|stadium_concert/, 'entertainment', 'a museum, gallery or venue'],
  [/restaurant|cafe|bar|pub|fast_food|bakery|food_court|ice_cream|biergarten|confectionery|deli|coffee/, 'food', 'a restaurant, café or food spot'],
  [/stadium|sports|fitness|pitch|swimming|golf|gym|track|climbing/, 'sports', 'a sports or fitness place'],
  [/hotel|hostel|guest_house|resort|viewpoint|attraction|tourism|beach|camp|monument|castle|ruins|peak|national_park|airport|museum_travel/, 'travel', 'a travel destination'],
  [/clothes|boutique|jewelry|beauty|hairdresser|cosmetics|fashion|shoes|tailor/, 'fashion', 'a fashion or beauty shop'],
  [/university|college|school|library|kindergarten|research/, 'education', 'a school or library'],
  [/office|coworking|bank|company|marketing|industrial|commercial/, 'business', 'a business place'],
  [/mall|supermarket|department_store|convenience|marketplace|shop|park|garden|playground|salon/, 'lifestyle', 'a shop or everyday place'],
];
function categoryForPlace(place) {
  if (!place) return null;
  const s = `${place.category}/${place.type}`.toLowerCase();
  for (const [re, slug, why] of MAP) if (re.test(s)) return { slug, reason: why };
  return null;
}
module.exports = { reverse, categoryForPlace, serialized, UA, BASE, DISABLED };
