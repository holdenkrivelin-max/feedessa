// Impersonation guard. Names are reduced to a "skeleton" (Unicode-normalized, lowercased, look-alike
// characters folded: 0->o, 1/i->l, rn->m, Cyrillic а->a, ...) so "hkr1velin_19" and "hkrivelin19" match.
//  - usernames that copy an existing account's skeleton, or a reserved / well-known brand, are blocked
//  - display names that copy a brand or a publisher's name are allowed but flagged for human review
// Every result carries a plain-language reason that is shown to the person.
const HOMO = {
  '0': 'o', '1': 'l', '!': 'l', '|': 'l', 'i': 'l', 'í': 'l', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '8': 'b', '9': 'g',
  // Cyrillic / Greek letters that render like Latin ones
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'l', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'һ': 'h', 'к': 'k', 'м': 'm', 'т': 't', 'в': 'b', 'н': 'h',
  'α': 'a', 'ο': 'o', 'ρ': 'p', 'ν': 'v', 'κ': 'k', 'τ': 't', 'ι': 'l', 'ε': 'e', 'υ': 'u', 'χ': 'x',
};
function skeleton(s) {
  let t = String(s || '').normalize('NFKD').replace(/[\u0300-\u036f\u200b-\u200f\u2060\ufeff]/g, '').toLowerCase();
  t = [...t].map((ch) => HOMO[ch] || ch).join('');
  t = t.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd');
  return t.replace(/[^a-z0-9]/g, '');
}

// Names that belong to Feedessa itself, its helpers, staff roles and system words.
const RESERVED = ['feedessa', 'feedessaapp', 'eona', 'eonaos', 'viresa', 'viresalabs', 'beck', 'becka', 'admin', 'administrator', 'moderator', 'mod', 'mods',
  'support', 'help', 'helpdesk', 'official', 'security', 'safety', 'trustandsafety', 'staff', 'team', 'system', 'root', 'verified', 'verify', 'abuse', 'legal', 'privacy', 'noreply', 'postmaster'];
// Well-known brands most often impersonated in scams.
const BRANDS = ['apple', 'icloud', 'google', 'gmail', 'youtube', 'amazon', 'meta', 'facebook', 'instagram', 'whatsapp', 'tiktok', 'twitter', 'snapchat', 'netflix', 'microsoft', 'outlook',
  'paypal', 'venmo', 'cashapp', 'zelle', 'coinbase', 'binance', 'kraken', 'robinhood', 'chase', 'wellsfargo', 'bankofamerica', 'citibank', 'americanexpress', 'visa', 'mastercard',
  'openai', 'chatgpt', 'nike', 'tesla', 'spotify', 'uber', 'airbnb', 'starbucks', 'mcdonalds', 'walmart', 'target', 'costco', 'fedex', 'usps', 'dhl', 'irs', 'steam', 'playstation', 'xbox', 'nintendo', 'discord', 'telegram', 'linkedin', 'reddit'];
const STAFFY = ['support', 'help', 'official', 'team', 'security', 'verify', 'verified', 'login', 'service', 'care', 'admin', 'giveaway', 'rewards', 'refund'];
const RESERVED_SK = new Set(RESERVED.map(skeleton));
const BRAND_SK = BRANDS.map(skeleton);

function brandHit(sk) {
  if (BRAND_SK.includes(sk)) return BRANDS[BRAND_SK.indexOf(sk)];
  for (let i = 0; i < BRAND_SK.length; i++) {
    const b = BRAND_SK[i];
    if (b.length >= 4 && sk.includes(b) && STAFFY.some((w) => sk.includes(skeleton(w)))) return BRANDS[i];
  }
  return null;
}

// -> { ok: true } | { ok: false, reason }
async function checkUsername(db, username, { selfId = 0 } = {}) {
  const sk = skeleton(username);
  if (RESERVED_SK.has(sk) || [...RESERVED_SK].some((r) => r.length >= 5 && sk.startsWith(r) && STAFFY.some((w) => sk.includes(skeleton(w))))) {
    return { ok: false, reason: 'That username is reserved so nobody can pose as Feedessa staff or its helpers. Please pick another.' };
  }
  const b = brandHit(sk);
  if (b) return { ok: false, reason: `That username looks like the brand “${b}”. To protect people from impersonation it is reserved. If you represent them, choose a different username and say so in your bio.` };
  // Look-alike of an existing account (same skeleton, different spelling).
  const rows = await db.all('SELECT id, username FROM users WHERE id <> ? AND length(username) BETWEEN ? AND ?', [selfId, Math.max(1, username.length - 3), username.length + 3]);
  const clash = rows.find((r) => r.username.toLowerCase() !== username.toLowerCase() && skeleton(r.username) === sk);
  if (clash) return { ok: false, reason: `That username looks almost identical to @${clash.username}. To prevent impersonation, please pick something more distinct.` };
  return { ok: true };
}

// Display names: hard-block fake verification marks; flag brand/publisher look-alikes for review.
// -> { ok, reason?, flag? }
async function checkDisplayName(db, name, { selfId = 0 } = {}) {
  const n = String(name || '');
  if (/[\u2713\u2714\u2611\u2705\u{1F5F8}\u{2611}]/u.test(n) || /\b(verified|ᵛᵉʳⁱᶠⁱᵉᵈ)\b/i.test(n)) {
    return { ok: false, reason: 'Feedessa has no verification badges, so names can’t include check marks or the word “verified”. It keeps people from being misled.' };
  }
  const sk = skeleton(n);
  if (sk.length < 3) return { ok: true };
  if (RESERVED_SK.has(sk)) return { ok: false, reason: 'That display name is reserved so nobody can pose as Feedessa staff or its helpers.' };
  const b = brandHit(sk);
  if (b) return { ok: true, flag: `Display name “${n}” resembles the brand “${b}”.` };
  const rows = await db.all("SELECT id, username, display_name FROM users WHERE id <> ? AND (account_type = 'publisher' OR role = 'admin')", [selfId]);
  const clash = rows.find((r) => skeleton(r.display_name) === sk);
  if (clash) return { ok: true, flag: `Display name “${n}” matches the publisher @${clash.username}.` };
  return { ok: true };
}

module.exports = { skeleton, checkUsername, checkDisplayName, brandHit, RESERVED, BRANDS };
