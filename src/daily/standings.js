// Live "What's In" standings that move every day. Built from the same real activity, the same public formula
// (3 x new follows + 2 x new posts + 1 x new likes) and the same week (Monday 12:00 AM ET) as the weekly
// resolution. Saves are shown alongside as an extra real signal; they do not change the official score.
const { db } = require('../db');
const { weekInfo, bounds, TZ } = require('../social/week');

const W = { follows: 3, posts: 2, likes: 1 };
const KINDS = ['follows', 'posts', 'likes', 'saves'];

async function dailyStandings(uid) {
  const w = await weekInfo();
  const b = await bounds(w.current);
  const cats = await db.all("SELECT id, slug, name FROM interests WHERE kind = 'category' ORDER BY id");
  const ev = await db.all(`WITH ev AS (
      SELECT CASE f.target_type WHEN 'category' THEN f.target_id
          WHEN 'subject' THEN (SELECT parent_id FROM interests WHERE id = f.target_id AND kind = 'subject')
          WHEN 'community' THEN (SELECT category_id FROM communities WHERE id = f.target_id) END AS cat, f.created_at AS at, 'follows' AS k
        FROM follows f WHERE f.created_at >= @s AND f.created_at < @e AND f.target_type IN ('category', 'subject', 'community')
      UNION ALL SELECT p.category_id, p.created_at, 'posts' FROM posts p WHERE p.created_at >= @s AND p.created_at < @e
      UNION ALL SELECT p.category_id, l.created_at, 'likes' FROM likes l JOIN posts p ON p.id = l.post_id WHERE l.created_at >= @s AND l.created_at < @e
      UNION ALL SELECT p.category_id, sp.created_at, 'saves' FROM saved_posts sp JOIN posts p ON p.id = sp.post_id WHERE sp.created_at >= @s AND sp.created_at < @e)
    SELECT cat, to_char(((at::timestamptz) AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS day, k, COUNT(*)::int AS n
    FROM ev WHERE cat IS NOT NULL GROUP BY 1, 2, 3`, { s: b.start, e: b.end });
  // The days of this week so far (ET), Monday first.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const days = [];
  for (let d = new Date(w.current + 'T12:00:00Z'); days.length < 7; d = new Date(d.getTime() + 864e5)) {
    const ymd = d.toISOString().slice(0, 10);
    if (ymd > today) break;
    days.push(ymd);
  }
  const byCat = new Map(cats.map((c) => [c.id, { ...c, follows: 0, posts: 0, likes: 0, saves: 0, todayScore: 0, perDay: days.map(() => 0) }]));
  for (const r of ev) {
    const c = byCat.get(r.cat); if (!c || !KINDS.includes(r.k)) continue;
    c[r.k] += r.n;
    const pts = (W[r.k] || 0) * r.n;
    const i = days.indexOf(r.day);
    if (i >= 0) c.perDay[i] += pts;
    if (r.day === today) c.todayScore += pts;
  }
  const list = [...byCat.values()].map((c) => {
    const score = W.follows * c.follows + W.posts * c.posts + W.likes * c.likes;
    let run = 0; const series = c.perDay.map((v) => (run += v));
    return { id: c.id, slug: c.slug, name: c.name, follows: c.follows, posts: c.posts, likes: c.likes, saves: c.saves, score, today: c.todayScore, yesterdayScore: score - c.todayScore, series };
  });
  const rankBy = (key) => { const sorted = [...list].sort((a, b) => b[key] - a[key] || a.id - b.id); const m = new Map(); let rank = 0; let prev = null;
    sorted.forEach((x, i) => { if (x[key] !== prev) { rank = i + 1; prev = x[key]; } m.set(x.id, rank); }); return m; };
  const now = rankBy('score'); const before = rankBy('yesterdayScore');
  const total = list.reduce((a, x) => a + x.score, 0);
  const activityToday = list.reduce((a, x) => a + x.today, 0);
  const totalSaves = list.reduce((a, x) => a + x.saves, 0);
  const standings = list.map((x) => ({ ...x, rank: now.get(x.id), rankYesterday: days.length > 1 ? before.get(x.id) : null }))
    .sort((a, b) => a.rank - b.rank || a.id - b.id);
  const leader = standings[0];
  // Your picks for this week (the ones that count now).
  const picks = await db.all(`SELECT p.category_id, SUM(p.stake)::int AS stake FROM predictions p WHERE p.user_id = ? AND p.week_start = ? GROUP BY p.category_id`, [uid, w.current]);
  const next = w.target !== w.current ? await db.all('SELECT c.name, SUM(p.stake)::int AS stake FROM predictions p JOIN interests c ON c.id = p.category_id WHERE p.user_id = ? AND p.week_start = ? GROUP BY c.name ORDER BY c.name', [uid, w.target]) : [];
  const top = leader ? leader.score : 0;
  const mine = picks.map((p) => {
    const s = standings.find((x) => x.id === p.category_id);
    const leaders = standings.filter((x) => x.score === top);
    const status = total === 0 ? 'quiet' : s.score === top ? (leaders.length > 1 ? 'tied' : 'leading') : 'behind';
    return { topic: s.name, slug: s.slug, stake: p.stake, score: s.score, today: s.today, rank: s.rank, rankYesterday: s.rankYesterday, status, behindBy: status === 'behind' ? top - s.score : 0 };
  });
  return {
    week: { current: w.current, endsAt: w.current_ends_at, today, days },
    hasData: total > 0 || totalSaves > 0,
    total, activityToday,
    standings: total > 0 || totalSaves > 0 ? standings : [],
    mine, nextWeekPicks: next,
    formula: '3 × new follows + 2 × new posts + 1 × new likes (saves shown, not scored)',
  };
}

module.exports = { dailyStandings };
