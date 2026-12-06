// Anti-abuse gate for everything people write (posts, comments, messages, prompt answers) plus the
// new-account limits. Every refusal is a SafetyError with a plain-language reason, the rule it is based
// on, and a pointer to /safety, so nothing automatic is a mystery. Limits for brand-new accounts relax
// automatically after NEW_ACCOUNT_DAYS.
const crypto = require('crypto');
const { db } = require('../db');
const links = require('./links');

const NEW_ACCOUNT_DAYS = Number(process.env.NEW_ACCOUNT_DAYS) || 3;
const LIMITS = {
  newLinksPerDay: Number(process.env.NEW_ACCOUNT_LINKS_PER_DAY) || 5,
  newDmRequestsPerDay: Number(process.env.NEW_ACCOUNT_DM_REQUESTS_PER_DAY) || 10,
  dmRequestsPerDay: 50,
  newFollowsPerHour: Number(process.env.NEW_ACCOUNT_FOLLOWS_PER_HOUR) || 60,
  newFollowsPerDay: Number(process.env.NEW_ACCOUNT_FOLLOWS_PER_DAY) || 200,
  followsPerDay: 500,
  sameTextPerDay: 2,          // the 3rd identical post/comment/message in 24 h is refused
  sameTextAcrossUsersPerHour: 4,
};

class SafetyError extends Error {
  constructor(message, { status = 422, rule = null, findings = null, code = 'safety' } = {}) { super(message); this.status = status; this.rule = rule; this.findings = findings; this.code = code; }
}
const disabled = () => process.env.SAFETY_LIMITS_DISABLED === '1' || process.env.RATE_LIMIT_DISABLED === '1'; // tests that hammer the API
const ageDays = (u) => (Date.now() - Date.parse(u.created_at || 0)) / 864e5;
const isNew = (u) => ageDays(u) < NEW_ACCOUNT_DAYS;
const normText = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(/https?:\/\/\S+/g, (m) => m.replace(/[?#].*$/, '')).replace(/[^\p{L}\p{N}:/.]+/gu, ' ').trim();
const fp = (s) => crypto.createHash('sha256').update(normText(s)).digest('hex').slice(0, 32);
const newNote = () => `New accounts have this limit for their first ${NEW_ACCOUNT_DAYS} days to keep spam bots out. It lifts automatically.`;

function standingError(u) {
  if (!u) return null;
  if (u.standing === 'banned') return new SafetyError('This account is banned for breaking the Code of Conduct, so it can’t post, comment or message. You can read why and appeal under Profile › Security & privacy.', { status: 403, code: 'banned' });
  if (u.standing === 'suspended' && (!u.suspended_until || Date.parse(u.suspended_until) > Date.now())) {
    const until = u.suspended_until ? new Date(u.suspended_until).toUTCString().replace(/:\d\d GMT$/, ' UTC') : 'further notice';
    return new SafetyError(`This account is suspended until ${until}, so it can’t post, comment or message. You can read why and appeal under Profile › Security & privacy.`, { status: 403, code: 'suspended' });
  }
  return null;
}

// Throws SafetyError when the content should not be published. kind: post|comment|message|answer
async function checkContent(user, { kind, text = '', link = null }) {
  const st = standingError(user); if (st) throw st;
  const scan = links.scanText(text, link);
  if (scan.level === 'block') throw new SafetyError('This looks like a scam or phishing attempt, so it wasn’t posted: ' + scan.findings.join(' ') + ' If we got it wrong, remove the link or report the problem from the Safety page.', { rule: 'fraud', findings: scan.findings, code: 'scam' });
  if (disabled()) return scan;
  const nLinks = links.countLinks(text, link);
  if (nLinks && isNew(user)) {
    const n = (await db.get("SELECT COUNT(*) AS n FROM content_fingerprints WHERE user_id = ? AND kind = 'link' AND created_at > now() - interval '1 day'", [user.id])).n;
    if (n >= LIMITS.newLinksPerDay) throw new SafetyError(`You’ve shared ${n} links today. ${newNote()}`, { status: 429, rule: 'spam', code: 'new_links' });
  }
  const norm = normText(text);
  if (norm.length >= 12) {
    const h = fp(text);
    const mine = (await db.get("SELECT COUNT(*) AS n FROM content_fingerprints WHERE user_id = ? AND hash = ? AND created_at > now() - interval '1 day'", [user.id, h])).n;
    if (mine >= LIMITS.sameTextPerDay) throw new SafetyError(`You’ve already posted this exact text ${mine} times in the last day. Repeating the same message is treated as spam under the Code of Conduct.`, { status: 429, rule: 'spam', code: 'duplicate' });
    if (norm.length >= 40) {
      const others = (await db.get("SELECT COUNT(DISTINCT user_id) AS n FROM content_fingerprints WHERE hash = ? AND user_id <> ? AND created_at > now() - interval '1 hour'", [h, user.id])).n;
      if (others >= LIMITS.sameTextAcrossUsersPerHour) throw new SafetyError('Several other accounts posted this exact text in the last hour. Copy-paste campaigns are treated as coordinated spam, so it wasn’t posted. Write it in your own words.', { status: 429, rule: 'spam', code: 'coordinated' });
    }
  }
  return scan;
}
async function record(user, { kind, text = '', link = null }) {
  if (normText(text).length >= 12) await db.run('INSERT INTO content_fingerprints (user_id, hash, kind) VALUES (?,?,?)', [user.id, fp(text), kind]);
  if (links.countLinks(text, link)) await db.run("INSERT INTO content_fingerprints (user_id, hash, kind) VALUES (?, '', 'link')", [user.id]);
}

async function checkFollow(user) {
  const st = standingError(user); if (st) throw st;
  if (disabled()) return;
  const hour = (await db.get("SELECT COUNT(*) AS n FROM follows WHERE user_id = ? AND created_at > to_char((now() - interval '1 hour') AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')", [user.id])).n;
  const day = (await db.get("SELECT COUNT(*) AS n FROM follows WHERE user_id = ? AND created_at > to_char((now() - interval '1 day') AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')", [user.id])).n;
  if (isNew(user) && hour >= LIMITS.newFollowsPerHour) throw new SafetyError(`You’ve followed ${hour} things in the last hour. ${newNote()}`, { status: 429, rule: 'spam', code: 'new_follows' });
  if (isNew(user) && day >= LIMITS.newFollowsPerDay) throw new SafetyError(`You’ve followed ${day} things today. ${newNote()}`, { status: 429, rule: 'spam', code: 'new_follows' });
  if (day >= LIMITS.followsPerDay) throw new SafetyError(`You’ve followed ${day} things today, which looks automated. Try again tomorrow.`, { status: 429, rule: 'spam', code: 'follows' });
}

// A DM to someone who doesn't follow you back lands in their requests: limited, tighter for new accounts.
async function checkDmRequest(user) {
  const st = standingError(user); if (st) throw st;
  if (disabled()) return;
  const n = (await db.get("SELECT COUNT(*) AS n FROM content_fingerprints WHERE user_id = ? AND kind = 'dmreq' AND created_at > now() - interval '1 day'", [user.id])).n;
  const max = isNew(user) ? LIMITS.newDmRequestsPerDay : LIMITS.dmRequestsPerDay;
  if (n >= max) throw new SafetyError(isNew(user) ? `You’ve sent ${n} message requests to people who don’t follow you today. ${newNote()}` : `You’ve sent ${n} message requests today. Try again tomorrow.`, { status: 429, rule: 'spam', code: 'dm_requests' });
}
const recordDmRequest = (user) => db.run("INSERT INTO content_fingerprints (user_id, hash, kind) VALUES (?, '', 'dmreq')", [user.id]);

// Express helper: answer a SafetyError, rethrow anything else.
function answer(res, e) {
  if (!(e instanceof SafetyError)) throw e;
  return res.status(e.status).json({ error: e.message, safety: { code: e.code, rule: e.rule, findings: e.findings || undefined, learnMore: '/safety' } });
}

module.exports = { SafetyError, checkContent, record, checkFollow, checkDmRequest, recordDmRequest, standingError, answer, isNew, LIMITS, NEW_ACCOUNT_DAYS, fp, normText };
