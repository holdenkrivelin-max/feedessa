// Invite-only sign-up: codes, earned codes, the waitlist, founding-member numbers.
// Everything counted here is real: codes that exist, people who redeemed them, waitlist rows that were created.
const crypto = require('crypto');
const { db } = require('../db');

const FOUNDER_LIMIT = 1000;
const START_CODES = 3;          // codes every member gets
const ACTIVE_DAYS_NEEDED = 3;   // separate active days ...
const ACTIVE_WINDOW_DAYS = 14;  // ... within the invited person's first 14 days
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L: readable when typed from a screenshot

// ---------- the gate ----------
// INVITE_ONLY (default on). Set INVITE_ONLY=0 to open sign-ups.
// Test-only bypass: INVITE_TEST_BYPASS=1 turns the gate off, and is ignored when NODE_ENV=production.
function inviteOnly() {
  const v = String(process.env.INVITE_ONLY ?? '').trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(v)) return false;
  if (process.env.NODE_ENV !== 'production' && process.env.INVITE_TEST_BYPASS === '1') return false;
  return true;
}

// ---------- codes ----------
function newCode() {
  let s = '';
  const buf = crypto.randomBytes(12);
  for (let i = 0; i < 6; i++) s += ALPHABET[buf[i] % ALPHABET.length];
  return 'FEED' + s;
}
// Accepts 'feed-7kq2-m9', 'FEED 7KQ2 M9', '7KQ2M9' ... -> 'FEED7KQ2M9' or null.
function normalizeCode(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length === 6) s = 'FEED' + s;
  return /^FEED[A-Z0-9]{6}$/.test(s) ? s : null;
}
const prettyCode = (c) => (c ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 10)}` : c);

async function insertCode(t, { ownerId = null, source = 'signup', waitlistId = null }) {
  for (let i = 0; i < 8; i++) {
    const code = newCode();
    try {
      const r = await t.get('INSERT INTO invite_codes (code, owner_id, source, waitlist_id) VALUES (?,?,?,?) ON CONFLICT (code) DO NOTHING RETURNING id, code', [code, ownerId, source, waitlistId]);
      if (r) return r;
    } catch (e) { if (e.code !== '23505') throw e; }
  }
  throw new Error('Could not create an invite code.');
}

// Every member gets START_CODES codes (source 'signup'), once. Admin-ness doesn't matter: the admin can mint more.
async function ensureStarterCodes(userId) {
  await db.tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(727301, ?)', [userId]);
    const n = (await t.get("SELECT COUNT(*)::int AS n FROM invite_codes WHERE owner_id = ? AND source = 'signup'", [userId])).n;
    for (let i = n; i < START_CODES; i++) await insertCode(t, { ownerId: userId, source: 'signup' });
  });
}

// ---------- founding members ----------
async function assignFounder(userId, username) {
  await db.tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(727302)');
    const me = await t.get('SELECT founder_no FROM users WHERE id = ?', [userId]);
    if (!me || me.founder_no) return;
    if (String(username).toLowerCase() === 'hkrivelin_19') { // the owner is always Founding member #1
      const holder = await t.get('SELECT id FROM users WHERE founder_no = 1', []);
      if (!holder) await t.run('UPDATE users SET founder_no = 1 WHERE id = ?', [userId]);
      return;
    }
    if (!(await t.get('SELECT 1 AS x FROM users WHERE founder_no = 1', []))) return; // #1 is reserved for the owner
    const taken = (await t.get('SELECT COUNT(*)::int AS n FROM users WHERE founder_no IS NOT NULL', [])).n;
    if (taken >= FOUNDER_LIMIT) return;
    const next = (await t.get('SELECT COALESCE(MAX(founder_no), 0)::int + 1 AS n FROM users', [])).n;
    if (next <= FOUNDER_LIMIT) await t.run('UPDATE users SET founder_no = ? WHERE id = ? AND founder_no IS NULL', [next, userId]);
  });
}

// ---------- earned codes ----------
// An invited person "stayed active" when they posted or checked in on 3 separate days inside their first 14 days.
// When that happens their inviter (the owner of the code they used) earns one extra code, once.
async function settleRewards(inviterId) {
  const pending = await db.all(`SELECT c.redeemed_by AS invitee, u.created_at FROM invite_codes c JOIN users u ON u.id = c.redeemed_by
    WHERE c.owner_id = ? AND c.redeemed_by IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM invite_rewards r WHERE r.invitee_id = c.redeemed_by)`, [inviterId]);
  let earned = 0;
  for (const p of pending) {
    const days = (await db.get(`SELECT COUNT(*)::int AS n FROM (
        SELECT (k.created_at::timestamptz AT TIME ZONE 'UTC')::date AS d FROM posts k WHERE k.user_id = @u
        UNION
        SELECT c.day FROM user_checkins c WHERE c.user_id = @u
      ) x WHERE x.d >= (@c::timestamptz AT TIME ZONE 'UTC')::date AND x.d < (@c::timestamptz AT TIME ZONE 'UTC')::date + @w::int`,
    { u: p.invitee, c: p.created_at, w: ACTIVE_WINDOW_DAYS })).n;
    if (days < ACTIVE_DAYS_NEEDED) continue;
    await db.tx(async (t) => {
      const ins = await t.run('INSERT INTO invite_rewards (invitee_id, inviter_id) VALUES (?,?) ON CONFLICT DO NOTHING', [p.invitee, inviterId]);
      if (ins.changes) { await insertCode(t, { ownerId: inviterId, source: 'earned' }); earned++; }
    });
  }
  return earned;
}

// ---------- admin ----------
const ADMINS = () => String(process.env.ADMIN_USERNAMES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const isAdmin = (u) => !!u && (u.role === 'admin' || ADMINS().includes(String(u.username).toLowerCase()));

module.exports = { inviteOnly, newCode, normalizeCode, prettyCode, insertCode, ensureStarterCodes, assignFounder, settleRewards, isAdmin, FOUNDER_LIMIT, START_CODES, ACTIVE_DAYS_NEEDED, ACTIVE_WINDOW_DAYS };

// Called once right after a new account is created. Marks the invite code used (single use, atomic), gives the new
// member their founder number and their 3 starter codes. If the code was taken by a concurrent sign-up in the meantime,
// the brand-new account is removed again and the caller is told.
async function onSignedUp(userId, username, codeId) {
  if (codeId) {
    const r = await db.run('UPDATE invite_codes SET redeemed_by = ?, redeemed_at = now() WHERE id = ? AND redeemed_by IS NULL', [userId, codeId]);
    if (!r.changes) {
      await db.run('DELETE FROM users WHERE id = ?', [userId]);
      const e = new Error('That invite code has already been used. Ask for another one, or join the waitlist.');
      e.status = 403;
      throw e;
    }
    await db.run('UPDATE waitlist SET joined_user_id = ? WHERE code_id = ?', [userId, codeId]).catch(() => {});
  }
  await assignFounder(userId, username);
  await ensureStarterCodes(userId);
}
module.exports.onSignedUp = onSignedUp;
