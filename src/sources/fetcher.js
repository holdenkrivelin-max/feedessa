// Polite outbound fetching for syndication feeds and pages: conditional GET (ETag / If-Modified-Since), hard
// timeouts, a body-size cap, at most N requests per host at a time, manual redirects, and an SSRF guard that
// refuses private, loopback and link-local addresses (users can paste any URL).
const dns = require('dns').promises;
const net = require('net');
const { IS_PROD } = require('../db');

const UA = process.env.FEED_USER_AGENT || 'FeedessaBot/1.0 (+https://feedessa.onrender.com; follow-only reader; respects ETag)';
const MAX_BYTES = Number(process.env.FEED_MAX_BYTES) || 2 * 1024 * 1024;
const TIMEOUT_MS = Number(process.env.FEED_TIMEOUT_MS) || 12000;
const PER_HOST = Number(process.env.FEED_PER_HOST) || 2;

function ipv4Private(ip) {
  const p = ip.split('.').map(Number);
  const [a, b] = p;
  if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && p[2] === 0) return true;
  // 198.18.0.0/15 is the benchmarking range; some dev sandboxes resolve every host into it, so only block in production.
  if (a === 198 && (b === 18 || b === 19)) return IS_PROD || process.env.FEED_BLOCK_BENCH === '1';
  return false;
}
function ipPrivate(ip) {
  if (net.isIPv4(ip)) return ipv4Private(ip);
  const s = ip.toLowerCase();
  if (s === '::1' || s === '::') return true;
  if (s.startsWith('::ffff:')) return ipv4Private(s.slice(7));
  if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff')) return true;
  return false;
}
class FetchError extends Error { constructor(msg, code) { super(msg); this.code = code; } }

const TEST_LOOPBACK = process.env.FEED_TEST_LOOPBACK === '1' && process.env.NODE_ENV !== 'production' && !process.env.RENDER;
async function assertPublicUrl(u) {
  let url;
  try { url = new URL(u); } catch { throw new FetchError('That is not a valid web address.', 'bad_url'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new FetchError('Only http and https addresses work.', 'bad_url');
  if (url.username || url.password) throw new FetchError('Addresses with passwords are not allowed.', 'bad_url');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Tests only (never in production): a local fixture server on 127.0.0.1 stands in for publishers.
  if (TEST_LOOPBACK && host === '127.0.0.1') return url;
  if (url.port && !['80', '443', '8080', '8443'].includes(url.port)) throw new FetchError('That port is not allowed.', 'bad_url');
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) throw new FetchError('Private addresses are not allowed.', 'private');
  let addrs;
  if (net.isIP(host)) addrs = [{ address: host }];
  else { try { addrs = await dns.lookup(host, { all: true }); } catch { throw new FetchError(`Couldn’t find the site ${host}.`, 'dns'); } }
  if (!addrs.length || addrs.some((a) => ipPrivate(a.address))) throw new FetchError('Private addresses are not allowed.', 'private');
  return url;
}

// per-host concurrency gate
const active = new Map();
const waiting = new Map();
async function gate(host) {
  const n = active.get(host) || 0;
  if (n < PER_HOST) { active.set(host, n + 1); return; }
  await new Promise((r) => { const q = waiting.get(host) || []; q.push(r); waiting.set(host, q); });
  active.set(host, (active.get(host) || 0) + 1);
}
function release(host) {
  active.set(host, Math.max(0, (active.get(host) || 1) - 1));
  const q = waiting.get(host);
  if (q && q.length) q.shift()(); else if (!active.get(host)) { active.delete(host); waiting.delete(host); }
}

async function readCapped(res, max) {
  const reader = res.body.getReader();
  const chunks = []; let size = 0; let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    chunks.push(value);
    if (size > max) { try { await reader.cancel(); } catch { /* ignore */ } truncated = true; break; }
  }
  let buf = Buffer.concat(chunks);
  if (truncated) buf = buf.subarray(0, max);
  const ct = res.headers.get('content-type') || '';
  let cs = (/charset=([\w-]+)/i.exec(ct) || [])[1];
  if (!cs) cs = (/<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(buf.subarray(0, 200).toString('latin1')) || [])[1];
  let text;
  try { text = new TextDecoder((cs || 'utf-8').toLowerCase()).decode(buf); } catch { text = buf.toString('utf8'); }
  if (!truncated) return text;
  // Huge feeds (long-running podcasts): keep the newest entries - feeds list them first - and close the document.
  const iEnd = text.lastIndexOf('</item>'); const eEnd = text.lastIndexOf('</entry>');
  if (iEnd > 0 && /<rss\b/i.test(text.slice(0, 2000))) return text.slice(0, iEnd + 7) + '</channel></rss>';
  if (iEnd > 0 && /<rdf:RDF\b/i.test(text.slice(0, 2000))) return text.slice(0, iEnd + 7) + '</rdf:RDF>';
  if (eEnd > 0) return text.slice(0, eEnd + 8) + '</feed>';
  throw new FetchError('The page is too large.', 'too_large');
}

// GET with conditional headers. Returns { status: 304 } or { status: 200, text, etag, lastModified, url, contentType }.
async function get(rawUrl, { etag, lastModified, accept, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  let url = rawUrl;
  for (let hop = 0; hop < 5; hop++) {
    const u = await assertPublicUrl(url);
    const host = u.hostname;
    await gate(host);
    let res;
    try {
      const headers = { 'User-Agent': UA, Accept: accept || 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.7, */*;q=0.5', 'Accept-Language': 'en' };
      if (hop === 0 && etag) headers['If-None-Match'] = etag;
      if (hop === 0 && lastModified) headers['If-Modified-Since'] = lastModified;
      res = await fetch(u, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        try { await res.body?.cancel(); } catch { /* ignore */ }
        if (!loc) throw new FetchError('Redirect without a location.', 'http');
        url = new URL(loc, u).toString();
        continue;
      }
      if (res.status === 304) { try { await res.body?.cancel(); } catch { /* ignore */ } return { status: 304, url: u.toString() }; }
      if (!res.ok) { try { await res.body?.cancel(); } catch { /* ignore */ } throw new FetchError(`The site answered ${res.status}.`, res.status === 429 ? 'rate_limited' : 'http'); }
      const text = await readCapped(res, maxBytes);
      return { status: 200, text, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified'), url: u.toString(), contentType: res.headers.get('content-type') || '' };
    } catch (e) {
      if (e instanceof FetchError) throw e;
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new FetchError('The site took too long to answer.', 'timeout');
      throw new FetchError('Couldn’t reach the site' + (e && e.cause && e.cause.code ? ` (${e.cause.code})` : '') + '.', 'network');
    } finally { release(host); }
  }
  throw new FetchError('Too many redirects.', 'http');
}

module.exports = { get, assertPublicUrl, ipPrivate, FetchError, UA };
