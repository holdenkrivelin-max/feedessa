// Invite codes, waitlist and founding members: HTTP routes.
//
//   GET  /api/invites                 my codes (unused / sent / redeemed by @user), how many are left, earned-code progress
//   POST /api/invites/:id/sent        I copied or shared this code (marks it "sent")
//   GET  /api/invites/status          public: is sign-up invite only?  (the landing page and sign-up form ask)
//   POST /api/waitlist                join the waitlist (email + username)  -> private status link
//   GET  /api/waitlist/status?t=      my position, or my code once released
//   GET  /api/admin/waitlist          admin: the line
//   POST /api/admin/waitlist/release  admin: release the next N, or specific people
//   POST /api/admin/invites/grant     admin: give N codes to a member
//   GET  /join/:code                  public preview page for an invite link, with its card
const crypto = require('crypto');
const { db, bad, wrap } = require('../lib');
const { isDisposable } = require('../safety/disposable');
const names = require('../safety/names');
const core = require('./core');
const { page, publicOrigin, esc } = require('../permalink');

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;
  const byIp = (req) => 'ip:' + req.ip;
  const admin = (req, res, next) => (!req.user ? bad(res, 'Please sign in.', 401) : !core.isAdmin(req.user) ? bad(res, 'Only Feedessa moderators can see this.', 403) : next());
  const origin = (req) => publicOrigin(req);

  app.get('/api/invites/status', (req, res) => res.json({ inviteOnly: core.inviteOnly() }));

  // ---------- my invites ----------
  async function myInvites(req) {
    const me = req.user.id;
    await core.ensureStarterCodes(me);
    await core.settleRewards(me);
    const rows = await db.all(`SELECT c.id, c.code, c.source, c.sent_at, c.redeemed_at, u.username AS redeemed_by
      FROM invite_codes c LEFT JOIN users u ON u.id = c.redeemed_by WHERE c.owner_id = ? ORDER BY c.id`, [me]);
    const codes = rows.map((c) => ({
      id: c.id, code: core.prettyCode(c.code), source: c.source,
      status: c.redeemed_at ? 'redeemed' : c.sent_at ? 'sent' : 'unused',
      redeemedBy: c.redeemed_by || null,
      url: `${origin(req)}/join/${core.prettyCode(c.code)}`,
    }));
    const available = codes.filter((c) => c.status !== 'redeemed').length;
    // People I invited and whether they have earned me a code yet.
    const invited = await db.all(`SELECT u.username, u.created_at, (r.invitee_id IS NOT NULL) AS rewarded,
        (SELECT COUNT(*)::int FROM (
            SELECT (k.created_at::timestamptz AT TIME ZONE 'UTC')::date AS d FROM posts k WHERE k.user_id = u.id
            UNION SELECT ck.day FROM user_checkins ck WHERE ck.user_id = u.id) x
          WHERE x.d >= (u.created_at::timestamptz AT TIME ZONE 'UTC')::date AND x.d < (u.created_at::timestamptz AT TIME ZONE 'UTC')::date + ?::int) AS active_days
      FROM invite_codes c JOIN users u ON u.id = c.redeemed_by LEFT JOIN invite_rewards r ON r.invitee_id = u.id
      WHERE c.owner_id = ? ORDER BY c.redeemed_at`, [core.ACTIVE_WINDOW_DAYS, me]);
    return {
      inviteOnly: core.inviteOnly(),
      unlimited: core.isAdmin(req.user),
      available,
      codes,
      invited: invited.map((i) => ({ username: i.username, activeDays: Math.min(i.active_days, core.ACTIVE_DAYS_NEEDED), rewarded: !!i.rewarded })),
      earnRule: { days: core.ACTIVE_DAYS_NEEDED, window: core.ACTIVE_WINDOW_DAYS },
      waitlistUrl: `${origin(req)}/waitlist?ref=${encodeURIComponent(req.user.username)}`,
    };
  }
  app.get('/api/invites', auth, wrap(async (req, res) => res.json(await myInvites(req))));

  app.post('/api/invites/:id/sent', auth, wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return bad(res, 'No such code.', 404);
    await db.run('UPDATE invite_codes SET sent_at = COALESCE(sent_at, now()) WHERE id = ? AND owner_id = ?', [id, req.user.id]);
    res.json({ ok: true });
  }));

  // Admin: mint codes. Body { count, username? }. Without username the codes are the admin's own.
  app.post('/api/admin/invites/grant', admin, wrap(async (req, res) => {
    const count = Math.max(1, Math.min(50, Number(req.body && req.body.count) || 1));
    let owner = req.user.id;
    if (req.body && typeof req.body.username === 'string' && req.body.username.trim()) {
      const u = await db.get('SELECT id FROM users WHERE lower(username) = lower(?)', [req.body.username.trim().replace(/^@/, '')]);
      if (!u) return bad(res, 'No such member.', 404);
      owner = u.id;
    }
    const made = [];
    for (let i = 0; i < count; i++) made.push(core.prettyCode((await core.insertCode(db, { ownerId: owner, source: 'admin' })).code));
    res.json({ ok: true, codes: made });
  }));

  // ---------- waitlist ----------
  // Position: people still waiting, ordered by how many waitlist joins came through their link (most first), then by
  // when they joined. Only real rows count.
  const POSITION_SQL = `
    WITH waiting AS (
      SELECT w.id, w.created_at, (SELECT COUNT(*) FROM waitlist r WHERE r.referred_by = w.id) AS refs
      FROM waitlist w WHERE w.released_at IS NULL
    ), ranked AS (
      SELECT id, refs, row_number() OVER (ORDER BY refs DESC, created_at, id) AS pos FROM waiting
    )`;

  app.post('/api/waitlist', limit(5, 60000, { by: byIp }), limit(20, 3600e3, { by: byIp }), wrap(async (req, res) => {
    const b = req.body || {};
    if (typeof b.website === 'string' && b.website.trim()) return bad(res, 'This looked automated (a hidden field was filled in). If you’re a person, reload the page and try again.');
    const email = typeof b.email === 'string' ? b.email.trim() : '';
    const username = typeof b.username === 'string' ? b.username.trim().replace(/^@/, '') : '';
    if (!EMAIL_RE.test(email) || email.length > 200) return bad(res, 'Enter a valid email address.');
    if (isDisposable(email)) return bad(res, 'Please use a permanent email address. Throwaway email services can’t be used.');
    if (!USERNAME_RE.test(username)) return bad(res, 'Username must be 3–20 letters, numbers or underscores.');
    const un = await names.checkUsername(db, username);
    if (!un.ok) return bad(res, un.reason);
    if (await db.get('SELECT 1 AS x FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)', [username, email])) return bad(res, 'You already have an account. Sign in instead.', 409);
    if (await db.get('SELECT 1 AS x FROM waitlist WHERE lower(email) = lower(?) OR lower(username) = lower(?)', [username, email])) return bad(res, 'You’re already on the waitlist. Open the private status link you got when you joined.', 409);
    let referredBy = null;
    if (typeof b.ref === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(b.ref)) {
      const r = await db.get('SELECT id FROM waitlist WHERE token_hash = ?', [sha(b.ref)]);
      if (r) referredBy = r.id;
    }
    const token = crypto.randomBytes(18).toString('base64url');
    let id;
    try { id = await db.insert('INSERT INTO waitlist (email, username, token_hash, referred_by) VALUES (?,?,?,?)', [email, username, sha(token), referredBy]); }
    catch (e) { if (e.code === '23505') return bad(res, 'You’re already on the waitlist. Open the private status link you got when you joined.', 409); throw e; }
    res.json({ ok: true, token, statusUrl: `${origin(req)}/#/waitlist?t=${token}`, id });
  }));

  async function waitlistStatus(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(token)) return null;
    const w = await db.get('SELECT w.*, c.code, c.redeemed_at FROM waitlist w LEFT JOIN invite_codes c ON c.id = w.code_id WHERE w.token_hash = ?', [sha(token)]);
    if (!w) return null;
    const refs = (await db.get('SELECT COUNT(*)::int AS n FROM waitlist WHERE referred_by = ?', [w.id])).n;
    const out = { username: w.username, released: !!w.released_at, referrals: refs, shareUrl: null };
    out.shareUrl = `/?wl=${encodeURIComponent(token)}#/waitlist`;
    if (w.released_at) {
      out.code = w.code ? core.prettyCode(w.code) : null;
      out.codeUsed = !!w.redeemed_at;
      out.joinUrl = w.code ? `/join/${core.prettyCode(w.code)}` : null;
    } else {
      const p = await db.get(`${POSITION_SQL} SELECT pos::int AS pos, (SELECT COUNT(*) FROM waiting)::int AS total FROM ranked WHERE id = ?`, [w.id]);
      out.position = p ? p.pos : null;
      out.total = p ? p.total : null;
    }
    return out;
  }
  app.get('/api/waitlist/status', limit(30, 60000, { by: byIp }), wrap(async (req, res) => {
    const s = await waitlistStatus(req.query.t);
    if (!s) return bad(res, 'This waitlist link isn’t valid.', 404);
    res.json(s);
  }));

  // ---------- admin waitlist ----------
  app.get('/api/admin/waitlist', admin, wrap(async (req, res) => {
    const rows = await db.all(`${POSITION_SQL.replace(') SELECT pos', ') SELECT pos')}
      SELECT w.id, w.email, w.username, w.created_at, w.released_at, w.joined_user_id, c.code, c.redeemed_at, rk.pos, rk.refs
      FROM waitlist w LEFT JOIN invite_codes c ON c.id = w.code_id LEFT JOIN ranked rk ON rk.id = w.id
      ORDER BY (w.released_at IS NOT NULL), rk.pos NULLS LAST, w.created_at LIMIT 500`, []);
    res.json({
      waiting: rows.filter((r) => !r.released_at).length,
      released: rows.filter((r) => r.released_at).length,
      emailConfigured: false,
      rows: rows.map((r) => ({ id: r.id, email: r.email, username: r.username, position: r.pos ? Number(r.pos) : null, referrals: Number(r.refs || 0), released: !!r.released_at, joined: !!r.joined_user_id, code: r.code ? core.prettyCode(r.code) : null, codeUsed: !!r.redeemed_at, createdAt: r.created_at })),
    });
  }));

  async function releaseRows(ids) {
    const out = [];
    for (const id of ids) {
      await db.tx(async (t) => {
        const w = await t.get('SELECT id, released_at FROM waitlist WHERE id = ? FOR UPDATE', [id]);
        if (!w || w.released_at) return;
        const c = await core.insertCode(t, { ownerId: null, source: 'waitlist', waitlistId: id });
        await t.run('UPDATE waitlist SET released_at = now(), code_id = ? WHERE id = ?', [c.id, id]);
        out.push(id);
      });
    }
    return out;
  }
  app.post('/api/admin/waitlist/release', admin, wrap(async (req, res) => {
    const b = req.body || {};
    let ids = [];
    if (Array.isArray(b.ids)) ids = b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    else {
      const n = Math.max(1, Math.min(500, Number(b.next) || 0));
      ids = (await db.all(`${POSITION_SQL} SELECT id FROM ranked ORDER BY pos LIMIT ?`, [n])).map((r) => r.id);
    }
    const released = await releaseRows(ids);
    res.json({ ok: true, released: released.length });
  }));

  // ---------- public invite link ----------
  app.get('/join/:code', wrap(async (req, res) => {
    const code = core.normalizeCode(req.params.code);
    const row = code ? await db.get('SELECT c.id, c.redeemed_at, u.username, u.display_name FROM invite_codes c LEFT JOIN users u ON u.id = c.owner_id WHERE c.code = ?', [code]) : null;
    const pretty = code ? core.prettyCode(code) : '';
    if (!row) {
      return page({ status: 404, title: 'This invite isn’t available — Feedessa', description: 'Your Interests. Your Feed.',
        body: `<p class="kicker">Invite</p><h1>This invite isn’t available</h1><p class="muted">The code might be mistyped. You can <a href="/#/waitlist">join the waitlist</a>.</p>` })(req, res);
    }
    const who = row.username ? `@${row.username}` : 'A member';
    const used = !!row.redeemed_at;
    const title = `${who} invited you to Feedessa — Your Interests. Your Feed.`;
    return page({
      title,
      description: 'Your Interests. Your Feed. Feedessa is invite only: this link carries an invite code.',
      canonical: `${origin(req)}/join/${pretty}`,
      og: { kicker: 'You’re invited', title: `${who} invited you to Feedessa`, subtitle: 'Your Interests. Your Feed.' },
      body: `<p class="kicker">You’re invited</p><h1>${esc(who)} invited you to Feedessa</h1>
        <p class="tagline">Your Interests. Your Feed.</p>
        <div class="card permalink-card"><p style="margin:0">${used ? 'This invite code has already been used.' : `Your invite code: <b class="inv-code" data-invite-code="${esc(pretty)}">${esc(pretty)}</b>`}</p></div>
        ${used ? '<p class="permalink-cta"><a class="btn accent block" href="/#/waitlist">Join the waitlist</a></p>'
          : `<p class="permalink-cta"><a class="btn accent block" href="/?invite=${encodeURIComponent(pretty)}#/auth">Join Feedessa with this code</a></p>`}`,
    })(req, res);
  }));
};

// Becka (proposals only): after someone follows 5 things, mention their invites. Never sends anything by itself.
module.exports.beckaInviteExtra = (app) => {
  app.locals.beckaExtras = app.locals.beckaExtras || [];
  app.locals.beckaExtras.push(async (me, add) => {
    const follows = (await db.get('SELECT COUNT(*)::int AS n FROM follows WHERE user_id = ?', [me])).n;
    if (follows < 5) return;
    if (await db.get("SELECT 1 AS x FROM becka_dismissals WHERE user_id = ? AND key = 'invite:nudge'", [me])) return;
    await core.ensureStarterCodes(me);
    const left = (await db.get('SELECT COUNT(*)::int AS n FROM invite_codes WHERE owner_id = ? AND redeemed_at IS NULL', [me])).n;
    if (!left && !core.isAdmin(await db.get('SELECT id, username, role FROM users WHERE id = ?', [me]))) return;
    add({ key: 'invite:nudge', kind: 'invite', title: left ? `You have ${left} invite${left === 1 ? '' : 's'} — bring someone whose taste you trust.` : 'Bring someone whose taste you trust.',
      reason: `You follow ${follows} things. Invites let a friend in, and you earn another code when someone you invited stays active.`, score: 0.5,
      accept: { action: 'goto', href: '#/profile', label: 'See my invites' } });
  });
};
