// Reporting, blocking/muting, the admin-only moderation queue, actions with reasons + audit log,
// notices to the affected person, and one appeal per action. Moderation targets conduct, never views:
// every action must cite a Code of Conduct rule and a written reason, both shown to the person.
const { db, bad, wrap, intParam } = require('../lib');
const conduct = require('./conduct');
const { notice, audit } = require('./security');
const storage = require('../storage');

const TARGETS = ['post', 'comment', 'user', 'message', 'group', 'answer', 'source_item', 'false_positive'];
const ACTIONS = ['dismiss', 'remove', 'warn', 'suspend', 'ban'];
const NO_APPEAL_RULES = ['csam'];
const APPEAL_DAYS = 30;
const now = () => new Date().toISOString();
const clip = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');
const tableExists = async (t) => !!(await db.get('SELECT to_regclass(?) AS r', ['public.' + t])).r;
const ruleTitle = (k) => (conduct.RULES.find((r) => r.key === k) || {}).title || 'Code of Conduct';

// Load a reportable thing as { ownerId, snapshot, exists } (null when it doesn't exist / isn't visible).
async function loadTarget(type, id, me) {
  if (type === 'post') {
    const p = await db.get('SELECT p.id, p.user_id, p.kind, p.body, p.link_url, p.media_path, p.media_type, p.category_id, p.subject_id, p.community_id, p.center_id, p.is_capture, p.place_name, p.place_lat, p.place_lng, p.place_type, p.created_at, u.username FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?', [id]);
    return p && { ownerId: p.user_id, snapshot: p, preview: { text: p.body, link: p.link_url, media: p.media_path ? '/uploads/' + p.media_path : null, author: p.username } };
  }
  if (type === 'comment') {
    const c = await db.get('SELECT c.id, c.post_id, c.user_id, c.body, c.created_at, u.username FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?', [id]);
    return c && { ownerId: c.user_id, snapshot: c, preview: { text: c.body, author: c.username, postId: c.post_id } };
  }
  if (type === 'user') {
    const u = await db.get('SELECT id, username, display_name, bio, account_type, created_at FROM users WHERE id = ?', [id]);
    return u && { ownerId: u.id, snapshot: u, preview: { text: `${u.display_name} (@${u.username})${u.bio ? ' — ' + u.bio : ''}`, author: u.username } };
  }
  if (type === 'message') {
    const m = await db.get(`SELECT m.id, m.conversation_id, m.user_id, m.kind, m.body, m.media_path, m.media_type, m.created_at, u.username FROM messages m LEFT JOIN users u ON u.id = m.user_id
      WHERE m.id = ? AND (?::int = 0 OR EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = m.conversation_id AND cm.user_id = ? AND cm.status <> 'left'))`, [id, me || 0, me || 0]);
    return m && { ownerId: m.user_id, snapshot: m, preview: { text: m.body, media: m.media_path ? '/uploads/' + m.media_path : null, author: m.username } };
  }
  if (type === 'group') {
    const c = await db.get(`SELECT c.id, c.name, c.emoji, c.is_public, c.created_by, c.topic_id, u.username FROM conversations c LEFT JOIN users u ON u.id = c.created_by
      WHERE c.id = ? AND c.kind = 'group' AND (?::int = 0 OR c.is_public OR EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = c.id AND cm.user_id = ? AND cm.status <> 'left'))`, [id, me || 0, me || 0]);
    return c && { ownerId: c.created_by, snapshot: c, preview: { text: `Group “${c.name}”`, author: c.username } };
  }
  if (type === 'answer' && await tableExists('prompt_answers')) {
    const a = await db.get('SELECT a.*, u.username FROM prompt_answers a JOIN users u ON u.id = a.user_id WHERE a.id = ?', [id]);
    return a && { ownerId: a.user_id, snapshot: a, preview: { text: a.body, author: a.username } };
  }
  if (type === 'source_item' && await tableExists('source_items')) {
    const s = await db.get('SELECT * FROM source_items WHERE id = ?', [id]);
    return s && { ownerId: null, snapshot: s, preview: { text: s.title || s.summary || '', link: s.url || s.link || null, author: 'external source' } };
  }
  return null;
}

// Automatic flags (impersonation look-alikes, false-positive claims) go to the same human queue.
async function flag({ targetType, targetId, targetUserId = null, category, details, reporterId = null }) {
  const open = await db.get("SELECT id FROM reports WHERE target_type = ? AND target_id = ? AND automatic AND status = 'open'", [targetType, targetId]);
  if (open) return open.id;
  return db.insert('INSERT INTO reports (reporter_id, target_user_id, target_type, target_id, category, reason, details, automatic) VALUES (?,?,?,?,?,?,?,true)',
    [reporterId, targetUserId, targetType, targetId, category, `Automatic: ${category}`, clip(details, 1000)]);
}

// Apply a removal; returns a JSON snapshot that restore() can put back.
async function removeContent(type, t) {
  const s = t.snapshot;
  if (type === 'post') { await db.run('DELETE FROM posts WHERE id = ?', [s.id]); } // media is kept until any appeal is decided
  else if (type === 'comment') await db.run('DELETE FROM comments WHERE id = ?', [s.id]);
  else if (type === 'message') await db.run("UPDATE messages SET kind = 'system', body = 'A message was removed for breaking the Code of Conduct.', media_path = NULL, media_type = NULL WHERE id = ?", [s.id]);
  else if (type === 'group') await db.run("UPDATE conversations SET is_public = false, name = 'Removed group' WHERE id = ?", [s.id]);
  else if (type === 'user') await db.run("UPDATE users SET display_name = username, bio = '' WHERE id = ?", [s.id]);
  else if (type === 'answer') await db.run('DELETE FROM prompt_answers WHERE id = ?', [s.id]);
  else if (type === 'source_item') {
    const cols = (await db.all("SELECT column_name FROM information_schema.columns WHERE table_name = 'source_items'")).map((c) => c.column_name);
    if (cols.includes('hidden')) await db.run('UPDATE source_items SET hidden = true WHERE id = ?', [s.id]);
    else await db.run('DELETE FROM source_items WHERE id = ?', [s.id]);
  }
  return JSON.stringify(s);
}
async function restoreContent(type, snap) {
  const s = JSON.parse(snap || 'null'); if (!s) return false;
  if (type === 'post') {
    if (await db.get('SELECT 1 AS x FROM posts WHERE id = ?', [s.id])) return true;
    if (!(await db.get('SELECT 1 AS x FROM users WHERE id = ?', [s.user_id]))) return false;
    await db.run(`INSERT INTO posts (id, user_id, kind, body, link_url, media_path, media_type, category_id, subject_id, community_id, center_id, is_capture, place_name, place_lat, place_lng, place_type, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [s.id, s.user_id, s.kind, s.body, s.link_url, s.media_path, s.media_type, s.category_id, s.subject_id, s.community_id, s.center_id, !!s.is_capture, s.place_name, s.place_lat, s.place_lng, s.place_type, s.created_at]);
    return true;
  }
  if (type === 'comment') {
    if (!(await db.get('SELECT 1 AS x FROM posts WHERE id = ?', [s.post_id]))) return false;
    await db.run('INSERT OR IGNORE INTO comments (id, post_id, user_id, body, created_at) VALUES (?,?,?,?,?)', [s.id, s.post_id, s.user_id, s.body, s.created_at]);
    return true;
  }
  if (type === 'message') { await db.run('UPDATE messages SET kind = ?, body = ?, media_path = ?, media_type = ? WHERE id = ?', [s.kind, s.body, s.media_path, s.media_type, s.id]); return true; }
  if (type === 'group') { await db.run('UPDATE conversations SET is_public = ?, name = ? WHERE id = ?', [!!s.is_public, s.name, s.id]); return true; }
  if (type === 'user') { await db.run('UPDATE users SET display_name = ?, bio = ? WHERE id = ?', [s.display_name, s.bio || '', s.id]); return true; }
  if (type === 'answer') { await db.run('INSERT OR IGNORE INTO prompt_answers (id, category_id, day, prompt_key, user_id, body, created_at) VALUES (?,?,?,?,?,?,?)', [s.id, s.category_id, s.day, s.prompt_key, s.user_id, s.body, s.created_at]); return true; }
  if (type === 'source_item') {
    const cols = (await db.all("SELECT column_name FROM information_schema.columns WHERE table_name = 'source_items'")).map((c) => c.column_name);
    if (cols.includes('hidden')) { await db.run('UPDATE source_items SET hidden = false WHERE id = ?', [s.id]); return true; }
    return false;
  }
  return false;
}

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;
  const admin = (req, res, next) => (!req.user ? bad(res, 'Please sign in.', 401) : req.user.role !== 'admin' ? bad(res, 'Only Feedessa moderators can see this.', 403) : next());
  app.locals.requireAdmin = admin;

  app.get('/api/safety/reasons', (req, res) => res.json({ reasons: conduct.REPORT_REASONS, rules: conduct.RULES.map((r) => ({ key: r.key, title: r.title })), conductVersion: conduct.VERSION }));

  // ---------- report anything ----------
  // Body: { targetType, targetId, category, details?, block?, mute? }. Legacy social shape still works:
  // { userId | messageId | conversationId, reason, block }.
  app.post('/api/reports', auth, limit(10, 60000), limit(60, 86400e3), wrap(async (req, res) => {
    const me = req.user.id;
    const b = req.body || {};
    let type = b.targetType; let id = intParam(b.targetId);
    if (!type) { if (b.messageId) { type = 'message'; id = intParam(b.messageId); } else if (b.conversationId) { type = 'group'; id = intParam(b.conversationId); } else if (b.userId) { type = 'user'; id = intParam(b.userId); } }
    if (!TARGETS.includes(type) || type === 'false_positive' || !id) return bad(res, 'Say who or what you are reporting.');
    let category = conduct.REASON_KEYS.includes(b.category) ? b.category : null;
    const details = clip(b.details, 1000) || clip(b.reason, 500);
    if (!category) { if (details) category = 'other'; else return bad(res, 'Choose what’s wrong.'); }
    let t = await loadTarget(type, id, me);
    if (!t && type === 'group') { // a DM conversation (legacy "report this conversation")
      const cm = await db.get("SELECT c.id, (SELECT user_id FROM conversation_members WHERE conversation_id = c.id AND user_id <> ? LIMIT 1) AS other FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ? AND m.status <> 'left' WHERE c.id = ?", [me, me, id]);
      if (cm) t = { ownerId: cm.other, snapshot: { id: cm.id, dm: true }, preview: { text: 'Direct message conversation' } };
    }
    if (!t) return bad(res, type === 'message' ? 'Message not found.' : type === 'user' ? 'No such person.' : 'That no longer exists.', 404);
    if (t.ownerId === me && type !== 'group') return bad(res, "You can't report yourself.");
    const dupe = await db.get("SELECT id FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND status = 'open'", [me, type, id]);
    const label = (conduct.REPORT_REASONS.find((r) => r.key === category) || {}).label;
    const snap = JSON.stringify(t.preview || {}).slice(0, 4000);
    let reportId = dupe && dupe.id;
    if (!dupe) {
      reportId = await db.insert(`INSERT INTO reports (reporter_id, target_user_id, conversation_id, message_id, message_body, reason, target_type, target_id, category, details, snapshot)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [me, t.ownerId || null, type === 'message' ? t.snapshot.conversation_id : type === 'group' ? id : null, type === 'message' ? id : null,
        type === 'message' ? String(t.snapshot.body || '').slice(0, 2000) : null, label + (details ? ': ' + details : ''), type, id, category, details || null, snap]);
    }
    const other = t.ownerId && t.ownerId !== me ? t.ownerId : null;
    if (b.block && other) {
      await db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?,?)', [me, other]);
    }
    if (b.mute && other) await db.run('INSERT OR IGNORE INTO user_mutes (user_id, muted_id) VALUES (?,?)', [me, other]);
    const urgent = category === 'csam';
    res.json({ ok: true, reportId, blocked: !!(b.block && other), muted: !!(b.mute && other), urgent,
      message: urgent ? 'Thank you. Reports about minors are reviewed first and reported to NCMEC as the law requires. You can also report directly at report.cybertip.org.' : 'Thanks — a person will review this against the Code of Conduct. You’ll get a notice when it’s decided.' });
  }));

  // An automatic refusal ("this looks like a scam") the person believes is wrong: a human checks it.
  app.post('/api/safety/false-positive', auth, limit(5, 3600e3), wrap(async (req, res) => {
    const code = clip(req.body.code, 40) || 'unknown';
    const text = clip(req.body.text, 1000);
    const id = await db.insert('INSERT INTO reports (reporter_id, target_user_id, target_type, target_id, category, reason, details, automatic) VALUES (?,?,?,?,?,?,?,true)',
      [req.user.id, req.user.id, 'false_positive', req.user.id, 'other', `Disputed automatic block (${code})`, text || null]);
    res.json({ ok: true, reportId: id, message: 'Thanks. A person will look at it, and you’ll get a notice with the outcome.' });
  }));

  // ---------- mutes (blocks live with messages; both are private) ----------
  app.get('/api/mutes', auth, wrap(async (req, res) => {
    const rows = await db.all('SELECT u.id, u.username, u.display_name, m.created_at FROM user_mutes m JOIN users u ON u.id = m.muted_id WHERE m.user_id = ? ORDER BY m.created_at DESC', [req.user.id]);
    res.json({ muted: rows.map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, since: u.created_at })) });
  }));
  app.post('/api/mutes', auth, limit(60, 60000), wrap(async (req, res) => {
    const uid = intParam(req.body && req.body.userId);
    if (!uid || uid === req.user.id || !(await db.get('SELECT 1 AS x FROM users WHERE id = ?', [uid]))) return bad(res, 'No such person.', 404);
    await db.run('INSERT OR IGNORE INTO user_mutes (user_id, muted_id) VALUES (?,?)', [req.user.id, uid]);
    res.json({ muted: true });
  }));
  app.delete('/api/mutes/:uid', auth, wrap(async (req, res) => {
    await db.run('DELETE FROM user_mutes WHERE user_id = ? AND muted_id = ?', [req.user.id, intParam(req.params.uid)]);
    res.json({ muted: false });
  }));
  app.get('/api/relationship/:uid', auth, wrap(async (req, res) => {
    const uid = intParam(req.params.uid); const me = req.user.id;
    res.json({
      blocked: !!(await db.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [me, uid])),
      muted: !!(await db.get('SELECT 1 AS x FROM user_mutes WHERE user_id = ? AND muted_id = ?', [me, uid])),
    });
  }));

  // ---------- my standing, notices and appeals ----------
  app.get('/api/safety/me', auth, wrap(async (req, res) => {
    const uid = req.user.id;
    const actions = await db.all(`SELECT a.id, a.action, a.rule, a.reason, a.target_type, a.created_at, a.suspend_days, ap.status AS appeal_status, ap.decision_note, ap.created_at AS appealed_at
      FROM moderation_actions a LEFT JOIN appeals ap ON ap.action_id = a.id WHERE a.target_user_id = ? AND a.action IN ('remove','warn','suspend','ban') ORDER BY a.id DESC LIMIT 50`, [uid]);
    const notices = await db.all('SELECT id, kind, title, body, action_id, read_at, created_at FROM safety_notices WHERE user_id = ? ORDER BY id DESC LIMIT 50', [uid]);
    res.json({
      standing: req.user.standing, suspendedUntil: req.user.suspended_until,
      actions: actions.map((a) => ({ id: a.id, action: a.action, rule: a.rule, ruleTitle: ruleTitle(a.rule), reason: a.reason, targetType: a.target_type, createdAt: a.created_at, suspendDays: a.suspend_days,
        appeal: a.appeal_status ? { status: a.appeal_status, note: a.decision_note, createdAt: a.appealed_at } : null,
        canAppeal: !a.appeal_status && !NO_APPEAL_RULES.includes(a.rule) && Date.now() - Date.parse(a.created_at) < APPEAL_DAYS * 864e5 })),
      notices: notices.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, actionId: n.action_id, read: !!n.read_at, createdAt: n.created_at })),
      unread: notices.filter((n) => !n.read_at).length,
    });
  }));
  app.post('/api/safety/notices/read', auth, wrap(async (req, res) => {
    await db.run('UPDATE safety_notices SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [now(), req.user.id]);
    res.json({ ok: true });
  }));
  app.post('/api/safety/appeals', auth, limit(5, 3600e3), wrap(async (req, res) => {
    const a = await db.get('SELECT * FROM moderation_actions WHERE id = ? AND target_user_id = ?', [intParam(req.body && req.body.actionId), req.user.id]);
    if (!a || !['remove', 'warn', 'suspend', 'ban'].includes(a.action)) return bad(res, 'Decision not found.', 404);
    if (NO_APPEAL_RULES.includes(a.rule)) return bad(res, 'Decisions about child sexual abuse material can’t be appealed.', 403);
    if (Date.now() - Date.parse(a.created_at) > APPEAL_DAYS * 864e5) return bad(res, `Appeals must be made within ${APPEAL_DAYS} days.`, 403);
    const body = clip(req.body.body, 2000);
    if (body.length < 10) return bad(res, 'Tell us in a sentence or two why the decision was wrong.');
    try { await db.run('INSERT INTO appeals (action_id, user_id, body) VALUES (?,?,?)', [a.id, req.user.id, body]); }
    catch (e) { if (e.code === '23505') return bad(res, 'You’ve already appealed this decision. Each decision can be appealed once.', 409); throw e; }
    await audit(req.user.id, 'appeal_filed', req.user.id, `action ${a.id}`);
    res.json({ ok: true, message: 'Your appeal is in. A different look at the decision is promised, and you’ll get a notice with the outcome.' });
  }));

  // ---------- transparency (aggregate, real numbers only) ----------
  async function transparency() {
    const byAction = await db.all("SELECT action, COUNT(*) AS n FROM moderation_actions WHERE action <> 'flag' GROUP BY action");
    const byRule = await db.all("SELECT rule, COUNT(*) AS n FROM moderation_actions WHERE action IN ('remove','warn','suspend','ban') AND rule IS NOT NULL GROUP BY rule ORDER BY n DESC");
    const reports = (await db.get('SELECT COUNT(*) AS n FROM reports WHERE NOT automatic')).n;
    const auto = (await db.get('SELECT COUNT(*) AS n FROM reports WHERE automatic')).n;
    const appeals = await db.all('SELECT status, COUNT(*) AS n FROM appeals GROUP BY status');
    const m = (rows, k) => Object.fromEntries(rows.map((r) => [r[k], r.n]));
    return { reports, automaticFlags: auto, actions: m(byAction, 'action'), byRule: byRule.map((r) => ({ rule: r.rule, title: ruleTitle(r.rule), n: r.n })), appeals: m(appeals, 'status') };
  }
  app.locals.transparency = transparency;
  app.get('/api/safety/transparency', wrap(async (req, res) => { res.set('Cache-Control', 'public, max-age=60'); res.json(await transparency()); }));

  // ---------- admin: queue ----------
  app.get('/api/admin/queue', admin, wrap(async (req, res) => {
    const rows = await db.all(`SELECT r.*, ru.username AS reporter_username, tu.username AS target_username, tu.display_name AS target_display, tu.standing AS target_standing, tu.created_at AS target_created
      FROM reports r LEFT JOIN users ru ON ru.id = r.reporter_id LEFT JOIN users tu ON tu.id = r.target_user_id WHERE r.status = 'open' ORDER BY (r.category = 'csam') DESC, r.id ASC LIMIT 200`);
    // Group reports about the same thing into one queue item.
    const items = new Map();
    for (const r of rows) {
      const key = (r.target_type || (r.message_id ? 'message' : r.conversation_id ? 'group' : 'user')) + ':' + (r.target_id || r.message_id || r.conversation_id || r.target_user_id);
      if (!items.has(key)) {
        const [tt, tid] = key.split(':');
        const live = tt === 'false_positive' ? null : await loadTarget(tt, Number(tid), 0);
        let preview = live ? live.preview : null;
        if (!preview && r.snapshot) { try { preview = JSON.parse(r.snapshot); } catch { /* ignore */ } }
        const prior = r.target_user_id ? (await db.get("SELECT COUNT(*) AS n FROM moderation_actions WHERE target_user_id = ? AND action IN ('remove','warn','suspend','ban')", [r.target_user_id])).n : 0;
        items.set(key, { key, targetType: tt, targetId: Number(tid), exists: !!live || tt === 'false_positive', preview, urgent: false, automatic: true, reports: [],
          targetUser: r.target_user_id ? { id: r.target_user_id, username: r.target_username, displayName: r.target_display, standing: r.target_standing, createdAt: r.target_created, priorActions: prior } : null });
      }
      const it = items.get(key);
      if (r.category === 'csam') it.urgent = true;
      if (!r.automatic) it.automatic = false;
      it.reports.push({ id: r.id, category: r.category || 'other', reason: r.reason, details: r.details, automatic: r.automatic, reporter: r.reporter_username || null, createdAt: r.created_at });
    }
    const appeals = await db.all(`SELECT ap.id, ap.body, ap.created_at, a.id AS action_id, a.action, a.rule, a.reason, a.target_type, a.target_id, a.created_at AS action_at, u.username, mu.username AS moderator
      FROM appeals ap JOIN moderation_actions a ON a.id = ap.action_id JOIN users u ON u.id = ap.user_id LEFT JOIN users mu ON mu.id = a.moderator_id WHERE ap.status = 'open' ORDER BY ap.id`);
    res.json({ items: [...items.values()], appeals: appeals.map((a) => ({ id: a.id, body: a.body, createdAt: a.created_at, user: a.username, action: { id: a.action_id, action: a.action, rule: a.rule, ruleTitle: ruleTitle(a.rule), reason: a.reason, targetType: a.target_type, targetId: a.target_id, createdAt: a.action_at, moderator: a.moderator } })),
      rules: conduct.RULES.map((r) => ({ key: r.key, title: r.title })) });
  }));

  // ---------- admin: act on a report (and every open report about the same thing) ----------
  app.post('/api/admin/reports/:id/action', admin, limit(120, 60000), wrap(async (req, res) => {
    const r = await db.get('SELECT * FROM reports WHERE id = ?', [intParam(req.params.id)]);
    if (!r) return bad(res, 'Report not found.', 404);
    if (r.status !== 'open') return bad(res, 'That report was already handled.', 409);
    const action = req.body.action;
    if (!ACTIONS.includes(action)) return bad(res, 'Choose an action.');
    const rule = req.body.rule;
    if (action !== 'dismiss' && !conduct.RULE_KEYS.includes(rule)) return bad(res, 'Choose the Code of Conduct rule this breaks. Opinions alone never qualify.');
    const reason = clip(req.body.reason, 1000);
    if (reason.length < 5) return bad(res, 'Write the reason. It is shown to the person and kept in the audit log.');
    const days = action === 'suspend' ? Math.min(365, Math.max(1, intParam(req.body.days) || 7)) : null;
    const tt = r.target_type || (r.message_id ? 'message' : r.conversation_id ? 'group' : 'user');
    const tid = r.target_id || r.message_id || r.conversation_id || r.target_user_id;
    const t = tt === 'false_positive' ? null : await loadTarget(tt, tid, 0);
    const targetUser = r.target_user_id || (t && t.ownerId) || null;
    if (targetUser === req.user.id && action !== 'dismiss') return bad(res, 'You can’t act on your own content. Another moderator has to.', 403);
    if (action === 'remove' && !t) return bad(res, 'That content no longer exists. Dismiss the report or act on the account instead.', 409);
    if (['warn', 'suspend', 'ban'].includes(action) && !targetUser) return bad(res, 'There is no account to act on for this report.', 409);
    const target = targetUser && await db.get('SELECT id, role FROM users WHERE id = ?', [targetUser]);
    if (target && target.role === 'admin' && ['suspend', 'ban'].includes(action)) return bad(res, 'Moderator accounts can’t be suspended or banned from the queue.', 403);

    let snapshot = null;
    if (action === 'remove') snapshot = await removeContent(tt, t);
    if (action === 'ban') snapshot = snapshot || (t ? JSON.stringify(t.snapshot) : null);
    const until = days ? new Date(Date.now() + days * 864e5).toISOString() : null;
    if (action === 'suspend') await db.run("UPDATE users SET standing = 'suspended', suspended_until = ? WHERE id = ? AND standing <> 'banned'", [until, targetUser]);
    if (action === 'ban') await db.run("UPDATE users SET standing = 'banned', suspended_until = NULL WHERE id = ?", [targetUser]);
    const actionId = await db.insert('INSERT INTO moderation_actions (moderator_id, target_user_id, action, target_type, target_id, rule, reason, snapshot, report_id, suspend_days) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [req.user.id, targetUser, action, tt, tid, action === 'dismiss' ? null : rule, reason, snapshot, r.id, days]);
    const resolved = await db.all("UPDATE reports SET status = ?, resolved_at = ?, resolved_by = ?, action_id = ? WHERE status = 'open' AND ((id = ?) OR (target_type = ? AND target_id = ?)) RETURNING id, reporter_id",
      [action === 'dismiss' ? 'dismissed' : 'actioned', now(), req.user.id, actionId, r.id, tt, tid]);
    await audit(req.user.id, 'moderation_' + action, targetUser, `${tt} ${tid}; rule ${rule || '-'}; ${reason}`);

    // Tell the person (never who reported them), and the reporters (never what happened to whom in detail).
    if (targetUser && action !== 'dismiss') {
      const what = { post: 'a post', comment: 'a comment', message: 'a message', group: 'a group you created', user: 'your profile', answer: 'a prompt answer' }[tt] || 'your content';
      const title = { remove: `We removed ${what}`, warn: 'You received a warning', suspend: `Your account is suspended for ${days} day${days === 1 ? '' : 's'}`, ban: 'Your account was banned' }[action];
      const appealNote = NO_APPEAL_RULES.includes(rule) ? 'This decision can’t be appealed.' : `If you think this is wrong, you can appeal once within ${APPEAL_DAYS} days from Security & privacy.`;
      await notice(targetUser, 'moderation', title, `Rule: ${ruleTitle(rule)}. Reason: ${reason} ${appealNote}`, actionId);
    }
    if (tt === 'false_positive' && r.reporter_id) {
      await notice(r.reporter_id, 'moderation', 'We reviewed the automatic block you disputed', action === 'dismiss' ? `Thanks for flagging it. ${reason}` : reason);
    } else {
      const reporters = [...new Set(resolved.map((x) => x.reporter_id).filter(Boolean))];
      for (const rid of reporters) await notice(rid, 'report', 'We reviewed your report', action === 'dismiss' ? 'It didn’t break the Code of Conduct, so it stays up. You can still block or mute anyone, any time.' : 'Thanks — we took action under the Code of Conduct.');
    }
    res.json({ ok: true, actionId, resolved: resolved.length });
  }));

  // ---------- admin: decide an appeal ----------
  app.post('/api/admin/appeals/:id/decide', admin, wrap(async (req, res) => {
    const ap = await db.get('SELECT ap.*, a.action, a.target_type, a.target_id, a.target_user_id, a.snapshot, a.rule, a.moderator_id FROM appeals ap JOIN moderation_actions a ON a.id = ap.action_id WHERE ap.id = ?', [intParam(req.params.id)]);
    if (!ap) return bad(res, 'Appeal not found.', 404);
    if (ap.status !== 'open') return bad(res, 'That appeal was already decided.', 409);
    const decision = req.body.decision;
    if (!['upheld', 'overturned'].includes(decision)) return bad(res, 'Choose uphold or overturn.');
    const note = clip(req.body.note, 1000);
    if (note.length < 5) return bad(res, 'Write a short note. It is shown to the person.');
    if (ap.user_id === req.user.id) return bad(res, 'You can’t decide your own appeal.', 403);
    let restored = null;
    if (decision === 'overturned') {
      if (ap.action === 'remove') restored = await restoreContent(ap.target_type, ap.snapshot);
      if (ap.action === 'suspend' || ap.action === 'ban') await db.run("UPDATE users SET standing = 'good', suspended_until = NULL WHERE id = ?", [ap.target_user_id]);
      await db.insert('INSERT INTO moderation_actions (moderator_id, target_user_id, action, target_type, target_id, rule, reason) VALUES (?,?,?,?,?,?,?)',
        [req.user.id, ap.target_user_id, ap.action === 'remove' ? 'restore' : 'reinstate', ap.target_type, ap.target_id, ap.rule, 'Appeal overturned: ' + note]);
    } else if (ap.action === 'remove' && ap.target_type === 'post') {
      // Upheld removal: the kept media can go now.
      try { const s = JSON.parse(ap.snapshot || '{}'); if (s.media_path) await storage.remove(s.media_path); } catch { /* ignore */ }
    }
    await db.run('UPDATE appeals SET status = ?, decided_by = ?, decision_note = ?, decided_at = ? WHERE id = ?', [decision, req.user.id, note, now(), ap.id]);
    await audit(req.user.id, 'appeal_' + decision, ap.target_user_id, `appeal ${ap.id}; ${note}`);
    await notice(ap.user_id, 'appeal', decision === 'overturned' ? 'Your appeal was accepted' : 'Your appeal was reviewed',
      decision === 'overturned' ? `We reversed the decision${restored ? ' and restored your content' : ''}. ${note}` : `The original decision stands. ${note}`);
    res.json({ ok: true, restored });
  }));

  app.get('/api/admin/audit', admin, wrap(async (req, res) => {
    const rows = await db.all('SELECT l.id, l.event, l.detail, l.created_at, a.username AS actor, s.username AS subject FROM audit_log l LEFT JOIN users a ON a.id = l.actor_id LEFT JOIN users s ON s.id = l.subject_user_id ORDER BY l.id DESC LIMIT 100');
    res.json({ entries: rows.map((r) => ({ id: r.id, event: r.event, detail: r.detail, createdAt: r.created_at, actor: r.actor, subject: r.subject })) });
  }));
};
module.exports.flag = flag;
module.exports.loadTarget = loadTarget;
