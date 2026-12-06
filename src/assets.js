// Static asset fingerprinting without a build step. At boot every JS/CSS file under public/ is hashed;
// index.html (and the service worker) are rendered with ?v=<hash> URLs. A request carrying the CURRENT
// hash gets `Cache-Control: public, max-age=31536000, immutable`; anything else revalidates via ETag.
// Deploy a change -> new hash -> browsers fetch exactly the files that changed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function build(publicDir) {
  const hashes = {};
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, f.name);
      if (f.isDirectory()) walk(abs);
      else if (/\.(js|css|png|webp|svg|webmanifest)$/.test(f.name)) {
        hashes['/' + path.relative(publicDir, abs).split(path.sep).join('/')] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex').slice(0, 12);
      }
    }
  };
  walk(publicDir);
  delete hashes['/sw.js'];
  const version = crypto.createHash('sha256').update(JSON.stringify(hashes)).digest('hex').slice(0, 12);
  const url = (p) => (hashes[p] ? `${p}?v=${hashes[p]}` : p);
  let html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  html = html.replace(/(src|href)="(\/[^"?#]+\.(?:js|css|png|svg|webmanifest))"/g, (m, attr, p) => `${attr}="${url(p)}"`);
  html = html.replace('__BUILD__', version);
  html = html.replaceAll('__YEAR__', String(new Date().getFullYear())); // copyright year, current at every boot
  const htmlEtag = '"' + crypto.createHash('sha1').update(html).digest('hex') + '"';
  // Shell files the service worker pre-caches for offline start.
  const shell = ['/', ...Object.keys(hashes).filter((p) => /^\/(js|css)\//.test(p) || ['/manifest.webmanifest', '/brand/icon-192.png', '/brand/logo-full.webp', '/favicon.svg'].includes(p)).map(url)];
  let sw = '';
  try { sw = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8').replaceAll('__BUILD__', version).replace('"__SHELL__"', JSON.stringify(shell)); } catch { /* no sw */ }
  const swEtag = '"' + crypto.createHash('sha1').update(sw).digest('hex') + '"';
  return { hashes, version, html, htmlEtag, sw, swEtag };
}

function middleware(publicDir) {
  const a = build(publicDir);
  const sendHtml = (req, res) => {
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: a.htmlEtag });
    if (req.fresh) return res.status(304).end();
    res.send(a.html);
  };
  const cacheHeaders = (req, res, next) => {
    const h = a.hashes[req.path];
    if (h && req.query.v === h) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    else if (req.path.startsWith('/fonts/')) res.set('Cache-Control', 'public, max-age=31536000, immutable'); // font files are renamed, never edited
    else if (req.path.startsWith('/brand/')) res.set('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    else res.set('Cache-Control', 'no-cache');
    next();
  };
  const serveSw = (req, res) => {
    if (!a.sw) return res.status(404).end();
    res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/', ETag: a.swEtag });
    if (req.fresh) return res.status(304).end();
    res.send(a.sw);
  };
  return { assets: a, sendHtml, cacheHeaders, serveSw };
}
module.exports = { build, middleware };
