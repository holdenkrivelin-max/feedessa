// Shared helpers for the daily features: the person's time zone, local dates, and streak math.
// Streaks are computed from real rows (check-ins, messages) with gaps-and-islands SQL; nothing is stored
// as a counter that could drift.
const { db } = require('../db');

const DEFAULT_TZ = 'America/New_York';
const TZ_RE = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+){0,2}$/;
const tzOk = new Map();
async function validTz(name) {
  if (typeof name !== 'string' || name.length > 64 || !TZ_RE.test(name)) return false;
  if (tzOk.has(name)) return tzOk.get(name);
  let ok = false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); ok = !!(await db.get('SELECT 1 AS x FROM pg_timezone_names WHERE name = ?', [name])); } catch { ok = false; }
  if (tzOk.size < 1000) tzOk.set(name, ok);
  return ok;
}
async function userTz(uid) {
  const r = await db.get('SELECT tz FROM user_daily WHERE user_id = ?', [uid]);
  return (r && r.tz) || DEFAULT_TZ;
}
// Store the browser's time zone when it differs (the first visit creates the row with it).
async function setTz(uid, tz) {
  if (!(await validTz(tz))) return false;
  await db.run(`INSERT INTO user_daily (user_id, tz) VALUES (?, ?)
    ON CONFLICT (user_id) DO UPDATE SET tz = EXCLUDED.tz, updated_at = now() WHERE user_daily.tz IS DISTINCT FROM EXCLUDED.tz`, [uid, tz]);
  return true;
}
// 'YYYY-MM-DD' calendar date in a time zone (Intl, no DB round trip).
function localDay(tz = DEFAULT_TZ, at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
const etDay = (at) => localDay(DEFAULT_TZ, at);
function weekdayIn(tz, at = new Date()) { return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(at); }

// Personal check-in streak: consecutive local days with a check-in, still "alive" if the last one was today
// or yesterday (the day is not over yet, so no pressure).
async function personalStreak(uid, tz) {
  const r = await db.get(`WITH t AS (SELECT (now() AT TIME ZONE @tz)::date AS today),
      d AS (SELECT day FROM user_checkins, t WHERE user_id = @me AND day > t.today - 730),
      g AS (SELECT day, day - (ROW_NUMBER() OVER (ORDER BY day))::int AS grp FROM d),
      runs AS (SELECT MAX(day) AS e, COUNT(*)::int AS n FROM g GROUP BY grp)
    SELECT COALESCE((SELECT n FROM runs, t WHERE runs.e >= t.today - 1 ORDER BY runs.e DESC LIMIT 1), 0) AS current,
      COALESCE((SELECT MAX(n) FROM runs), 0) AS best,
      EXISTS (SELECT 1 FROM d, t WHERE d.day = t.today) AS today,
      (SELECT COUNT(*)::int FROM d) AS total`, { me: uid, tz });
  return { current: Number(r.current) || 0, best: Number(r.best) || 0, checkedInToday: !!r.today, totalDays: Number(r.total) || 0 };
}
async function checkIn(uid, tz) {
  await db.run('INSERT INTO user_checkins (user_id, day) VALUES (@me, (now() AT TIME ZONE @tz)::date) ON CONFLICT DO NOTHING', { me: uid, tz });
}

// Chat streaks: a day counts for a conversation when at least two different members sent a message that
// (local) day. Returns Map(conversationId -> { days, today }) for streaks of 2+ days still alive.
async function conversationStreaks(uid, tz, ids = null) {
  const rows = await db.all(`WITH t AS (SELECT (now() AT TIME ZONE @tz)::date AS today),
      mine AS (SELECT conversation_id FROM conversation_members WHERE user_id = @me AND status = 'active' ${ids ? 'AND conversation_id = ANY(@ids)' : ''}),
      days AS (
        SELECT m.conversation_id AS cid, ((m.created_at::timestamptz) AT TIME ZONE @tz)::date AS day
        FROM messages m JOIN mine ON mine.conversation_id = m.conversation_id
        WHERE m.kind <> 'system' AND m.user_id IS NOT NULL AND m.created_at >= @from
        GROUP BY 1, 2 HAVING COUNT(DISTINCT m.user_id) >= 2),
      g AS (SELECT cid, day, day - (ROW_NUMBER() OVER (PARTITION BY cid ORDER BY day))::int AS grp FROM days),
      runs AS (SELECT cid, MAX(day) AS e, COUNT(*)::int AS n FROM g GROUP BY cid, grp)
    SELECT runs.cid, runs.n, (runs.e = t.today) AS today FROM runs, t WHERE runs.e >= t.today - 1 AND runs.n >= 2`,
  { me: uid, tz, from: new Date(Date.now() - 120 * 864e5).toISOString(), ...(ids ? { ids } : {}) });
  return new Map(rows.map((r) => [r.cid, { days: r.n, today: !!r.today }]));
}

// Optional tables owned by other features (e.g. public sources): detect once a minute, never assume.
const tableCache = new Map();
async function hasTable(name) {
  const hit = tableCache.get(name);
  if (hit && hit.at > Date.now() - 60000) return hit.ok;
  const ok = !!(await db.get('SELECT to_regclass(?) IS NOT NULL AS ok', ['public.' + name])).ok;
  tableCache.set(name, { ok, at: Date.now() });
  return ok;
}

module.exports = { DEFAULT_TZ, validTz, userTz, setTz, localDay, etDay, weekdayIn, personalStreak, checkIn, conversationStreaks, hasTable };
