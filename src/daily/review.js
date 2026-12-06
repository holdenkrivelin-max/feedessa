// "Your week in review": what you saved, followed, posted and answered in a week (Monday 12:00 AM ET to the
// next Monday), plus your streaks and how your predictions did. Private by default. Sharing stores a frozen
// snapshot of ONLY the sections the person picked, behind an unguessable link (/w/<token>).
const path = require('path');
const crypto = require('crypto');
const { db } = require('../db');
const { weekInfo, bounds, WEEK_RE } = require('../social/week');
const { hasTable, personalStreak, conversationStreaks } = require('./core');

const SECTIONS = ['saved', 'followed', 'posted', 'answered', 'streaks', 'predictions'];
const FOLLOW_LABEL = { user: ['person', 'people'], subject: ['subject', 'subjects'], community: ['community', 'communities'], category: ['whole topic', 'whole topics'], center: ['place', 'places'], source: ['source', 'sources'] };

async function resolveWeek(param) {
  const w = await weekInfo();
  if (param === 'current') return { week: w.current, current: w.current, previous: w.previous };
  if (param === 'previous') return { week: w.previous, current: w.current, previous: w.previous };
  if (typeof param === 'string' && WEEK_RE.test(param) && param <= w.current) {
    // must be a Monday
    if (new Date(param + 'T12:00:00Z').getUTCDay() !== 1) return null;
    return { week: param, current: w.current, previous: w.previous };
  }
  if (param !== undefined && param !== '' && param !== null) return null; // an explicit week we can't use
  // Default: on Sunday (ET) the week that is wrapping up; otherwise the last full week.
  const sunday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short' }).format(new Date()) === 'Sun';
  return { week: sunday ? w.current : w.previous, current: w.current, previous: w.previous };
}

async function followNames(uid, s, e) {
  const rows = await db.all(`SELECT f.target_type AS t, f.target_id AS id,
      CASE f.target_type
        WHEN 'user' THEN (SELECT display_name FROM users WHERE id = f.target_id)
        WHEN 'subject' THEN (SELECT name FROM interests WHERE id = f.target_id)
        WHEN 'category' THEN (SELECT name FROM interests WHERE id = f.target_id)
        WHEN 'community' THEN (SELECT name FROM communities WHERE id = f.target_id)
        WHEN 'center' THEN (SELECT name FROM centers WHERE id = f.target_id)
        ELSE NULL END AS name
    FROM follows f WHERE f.user_id = @me AND f.created_at >= @s AND f.created_at < @e ORDER BY f.created_at DESC`, { me: uid, s, e });
  if (rows.some((r) => r.t === 'source') && await hasTable('sources')) {
    const ids = rows.filter((r) => r.t === 'source').map((r) => r.id);
    const names = new Map((await db.all('SELECT id, name FROM sources WHERE id = ANY(@ids)', { ids })).map((x) => [x.id, x.name]));
    for (const r of rows) if (r.t === 'source') r.name = names.get(r.id) || null;
  }
  return rows.filter((r) => r.name);
}

async function computeReview(uid, week) {
  const b = await bounds(week);
  const s = b.start; const e = b.end;
  const tz = (await db.get('SELECT tz FROM user_daily WHERE user_id = ?', [uid]))?.tz || 'America/New_York';
  const nextWeek = new Date(Date.parse(week + 'T12:00:00Z') + 7 * 864e5).toISOString().slice(0, 10);
  const [savedPosts, savedCats, follows, posts, postCats, received, answers, checkins, preds, upcoming] = await Promise.all([
    db.get('SELECT COUNT(*)::int AS n FROM saved_posts WHERE user_id = @me AND created_at >= @s AND created_at < @e', { me: uid, s, e }),
    db.all(`SELECT c.name, COUNT(*)::int AS n FROM saved_posts sp JOIN posts p ON p.id = sp.post_id JOIN interests c ON c.id = p.category_id
      WHERE sp.user_id = @me AND sp.created_at >= @s AND sp.created_at < @e GROUP BY c.name ORDER BY n DESC, c.name LIMIT 3`, { me: uid, s, e }),
    followNames(uid, s, e),
    db.get('SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE is_capture)::int AS captures FROM posts WHERE user_id = @me AND created_at >= @s AND created_at < @e', { me: uid, s, e }),
    db.all(`SELECT c.name, COUNT(*)::int AS n FROM posts p JOIN interests c ON c.id = p.category_id WHERE p.user_id = @me AND p.created_at >= @s AND p.created_at < @e GROUP BY c.name ORDER BY n DESC, c.name LIMIT 3`, { me: uid, s, e }),
    db.get(`SELECT (SELECT COUNT(*)::int FROM likes l JOIN posts p ON p.id = l.post_id WHERE p.user_id = @me AND l.user_id <> @me AND l.created_at >= @s AND l.created_at < @e) AS likes,
      (SELECT COUNT(*)::int FROM comments c JOIN posts p ON p.id = c.post_id WHERE p.user_id = @me AND c.user_id <> @me AND c.created_at >= @s AND c.created_at < @e) AS comments`, { me: uid, s, e }),
    db.all(`SELECT c.name, a.day FROM prompt_answers a JOIN interests c ON c.id = a.category_id WHERE a.user_id = @me AND a.created_at >= @s AND a.created_at < @e ORDER BY a.id`, { me: uid, s, e }),
    db.get(`SELECT COUNT(*)::int AS n FROM user_checkins WHERE user_id = @me AND day >= CAST(@w AS date) AND day < CAST(@w AS date) + 7`, { me: uid, w: week }),
    db.all(`SELECT c.name, SUM(p.stake)::int AS stake, SUM(p.payout)::int AS payout, BOOL_OR(p.payout IS NULL) AS open
      FROM predictions p JOIN interests c ON c.id = p.category_id WHERE p.user_id = @me AND p.week_start = @w GROUP BY c.name ORDER BY c.name`, { me: uid, w: week }),
    db.all(`SELECT c.name, SUM(p.stake)::int AS stake FROM predictions p JOIN interests c ON c.id = p.category_id
      WHERE p.user_id = @me AND p.week_start = @nw AND p.created_at < @e GROUP BY c.name ORDER BY c.name`, { me: uid, nw: nextWeek, e }),
  ]);
  let savedItems = 0;
  if (await hasTable('saved_items')) savedItems = (await db.get('SELECT COUNT(*)::int AS n FROM saved_items WHERE user_id = @me AND created_at >= @s AND created_at < @e', { me: uid, s, e })).n;
  const byType = {};
  for (const f of follows) (byType[f.t] = byType[f.t] || []).push(f.name);
  const streak = await personalStreak(uid, tz);
  const chats = await conversationStreaks(uid, tz);
  const resolved = await db.get('SELECT winners FROM prediction_weeks WHERE week_start = ?', [week]);
  const staked = preds.reduce((a, p) => a + p.stake, 0);
  const won = preds.reduce((a, p) => a + (p.payout || 0), 0);
  return {
    week, start: s, end: e,
    saved: { posts: savedPosts.n, items: savedItems, total: savedPosts.n + savedItems, topics: savedCats.map((x) => x.name) },
    followed: { total: follows.length, byType: Object.entries(byType).map(([t, names]) => ({ type: t, label: (FOLLOW_LABEL[t] || [t, t])[names.length === 1 ? 0 : 1], count: names.length, names: names.slice(0, 4) })) },
    posted: { posts: posts.n, captures: posts.captures, topics: postCats.map((x) => x.name), likesReceived: received.likes, commentsReceived: received.comments },
    answered: { total: answers.length, topics: [...new Set(answers.map((a) => a.name))].slice(0, 4) },
    streaks: { daysThisWeek: checkins.n, current: streak.current, best: streak.best, chatStreaks: chats.size, longestChat: Math.max(0, ...[...chats.values()].map((x) => x.days)) },
    predictions: { picks: preds.map((p) => ({ topic: p.name, stake: p.stake, result: p.open ? 'open' : p.payout > p.stake ? 'won' : p.payout === p.stake ? 'refunded' : 'lost', payout: p.open ? null : p.payout })), staked, won, resolved: !!resolved, net: resolved ? won - staked : null, nextWeek: upcoming.map((p) => ({ topic: p.name, stake: p.stake })) },
  };
}
const isEmpty = (r) => !r.saved.total && !r.followed.total && !r.posted.posts && !r.answered.total && !r.streaks.daysThisWeek && !r.predictions.picks.length;

// Only the chosen sections survive into a public snapshot.
function publicSnapshot(review, user, sections) {
  const out = { week: review.week, name: user.display_name, username: user.username, sections: [] };
  for (const k of SECTIONS) if (sections[k]) { out[k] = review[k]; out.sections.push(k); }
  // never publish who-you-follow names for people (only counts); topics, places and sources are public things
  if (out.followed) out.followed = { total: out.followed.total, byType: out.followed.byType.map((x) => ({ ...x, names: x.type === 'user' ? [] : x.names })) };
  return out;
}
const newToken = () => crypto.randomBytes(12).toString('base64url');

// ---------- the card image (PNG, 1200x630) ----------
const FONT = path.join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const FONT_B = path.join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const weekRange = (week) => {
  const a = new Date(week + 'T12:00:00Z'); const b = new Date(a.getTime() + 6 * 864e5);
  const f = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${f(a)} – ${f(b)}, ${b.getUTCFullYear()}`;
};
function lines(snap) {
  const L = [];
  if (snap.saved) L.push(['Saved', `${snap.saved.total}`, snap.saved.topics.length ? snap.saved.topics.join(' · ') : '']);
  if (snap.followed) L.push(['Followed', `${snap.followed.total}`, snap.followed.byType.map((x) => `${x.count} ${x.label}`).join(' · ')]);
  if (snap.posted) L.push(['Posted', `${snap.posted.posts}`, snap.posted.topics.join(' · ')]);
  if (snap.answered) L.push(['Answered', `${snap.answered.total}`, snap.answered.topics.length ? 'daily prompts in ' + snap.answered.topics.join(', ') : 'daily prompts']);
  if (snap.streaks) L.push(['Streak', `${snap.streaks.current}d`, `${snap.streaks.daysThisWeek} of 7 days checked in · best ${snap.streaks.best}d`]);
  if (snap.predictions) L.push(['Picks', `${snap.predictions.picks.length}`, snap.predictions.picks.length ? snap.predictions.picks.map((p) => `${p.topic}: ${p.result}`).join(' · ') : 'no picks this week']);
  return L.slice(0, 6);
}
async function cardPng(snap) {
  const sharp = require('sharp');
  const W = 1200, H = 630;
  const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><radialGradient id="g" cx="50%" cy="-10%" r="80%"><stop offset="0" stop-color="#2a2a31"/><stop offset="1" stop-color="#0f0f11"/></radialGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="28" fill="#17171a" stroke="#3d3d46" stroke-width="2"/>
    <rect x="80" y="86" width="56" height="56" rx="14" fill="#0a0a0c" stroke="#3d3d46"/>
    <path d="M98 100h22v6h-15v8h12v6h-12v12h-7z" fill="#ececee"/><rect x="98" y="134" width="22" height="3" rx="1.5" fill="#a9acc6"/>
  </svg>`);
  const text = (t, { size = 28, bold = false, color = '#ececee', width } = {}) => sharp({ text: { text: `<span foreground="${color}">${xml(t)}</span>`, fontfile: bold ? FONT_B : FONT, font: (bold ? 'DejaVu Sans Bold ' : 'DejaVu Sans ') + size, rgba: true, dpi: 72, width, wrap: 'word' } }).png().toBuffer();
  const layers = [
    { input: await text('FEEDESSA', { size: 22, bold: true, color: '#a1a3ae' }), top: 92, left: 156 },
    { input: await text('Your week in review', { size: 22, color: '#a9acc6' }), top: 118, left: 156 },
    { input: await text(`${snap.name} · @${snap.username}`, { size: 40, bold: true, width: 1000 }), top: 176, left: 80 },
    { input: await text(weekRange(snap.week), { size: 24, color: '#a1a3ae' }), top: 230, left: 80 },
  ];
  const L = lines(snap);
  let y = 272;
  for (const [label, big, sub] of L) {
    layers.push({ input: await text(label.toUpperCase(), { size: 18, bold: true, color: '#a1a3ae' }), top: y + 8, left: 80 });
    layers.push({ input: await text(big, { size: 30, bold: true }), top: y, left: 240 });
    if (sub) layers.push({ input: await text(sub.length > 70 ? sub.slice(0, 68) + '…' : sub, { size: 22, color: '#a1a3ae', width: 820 }), top: y + 6, left: 340 });
    y += 42;
  }
  if (!L.length) layers.push({ input: await text('A quiet week.', { size: 28, color: '#a1a3ae' }), top: 300, left: 80 });
  layers.push({ input: await text('Your Interests. Your Feed.', { size: 22, color: '#a9acc6' }), top: H - 86, left: 80 });
  layers.push({ input: await text('Powered by Eona OS', { size: 18, color: '#a1a3ae' }), top: H - 82, left: W - 300 });
  return sharp(bg).composite(layers).png({ compressionLevel: 9 }).toBuffer();
}

module.exports = { SECTIONS, resolveWeek, computeReview, isEmpty, publicSnapshot, newToken, cardPng, weekRange, lines };
