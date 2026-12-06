// Media storage. Production: Supabase Storage (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SUPABASE_BUCKET).
// Development fallback: local disk (UPLOAD_DIR). Uploads are first received into the OS temp dir, processed
// (metadata stripped), then moved to their final home — nothing persistent lives on the app server in production.
//
// Files are always served through the app at /uploads/<name> (sign-in required). With Supabase that route
// 302-redirects to a short-lived signed URL, so the bucket can stay PRIVATE and video bytes don't flow through the app.
const fs = require('fs');
const path = require('path');
const { UPLOAD_DIR } = require('./db');

const cfg = () => ({
  url: (process.env.SUPABASE_URL || '').replace(/\/+$/, ''),
  // SUPABASE_KEY is an alias so a server-only legacy anon key can be used when the service_role key is unavailable.
  // This value must never be sent to browsers.
  key: process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '',
  bucket: process.env.SUPABASE_BUCKET || '',
});
const enabled = () => { const c = cfg(); return !!(c.url && c.key && c.bucket); };
const origin = () => { try { return new URL(cfg().url).origin; } catch { return null; } };
const NAME_RE = /^[a-f0-9]{32}(?:_[td])?\.[a-z0-9]{2,5}$/; // original, or its _t (thumb) / _d (display) variant
const auth = () => ({ Authorization: `Bearer ${cfg().key}`, apikey: cfg().key });
const enc = (n) => encodeURIComponent(n);

async function save(tmpPath, name, mime) {
  if (!NAME_RE.test(name)) throw new Error('bad file name');
  if (enabled()) {
    const c = cfg();
    const body = await fs.promises.readFile(tmpPath);
    const r = await fetch(`${c.url}/storage/v1/object/${enc(c.bucket)}/${enc(name)}`, { method: 'POST', headers: { ...auth(), 'Content-Type': mime, 'x-upsert': 'false', 'Cache-Control': 'max-age=31536000' }, body });
    if (!r.ok) throw new Error('Could not store the file (' + r.status + '). Please try again.');
    await fs.promises.rm(tmpPath, { force: true });
    return;
  }
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const dest = path.join(UPLOAD_DIR, name);
  try { await fs.promises.rename(tmpPath, dest); } catch { await fs.promises.copyFile(tmpPath, dest); await fs.promises.rm(tmpPath, { force: true }); }
}

// Store an in-memory buffer (used for generated variants).
async function saveBuffer(name, buf, mime) {
  if (!NAME_RE.test(name)) throw new Error('bad file name');
  if (enabled()) {
    const c = cfg();
    const r = await fetch(`${c.url}/storage/v1/object/${enc(c.bucket)}/${enc(name)}`, { method: 'POST', headers: { ...auth(), 'Content-Type': mime, 'x-upsert': 'true', 'Cache-Control': 'max-age=31536000' }, body: buf });
    if (!r.ok) throw new Error('Could not store the file (' + r.status + ').');
    return;
  }
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const tmp = path.join(UPLOAD_DIR, '.' + name + '.part');
  await fs.promises.writeFile(tmp, buf);
  await fs.promises.rename(tmp, path.join(UPLOAD_DIR, name));
}
// Read a stored object back (background jobs: variants, vision).
async function read(name) {
  if (!NAME_RE.test(name)) throw new Error('bad file name');
  if (enabled()) {
    const c = cfg();
    const r = await fetch(`${c.url}/storage/v1/object/authenticated/${enc(c.bucket)}/${enc(name)}`, { headers: auth() });
    if (!r.ok) throw new Error('Could not read the stored file (' + r.status + ').');
    return Buffer.from(await r.arrayBuffer());
  }
  return fs.promises.readFile(path.join(UPLOAD_DIR, name));
}

async function remove(name) {
  if (!name || !NAME_RE.test(name)) return;
  try {
    if (enabled()) { const c = cfg(); await fetch(`${c.url}/storage/v1/object/${enc(c.bucket)}/${enc(name)}`, { method: 'DELETE', headers: auth() }); }
    else await fs.promises.rm(path.join(UPLOAD_DIR, name), { force: true });
  } catch (e) { require('./log').warn('storage.remove_failed', { name, err: e.message }); }
}

// Media names are random and immutable, so signed URLs can live long and be cached hard by browsers and the
// service worker. MEDIA_URL_TTL (seconds, default 7 days) bounds how long a leaked link keeps working.
const TTL = () => Math.max(300, Number(process.env.MEDIA_URL_TTL) || 7 * 86400);
const signed = new Map(); // name -> { url, exp }
const fresh = (hit) => hit && hit.exp > Date.now() + Math.min(3600e3, TTL() * 500);
async function signedUrl(name) {
  const hit = signed.get(name);
  if (fresh(hit)) return hit.url;
  const c = cfg();
  const ttl = TTL();
  const r = await fetch(`${c.url}/storage/v1/object/sign/${enc(c.bucket)}/${enc(name)}`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: ttl }) });
  if (!r.ok) return null;
  const j = await r.json();
  const rel = j.signedURL || j.signedUrl;
  if (!rel) return null;
  const url = /^https?:/.test(rel) ? rel : `${c.url}/storage/v1${rel.startsWith('/') ? '' : '/'}${rel}`;
  signed.set(name, { url, exp: Date.now() + ttl * 1000 });
  if (signed.size > 5000) for (const [k, v] of signed) if (v.exp < Date.now()) signed.delete(k);
  return url;
}

// Express handler for GET /uploads/:name (auth already enforced by the caller)
function serve(req, res, next) {
  const name = req.params.name;
  if (!NAME_RE.test(name)) return res.status(404).end();
  if (enabled()) {
    return signedUrl(name).then((u) => {
      if (!u) return res.status(404).end();
      const hit = signed.get(name);
      const left = hit ? Math.floor((hit.exp - Date.now()) / 1000) - 3600 : 0;
      res.set('Cache-Control', `private, max-age=${Math.max(60, left)}`);
      res.redirect(302, u);
    }).catch(next);
  }
  res.set('Content-Security-Policy', "default-src 'none'; sandbox");
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.sendFile(path.join(UPLOAD_DIR, name), { dotfiles: 'deny' }, (e) => { if (e && !res.headersSent) res.status(e.statusCode === 404 || e.code === 'ENOENT' ? 404 : 500).end(); });
}
// Batch-sign many objects in ONE Storage call (feed pages), so the browser can fetch media directly from
// Supabase without a redirect hop through the app. Returns { name: url }; missing names fall back to /uploads.
async function signMany(names) {
  const out = {};
  if (!enabled()) return out;
  const need = [];
  for (const n of new Set(names)) { if (!NAME_RE.test(n)) continue; const hit = signed.get(n); if (fresh(hit)) out[n] = hit.url; else need.push(n); }
  if (!need.length) return out;
  try {
    const c = cfg();
    const ttl = TTL();
    const r = await fetch(`${c.url}/storage/v1/object/sign/${enc(c.bucket)}`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: ttl, paths: need }) });
    if (!r.ok) return out;
    const arr = await r.json();
    for (const it of Array.isArray(arr) ? arr : []) {
      const rel = it && !it.error && (it.signedURL || it.signedUrl);
      if (!rel || !it.path) continue;
      const url = /^https?:/.test(rel) ? rel : `${c.url}/storage/v1${rel.startsWith('/') ? '' : '/'}${rel}`;
      signed.set(it.path, { url, exp: Date.now() + ttl * 1000 });
      out[it.path] = url;
    }
    if (signed.size > 20000) for (const [k, v] of signed) if (v.exp < Date.now()) signed.delete(k);
  } catch { /* fall back to /uploads redirects */ }
  return out;
}
module.exports = { save, saveBuffer, read, remove, serve, signMany, enabled, origin, NAME_RE };
