const log = require('./log');
// Beck's place lookups, on free OpenStreetMap services:
//   - Nominatim /search turns a city or place name into coordinates.
//   - Overpass finds named places of the right type (cafés, museums, climbing gyms...) around a point.
// Usage policies: identifying User-Agent with GEOCODER_CONTACT, at most ~1 request per second (shared queue
// with reverse geocoding), and every answer cached in the geocache table so repeat questions never hit the network.
// On any failure Beck simply says places are unavailable; nothing is ever invented.
const crypto = require('crypto');
const { db } = require('./db');
const { serialized, UA, BASE, DISABLED } = require('./geo');

// One or more Overpass endpoints (comma-separated), tried in order. If all fail, Beck falls back to Nominatim search.
// overpass-api.de often refuses shared-cloud egress (ECONNREFUSED from Render). The French public instance is tried first.
const OVERPASS = (process.env.OVERPASS_URL || 'https://overpass.openstreetmap.fr/api/interpreter,https://overpass-api.de/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter').split(',').map((x) => x.trim()).filter(Boolean);
// Photon (komoot, OSM data, no key) is the second geocoder: used when Nominatim refuses or fails (it blocks some
// shared cloud IP ranges). PHOTON_URL='' turns it off.
const PHOTON = (process.env.PHOTON_URL ?? 'https://photon.komoot.io').replace(/\/+$/, '');
const METEO = (process.env.GEOCODE_FALLBACK_URL ?? 'https://geocoding-api.open-meteo.com').replace(/\/+$/, '');
let nomDownUntil = 0; // Nominatim refused us (403/429/509/629...): skip it for a while instead of hammering it
const nomRefused = (e) => { if (/osm (403|418|429|5\d\d|6\d\d)/.test(e.message)) nomDownUntil = Date.now() + 10 * 60e3; };
const OSM_TYPE = { N: 'node', W: 'way', R: 'relation' };
async function photon(params, ms = 8000) {
  if (!PHOTON) throw new Error('photon off');
  const j = await fetchJson(`${PHOTON}/api/?${new URLSearchParams({ lang: 'en', ...params })}`, {}, ms);
  return Array.isArray(j && j.features) ? j.features : [];
}
const SEARCH_TTL = 90 * 864e5;
const NEARBY_TTL = 7 * 864e5;
const negative = new Map();
const down = new Map(); // overpass endpoint -> retry-after time

async function cached(key, ttl) {
  const hit = await db.get('SELECT response, created_at FROM geocache WHERE key = ?', [key]);
  if (hit && Date.now() - Number(hit.created_at) < ttl) { try { return JSON.parse(hit.response); } catch { /* refetch */ } }
  return undefined;
}
const store = (key, value) => db.run('INSERT INTO geocache (key, response, created_at) VALUES (?,?,?) ON CONFLICT (key) DO UPDATE SET response = EXCLUDED.response, created_at = EXCLUDED.created_at', [key, JSON.stringify(value), Date.now()]);

// Only Nominatim has the 1-request-per-second policy, so only Nominatim calls wait in the shared queue.
// Overpass and Photon go out directly (and in parallel), which keeps a cold place search to a few seconds.
async function fetchJson(url, opts, ms) {
  const run = async () => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, 'Accept-Language': 'en', ...(opts.headers || {}) }, signal: ctl.signal });
      if (!r.ok) throw new Error('osm ' + r.status);
      return await r.json();
    } catch (e) { if (e && e.cause && !/^osm /.test(e.message)) e.message += ' (' + (e.cause.code || e.cause.message || e.cause) + ')'; throw e; } finally { clearTimeout(t); }
  };
  return url.startsWith(BASE) ? serialized(run) : run();
}
const OVERPASS_MS = Number(process.env.OVERPASS_TIMEOUT_MS) || 7000;

// City / place name -> { name, display, lat, lng } or null
async function geocode(q) {
  const query = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (DISABLED || query.length < 2) return null;
  const key = 'nsearch:' + query.toLowerCase();
  const hit = await cached(key, SEARCH_TTL);
  if (hit !== undefined) return hit;
  if ((negative.get(key) || 0) > Date.now()) return null;
  let out;
  try {
    if (nomDownUntil > Date.now()) throw new Error('nominatim paused');
    const j = await fetchJson(`${BASE}/search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(query)}`, {}, 6000);
    const r = Array.isArray(j) ? j[0] : null;
    out = r && Number.isFinite(+r.lat) && Number.isFinite(+r.lon)
      ? { name: String(r.name || (r.display_name || '').split(',')[0] || query).slice(0, 80), display: String(r.display_name || '').slice(0, 200), lat: +(+r.lat).toFixed(5), lng: +(+r.lon).toFixed(5) }
      : null;
  } catch (e) {
    nomRefused(e);
    if (e.message !== 'nominatim paused') log.warn('places.geocode_failed', { err: e.message });
    try {
      const f = (await photon({ q: query, limit: '1' }))[0];
      const c = f && f.geometry && f.geometry.coordinates; const pr = (f && f.properties) || {};
      out = c && Number.isFinite(+c[0]) && Number.isFinite(+c[1])
        ? { name: String(pr.name || query).slice(0, 80), display: [pr.name, pr.state, pr.country].filter(Boolean).join(', ').slice(0, 200), lat: +(+c[1]).toFixed(5), lng: +(+c[0]).toFixed(5) }
        : null;
    } catch (e2) {
      log.warn('places.photon_failed', { err: e2.message });
      try {
        if (!METEO) throw new Error('meteo off');
        const j = await fetchJson(`${METEO}/v1/search?${new URLSearchParams({ name: query, count: '1', language: 'en', format: 'json' })}`, {}, 6000);
        const r = Array.isArray(j && j.results) ? j.results[0] : null;
        out = r && Number.isFinite(+r.latitude) && Number.isFinite(+r.longitude)
          ? { name: String(r.name || query).slice(0, 80), display: [r.name, r.admin1, r.country].filter(Boolean).join(', ').slice(0, 200), lat: +(+r.latitude).toFixed(5), lng: +(+r.longitude).toFixed(5) }
          : null;
      } catch (e3) {
        negative.set(key, Date.now() + 2 * 60e3);
        log.warn('places.geocode_fallback_failed', { err: e3.message });
        throw Object.assign(new Error('Place search is unavailable right now.'), { unavailable: true });
      }
    }
  }
  await store(key, out); // misses are cached too, so a typo is not re-asked every time
  return out;
}

// "amenity~^(cafe|bar)$+cuisine~ramen" -> ["amenity"~"^(cafe|bar)$"]["cuisine"~"ramen",i]
// Filters come only from the static knowledge base, never from user input; we still allow-list characters.
function filterQL(f) {
  return f.split('+').map((part) => {
    const m = part.match(/^([a-z:_]+)(=|~)(.+)$/i);
    if (!m || !/^[\w:^$|().~ -]+$/.test(m[3])) throw new Error('bad osm filter ' + f);
    return m[2] === '=' ? `["${m[1]}"="${m[3]}"]` : `["${m[1]}"~"${m[3]}",i]`;
  }).join('');
}
const LABEL_KEYS = ['amenity', 'tourism', 'shop', 'leisure', 'historic', 'craft', 'office', 'sport', 'man_made', 'natural', 'boundary', 'railway', 'building'];
const pretty = (v) => String(v || '').replace(/_/g, ' ').replace(/;.*/, '');
function shapeEl(el, lat, lng) {
  const t = el.tags || {};
  const plat = el.lat ?? el.center?.lat; const plng = el.lon ?? el.center?.lon;
  if (!t.name || !Number.isFinite(plat) || !Number.isFinite(plng)) return null;
  const k = LABEL_KEYS.find((x) => t[x] && t[x] !== 'yes');
  const kind = k ? pretty(t[k]) : 'place';
  const addr = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  return {
    ref: `osm:${el.type}/${el.id}`, name: String(t.name).slice(0, 100), kind, cuisine: t.cuisine ? pretty(t.cuisine) : null,
    address: addr ? addr.slice(0, 120) : null, locality: (t['addr:city'] || '').slice(0, 60) || null,
    website: /^https?:\/\//.test(t.website || '') ? t.website.slice(0, 200) : null,
    notable: !!(t.wikidata || t.wikipedia), lat: +plat.toFixed(5), lng: +plng.toFixed(5),
    // Independent only when the OSM element itself carries no brand/operator tags (never guessed).
    brand: t.brand ? String(t.brand).slice(0, 60) : null, independent: t._t ? !(t.brand || t['brand:wikidata'] || t.operator || t['operator:wikidata']) : null,
    hours: t.opening_hours ? String(t.opening_hours).slice(0, 120) : null,
    distance: Math.round(haversine(lat, lng, plat, plng)),
  };
}
function haversine(a, b, c, d) {
  const R = 6371e3; const r = Math.PI / 180;
  const x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

// Named places matching any of `filters` within `radius` metres. Results are cached per ~1 km cell.
async function nearby({ lat, lng, filters, radius = 2500, limit = 12, fair = false }) {
  if (DISABLED) throw Object.assign(new Error('Place lookups are turned off on this server.'), { unavailable: true });
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !filters || !filters.length) return [];
  const clat = +lat.toFixed(2); const clng = +lng.toFixed(2); // query from the cell centre: cache-friendly and coarse
  const fkey = crypto.createHash('sha1').update(filters.slice().sort().join('|')).digest('hex').slice(0, 12);
  const key = `overpass:${fkey}:${clat},${clng}:${radius}`;
  let els = await cached(key, NEARBY_TTL);
  if (els === undefined) {
    if ((negative.get(key) || 0) > Date.now()) els = null;
    else {
      const body = `[out:json][timeout:${Math.ceil(OVERPASS_MS / 1000)}];(${filters.map((f) => `nwr${filterQL(f)}["name"](around:${radius},${clat},${clng});`).join('')});out center tags 80;`;
      // All healthy endpoints at once; the first good answer wins (they used to be tried one after another, 12 s each).
      const live = OVERPASS.filter((url) => (down.get(url) || 0) <= Date.now());
      if (live.length) {
        try {
          els = await Promise.any(live.map(async (url) => {
            try {
              const j = await fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(body) }, OVERPASS_MS);
              if (!Array.isArray(j.elements)) throw new Error('overpass: no elements');
              return j.elements.map((e) => ({ type: e.type, id: e.id, lat: e.lat, lon: e.lon, center: e.center, tags: pick(e.tags || {}) }));
            } catch (e) { down.set(url, Date.now() + 5 * 60e3); log.warn('places.overpass_failed', { host: url.replace(/^https?:\/\//, '').split('/')[0], err: e.message }); throw e; }
          }));
          await store(key, els);
        } catch { /* every endpoint failed: fall back below */ }
      }
      if (els === undefined) { negative.set(key, Date.now() + 2 * 60e3); els = null; }
    }
    if (els === null) els = await viaNominatim({ lat: clat, lng: clng, filters, radius }); // throws { unavailable } if that fails too
  }
  const seen = new Set(); const out = [];
  for (const el of els) {
    const p = shapeEl(el, lat, lng);
    if (!p || seen.has(p.ref) || seen.has(p.name.toLowerCase())) continue;
    seen.add(p.ref); seen.add(p.name.toLowerCase()); out.push(p);
  }
  // fair: distance only (no boost for notable/website places); the caller rotates within distance bands.
  out.sort(fair ? (a, b) => a.distance - b.distance : (a, b) => (b.notable - a.notable) || (!!b.website - !!a.website) || a.distance - b.distance);
  const top = out.filter((p) => p.distance <= radius * 1.5).slice(0, limit).sort((a, b) => a.distance - b.distance);
  for (const p of top) await store('osmplace:' + p.ref, p); // so a Follow tap can be checked against what Beck really showed
  return top;
}
// Fallback: Photon (then Nominatim) free-text search bounded to a box around the point ("ramen", "museum", "climbing").
// Words come from the knowledge base's own filters (the most specific part first), at most 3 requests, cached.
function searchWords(filters) {
  const words = [];
  const wordsOf = (part) => (/^diet:/.test(part) ? [part.split(/[:~=]/)[1]] : part.replace(/^[a-z:_]+[=~]/i, '').replace(/[\^$()]/g, '').split('|').map((w) => w.replace(/_/g, ' ').trim()).filter((x) => x.length >= 3 && x !== 'yes' && x !== 'only' && /^[a-z ]+$/i.test(x)));
  for (const f of filters) {
    const parts = f.split('+');
    let ws = parts.length > 1 ? wordsOf(parts[1]) : [];
    if (!ws.length) ws = wordsOf(parts[0]);
    for (const x of ws) if (!words.includes(x)) words.push(x);
  }
  return words.slice(0, 3);
}
const NOM_KEEP = /^(amenity|tourism|shop|leisure|historic|craft|office|sport|man_made|natural|club|building)$/;
async function viaNominatim({ lat, lng, filters, radius }) {
  const words = searchWords(filters);
  if (!words.length) return [];
  const dLat = radius / 111000; const dLng = radius / (111000 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
  const box = [lng - dLng, lat + dLat, lng + dLng, lat - dLat].map((x) => x.toFixed(4)).join(',');
  const els = []; let ok = 0;
  // The words are looked up in parallel (Photon first; Nominatim calls, if needed, still queue at 1/s).
  const found = await Promise.all(words.map(async (w) => {
    const key = `nomnear:${w}:${lat},${lng}:${radius}`;
    let rows = await cached(key, NEARBY_TTL);
    if (rows === undefined) {
      if ((negative.get(key) || 0) > Date.now()) return null;
      // Photon first (no rate queue, fast); Nominatim only if Photon fails.
      const [minLng, maxLat, maxLng, minLat] = box.split(',');
      try {
        rows = (await photon({ q: w, lat: String(lat), lon: String(lng), bbox: [minLng, minLat, maxLng, maxLat].join(','), limit: '10' }, 6000))
          .map((f) => ({ p: f.properties || {}, c: (f.geometry && f.geometry.coordinates) || [] }))
          .filter(({ p, c }) => p.name && OSM_TYPE[p.osm_type] && Number.isFinite(+p.osm_id) && NOM_KEEP.test(p.osm_key || '') && Number.isFinite(+c[0]))
          .map(({ p, c }) => ({ type: OSM_TYPE[p.osm_type], id: +p.osm_id, lat: +c[1], lon: +c[0], tags: { name: p.name, [p.osm_key]: p.osm_value } }));
      } catch (e) {
        log.warn('places.photon_near_failed', { err: e.message });
        try {
          if (nomDownUntil > Date.now()) throw new Error('nominatim paused');
          const j = await fetchJson(`${BASE}/search?format=jsonv2&limit=10&bounded=1&viewbox=${box}&q=${encodeURIComponent(w)}`, {}, 8000);
          rows = (Array.isArray(j) ? j : []).filter((r) => r.name && NOM_KEEP.test(r.category || r.class || '')).map((r) => ({ type: r.osm_type, id: r.osm_id, lat: +r.lat, lon: +r.lon, tags: { name: r.name, [r.category || r.class]: r.type } }));
        } catch (e2) {
          nomRefused(e2);
          negative.set(key, Date.now() + 2 * 60e3);
          if (e2.message !== 'nominatim paused') log.warn('places.nominatim_near_failed', { err: e2.message });
          return null;
        }
      }
      await store(key, rows);
    }
    return rows;
  }));
  // Text search is fuzzy ("chocolate" also finds a student residence called La Chocolaterie): keep only rows whose
  // own OSM key/value fits one of the filters' primary key (filters we can't check this way are left alone).
  const prim = filters.map((f) => { const m = f.split('+')[0].match(/^([a-z_]+)(=|~)(.+)$/i); if (!m) return null; try { return { k: m[1], re: m[2] === '=' ? null : new RegExp(m[3], 'i'), v: m[3] }; } catch { return null; } });
  const fits = (r) => prim.some((f) => !f || (r.tags && r.tags[f.k] !== undefined && (f.re ? f.re.test(r.tags[f.k]) : r.tags[f.k] === f.v)));
  for (const rows of found) if (rows) { ok++; els.push(...rows.filter(fits)); }
  if (!ok) throw Object.assign(new Error('Place search is unavailable right now.'), { unavailable: true });
  return els;
}

const KEEP = new Set(['name', 'cuisine', 'website', 'wikidata', 'wikipedia', 'addr:street', 'addr:housenumber', 'addr:city', 'brand', 'brand:wikidata', 'operator', 'operator:wikidata', 'opening_hours', ...LABEL_KEYS]);
// _t marks a full Overpass tag set, so 'no brand/operator tag' really means none (fallback rows stay unknown).
const pick = (t) => ({ ...Object.fromEntries(Object.entries(t).filter(([k]) => KEEP.has(k))), _t: 1 });

const placeByRef = async (ref) => (/^osm:(node|way|relation)\/\d{1,15}$/.test(String(ref)) ? (await cached('osmplace:' + ref, 365 * 864e5)) || null : null);

async function reverseNearby(lat, lng) {
  if (DISABLED || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const key = `ovrev:${(+lat).toFixed(4)},${(+lng).toFixed(4)}`;
  const hit = await cached(key, SEARCH_TTL);
  if (hit !== undefined) return hit;
  const clat = (+lat).toFixed(5), clng = (+lng).toFixed(5);
  const body = `[out:json][timeout:8];nwr["name"](around:150,${clat},${clng});out center tags 12;`;
  const live = OVERPASS.filter((url) => (down.get(url) || 0) <= Date.now());
  let els = null;
  if (live.length) {
    try {
      els = await Promise.any(live.map(async (url) => {
        try {
          const j = await fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(body) }, 8000);
          if (!Array.isArray(j.elements)) throw new Error('overpass: no elements');
          return j.elements;
        } catch (e) { down.set(url, Date.now() + 5 * 60e3); throw e; }
      }));
    } catch (e) { log.warn('places.overpass_reverse_failed', { err: e.message }); }
  }
  let best = null, bestD = Infinity;
  for (const el of els || []) {
    const p = shapeEl(el, lat, lng);
    if (p && p.distance < bestD) { best = p; bestD = p.distance; }
  }
  const out = best ? { name: best.name, locality: best.locality || '', category: best.kind || '', type: best.kind || '', display: [best.name, best.address, best.locality].filter(Boolean).join(', ').slice(0, 250) } : null;
  await store(key, out);
  return out;
}

module.exports = { geocode, nearby, placeByRef, filterQL, haversine, searchWords, reverseNearby };
