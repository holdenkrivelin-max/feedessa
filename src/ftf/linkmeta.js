// Open Graph / <title> metadata for a link, used only to work out what a link is about (Feed the Feed).
// Guarded against SSRF: http(s) only, standard ports, every hop's host must resolve to public addresses,
// at most 3 redirects, 6 s, 256 KB of HTML. Cached for a day in geocache (key 'og:<url>'). Never stored on posts.
const dns = require('dns').promises;
const net = require('net');
const { db } = require('../db');

const TTL = 864e5;
const MAX_BYTES = 256 * 1024;
const privateV4 = (ip) => { const [a, b] = ip.split('.').map(Number); return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; };
const privateV6 = (ip) => { const x = ip.toLowerCase(); return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || (x.startsWith('::ffff:') && privateV4(x.slice(7))); };
async function publicHost(host) {
  if (net.isIP(host)) return !(net.isIPv4(host) ? privateV4(host) : privateV6(host));
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) return false;
  const addrs = await dns.lookup(host, { all: true });
  return addrs.length > 0 && addrs.every((a) => (a.family === 4 ? !privateV4(a.address) : !privateV6(a.address)));
}
const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n) || 32)).replace(/\s+/g, ' ').trim();
function parseMeta(html) {
  const meta = {};
  for (const m of html.matchAll(/<meta\s+[^>]*>/gi)) {
    const tag = m[0];
    const key = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
    const val = (tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (key && val !== undefined && !(key.toLowerCase() in meta)) meta[key.toLowerCase()] = decode(val);
  }
  const title = decode((html.match(/<title[^>]*>([^<]{1,300})<\/title>/i) || [])[1]);
  return {
    title: (meta['og:title'] || meta['twitter:title'] || title || '').slice(0, 200),
    description: (meta['og:description'] || meta['twitter:description'] || meta.description || '').slice(0, 400),
    siteName: (meta['og:site_name'] || '').slice(0, 80),
    keywords: (meta.keywords || '').slice(0, 200),
  };
}
async function fetchMeta(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || (url.port && !['80', '443'].includes(url.port))) return null;
  const key = 'og:' + url.toString().slice(0, 400);
  const hit = await db.get('SELECT response, created_at FROM geocache WHERE key = ?', [key]);
  if (hit && Date.now() - Number(hit.created_at) < TTL) { try { return JSON.parse(hit.response); } catch { /* refetch */ } }
  let out = null;
  try {
    for (let hop = 0; hop < 4; hop++) {
      if (!(await publicHost(url.hostname))) return null;
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
      let r;
      try { r = await fetch(url, { redirect: 'manual', signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FeedessaBot/1.0; +https://feedessa.onrender.com)', Accept: 'text/html,application/xhtml+xml' } }); } finally { clearTimeout(t); }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), url); if (!['http:', 'https:'].includes(url.protocol)) return null; continue; }
      if (!r.ok || !/html/i.test(r.headers.get('content-type') || '')) break;
      const reader = r.body.getReader(); let size = 0; const chunks = [];
      while (size < MAX_BYTES) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; }
      try { reader.cancel(); } catch { /* ignore */ }
      out = parseMeta(Buffer.concat(chunks).toString('utf8'));
      break;
    }
  } catch { out = null; }
  await db.run('INSERT INTO geocache (key, response, created_at) VALUES (?,?,?) ON CONFLICT (key) DO UPDATE SET response = EXCLUDED.response, created_at = EXCLUDED.created_at', [key, JSON.stringify(out), Date.now()]);
  return out;
}
module.exports = { fetchMeta, parseMeta, publicHost };
