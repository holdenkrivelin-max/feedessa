// Daily habits, mounted by src/app.js:
//   GET  /api/daily/brief          "Since you were last here" + streak + today's prompt + Sunday review nudge
//   POST /api/daily/tz             store the browser's time zone
//   GET  /api/daily/streaks        personal streak + chat streaks
//   GET  /api/prompts/:slug        today's prompt for a topic + answers (people you follow first, then everyone)
//   POST /api/prompts/:slug/answers, DELETE /api/prompts/answers/:id, POST /api/prompts/answers/:id/report
//   GET  /api/predictions/daily    live daily standings + how your picks are doing
//   GET/PUT /api/daily/nearby, POST /api/daily/location, push subscribe/unsubscribe
//   GET  /api/daily/week, POST/DELETE /api/daily/week/share, GET /api/daily/week/image
//   GET  /w/:token, /w/:token.png  public week-in-review permalink (only what the person chose to share)
const { db, bad, wrap, intParam, notifPrefs } = require('../lib');
const guard = require('../safety/guard');
const conduct = require('../safety/conduct');
const log = require('../log');
const core = require('./core');
const { touchVisit, buildBrief, MAX_LOOKBACK_DAYS } = require('./brief');
const { promptFor } = require('./prompts');
const { dailyStandings } = require('./standings');
const nearby = require('./nearby');
const push = require('./push');
const review = require('./review');

const catBySlug = (slug) => db.get("SELECT id, slug, name FROM interests WHERE kind = 'category' AND slug = ?", [String(slug || '')]);
const cleanAnswer = (s) => (typeof s === 'string' ? s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+/g, ' ').trim() : '');
const userShape = (r) => ({ id: r.user_id, username: r.username, displayName: r.display_name, accountType: r.account_type });

async function todayPrompt(cat) {
  const day = core.etDay();
  const p = promptFor(cat.slug, day);
  return p ? { key: p.key, text: p.text, day, category: { id: cat.id, slug: cat.slug, name: cat.name } } : null;
}

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;

  // ---------- brief ----------
  app.get('/api/daily/brief', auth, wrap(async (req, res) => {
    const me = req.user.id;
    if (typeof req.query.tz === 'string') await core.setTz(me, req.query.tz);
    const tz = await core.userTz(me);
    const v = await touchVisit(me, tz);
    await core.checkIn(me, tz); // opening the brief is the daily check-in
    const floor = new Date(Date.now() - MAX_LOOKBACK_DAYS * 864e5);
    const joined = new Date(req.user.created_at);
    let since = v.visit_since ? new Date(v.visit_since) : new Date(Math.max(joined.getTime(), Date.now() - 864e5));
    if (since < floor) since = floor;
    const [brief, streak] = await Promise.all([buildBrief(me, since.toISOString()), core.personalStreak(me, tz)]);
    // Today's prompt for the person's first interest (their own choice, in their own order).
    const pick = await db.get(`SELECT i.id, i.slug, i.name FROM user_interests ui JOIN interests i ON i.id = ui.interest_id WHERE ui.user_id = ? ORDER BY i.id LIMIT 1`, [me]);
    const prompt = pick ? await todayPrompt(pick) : null;
    if (prompt) prompt.answered = !!(await db.get('SELECT 1 AS x FROM prompt_answers WHERE user_id = ? AND category_id = ? AND day = ?', [me, pick.id, prompt.day]));
    const weekday = core.weekdayIn(tz);
    res.json({
      since: since.toISOString(), firstVisit: !v.visit_since, now: new Date().toISOString(), tz,
      day: core.localDay(tz), weekday,
      ...brief, streak, prompt,
      weekReview: { ready: weekday === 'Sunday', href: '#/week' },
    });
  }));
  app.post('/api/daily/tz', auth, wrap(async (req, res) => {
    if (!(await core.setTz(req.user.id, req.body.tz))) return bad(res, 'Unknown time zone.');
    res.json({ ok: true, tz: req.body.tz });
  }));

  // ---------- streaks ----------
  app.get('/api/daily/streaks', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const tz = await core.userTz(me);
    const [personal, chats] = await Promise.all([core.personalStreak(me, tz), core.conversationStreaks(me, tz)]);
    res.json({ tz, personal, conversations: Object.fromEntries([...chats].map(([id, s]) => [id, s])) });
  }));

  // ---------- today's prompt ----------
  async function answersFor(cat, day, me) {
    const rows = await db.all(`SELECT a.id, a.body, a.created_at, a.user_id, u.username, u.display_name, u.account_type,
        EXISTS (SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type = 'user' AND f.target_id = a.user_id) AS followed
      FROM prompt_answers a JOIN users u ON u.id = a.user_id
      WHERE a.category_id = @cat AND a.day = CAST(@day AS date)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = @me AND b.blocked_id = a.user_id) OR (b.blocker_id = a.user_id AND b.blocked_id = @me))
        AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.reporter_id = @me AND (r.prompt_answer_id = a.id OR (r.target_type = 'answer' AND r.target_id = a.id)))
        AND (a.user_id = @me OR (u.standing <> 'banned' AND NOT EXISTS (SELECT 1 FROM user_mutes m WHERE m.user_id = @me AND m.muted_id = a.user_id)))
      ORDER BY a.id DESC LIMIT 200`, { me, cat: cat.id, day });
    const shape = (r) => ({ id: r.id, body: r.body, createdAt: r.created_at, user: userShape(r), own: r.user_id === me, followed: !!r.followed });
    const shaped = rows.map(shape);
    await require('../profilekit/avatars').attachAvatars(shaped.map((a) => a.user));
    const byId = new Map(shaped.map((a) => [a.id, a]));
    const pick = (r) => byId.get(r.id);
    return {
      mine: rows.filter((r) => r.user_id === me).map(pick)[0] || null,
      followed: rows.filter((r) => r.user_id !== me && r.followed).map(pick),
      everyone: rows.filter((r) => r.user_id !== me && !r.followed).map(pick),
      total: rows.length,
    };
  }
  app.get('/api/prompts/:slug', auth, wrap(async (req, res) => {
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such topic.', 404);
    const prompt = await todayPrompt(cat);
    res.json({ prompt, ...(await answersFor(cat, prompt.day, req.user.id)) });
  }));
  app.post('/api/prompts/:slug/answers', auth, limit(10, 60000), limit(40, 86400e3), wrap(async (req, res) => {
    const me = req.user.id;
    const cat = await catBySlug(req.params.slug);
    if (!cat) return bad(res, 'No such topic.', 404);
    const body = cleanAnswer(req.body.body);
    if (!body) return bad(res, 'Write an answer first.');
    if (body.length > 500) return bad(res, 'Keep it under 500 characters.');
    const prompt = await todayPrompt(cat);
    if (req.body.key !== undefined && req.body.key !== prompt.key) return bad(res, 'That prompt has ended. Here is today’s.', 409);
    try { await guard.checkContent(req.user, { kind: 'answer', text: body }); } catch (e) { return guard.answer(res, e); } // scams, spam floods (Code of Conduct)
    // One answer per person per topic per day; answering again edits it.
    await db.run(`INSERT INTO prompt_answers (category_id, day, prompt_key, user_id, body) VALUES (@cat, CAST(@day AS date), @key, @me, @body)
      ON CONFLICT (user_id, category_id, day) DO UPDATE SET body = EXCLUDED.body`, { cat: cat.id, day: prompt.day, key: prompt.key, me, body });
    await guard.record(req.user, { kind: 'answer', text: body });
    res.json({ ok: true, prompt, ...(await answersFor(cat, prompt.day, me)) });
  }));
  app.delete('/api/prompts/answers/:id', auth, wrap(async (req, res) => {
    const r = await db.run('DELETE FROM prompt_answers WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    if (!r.changes) return bad(res, 'Answer not found.', 404);
    res.json({ ok: true });
  }));
  app.post('/api/prompts/answers/:id/report', auth, limit(10, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const a = await db.get('SELECT id, user_id, body FROM prompt_answers WHERE id = ?', [intParam(req.params.id)]);
    if (!a) return bad(res, 'Answer not found.', 404);
    if (a.user_id === me) return bad(res, 'You can delete your own answer instead.');
    const reason = cleanAnswer(req.body.reason).slice(0, 500) || 'Reported from a daily prompt';
    if (await db.get("SELECT 1 AS x FROM reports WHERE reporter_id = ? AND (prompt_answer_id = ? OR (target_type = 'answer' AND target_id = ?))", [me, a.id, a.id])) return res.json({ ok: true, already: true });
    // Same shape as /api/reports so it lands in the moderation queue (target + Code of Conduct category).
    const category = conduct.REASON_KEYS.includes(req.body.category) ? req.body.category : 'other';
    await db.run('INSERT INTO reports (reporter_id, target_user_id, message_body, reason, prompt_answer_id, target_type, target_id, category, details) VALUES (?,?,?,?,?,?,?,?,?)', [me, a.user_id, a.body.slice(0, 2000), reason, a.id, 'answer', a.id, category, reason]);
    res.json({ ok: true });
  }));

  // ---------- live predictions ----------
  app.get('/api/predictions/daily', auth, wrap(async (req, res) => res.json(await dailyStandings(req.user.id))));

  // ---------- near you (Beck) ----------
  async function nearbyState(me) {
    const [np, hp, subs] = await Promise.all([
      notifPrefs(me),
      db.get('SELECT city, city_lat, city_lng FROM helper_prefs WHERE user_id = ?', [me]),
      db.get('SELECT COUNT(*)::int AS n FROM push_subscriptions WHERE user_id = ?', [me]),
    ]);
    return {
      on: !!np.on_nearby, radiusKm: nearby.RADIUS_KM(),
      location: hp && hp.city_lat !== null ? { name: hp.city, lat: hp.city_lat, lng: hp.city_lng } : null,
      push: { available: push.enabled(), publicKey: push.publicKey(), devices: subs.n },
    };
  }
  app.get('/api/daily/nearby', auth, wrap(async (req, res) => res.json(await nearbyState(req.user.id))));
  app.put('/api/daily/nearby', auth, wrap(async (req, res) => {
    const me = req.user.id;
    if (typeof req.body.on !== 'boolean') return bad(res, 'Say on or off.');
    await notifPrefs(me);
    await db.run('UPDATE notification_prefs SET on_nearby = ? WHERE user_id = ?', [req.body.on, me]);
    if (!req.body.on) await db.run('DELETE FROM push_subscriptions WHERE user_id = ?', [me]);
    res.json(await nearbyState(me));
  }));
  // Save where "near you" means: device coordinates the person shares, or a city name (Beck's geocoder,
  // which uses cached results first). Nothing is guessed: if the city can't be found, we say so.
  app.post('/api/daily/location', auth, limit(20, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const lat = Number(req.body.lat); const lng = Number(req.body.lng);
    let loc = null;
    if (req.body.lat !== undefined && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      const label = cleanAnswer(req.body.label).slice(0, 80) || 'Near me';
      loc = { name: label, lat: Math.round(lat * 1000) / 1000, lng: Math.round(lng * 1000) / 1000 }; // ~100 m: enough for a 25 km radius
    } else if (typeof req.body.city === 'string' && cleanAnswer(req.body.city).length >= 2) {
      const g = await require('../places').geocode(cleanAnswer(req.body.city).slice(0, 120)).catch(() => null);
      if (!g) return bad(res, 'Couldn’t find that place right now. Try “Use my location” instead, or a nearby big city.', 404);
      loc = { name: g.name, lat: g.lat, lng: g.lng };
    } else return bad(res, 'Share your location or type a city.');
    await db.run(`INSERT INTO helper_prefs (user_id, city, city_lat, city_lng) VALUES (?,?,?,?)
      ON CONFLICT (user_id) DO UPDATE SET city = EXCLUDED.city, city_lat = EXCLUDED.city_lat, city_lng = EXCLUDED.city_lng, updated_at = to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`, [me, loc.name, loc.lat, loc.lng]);
    res.json(await nearbyState(me));
  }));
  app.post('/api/push/subscribe', auth, limit(10, 60000), wrap(async (req, res) => {
    if (!push.enabled()) return bad(res, 'Push notifications are not set up on this server.', 409);
    const s = push.validSubscription(req.body.subscription);
    if (!s) return bad(res, 'Invalid subscription.');
    await db.run(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?,?,?,?)
      ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, fail_count = 0`, [req.user.id, s.endpoint, s.p256dh, s.auth]);
    res.json(await nearbyState(req.user.id));
  }));
  app.delete('/api/push/subscribe', auth, wrap(async (req, res) => {
    const ep = req.body && typeof req.body.endpoint === 'string' ? req.body.endpoint : null;
    if (ep) await db.run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [req.user.id, ep]);
    else await db.run('DELETE FROM push_subscriptions WHERE user_id = ?', [req.user.id]);
    res.json(await nearbyState(req.user.id));
  }));

  // ---------- week in review ----------
  const shareRow = (me, week) => db.get('SELECT token, is_public, sections, updated_at FROM week_reviews WHERE user_id = ? AND week_start = ?', [me, week]);
  app.get('/api/daily/week', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const w = await review.resolveWeek(req.query.week);
    if (!w) return bad(res, 'Pick a week.');
    const r = await review.computeReview(me, w.week);
    const sh = await shareRow(me, w.week);
    res.json({ ...r, empty: review.isEmpty(r), weeks: { current: w.current, previous: w.previous }, inProgress: w.week === w.current,
      share: sh && sh.is_public ? { url: `/w/${sh.token}`, sections: sh.sections, updatedAt: sh.updated_at } : null, sectionKeys: review.SECTIONS });
  }));
  app.post('/api/daily/week/share', auth, limit(20, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const w = await review.resolveWeek(req.body.week);
    if (!w) return bad(res, 'Pick a week.');
    const sec = req.body.sections && typeof req.body.sections === 'object' ? req.body.sections : {};
    const sections = Object.fromEntries(review.SECTIONS.map((k) => [k, sec[k] === true]));
    if (!Object.values(sections).some(Boolean)) return bad(res, 'Choose at least one thing to share.');
    const r = await review.computeReview(me, w.week);
    const snap = review.publicSnapshot(r, req.user, sections);
    const token = review.newToken();
    const row = await db.get(`INSERT INTO week_reviews (user_id, week_start, token, is_public, sections, snapshot) VALUES (?, ?, ?, true, ?::jsonb, ?::jsonb)
      ON CONFLICT (user_id, week_start) DO UPDATE SET is_public = true, sections = EXCLUDED.sections, snapshot = EXCLUDED.snapshot, updated_at = now()
      RETURNING token`, [me, w.week, token, JSON.stringify(sections), JSON.stringify(snap)]);
    res.json({ ok: true, url: `/w/${row.token}`, sections });
  }));
  app.delete('/api/daily/week/share', auth, wrap(async (req, res) => {
    const w = await review.resolveWeek(req.body.week);
    if (!w) return bad(res, 'Pick a week.');
    // Stop sharing: the old link dies for good (a later share gets a new token).
    await db.run('DELETE FROM week_reviews WHERE user_id = ? AND week_start = ?', [req.user.id, w.week]);
    res.json({ ok: true });
  }));
  // Your own card as an image (private: only the sections you ask for, for you to save or send yourself).
  app.get('/api/daily/week/image', auth, limit(20, 60000), wrap(async (req, res) => {
    const w = await review.resolveWeek(req.query.week);
    if (!w) return bad(res, 'Pick a week.');
    const want = String(req.query.sections || review.SECTIONS.join(',')).split(',');
    const sections = Object.fromEntries(review.SECTIONS.map((k) => [k, want.includes(k)]));
    const snap = review.publicSnapshot(await review.computeReview(req.user.id, w.week), req.user, sections);
    const png = await review.cardPng(snap);
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'Content-Disposition': `inline; filename="feedessa-week-${w.week}.png"` });
    res.send(png);
  }));

  // ---------- public permalink ----------
  const { page, publicOrigin, esc } = require('../permalink');
  const TOKEN_RE = /^[A-Za-z0-9_-]{16}$/;
  const pngCache = new Map();
  app.get('/w/:token.png', wrap(async (req, res) => {
    const t = String(req.params.token);
    const row = TOKEN_RE.test(t) ? await db.get('SELECT snapshot, updated_at FROM week_reviews WHERE token = ? AND is_public', [t]) : null;
    if (!row) return res.status(404).type('text').send('Not found');
    const key = t + ':' + new Date(row.updated_at).getTime();
    let png = pngCache.get(key);
    if (!png) { png = await review.cardPng(row.snapshot); if (pngCache.size > 50) pngCache.clear(); pngCache.set(key, png); }
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    res.send(png);
  }));
  app.get('/w/:token', wrap(async (req, res) => {
    const t = String(req.params.token);
    const row = TOKEN_RE.test(t) ? await db.get('SELECT snapshot FROM week_reviews WHERE token = ? AND is_public', [t]) : null;
    const origin = publicOrigin(req);
    if (!row) {
      return page({ status: 404, title: 'This week in review isn’t available — Feedessa', canonical: `${origin}${req.path}`,
        body: `<p class="kicker">Week in review</p><h1>This card isn’t available</h1><p class="muted">Its owner may have stopped sharing it.</p>
          <p class="permalink-cta"><a class="btn accent" href="/">Go to Feedessa</a></p>` })(req, res);
    }
    const s = row.snapshot;
    const range = review.weekRange(s.week);
    const rows = review.lines(s).map(([label, big, sub]) => `<div class="wr-row"><span class="wr-l">${esc(label)}</span><b class="wr-n">${esc(big)}</b><span class="wr-s">${esc(sub)}</span></div>`).join('');
    return page({
      title: `${s.name}’s week on Feedessa (${range})`,
      description: `${s.name} (@${s.username}) shared their week in review. Your Interests. Your Feed.`,
      canonical: `${origin}/w/${t}`, image: `${origin}/w/${t}.png`, large: true,
      body: `<p class="kicker">Week in review · ${esc(range)}</p>
        <h1>${esc(s.name)}’s week</h1>
        <p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card wr-card">${rows || '<p class="muted">A quiet week.</p>'}</div>
        <p class="small muted">Shared by @${esc(s.username)}. Only what they chose to share is shown.</p>
        <p class="permalink-cta"><a class="btn accent block" href="/#/auth">Join Feedessa</a></p>`,
    })(req, res);
  }));
};
module.exports.onNewPost = nearby.onNewPost;
