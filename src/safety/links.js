// Scam / phishing link scanner. Pure heuristics + a bundled pattern list (no paid API, no network):
//   block -> the post/comment/message is refused, with the reason shown
//   warn  -> allowed, but the outbound-link interstitial shows the warning before anyone leaves
// Every finding is a human-readable sentence so the decision is explainable (and appealable).
const { skeleton, BRANDS } = require('./names');

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+|\bwww\.[^\s<>"'`]+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|app|xyz|top|ru|cn|info|biz|link|click|shop|live|online|site|zip|mov)(?:\/[^\s<>"'`]*)?/gi;
const SHORTENERS = new Set(['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'is.gd', 'ow.ly', 'buff.ly', 'cutt.ly', 'rb.gy', 'shorturl.at', 'tiny.cc', 'rebrand.ly', 'bl.ink', 'lnkd.in', 'shorte.st', 'adf.ly', 'linktr.ee']);
const RISKY_TLDS = new Set(['zip', 'mov', 'top', 'xyz', 'click', 'link', 'gq', 'tk', 'ml', 'cf', 'ga', 'work', 'rest', 'country', 'kim', 'cam', 'quest', 'cyou', 'sbs']);
// Official domains of the brands we watch, so "paypal.com" itself is never flagged.
const OFFICIAL = { apple: ['apple.com', 'icloud.com'], icloud: ['icloud.com', 'apple.com'], google: ['google.com', 'youtube.com', 'gmail.com', 'goo.gl'], gmail: ['gmail.com', 'google.com'],
  youtube: ['youtube.com', 'youtu.be', 'google.com'], amazon: ['amazon.com', 'amazon.co.uk', 'amzn.to', 'aws.amazon.com'], meta: ['meta.com', 'facebook.com'], facebook: ['facebook.com', 'fb.com', 'meta.com'],
  instagram: ['instagram.com'], whatsapp: ['whatsapp.com', 'wa.me'], tiktok: ['tiktok.com'], twitter: ['twitter.com', 'x.com', 't.co'], snapchat: ['snapchat.com'], netflix: ['netflix.com'],
  microsoft: ['microsoft.com', 'live.com', 'office.com', 'outlook.com'], outlook: ['outlook.com', 'live.com', 'microsoft.com'], paypal: ['paypal.com', 'paypal.me'], venmo: ['venmo.com'],
  cashapp: ['cash.app', 'cashapp.com'], coinbase: ['coinbase.com'], binance: ['binance.com', 'binance.us'], kraken: ['kraken.com'], robinhood: ['robinhood.com'], chase: ['chase.com'],
  wellsfargo: ['wellsfargo.com'], bankofamerica: ['bankofamerica.com', 'bofa.com'], citibank: ['citi.com', 'citibank.com'], americanexpress: ['americanexpress.com', 'amex.com'],
  openai: ['openai.com', 'chatgpt.com'], chatgpt: ['chatgpt.com', 'openai.com'], steam: ['steampowered.com', 'steamcommunity.com'], discord: ['discord.com', 'discord.gg'], telegram: ['telegram.org', 't.me'],
  linkedin: ['linkedin.com', 'lnkd.in'], reddit: ['reddit.com', 'redd.it'], spotify: ['spotify.com'], uber: ['uber.com'], airbnb: ['airbnb.com'], usps: ['usps.com'], fedex: ['fedex.com'], dhl: ['dhl.com'], irs: ['irs.gov'] };
const WATCH = BRANDS.filter((b) => b.length >= 4 && OFFICIAL[b]);
const LURE_WORDS = /(login|log-in|signin|sign-in|verify|verification|account-?update|secure-?update|unlock|suspended|wallet-?connect|seed-?phrase|recover|airdrop|free-?(crypto|btc|eth|nft|gift)|giveaway|claim-?(prize|reward)|double-?your)/i;
const LURE_TEXT = /(double your (bitcoin|crypto|money)|send (me )?\d+.{0,12}(btc|eth|usdt).{0,30}(back|return)|seed phrase|recovery phrase|wallet connect|guaranteed (returns|profit)|investment manager dm me|claim your (prize|reward)|account (will be )?(suspended|locked).{0,40}(verify|click))/i;

function extractUrls(text) {
  const out = [];
  for (const m of String(text || '').matchAll(URL_RE)) {
    let raw = m[0].replace(/[),.;:!?\]]+$/, '');
    if (!/^https?:\/\//i.test(raw)) raw = 'http://' + raw;
    try { out.push(new URL(raw)); } catch { /* not a URL */ }
    if (out.length >= 20) break;
  }
  return out;
}
const regDomain = (host) => { const p = host.split('.'); return p.length <= 2 ? host : (p[p.length - 2].length <= 3 && p[p.length - 1].length === 2 ? p.slice(-3) : p.slice(-2)).join('.'); };
const isOfficial = (host, brand) => (OFFICIAL[brand] || []).some((d) => host === d || host.endsWith('.' + d));

// -> { level: 'ok'|'warn'|'block', findings: [sentences], host }
function scanUrl(u) {
  const findings = []; let level = 'ok';
  const bump = (l, msg) => { findings.push(msg); if (l === 'block' || (l === 'warn' && level === 'ok')) level = l; };
  let host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (u.username || u.password) bump('block', 'The link hides its real destination behind an “@” (a classic phishing trick).');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) bump('warn', 'The link points to a bare IP address instead of a named website.');
  const labels = host.split('.');
  const tld = labels[labels.length - 1];
  const puny = labels.some((l) => l.startsWith('xn--'));
  let decoded = host;
  if (puny) { try { decoded = require('url').domainToUnicode(host) || host; } catch { /* keep */ } bump('warn', `The web address uses special characters (${host}) that can imitate another site.`); }
  if (/[^\x00-\x7f]/.test(decoded) && /[a-z]/.test(decoded)) bump('warn', 'The web address mixes alphabets, which is often used to imitate a real site.');
  if (RISKY_TLDS.has(tld)) bump('warn', `“.${tld}” addresses are cheap and frequently used for scams.`);
  if (SHORTENERS.has(host)) bump('warn', 'This is a link shortener, so the final destination is hidden.');
  // Brand look-alikes: the brand appears in the address but the site isn't the brand's own.
  const sk = skeleton(decoded.replace(/\.[a-z]+$/, ''));
  for (const b of WATCH) {
    if (!sk.includes(skeleton(b))) continue;
    if (isOfficial(host, b)) continue;
    const lure = LURE_WORDS.test(host + u.pathname);
    if (puny) bump('block', `The address imitates ${b} with look-alike characters — very likely phishing.`);
    else if (lure) bump('block', `The address imitates ${b} but is not ${b}’s website, and it asks you to sign in or verify — very likely phishing.`);
    else bump('warn', `The address mentions ${b} but is not ${b}’s official website (${regDomain(host)}).`);
    break;
  }
  if (labels.length > 5) bump('warn', 'The address has an unusually long chain of subdomains.');
  if (LURE_WORDS.test(u.pathname + u.search) && level === 'ok' && !/^(www\.)?[a-z0-9-]+\.(com|org|net|gov|edu)$/.test(host)) bump('warn', 'The page asks you to sign in or verify something — only do that on a site you trust.');
  return { level, findings, host, display: decoded };
}

// Scan free text (post body, comment, message) + an optional explicit link.
function scanText(text, link) {
  const urls = extractUrls(text); if (link) { try { urls.unshift(new URL(link)); } catch { /* ignore */ } }
  const res = { level: 'ok', findings: [], urls: urls.length };
  for (const u of urls) {
    const r = scanUrl(u);
    for (const f of r.findings) if (!res.findings.includes(f)) res.findings.push(f);
    if (r.level === 'block' || (r.level === 'warn' && res.level === 'ok')) res.level = r.level;
  }
  if (LURE_TEXT.test(String(text || ''))) { res.findings.push('The text matches a well-known scam pattern (crypto doubling, “verify your account”, seed phrases).'); res.level = 'block'; }
  return res;
}
const countLinks = (text, link) => extractUrls(text).length + (link ? 1 : 0);

module.exports = { extractUrls, scanUrl, scanText, countLinks };
