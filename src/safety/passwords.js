// Password checks: a quick strength estimate (same rules as the client meter) and the Have I Been Pwned
// "Pwned Passwords" range API with k-anonymity: only the first 5 hex chars of the SHA-1 leave the server,
// the API is free and keyless. Fails OPEN (a network problem never blocks signup) and caches briefly.
const crypto = require('crypto');
const log = require('../log');

const COMMON = new Set(('password password1 password123 123456 12345678 123456789 1234567890 qwerty qwerty123 qwertyuiop abc123 iloveyou ' +
  'letmein welcome welcome1 admin admin123 monkey dragon football baseball sunshine princess master shadow superman ' +
  'trustno1 starwars passw0rd p@ssw0rd 11111111 00000000 asdfghjkl zaq12wsx 1q2w3e4r 1qaz2wsx feedessa feedessa1').split(' '));

// 0..4 like zxcvbn's scale, from length, character variety, repetition and the common list.
function strength(pw, hints = []) {
  const s = String(pw || '');
  if (!s) return { score: 0, label: 'Too short', tips: ['Use at least 8 characters.'] };
  const lower = s.toLowerCase();
  const tips = [];
  if (COMMON.has(lower) || hints.some((h) => h && h.length >= 3 && lower.includes(String(h).toLowerCase()))) {
    return { score: 0, label: 'Too easy to guess', tips: ['Avoid common passwords and your username or email.'] };
  }
  let classes = 0;
  if (/[a-z]/.test(s)) classes++;
  if (/[A-Z]/.test(s)) classes++;
  if (/\d/.test(s)) classes++;
  if (/[^A-Za-z0-9]/.test(s)) classes++;
  const unique = new Set(s).size;
  let score = 0;
  if (s.length >= 8) score++;
  if (s.length >= 12) score++;
  if (s.length >= 16) score++;
  if (classes >= 3) score++;
  if (unique < Math.min(6, s.length / 2) || /(.)\1{3,}/.test(s) || /^(?:0123|1234|abcd|qwer)/i.test(s)) score = Math.max(0, score - 2);
  score = Math.min(4, score);
  if (s.length < 12) tips.push('Longer is stronger: try 12+ characters or a short phrase.');
  if (classes < 3) tips.push('Mix in capitals, numbers or symbols.');
  return { score, label: ['Very weak', 'Weak', 'Okay', 'Strong', 'Very strong'][score], tips };
}

// Strict policy (common-password + breach checks) is on in production; tests and local dev opt in with
// PASSWORD_BREACH_CHECK=1 so throwaway fixtures like "password123" keep working there.
const strict = () => (process.env.PASSWORD_BREACH_CHECK ? process.env.PASSWORD_BREACH_CHECK === '1' : process.env.NODE_ENV === 'production');
const cache = new Map();
async function breachCount(pw, { timeoutMs = 2500 } = {}) {
  if (!strict()) return null;
  const sha = crypto.createHash('sha1').update(String(pw)).digest('hex').toUpperCase();
  const prefix = sha.slice(0, 5), suffix = sha.slice(5);
  try {
    let body = cache.get(prefix);
    if (!body || body.exp < Date.now()) {
      const base = process.env.HIBP_RANGE_URL || 'https://api.pwnedpasswords.com/range/';
      const r = await fetch(base + prefix, { headers: { 'Add-Padding': 'true', 'User-Agent': 'Feedessa-password-check' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw new Error('HIBP status ' + r.status);
      body = { text: await r.text(), exp: Date.now() + 3600e3 };
      cache.set(prefix, body);
      if (cache.size > 500) cache.delete(cache.keys().next().value);
    }
    for (const line of body.text.split('\n')) {
      const [suf, n] = line.trim().split(':');
      if (suf === suffix) return Number(n) || 0;
    }
    return 0;
  } catch (e) {
    log.warn('safety.hibp_unreachable', { err: e.message }); // fail open
    return null;
  }
}

// Throws an Error with a user-facing message when the password should not be used.
async function checkNewPassword(pw, hints = []) {
  if (typeof pw !== 'string' || pw.length < 8) throw new Error('Password must be at least 8 characters.');
  if (pw.length > 72) throw new Error('Password must be 72 characters or fewer.');
  const st = strength(pw, hints);
  if (strict() && st.score === 0 && st.label === 'Too easy to guess') throw new Error('That password is too easy to guess. Avoid common passwords and your username or email.');
  const n = await breachCount(pw);
  if (n && n > 0) throw new Error(`That password has appeared in ${n.toLocaleString('en-US')} known data breaches, so attackers try it first. Please choose a different one.`);
  return st;
}

module.exports = { strict, strength, breachCount, checkNewPassword, COMMON };
