// Auth, "me" (interests / profile), Feed Control, notification prefs and the notifications inbox.
const bcrypt = require('bcryptjs');
const { db, nowIso, bad, wrap, publicUser, feedPrefs, notifPrefs, intParam } = require('../lib');

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const { limiter } = require('../ratelimit');
const { z, validate, id: idSchema } = require('../validate');
const conduct = require('../safety/conduct');
const { isDisposable } = require('../safety/disposable');
const names = require('../safety/names');
const passwords = require('../safety/passwords');
const sc = require('../safety/crypto');
// Signup form-token + timing check: on in production, opt-in elsewhere (SIGNUP_GUARD=1).
const signupGuard = () => (process.env.SIGNUP_GUARD ? process.env.SIGNUP_GUARD === '1' : process.env.NODE_ENV === 'production');
const MIN_FORM_MS = Number(process.env.SIGNUP_MIN_FORM_MS) || 2500;

// limit(max, windowMs[, { by, store }]) -> route middleware. Keyed per route pattern + IP (signed out) or
// user (signed in). Auth endpoints use the shared Postgres store in production (see ratelimit.js).
let limiterSeq = 0;
function limit(max, windowMs, { by, store } = {}) {
  const name = 'rl' + (++limiterSeq);
  return limiter({ name, max, windowMs, store, by: by || ((req) => (req.user ? 'u:' + req.user.id : 'ip:' + req.ip)) });
}
const byIp = (req) => 'ip:' + req.ip;

module.exports = (app) => {
  const auth = (req, res, next) => (req.user ? next() : bad(res, 'Please sign in.', 401));
  app.locals.auth = auth;
  app.locals.limit = limit;

  app.post('/api/auth/signup', limit(10, 60000, { by: byIp }), limit(50, 3600e3, { by: byIp }), wrap(async (req, res) => {
    const { username, email, password, displayName } = req.body || {};
    // Bot checks first: a hidden "website" field people never see, and a signed form token that must be
    // at least a couple of seconds old (bots submit instantly). Both explain themselves.
    if (typeof req.body.website === 'string' && req.body.website.trim()) return bad(res, 'This sign-up looked automated (a hidden field was filled in). If you’re a person, reload the page and try again.');
    if (signupGuard()) {
      const tok = sc.readToken(req.body.formToken, 'signup');
      if (!tok) return bad(res, 'Your sign-up form expired. Reload the page and try again.');
      if (Date.now() - tok.t < MIN_FORM_MS) return bad(res, 'That was faster than a person can type, so it looked automated. Wait a moment and try again.', 429);
    }
    if (typeof username !== 'string' || !USERNAME_RE.test(username)) return bad(res, 'Username must be 3–20 letters, numbers or underscores.');
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim()) || email.length > 200) return bad(res, 'Enter a valid email address.');
    if (isDisposable(email.trim())) return bad(res, 'Please use a permanent email address. Throwaway email services can’t be used, because they make fake accounts easy.');
    if (displayName !== undefined && displayName !== null && typeof displayName !== 'string') return bad(res, 'Display name must be text.');
    if (typeof password !== 'string' || password.length < 8) return bad(res, 'Password must be at least 8 characters.');
    if (password.length > 72) return bad(res, 'Password must be 72 characters or fewer.');
    if (req.body.acceptConduct !== true) return bad(res, 'Please read and agree to the Code of Conduct to create an account.');
    const dn = (typeof displayName === 'string' && displayName.trim()) || username;
    if (dn.length > 50) return bad(res, 'Display name is too long (50 max).');
    if (await db.get('SELECT 1 AS x FROM users WHERE lower(username) = lower(?)', [username])) return bad(res, 'That username is taken.', 409);
    if (await db.get('SELECT 1 AS x FROM users WHERE lower(email) = lower(?)', [email.trim()])) return bad(res, 'An account with that email already exists.', 409);
    const un = await names.checkUsername(db, username);
    if (!un.ok) return bad(res, un.reason);
    const dnc = await names.checkDisplayName(db, dn);
    if (!dnc.ok) return bad(res, dnc.reason);
    try { await passwords.checkNewPassword(password, [username, email.split('@')[0]]); } catch (e) { return bad(res, e.message); }
    // Invite gate: sign-up needs a valid, unused invite code while INVITE_ONLY is on (default).
    const inv = require('../invites/core');
    let inviteCodeId = null;
    if (inv.inviteOnly()) {
      const code = inv.normalizeCode(req.body.inviteCode);
      if (!code) return bad(res, 'Feedessa is invite only. Enter the invite code a member gave you, or join the waitlist.', 403);
      const row = await db.get('SELECT id, redeemed_at FROM invite_codes WHERE code = ?', [code]);
      if (!row) return bad(res, 'That invite code isn’t valid. Check it and try again, or join the waitlist.', 403);
      if (row.redeemed_at) return bad(res, 'That invite code has already been used. Ask for another one, or join the waitlist.', 403);
      inviteCodeId = row.id;
    }
    const hash = await bcrypt.hash(password, 11);
    let id;
    try {
      id = await db.insert('INSERT INTO users (username, email, password_hash, display_name, conduct_version, conduct_accepted_at) VALUES (?,?,?,?,?,?)', [username, email.trim(), hash, dn, conduct.VERSION, nowIso()]);
    } catch (e) {
      if (e.code === '23505') return bad(res, 'That username or email is already registered.', 409);
      throw e;
    }
    if (dnc.flag) await require('../safety/moderation').flag({ targetType: 'user', targetId: id, targetUserId: id, category: 'impersonation', details: dnc.flag });
    await require('../share').attribute(req, res, id); // credit the ?ref= link that brought this person, if any
    try { await require('../invites/core').onSignedUp(id, username, inviteCodeId); } // founding-member number, starter codes, mark the invite code used
    catch (e) { if (e.status === 403) return bad(res, e.message, 403); throw e; }
    await app.locals.finishSignIn(req, res, { id }, 'signup');
    const su = publicUser(await db.get('SELECT * FROM users WHERE id = ?', [id]));
    await require('../profilekit/avatars').attachAvatars([su]);
    res.json({ user: su, onboarded: false });
  }));

  const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 11);
  app.post('/api/auth/signin', limit(10, 60000, { by: byIp }), limit(30, 600000, { by: byIp }), wrap(async (req, res) => {
    const { identifier, password } = req.body || {};
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier || !password) return bad(res, 'Enter your username or email and password.');
    if (identifier.length > 200) return bad(res, 'Incorrect username/email or password.', 401);
    const id = identifier.trim();
    const u = await db.get('SELECT * FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)', [id, id]);
    const ok = await bcrypt.compare(password.slice(0, 200), u ? u.password_hash : DUMMY_HASH);
    if (!u || !ok) return bad(res, 'Incorrect username/email or password.', 401);
    if (await app.locals.needsSecondStep(u)) {
      app.locals.beginSecondStep(res, u);
      const hasPasskey = !!(await db.get('SELECT 1 AS x FROM passkeys WHERE user_id = ?', [u.id]));
      return res.json({ mfaRequired: true, methods: ['totp', 'recovery', ...(hasPasskey ? ['passkey'] : [])] });
    }
    await app.locals.finishSignIn(req, res, u, 'password');
    const pu = publicUser(u);
    await require('../profilekit/avatars').attachAvatars([pu]);
    res.json({ user: pu, onboarded: !!u.onboarded });
  }));

  app.post('/api/auth/signout', wrap(async (req, res) => { await app.locals.endSession(req, res); res.json({ ok: true }); }));

  // ---------- me ----------
  const catRows = () => db.all("SELECT id, slug, name FROM interests WHERE kind='category' ORDER BY id");
  async function mePayload(u) {
    const counts = Object.fromEntries((await db.all('SELECT target_type AS t, COUNT(*) AS n FROM follows WHERE user_id = ? GROUP BY target_type', [u.id])).map((r) => [r.t, r.n]));
    const pu = publicUser(u);
    await require('../profilekit/avatars').attachAvatars([pu]);
    return {
      user: pu,
      onboarded: !!u.onboarded,
      interests: await db.all('SELECT i.id, i.slug, i.name FROM user_interests ui JOIN interests i ON i.id = ui.interest_id WHERE ui.user_id = ? ORDER BY i.id', [u.id]),
      postsIn: await db.all('SELECT i.id, i.slug, i.name FROM creator_categories cc JOIN interests i ON i.id = cc.interest_id WHERE cc.user_id = ? ORDER BY i.id', [u.id]),
      followCounts: Object.entries(counts).map(([type, n]) => ({ type, n })),
      unread: (await db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', [u.id])).n,
      followers: (await db.get("SELECT COUNT(*) AS n FROM follows WHERE target_type='user' AND target_id = ?", [u.id])).n,
      conduct: { version: conduct.VERSION, acceptedVersion: u.conduct_version || null, needsAccept: u.conduct_version !== conduct.VERSION },
      safety: { role: u.role || 'user', standing: u.standing || 'good', suspendedUntil: u.suspended_until || null, twoStep: !!u.totp_enabled_at,
        unread: (await db.get('SELECT COUNT(*) AS n FROM safety_notices WHERE user_id = ? AND read_at IS NULL', [u.id])).n },
      isAdmin: u.role === 'admin' || undefined,
      profile: await require('../profilekit').profileExtras(u.id),
    };
  }
  app.get('/api/me', auth, wrap(async (req, res) => res.json(await mePayload(req.user))));

  const validCats = async (arr) => {
    if (!Array.isArray(arr) || arr.length > 50) return null;
    const valid = new Set((await catRows()).map((c) => c.id));
    const out = [...new Set(arr.map(Number))];
    return out.every((id) => valid.has(id)) ? out : null;
  };
  app.put('/api/me', auth, wrap(async (req, res) => {
    const { displayName, bio, interests, postsIn, onboarded, accountType } = req.body || {};
    const uid = req.user.id;
    try {
      const ints = interests !== undefined ? await validCats(interests) : undefined;
      const posts = postsIn !== undefined ? await validCats(postsIn) : undefined;
      if (interests !== undefined && !ints) throw new Error('Unknown interest category.');
      if (postsIn !== undefined && !posts) throw new Error('Unknown category.');
      if (displayName !== undefined && (typeof displayName !== 'string' || !displayName.trim() || displayName.length > 50)) throw new Error('Display name must be 1–50 characters.');
      if (bio !== undefined && (typeof bio !== 'string' || bio.length > 160)) throw new Error('Bio must be 160 characters or fewer.');
      if (displayName !== undefined && displayName.trim() !== req.user.display_name) {
        const chk = await names.checkDisplayName(db, displayName.trim(), { selfId: uid });
        if (!chk.ok) throw new Error(chk.reason);
        if (chk.flag) req.nameFlag = chk.flag;
      }
      if (accountType !== undefined && !['person', 'publisher'].includes(accountType)) throw new Error('Invalid account type.');
      await db.tx(async (t) => {
        if (displayName !== undefined) await t.run('UPDATE users SET display_name = ? WHERE id = ?', [displayName.trim(), uid]);
        if (bio !== undefined) await t.run('UPDATE users SET bio = ? WHERE id = ?', [bio.trim(), uid]);
        if (accountType !== undefined) await t.run('UPDATE users SET account_type = ? WHERE id = ?', [accountType, uid]);
        if (ints) { await t.run('DELETE FROM user_interests WHERE user_id = ?', [uid]); for (const id of ints) await t.run('INSERT INTO user_interests (user_id, interest_id) VALUES (?,?)', [uid, id]); }
        if (posts) { await t.run('DELETE FROM creator_categories WHERE user_id = ?', [uid]); for (const id of posts) await t.run('INSERT INTO creator_categories (user_id, interest_id) VALUES (?,?)', [uid, id]); }
        if (onboarded !== undefined) await t.run('UPDATE users SET onboarded = ? WHERE id = ?', [!!onboarded, uid]);
      });
    } catch (e) { if (e.code) throw e; return bad(res, e.message); }
    if (req.nameFlag) await require('../safety/moderation').flag({ targetType: 'user', targetId: uid, targetUserId: uid, category: 'impersonation', details: req.nameFlag });
    res.json(await mePayload(await db.get('SELECT * FROM users WHERE id = ?', [uid])));
  }));

  // ---------- Feed Control (every control is owned and visible) ----------
  async function controlPayload(uid) {
    const p = await feedPrefs(uid);
    const n = await notifPrefs(uid);
    const hidden = await db.all(`SELECT h.target_type AS type, h.target_id AS id,
        (SELECT name FROM interests WHERE id = h.target_id) AS name,
        (SELECT c.name FROM interests s JOIN interests c ON c.id = s.parent_id WHERE s.id = h.target_id AND h.target_type='subject') AS "categoryName"
      FROM hidden_topics h WHERE h.user_id = ? ORDER BY h.created_at DESC`, [uid]);
    return {
      interests: await db.all('SELECT i.id, i.slug, i.name FROM user_interests ui JOIN interests i ON i.id = ui.interest_id WHERE ui.user_id = ? ORDER BY i.id', [uid]),
      categories: await catRows(),
      hidden,
      types: { text: p.show_text, image: p.show_image, video: p.show_video, link: p.show_link },
      sources: { own: p.src_own, users: p.src_users, subjects: p.src_subjects, communities: p.src_communities, categories: p.src_categories, centers: p.src_centers, feeds: p.src_sources !== false },
      followedSources: await db.all("SELECT s.id, s.name, s.kind FROM follows f JOIN sources s ON s.id = f.target_id WHERE f.user_id = ? AND f.target_type = 'source' ORDER BY lower(s.name)", [uid]),
      recordSearches: !!p.record_searches,
      searches: await db.all('SELECT id, query, count, last_at AS "lastAt" FROM search_queries WHERE user_id = ? ORDER BY last_at DESC LIMIT 50', [uid]),
      notifications: { like: n.on_like, comment: n.on_comment, follow: n.on_follow, nearby: !!n.on_nearby },
    };
  }
  app.get('/api/control', auth, wrap(async (req, res) => res.json(await controlPayload(req.user.id))));
  app.put('/api/control', auth, wrap(async (req, res) => {
    const { types, sources, notifications } = req.body && typeof req.body === 'object' ? req.body : {};
    const uid = req.user.id;
    await feedPrefs(uid); await notifPrefs(uid);
    const sets = [];
    const add = (table, obj, allowed) => { if (obj && typeof obj === 'object') for (const [k, col] of Object.entries(allowed)) if (k in obj) sets.push([table, col, !!obj[k]]); };
    add('feed_prefs', types, { text: 'show_text', image: 'show_image', video: 'show_video', link: 'show_link' });
    add('feed_prefs', sources, { own: 'src_own', users: 'src_users', subjects: 'src_subjects', communities: 'src_communities', categories: 'src_categories', centers: 'src_centers', feeds: 'src_sources' });
    if (req.body && 'recordSearches' in req.body) await db.run('UPDATE feed_prefs SET record_searches = ? WHERE user_id = ?', [!!req.body.recordSearches, uid]);
    add('notification_prefs', notifications, { like: 'on_like', comment: 'on_comment', follow: 'on_follow', nearby: 'on_nearby' });
    await db.tx(async (t) => { for (const [table, col, v] of sets) await t.run(`UPDATE ${table} SET ${col} = ? WHERE user_id = ?`, [v, uid]); }); // table/col come from the fixed allow-lists above
    res.json(await controlPayload(uid));
  }));
  app.post('/api/control/hide', auth, wrap(async (req, res) => {
    const { type, id } = req.body || {};
    if (!['subject', 'category'].includes(type) || !Number.isInteger(id)) return bad(res, 'Invalid topic.');
    if (!(await db.get('SELECT 1 AS x FROM interests WHERE id = ? AND kind = ?', [id, type]))) return bad(res, 'That topic does not exist.', 404);
    await db.run('INSERT OR IGNORE INTO hidden_topics (user_id, target_type, target_id) VALUES (?,?,?)', [req.user.id, type, id]);
    res.json(await controlPayload(req.user.id));
  }));
  app.delete('/api/control/hide', auth, wrap(async (req, res) => {
    const { type, id } = req.body || {};
    if (!['subject', 'category'].includes(type) || !Number.isInteger(id)) return bad(res, 'Invalid topic.');
    await db.run('DELETE FROM hidden_topics WHERE user_id=? AND target_type=? AND target_id=?', [req.user.id, String(type), intParam(id)]);
    res.json(await controlPayload(req.user.id));
  }));
  // Reset personalization. scope: 'controls' (prefs+hidden topics+dismissed Becka tips) | 'interests' | 'all' (also all follows)
  app.post('/api/control/reset', auth, wrap(async (req, res) => {
    const scope = req.body?.scope;
    const uid = req.user.id;
    if (!['controls', 'interests', 'all'].includes(scope)) return bad(res, 'Choose what to reset.');
    await db.tx(async (t) => {
      if (scope === 'controls' || scope === 'all') for (const tb of ['hidden_topics', 'feed_prefs', 'notification_prefs', 'becka_dismissals', 'search_queries', 'becka_hidden_signals', 'helper_prefs', 'push_subscriptions']) await t.run(`DELETE FROM ${tb} WHERE user_id = ?`, [uid]);
      if (scope === 'interests' || scope === 'all') await t.run('DELETE FROM user_interests WHERE user_id = ?', [uid]);
      if (scope === 'all') await t.run('DELETE FROM follows WHERE user_id = ?', [uid]);
      await t.run('DELETE FROM becka_cache WHERE user_id = ?', [uid]); // the Becka badge count must not outlive a reset
    });
    res.json({ ok: true, ...(await controlPayload(uid)) });
  }));

  // ---------- notifications ----------
  // Newest first, keyset-paged with ?before=<notification id>.
  app.get('/api/notifications', auth, validate({ query: z.looseObject({ before: z.union([z.literal(''), idSchema]).optional() }) }), wrap(async (req, res) => {
    const before = req.valid.query.before || 2147483647;
    const rows = await db.all(`SELECT n.id, n.type, n.post_id, n.created_at, n.read_at, n.detail, n.actor_id, u.username, u.display_name, ${require('../profilekit/avatars').avatarCols('u')},
        (SELECT substr(body,1,80) FROM posts WHERE id = n.post_id) AS snippet
      FROM notifications n JOIN users u ON u.id = n.actor_id WHERE n.user_id = ? AND n.id < ? ORDER BY n.id DESC LIMIT 51`, [req.user.id, before]);
    const page = rows.slice(0, 50);
    res.json({ notifications: page.map((r) => ({ id: r.id, type: r.type, postId: r.post_id, createdAt: r.created_at, read: !!r.read_at, actor: { id: r.actor_id, username: r.username, displayName: r.display_name, avatar: require('../profilekit/avatars').avatarOf(r, { id: r.actor_id }) }, snippet: r.snippet, detail: r.detail || null })), next: rows.length > 50 ? page[page.length - 1].id : null });
  }));
  app.post('/api/notifications/read', auth, wrap(async (req, res) => {
    await db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [nowIso(), req.user.id]);
    res.json({ ok: true });
  }));

  // Private search history (only ever returned to the signed-in owner)
  app.get('/api/searches', auth, wrap(async (req, res) => {
    const rows = await db.all('SELECT id, query, count, last_at AS "lastAt" FROM search_queries WHERE user_id = ? ORDER BY last_at DESC LIMIT 50', [req.user.id]);
    const p = await feedPrefs(req.user.id);
    res.json({ searches: rows, recordSearches: !!p.record_searches });
  }));
  app.delete('/api/searches/:id', auth, wrap(async (req, res) => {
    const r = await db.run('DELETE FROM search_queries WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    if (!r.changes) return bad(res, 'Search not found.', 404);
    res.json({ ok: true });
  }));
  app.delete('/api/searches', auth, wrap(async (req, res) => {
    await db.run('DELETE FROM search_queries WHERE user_id = ?', [req.user.id]);
    res.json({ ok: true });
  }));
};

