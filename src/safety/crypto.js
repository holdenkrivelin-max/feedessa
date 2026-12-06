// Small, dependency-free security primitives: sealing secrets at rest (AES-256-GCM with a key derived
// from SESSION_SECRET via HKDF), RFC 6238 TOTP, recovery codes, and signed short-lived tokens.
const crypto = require('crypto');

let MASTER = null;
function setMasterSecret(s) { MASTER = Buffer.from(String(s)); }
const key = (purpose) => {
  if (!MASTER) throw new Error('safety crypto not initialised');
  return Buffer.from(crypto.hkdfSync('sha256', MASTER, Buffer.from('feedessa-safety'), Buffer.from(purpose), 32));
};

function seal(plain, purpose = 'totp') {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(purpose), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1.' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64url');
}
function unseal(token, purpose = 'totp') {
  if (typeof token !== 'string' || !token.startsWith('v1.')) return null;
  try {
    const b = Buffer.from(token.slice(3), 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', key(purpose), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}
const hmac = (purpose, s) => crypto.createHmac('sha256', key(purpose)).update(String(s)).digest('hex');

// ---------- base32 (RFC 4648, no padding) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) { val = (val << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32decode(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}

// ---------- TOTP (SHA-1, 6 digits, 30 s: what every authenticator app supports) ----------
const STEP = 30;
function hotp(secretB32, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32decode(secretB32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6;
  return String(code).padStart(6, '0');
}
const newTotpSecret = () => b32encode(crypto.randomBytes(20));
// Returns the matched time step (for replay protection) or 0. Accepts one step of clock drift either way.
function verifyTotp(secretB32, code, { now = Date.now(), lastStep = 0 } = {}) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return 0;
  const step = Math.floor(now / 1000 / STEP);
  for (const d of [0, -1, 1]) {
    const s = step + d;
    if (s <= lastStep) continue;
    const want = hotp(secretB32, s);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return s;
  }
  return 0;
}
const totpNow = (secretB32, now = Date.now()) => hotp(secretB32, Math.floor(now / 1000 / STEP));
const otpauthUrl = (secretB32, account, issuer = 'Feedessa') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

// Recovery codes: 10 x "xxxxx-xxxxx" from an unambiguous alphabet (~50 bits each).
const RC = 'abcdefghjkmnpqrstuvwxyz23456789';
function newRecoveryCodes(n = 10) {
  return Array.from({ length: n }, () => { const b = crypto.randomBytes(10); let s = ''; for (let i = 0; i < 10; i++) s += RC[b[i] % RC.length]; return s.slice(0, 5) + '-' + s.slice(5); });
}
const normRecovery = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const hashRecovery = (s) => hmac('recovery', normRecovery(s));

// Signed, expiring tokens (for the second sign-in step and WebAuthn challenges). JSON payload + HMAC.
function signToken(payload, purpose, ttlMs) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url');
  return body + '.' + hmac('tok:' + purpose, body).slice(0, 43);
}
function readToken(tok, purpose) {
  if (typeof tok !== 'string' || tok.length > 4000) return null;
  const i = tok.lastIndexOf('.'); if (i < 1) return null;
  const body = tok.slice(0, i), sig = tok.slice(i + 1);
  const want = hmac('tok:' + purpose, body).slice(0, 43);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return p && p.exp > Date.now() ? p : null; } catch { return null; }
}

module.exports = { setMasterSecret, seal, unseal, hmac, b32encode, b32decode, hotp, newTotpSecret, verifyTotp, totpNow, otpauthUrl, newRecoveryCodes, hashRecovery, normRecovery, signToken, readToken };
