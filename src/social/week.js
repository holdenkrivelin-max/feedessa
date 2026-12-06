// Week math for the weekly features. A week starts Monday 00:00 America/New_York.
// Postgres does the time-zone work so daylight-saving changes are handled correctly.
const { db } = require('../db');

const TZ = 'America/New_York';
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const WEEK_RE = /^\d{4}-\d{2}-\d{2}$/;

// Info about the current week, and the week predictions are being taken for.
// Predictions for the current week lock at Thursday 00:00 ET; after that new picks go to next week.
async function weekInfo() {
  return db.get(`WITH n AS (SELECT now() AT TIME ZONE '${TZ}' AS local_now),
      w AS (SELECT date_trunc('week', local_now) AS cur, local_now FROM n)
    SELECT to_char(cur, 'YYYY-MM-DD') AS current,
      to_char(cur - interval '7 days', 'YYYY-MM-DD') AS previous,
      to_char(CASE WHEN local_now < cur + interval '3 days' THEN cur ELSE cur + interval '7 days' END, 'YYYY-MM-DD') AS target,
      to_char(((cur + interval '7 days') AT TIME ZONE '${TZ}') AT TIME ZONE 'utc', ${ISO}) AS current_ends_at,
      to_char(((CASE WHEN local_now < cur + interval '3 days' THEN cur + interval '3 days' ELSE cur + interval '10 days' END) AT TIME ZONE '${TZ}') AT TIME ZONE 'utc', ${ISO}) AS picks_lock_at
    FROM w`);
}

// UTC ISO bounds [start, end) of a week key, matching the TEXT timestamps stored in the app's tables.
async function bounds(week) {
  if (!WEEK_RE.test(week)) throw new Error('bad week');
  return db.get(`SELECT to_char((CAST(@w AS timestamp) AT TIME ZONE '${TZ}') AT TIME ZONE 'utc', ${ISO}) AS start,
    to_char(((CAST(@w AS timestamp) + interval '7 days') AT TIME ZONE '${TZ}') AT TIME ZONE 'utc', ${ISO}) AS "end"`, { w: week });
}

module.exports = { weekInfo, bounds, TZ, WEEK_RE };
