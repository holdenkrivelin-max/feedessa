// Digital Tag products: barcode lookups in the free, keyless Open*Facts databases (Open Food Facts, Open Beauty
// Facts, Open Products Facts, Open Pet Food Facts). Every answer (found or not) is cached in product_lookups so a
// barcode is asked about at most once a month. Nothing is ever invented: if no database knows a barcode the user
// names the product themselves, and only what they typed is stored.
const { db } = require('../db');
const log = require('../log');

const UA = `Feedessa/1.0 (+${process.env.PUBLIC_URL || 'https://feedessa.onrender.com'}; ${process.env.GEOCODER_CONTACT || 'contact via site'})`;
// name|base pairs, tried in order. PRODUCT_DB_URLS overrides (tests point it at a local stub).
const DEFAULT_DBS = [
  ['openfoodfacts', 'https://world.openfoodfacts.org'],
  ['openbeautyfacts', 'https://world.openbeautyfacts.org'],
  ['openproductsfacts', 'https://world.openproductsfacts.org'],
  ['openpetfoodfacts', 'https://world.openpetfoodfacts.org'],
];
const DB_LABEL = { openfoodfacts: 'Open Food Facts', openbeautyfacts: 'Open Beauty Facts', openproductsfacts: 'Open Products Facts', openpetfoodfacts: 'Open Pet Food Facts', user: 'Named by the person who tagged it' };
function dbs() {
  const env = process.env.PRODUCT_DB_URLS;
  if (!env) return DEFAULT_DBS;
  return env.split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf('|'); return [x.slice(0, i), x.slice(i + 1).replace(/\/+$/, '')]; });
}
// Image hosts the open databases serve product photos from (allowed in the CSP img-src).
const IMAGE_HOSTS = ['https://images.openfoodfacts.org', 'https://images.openbeautyfacts.org', 'https://images.openproductsfacts.org', 'https://images.openpetfoodfacts.org',
  'https://static.openfoodfacts.org', 'https://static.openbeautyfacts.org', 'https://static.openproductsfacts.org', 'https://static.openpetfoodfacts.org'];
const okImage = (u) => typeof u === 'string' && IMAGE_HOSTS.some((h) => u.startsWith(h + '/')) ? u.slice(0, 400) : null;

const POS_TTL = 30 * 864e5;
const NEG_TTL = 864e5;

// GTIN/EAN/UPC: 8, 12, 13 or 14 digits (we also accept other 6-14 digit codes the databases use, but flag the checksum).
function normBarcode(v) {
  const d = String(v || '').replace(/[\s-]/g, '');
  return /^\d{6,14}$/.test(d) ? d : null;
}
function gtinValid(code) {
  if (![8, 12, 13, 14].includes(code.length)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

const clean = (s, n = 120) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
// "en:cocoa-and-hazelnuts-spreads" -> "Cocoa and hazelnuts spreads"; non-English tags keep their words.
const tagLabel = (t) => { const x = String(t).replace(/^[a-z]{2}:/, '').replace(/-/g, ' ').trim(); return x ? x[0].toUpperCase() + x.slice(1) : ''; };

// Shape one Open*Facts API v2 response. Returns null when the database has no product for the code.
function shapeOff(j, source, base) {
  if (!j || j.status !== 1 || !j.product) return null;
  const p = j.product;
  const name = clean(p.product_name_en || p.product_name || p.generic_name_en || p.generic_name, 120);
  if (!name) return null; // a bare barcode with no name is not something we can show
  const brands = String(p.brands || '').split(',').map((b) => clean(b, 60)).filter(Boolean);
  const tags = Array.isArray(p.categories_tags) ? p.categories_tags : [];
  const cats = tags.filter((t) => /^en:/.test(t)).map(tagLabel).filter(Boolean);
  const raw = String(p.categories || '').split(',').map((c) => clean(c, 60)).filter(Boolean);
  return {
    barcode: String(p.code || j.code || ''),
    name, brand: brands[0] || null, brands,
    image: okImage(p.image_front_url || p.image_url || p.image_front_small_url),
    categories: (cats.length ? cats : raw).slice(0, 12),
    quantity: (clean(p.quantity, 40) || '').replace(/\s*(℮|\be)$/u, '').trim() || null,
    source, sourceLabel: DB_LABEL[source], url: `${base}/product/${encodeURIComponent(String(p.code || j.code || ''))}`,
  };
}

async function fetchJson(url, ms = 7000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctl.signal });
    if (r.status === 404) return { status: 0 };
    if (!r.ok) throw new Error('product db ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

const FIELDS = 'code,product_name,product_name_en,generic_name,generic_name_en,brands,image_front_url,image_url,image_front_small_url,categories,categories_tags,quantity';
// Look a barcode up. Returns { product } | { notFound: true } | throws { unavailable } when every database failed.
async function lookup(barcode) {
  const code = normBarcode(barcode);
  if (!code) return { invalid: true };
  const hit = await db.get('SELECT found, response, fetched_at FROM product_lookups WHERE barcode = ?', [code]);
  if (hit && Date.now() - new Date(hit.fetched_at).getTime() < (hit.found ? POS_TTL : NEG_TTL)) return hit.found ? { product: hit.response, cached: true } : { notFound: true, cached: true };
  let failures = 0;
  const list = dbs();
  for (const [source, base] of list) {
    try {
      const j = await fetchJson(`${base}/api/v2/product/${code}.json?fields=${FIELDS}`);
      const p = shapeOff(j, source, base);
      if (p) {
        await db.run(`INSERT INTO product_lookups (barcode, found, response, fetched_at) VALUES (?, true, ?::jsonb, now())
          ON CONFLICT (barcode) DO UPDATE SET found = true, response = EXCLUDED.response, fetched_at = now()`, [code, JSON.stringify(p)]);
        return { product: p };
      }
    } catch (e) { failures++; log.warn('products.lookup_failed', { source, err: e.message }); }
  }
  if (failures === list.length) throw Object.assign(new Error('The open product databases are unreachable right now. You can name the product yourself.'), { unavailable: true });
  await db.run(`INSERT INTO product_lookups (barcode, found, response, fetched_at) VALUES (?, false, NULL, now())
    ON CONFLICT (barcode) DO UPDATE SET found = false, response = NULL, fetched_at = now()`, [code]);
  return { notFound: true };
}

module.exports = { lookup, shapeOff, normBarcode, gtinValid, tagLabel, IMAGE_HOSTS, okImage, DB_LABEL };
