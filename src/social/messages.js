// iMessage-style direct messages and group chats.
//  - DMs: you can start one only with someone you follow. If they don't follow you back, it lands in
//    their Message Requests until they accept (or reply). Blocks stop messages both ways.
//  - Groups: named, optional topic, emoji/photo; members are people you follow or who follow you.
//    Public topic groups are listed on the topic's page; joining is always opt-in.
const { db, nowIso, bad, wrap, intParam, MAX_ID, uploadOne, rmTmp, storage, IMAGE_TYPES } = require('../lib');
const { processUpload } = require('../media');
const rt = require('./realtime');

const REACTIONS = ['heart', 'like', 'dislike', 'haha', 'emphasis', 'question'];
const MAX_BODY = 2000;
const MAX_GROUP = 100;
const PAGE = 60;

const blockedEither = async (a, b) => !!(await db.get('SELECT 1 AS x FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)', [a, b, b, a]));
const iBlock = async (a, b) => !!(await db.get('SELECT 1 AS x FROM blocks WHERE blocker_id=? AND blocked_id=?', [a, b]));
const followsUser = async (a, b) => !!(await db.get("SELECT 1 AS x FROM follows WHERE user_id=? AND target_type='user' AND target_id=?", [a, b]));
const connected = async (a, b) => (await followsUser(a, b)) || (await followsUser(b, a));
const userShape = (u) => u && ({ id: u.id, username: u.username, displayName: u.display_name, accountType: u.account_type });
const msgPreview = (m) => (m.kind === 'image' ? '📷 Photo' : m.kind === 'video' ? '🎬 Video' : m.body);

async function systemMessage(convId, actorId, body) {
  const id = await db.insert("INSERT INTO messages (conversation_id, user_id, kind, body) VALUES (?,?,'system',?)", [convId, actorId, body]);
  await db.run('UPDATE conversations SET last_message_id = ? WHERE id = ?', [id, convId]);
  await db.run('UPDATE conversation_members SET last_read_message_id = GREATEST(last_read_message_id, ?) WHERE conversation_id = ? AND user_id = ?', [id, convId, actorId]);
  const members = await db.all("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND status IN ('active','request')", [convId]);
  rt.publish(members.map((m) => m.user_id), 'message', { conversationId: convId, messageId: id });
  return id;
}
const audience = async (convId) => (await db.all("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND status IN ('active','request')", [convId])).map((r) => r.user_id);

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;

  // Loads the conversation + the caller's membership; null (and an error response) when not readable.
  async function loadConv(req, res, { needActive = false } = {}) {
    const id = intParam(req.params.id);
    const conv = id && await db.get('SELECT * FROM conversations WHERE id = ?', [id]);
    const mem = conv && await db.get('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [id, req.user.id]);
    if (!conv || !mem || mem.status === 'left') { bad(res, 'Conversation not found.', 404); return null; }
    if (needActive && mem.status !== 'active') { bad(res, 'Accept this message request first.', 403); return null; }
    return { conv, mem };
  }
  async function dmOther(convId, me) {
    return db.get('SELECT u.* FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? AND cm.user_id <> ?', [convId, me]);
  }
  async function convPayload(conv, me) {
    const members = await db.all(`SELECT cm.user_id, cm.role, cm.status, cm.muted, cm.last_read_message_id, cm.last_read_at, cm.last_delivered_message_id,
        u.username, u.display_name, u.account_type FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = ? AND cm.status <> 'left' ORDER BY cm.joined_at, cm.user_id`, [conv.id]);
    const mine = members.find((m) => m.user_id === me);
    const others = members.filter((m) => m.user_id !== me);
    const topic = conv.topic_id ? await db.get('SELECT i.id, i.kind, i.name, i.slug, p.slug AS parent_slug, p.name AS parent_name FROM interests i LEFT JOIN interests p ON p.id = i.parent_id WHERE i.id = ?', [conv.topic_id]) : null;
    const out = {
      id: conv.id, kind: conv.kind, emoji: conv.emoji, isPublic: conv.is_public, createdAt: conv.created_at,
      photo: conv.photo_path ? '/uploads/' + conv.photo_path : null,
      topic: topic && { id: topic.id, kind: topic.kind, name: topic.name, categorySlug: topic.kind === 'category' ? topic.slug : topic.parent_slug, categoryName: topic.kind === 'category' ? topic.name : topic.parent_name },
      me: mine ? { status: mine.status, role: mine.role, muted: mine.muted } : null,
      members: members.map((m) => ({ ...userShape({ id: m.user_id, username: m.username, display_name: m.display_name, account_type: m.account_type }), role: m.role, status: m.status, lastRead: m.last_read_message_id, lastReadAt: m.last_read_at, lastDelivered: m.last_delivered_message_id, isMe: m.user_id === me })),
    };
    if (conv.kind === 'dm') {
      const o = others[0] || (await dmOther(conv.id, me));
      const oid = o && (o.user_id || o.id);
      out.title = o ? (o.display_name) : 'Conversation';
      out.other = o ? userShape({ id: oid, username: o.username, display_name: o.display_name, account_type: o.account_type }) : null;
      if (o) {
        out.blockedByMe = await iBlock(me, oid);
        out.blockedMe = await iBlock(oid, me);
        out.iFollow = await followsUser(me, oid);
        out.followsMe = await followsUser(oid, me);
        out.otherStatus = o.status || null;
      }
      out.canSend = !!(mine && o && !out.blockedByMe && !out.blockedMe);
    } else {
      out.title = conv.name || others.slice(0, 3).map((m) => m.display_name.split(' ')[0]).join(', ') + (others.length > 3 ? ` +${others.length - 3}` : '') || 'Group';
      out.name = conv.name;
      out.canSend = !!(mine && mine.status === 'active');
    }
    return out;
  }

  // ---------- realtime ----------
  app.get('/api/messages/stream', auth, (req, res) => rt.subscribe(req.user.id, req, res));

  // Marks every active conversation as delivered to this user's device and tells the senders.
  async function markDelivered(me) {
    const rows = await db.all(`UPDATE conversation_members cm SET last_delivered_message_id = c.last_message_id FROM conversations c
      WHERE c.id = cm.conversation_id AND cm.user_id = @me AND cm.status = 'active' AND cm.last_delivered_message_id < c.last_message_id
      RETURNING cm.conversation_id`, { me });
    for (const r of rows) rt.publish((await audience(r.conversation_id)).filter((u) => u !== me), 'receipt', { conversationId: r.conversation_id });
  }

  // ---------- inbox ----------
  const VISIBLE_MSG = (alias) => `NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.user_id = @me AND h.message_id = ${alias}.id)
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = @me AND b.blocked_id = ${alias}.user_id AND c.kind = 'group')`;
  async function unreadCounts(me) {
    const r = await db.get(`SELECT
        COALESCE(SUM(CASE WHEN cm.status = 'active' AND NOT cm.muted THEN (
          SELECT COUNT(*) FROM messages x WHERE x.conversation_id = c.id AND x.id > GREATEST(cm.last_read_message_id, cm.cleared_before_id)
            AND x.user_id IS DISTINCT FROM @me AND x.kind <> 'system' AND ${VISIBLE_MSG('x')}) ELSE 0 END), 0) AS unread,
        COUNT(*) FILTER (WHERE cm.status = 'request' AND c.last_message_id > cm.cleared_before_id) AS requests
      FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.user_id = @me`, { me });
    return { unread: Number(r.unread) || 0, requests: Number(r.requests) || 0 };
  }
  app.get('/api/messages/unread', auth, wrap(async (req, res) => {
    await markDelivered(req.user.id);
    res.json(await unreadCounts(req.user.id));
  }));

  app.get('/api/messages/conversations', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const box = req.query.box === 'requests' ? 'request' : 'active';
    await markDelivered(me);
    const rows = await db.all(`SELECT c.*, cm.status, cm.muted, cm.role,
        lm.id AS lm_id, lm.body AS lm_body, lm.kind AS lm_kind, lm.user_id AS lm_user, lm.created_at AS lm_at, lmu.display_name AS lm_name,
        (SELECT COUNT(*) FROM messages x WHERE x.conversation_id = c.id AND x.id > GREATEST(cm.last_read_message_id, cm.cleared_before_id)
          AND x.user_id IS DISTINCT FROM @me AND x.kind <> 'system' AND ${VISIBLE_MSG('x')}) AS unread,
        (SELECT COUNT(*) FROM conversation_members m2 WHERE m2.conversation_id = c.id AND m2.status <> 'left') AS member_count
      FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
      LEFT JOIN LATERAL (SELECT m.* FROM messages m WHERE m.conversation_id = c.id AND m.id > cm.cleared_before_id AND ${VISIBLE_MSG('m')} ORDER BY m.id DESC LIMIT 1) lm ON true
      LEFT JOIN users lmu ON lmu.id = lm.user_id
      WHERE cm.user_id = @me AND cm.status = @box AND (c.kind = 'group' OR lm.id IS NOT NULL)
      ORDER BY COALESCE(lm.id, c.last_message_id) DESC, c.id DESC LIMIT 200`, { me, box });
    const ids = rows.map((r) => r.id);
    const others = ids.length ? await db.all(`SELECT cm.conversation_id, u.id, u.username, u.display_name, u.account_type FROM conversation_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.conversation_id = ANY(@ids) AND cm.user_id <> @me AND cm.status <> 'left' ORDER BY cm.joined_at`, { ids, me }) : [];
    const byConv = new Map();
    for (const o of others) { if (!byConv.has(o.conversation_id)) byConv.set(o.conversation_id, []); byConv.get(o.conversation_id).push(o); }
    const blockedSet = new Set((await db.all('SELECT blocked_id FROM blocks WHERE blocker_id = ?', [me])).map((r) => r.blocked_id));
    // Chat streaks (members messaging on consecutive days, in your time zone). Never fails the inbox.
    const daily = require('../daily/core');
    const streaks = ids.length && box === 'active' ? await daily.userTz(me).then((tz) => daily.conversationStreaks(me, tz, ids)).catch(() => new Map()) : new Map();
    res.json({
      counts: await unreadCounts(me),
      conversations: rows.map((r) => {
        const os = byConv.get(r.id) || [];
        const title = r.kind === 'dm' ? (os[0] ? os[0].display_name : 'Conversation') : (r.name || os.slice(0, 3).map((m) => m.display_name.split(' ')[0]).join(', ') || 'Group');
        return {
          id: r.id, kind: r.kind, title, emoji: r.emoji, photo: r.photo_path ? '/uploads/' + r.photo_path : null, muted: r.muted, status: r.status,
          isPublic: r.is_public, memberCount: r.member_count, unread: r.unread, streak: streaks.has(r.id) ? streaks.get(r.id).days : 0,
          other: r.kind === 'dm' && os[0] ? { ...userShape(os[0]), blocked: blockedSet.has(os[0].id) } : null,
          last: r.lm_id ? { id: r.lm_id, kind: r.lm_kind, text: r.lm_kind === 'system' ? r.lm_body : msgPreview({ kind: r.lm_kind, body: r.lm_body }), own: r.lm_user === me, sender: r.lm_name, at: r.lm_at } : null,
        };
      }),
    });
  }));

  // People you can talk to: those you follow (can DM) and those who follow you (can add to groups).
  app.get('/api/messages/contacts', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const q = String(req.query.q || '').trim().slice(0, 50);
    const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
    const rows = await db.all(`SELECT u.id, u.username, u.display_name, u.account_type, u.bio,
        EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='user' AND f.target_id = u.id) AS i_follow,
        EXISTS(SELECT 1 FROM follows f WHERE f.user_id = u.id AND f.target_type='user' AND f.target_id = @me) AS follows_me
      FROM users u WHERE u.id <> @me AND u.onboarded
        AND (EXISTS(SELECT 1 FROM follows f WHERE f.user_id = @me AND f.target_type='user' AND f.target_id = u.id)
          OR EXISTS(SELECT 1 FROM follows f WHERE f.user_id = u.id AND f.target_type='user' AND f.target_id = @me))
        AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id = @me AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = @me))
        AND (@q = '' OR u.username LIKE @like ESCAPE '\\' OR u.display_name LIKE @like ESCAPE '\\')
      ORDER BY lower(u.display_name) LIMIT 200`, { me, q, like });
    res.json({ contacts: rows.map((u) => ({ ...userShape(u), bio: u.bio, iFollow: u.i_follow, followsMe: u.follows_me, canMessage: u.i_follow })) });
  }));

  // ---------- start a DM ----------
  app.post('/api/messages/dm', auth, limit(40, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const other = await db.get('SELECT * FROM users WHERE id = ?', [intParam(req.body?.userId)]);
    if (!other || !other.onboarded) return bad(res, 'No such person.', 404);
    if (other.id === me) return bad(res, "You can't message yourself.");
    if (await blockedEither(me, other.id)) return bad(res, "You can't message this person.", 403);
    const key = `${Math.min(me, other.id)}:${Math.max(me, other.id)}`;
    let conv = await db.get('SELECT * FROM conversations WHERE dm_key = ?', [key]);
    if (conv) {
      const mem = await db.get('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [conv.id, me]);
      // An existing DM: fine if you follow them, or they already wrote to you (replying to a request).
      if (!(await followsUser(me, other.id)) && !(mem && conv.last_message_id > 0)) return bad(res, `Follow @${other.username} to message them.`, 403);
      return res.json({ conversation: await convPayload(conv, me) });
    }
    if (!(await followsUser(me, other.id))) return bad(res, `Follow @${other.username} to message them.`, 403);
    const theyFollow = await followsUser(other.id, me);
    conv = await db.tx(async (t) => {
      const id = await t.insert("INSERT INTO conversations (kind, dm_key, created_by) VALUES ('dm', ?, ?) ON CONFLICT (dm_key) WHERE dm_key IS NOT NULL DO NOTHING", [key, me]);
      if (!id) return null;
      await t.run("INSERT INTO conversation_members (conversation_id, user_id, role, status) VALUES (?,?,'member','active')", [id, me]);
      await t.run('INSERT INTO conversation_members (conversation_id, user_id, role, status) VALUES (?,?,?,?)', [id, other.id, 'member', theyFollow ? 'active' : 'request']);
      return t.get('SELECT * FROM conversations WHERE id = ?', [id]);
    });
    if (!conv) conv = await db.get('SELECT * FROM conversations WHERE dm_key = ?', [key]); // created concurrently
    res.json({ conversation: await convPayload(conv, me) });
  }));

  // ---------- one conversation ----------
  app.get('/api/messages/c/:id', auth, wrap(async (req, res) => {
    const c = await loadConv(req, res); if (!c) return;
    res.json({ conversation: await convPayload(c.conv, req.user.id), typing: rt.typingIn(c.conv.id, req.user.id) });
  }));

  app.get('/api/messages/c/:id/messages', auth, wrap(async (req, res) => {
    const c = await loadConv(req, res); if (!c) return;
    const me = req.user.id;
    const before = intParam(req.query.before) || MAX_ID;
    const after = intParam(req.query.after) || 0;
    const thread = intParam(req.query.thread) || 0; // reply thread: the root message + its replies
    const rows = await db.all(`SELECT m.*, u.username, u.display_name,
        r.id AS r_id, r.body AS r_body, r.kind AS r_kind, ru.display_name AS r_name, r.user_id AS r_user,
        EXISTS(SELECT 1 FROM message_hidden h2 WHERE h2.user_id = @me AND h2.message_id = r.id) AS r_hidden,
        (SELECT COUNT(*) FROM messages x WHERE x.reply_to_id = m.id AND x.id > @cleared) AS reply_count
      FROM messages m JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN messages r ON r.id = m.reply_to_id LEFT JOIN users ru ON ru.id = r.user_id
      WHERE m.conversation_id = @conv AND m.id > @cleared AND m.id < @before AND m.id > @after AND ${VISIBLE_MSG('m')}
        AND (@thread = 0 OR m.id = @thread OR m.reply_to_id = @thread)
      ORDER BY m.id DESC LIMIT ${PAGE + 1}`, { me, conv: c.conv.id, cleared: c.mem.cleared_before_id, before, after, thread });
    const page = rows.slice(0, PAGE).reverse();
    const ids = page.map((m) => m.id);
    const reacts = ids.length ? await db.all('SELECT r.message_id, r.user_id, r.kind, u.display_name FROM message_reactions r JOIN users u ON u.id = r.user_id WHERE r.message_id = ANY(@ids) ORDER BY r.created_at', { ids }) : [];
    const rmap = new Map();
    for (const r of reacts) { if (!rmap.has(r.message_id)) rmap.set(r.message_id, []); rmap.get(r.message_id).push({ kind: r.kind, userId: r.user_id, name: r.display_name, mine: r.user_id === me }); }
    // Reading a thread you're active in counts as delivered (your device has it).
    if (c.mem.status === 'active' && c.conv.last_message_id > c.mem.last_delivered_message_id) {
      await db.run('UPDATE conversation_members SET last_delivered_message_id = ? WHERE conversation_id = ? AND user_id = ?', [c.conv.last_message_id, c.conv.id, me]);
      rt.publish((await audience(c.conv.id)).filter((u) => u !== me), 'receipt', { conversationId: c.conv.id });
    }
    res.json({
      messages: page.map((m) => ({
        id: m.id, kind: m.kind, body: m.body, createdAt: m.created_at, own: m.user_id === me,
        sender: m.user_id ? { id: m.user_id, username: m.username, displayName: m.display_name } : null,
        media: m.media_path ? { url: '/uploads/' + m.media_path, type: m.media_type } : null,
        replyTo: m.r_id ? { id: m.r_id, text: m.r_hidden ? 'You deleted this message' : msgPreview({ kind: m.r_kind, body: m.r_body }), sender: m.r_name, own: m.r_user === me } : null,
        replyCount: m.reply_count,
        reactions: rmap.get(m.id) || [],
      })),
      hasMore: rows.length > PAGE,
      typing: rt.typingIn(c.conv.id, me),
    });
  }));

  // Send a message (text and/or one photo/video; optional reply-to). Replying to a request accepts it.
  app.post('/api/messages/c/:id/messages', auth, limit(60, 60000), uploadOne, wrap(async (req, res) => {
    const f = req.file;
    const fail = (m, code) => { rmTmp(f); return bad(res, m, code); };
    const c = await loadConv(req, res); if (!c) return rmTmp(f);
    const me = req.user.id;
    const { conv, mem } = c;
    if (conv.kind === 'dm') {
      const o = await dmOther(conv.id, me);
      if (!o || await blockedEither(me, o.id)) return fail("You can't message this person.", 403);
    } else if (mem.status !== 'active') return fail('You are not in this group.', 403);
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (body.length > MAX_BODY) return fail(`Messages are limited to ${MAX_BODY} characters.`);
    if (!body && !f) return fail('Write a message or add a photo.');
    let replyTo = null;
    if (req.body?.replyTo) {
      const r = await db.get('SELECT id FROM messages WHERE id = ? AND conversation_id = ? AND id > ? AND kind <> \'system\'', [intParam(req.body.replyTo), conv.id, mem.cleared_before_id]);
      if (!r) return fail('The message you replied to is gone.');
      replyTo = r.id;
    }
    if (f) { try { await processUpload(f); await storage.save(f.path, f.filename, f.mimetype); } catch (e) { return fail(e.message); } }
    const kind = f ? (IMAGE_TYPES[f.mimetype] ? 'image' : 'video') : 'text';
    const id = await db.tx(async (t) => {
      const mid = await t.insert('INSERT INTO messages (conversation_id, user_id, kind, body, media_path, media_type, reply_to_id) VALUES (?,?,?,?,?,?,?)',
        [conv.id, me, kind, body, f ? f.filename : null, f ? f.mimetype : null, replyTo]);
      await t.run('UPDATE conversations SET last_message_id = ? WHERE id = ?', [mid, conv.id]);
      await t.run("UPDATE conversation_members SET last_read_message_id = ?, last_delivered_message_id = ?, last_read_at = ?, status = CASE WHEN status = 'request' THEN 'active' ELSE status END WHERE conversation_id = ? AND user_id = ?", [mid, mid, nowIso(), conv.id, me]);
      return mid;
    });
    rt.clearTyping(conv.id, me);
    const members = await db.all("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND status IN ('active','request') AND user_id <> ?", [conv.id, me]);
    const recipients = [];
    for (const m of members) if (!(await iBlock(m.user_id, me))) recipients.push(m.user_id);
    // Delivered right away to people whose app is open (an active realtime connection).
    const onlineIds = recipients.filter((u) => rt.online(u));
    if (onlineIds.length) await db.run("UPDATE conversation_members SET last_delivered_message_id = GREATEST(last_delivered_message_id, @id) WHERE conversation_id = @c AND user_id = ANY(@ids) AND status = 'active'", { id, c: conv.id, ids: onlineIds });
    rt.publish(recipients, 'message', { conversationId: conv.id, messageId: id, from: me });
    rt.publish([me], 'message', { conversationId: conv.id, messageId: id, from: me });
    res.json({ message: { id, kind, body, own: true, createdAt: (await db.get('SELECT created_at FROM messages WHERE id = ?', [id])).created_at, media: f ? { url: '/uploads/' + f.filename, type: f.mimetype } : null, replyTo: replyTo ? { id: replyTo } : null, reactions: [] } });
  }));

  app.post('/api/messages/c/:id/read', auth, wrap(async (req, res) => {
    const c = await loadConv(req, res); if (!c) return;
    if (c.mem.status !== 'active') return res.json({ ok: true, receipts: false }); // no read receipts for message requests
    const upTo = Math.min(intParam(req.body?.upTo) || c.conv.last_message_id, c.conv.last_message_id);
    const r = await db.run('UPDATE conversation_members SET last_read_message_id = ?, last_read_at = ?, last_delivered_message_id = GREATEST(last_delivered_message_id, ?) WHERE conversation_id = ? AND user_id = ? AND last_read_message_id < ?',
      [upTo, nowIso(), upTo, c.conv.id, req.user.id, upTo]);
    if (r.changes) rt.publish((await audience(c.conv.id)), 'receipt', { conversationId: c.conv.id });
    res.json({ ok: true, ...(await unreadCounts(req.user.id)) });
  }));

  app.post('/api/messages/c/:id/typing', auth, limit(120, 60000), wrap(async (req, res) => {
    const c = await loadConv(req, res, { needActive: true }); if (!c) return;
    const on = req.body?.on !== false;
    if (on) rt.setTyping(c.conv.id, req.user.id, req.user.display_name); else rt.clearTyping(c.conv.id, req.user.id);
    const others = [];
    for (const u of (await audience(c.conv.id)).filter((x) => x !== req.user.id)) if (!(await iBlock(u, req.user.id))) others.push(u);
    rt.publish(others, 'typing', { conversationId: c.conv.id, user: { id: req.user.id, name: req.user.display_name }, on });
    res.json({ ok: true });
  }));

  app.post('/api/messages/c/:id/accept', auth, wrap(async (req, res) => {
    const c = await loadConv(req, res); if (!c) return;
    await db.run("UPDATE conversation_members SET status = 'active' WHERE conversation_id = ? AND user_id = ? AND status = 'request'", [c.conv.id, req.user.id]);
    res.json({ conversation: await convPayload(c.conv, req.user.id) });
  }));
  // Decline / delete for me: hides everything so far. New messages show up again (as a request if it was one).
  const clearForMe = async (c, uid) => db.run('UPDATE conversation_members SET cleared_before_id = ?, last_read_message_id = GREATEST(last_read_message_id, ?) WHERE conversation_id = ? AND user_id = ?', [c.conv.last_message_id, c.conv.last_message_id, c.conv.id, uid]);
  app.post('/api/messages/c/:id/decline', auth, wrap(async (req, res) => {
    const c = await loadConv(req, res); if (!c) return;
    if (c.mem.status !== 'request') return bad(res, 'This is not a message request.');
    await clearForMe(c, req.user.id);
    res.json({ ok: true });
  }));
  app.delete('/api/messages/c/:id', auth, wrap(async (req, res) => {
    const c = await loadConv(req, res); if (!c) return;
    await clearForMe(c, req.user.id);
    res.json({ ok: true });
  }));
  app.post('/api/messages/c/:id/mute', auth, wrap(async (req, res) => {
    const c = await loadConv(req, res); if (!c) return;
    const muted = !!req.body?.muted;
    await db.run('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?', [muted, c.conv.id, req.user.id]);
    res.json({ muted });
  }));

  // ---------- per-message ----------
  async function loadMsg(req, res) {
    const m = await db.get('SELECT m.*, c.kind AS conv_kind, c.last_message_id FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ?', [intParam(req.params.mid)]);
    const mem = m && await db.get("SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND status IN ('active','request')", [m.conversation_id, req.user.id]);
    if (!m || !mem || m.id <= mem.cleared_before_id) { bad(res, 'Message not found.', 404); return null; }
    return { m, mem };
  }
  app.post('/api/messages/m/:mid/react', auth, limit(120, 60000), wrap(async (req, res) => {
    const x = await loadMsg(req, res); if (!x) return;
    const kind = String(req.body?.kind || '');
    if (!REACTIONS.includes(kind)) return bad(res, 'Unknown reaction.');
    if (x.m.kind === 'system') return bad(res, "You can't react to that.");
    if (x.mem.status !== 'active') return bad(res, 'Accept this message request first.', 403);
    if (x.m.user_id && x.m.user_id !== req.user.id && await blockedEither(req.user.id, x.m.user_id)) return bad(res, "You can't react to this person's messages.", 403);
    await db.run('INSERT INTO message_reactions (message_id, user_id, kind) VALUES (?,?,?) ON CONFLICT (message_id, user_id) DO UPDATE SET kind = EXCLUDED.kind, created_at = EXCLUDED.created_at', [x.m.id, req.user.id, kind]);
    rt.publish(await audience(x.m.conversation_id), 'reaction', { conversationId: x.m.conversation_id, messageId: x.m.id });
    res.json({ ok: true, kind });
  }));
  app.delete('/api/messages/m/:mid/react', auth, wrap(async (req, res) => {
    const x = await loadMsg(req, res); if (!x) return;
    await db.run('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?', [x.m.id, req.user.id]);
    rt.publish(await audience(x.m.conversation_id), 'reaction', { conversationId: x.m.conversation_id, messageId: x.m.id });
    res.json({ ok: true });
  }));
  // Delete for me (the other people in the chat still have it).
  app.delete('/api/messages/m/:mid', auth, wrap(async (req, res) => {
    const x = await loadMsg(req, res); if (!x) return;
    await db.run('INSERT OR IGNORE INTO message_hidden (user_id, message_id) VALUES (?,?)', [req.user.id, x.m.id]);
    res.json({ ok: true });
  }));

  // ---------- groups ----------
  const cleanText = (s, max) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, max);
  const cleanEmoji = (s) => { const v = String(s || '').trim(); return [...v].slice(0, 4).join('').replace(/[<>]/g, ''); };
  async function validTopic(id) {
    if (!id) return null;
    return db.get('SELECT id FROM interests WHERE id = ?', [intParam(id)]);
  }
  async function addableBy(adder, uids) {
    const out = [];
    for (const raw of uids) {
      const uid = intParam(raw);
      if (!uid || uid === adder || out.includes(uid)) continue;
      const u = await db.get('SELECT id, display_name, onboarded FROM users WHERE id = ?', [uid]);
      if (!u || !u.onboarded) throw Object.assign(new Error('One of those people does not exist.'), { code: 404 });
      if (!(await connected(adder, uid))) throw Object.assign(new Error(`You can only add people you follow or who follow you (${u.display_name} isn't).`), { code: 403 });
      if (await blockedEither(adder, uid)) throw Object.assign(new Error(`You can't add ${u.display_name}.`), { code: 403 });
      out.push(uid);
    }
    return out;
  }
  async function joinMembers(t, convId, uids) {
    const last = (await t.get('SELECT last_message_id FROM conversations WHERE id = ?', [convId])).last_message_id;
    for (const uid of uids) {
      // New members start fresh: they don't see the chat history from before they joined.
      await t.run(`INSERT INTO conversation_members (conversation_id, user_id, role, status, cleared_before_id, last_read_message_id) VALUES (?,?,'member','active',?,?)
        ON CONFLICT (conversation_id, user_id) DO UPDATE SET status = 'active', role = 'member', cleared_before_id = EXCLUDED.cleared_before_id, last_read_message_id = EXCLUDED.last_read_message_id, joined_at = to_char(now() AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
      [convId, uid, last, last]);
    }
  }
  const names = async (uids) => (await db.all('SELECT display_name FROM users WHERE id = ANY(@ids) ORDER BY display_name', { ids: uids })).map((r) => r.display_name).join(', ');

  app.post('/api/messages/groups', auth, limit(20, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const b = req.body || {};
    const name = cleanText(b.name, 60);
    const emoji = cleanEmoji(b.emoji);
    const topic = await validTopic(b.topicId);
    if (b.topicId && !topic) return bad(res, 'That topic does not exist.');
    const isPublic = !!b.isPublic;
    if (isPublic && !topic) return bad(res, 'Pick a topic to make a group public.');
    if (isPublic && !name) return bad(res, 'Public groups need a name.');
    if (!Array.isArray(b.memberIds)) return bad(res, 'Choose who to add.');
    if (b.memberIds.length > MAX_GROUP - 1) return bad(res, `Groups can have up to ${MAX_GROUP} people.`);
    let uids;
    try { uids = await addableBy(me, b.memberIds); } catch (e) { return bad(res, e.message, e.code || 400); }
    if (!uids.length && !isPublic) return bad(res, 'Add at least one person.');
    const id = await db.tx(async (t) => {
      const cid = await t.insert("INSERT INTO conversations (kind, name, emoji, topic_id, is_public, created_by) VALUES ('group',?,?,?,?,?)", [name, emoji, topic ? topic.id : null, isPublic, me]);
      await t.run("INSERT INTO conversation_members (conversation_id, user_id, role, status) VALUES (?,?,'admin','active')", [cid, me]);
      await joinMembers(t, cid, uids);
      return cid;
    });
    await systemMessage(id, me, `${req.user.display_name} created the group${name ? ` “${name}”` : ''}${uids.length ? ` and added ${await names(uids)}` : ''}.`);
    res.json({ conversation: await convPayload(await db.get('SELECT * FROM conversations WHERE id = ?', [id]), me) });
  }));

  async function loadGroup(req, res, { admin = false } = {}) {
    const c = await loadConv(req, res); if (!c) return null;
    if (c.conv.kind !== 'group') { bad(res, 'Not a group.'); return null; }
    if (c.mem.status !== 'active') { bad(res, 'You are not in this group.', 403); return null; }
    if (admin && c.mem.role !== 'admin') { bad(res, 'Only the group admin can do that.', 403); return null; }
    return c;
  }
  app.patch('/api/messages/groups/:id', auth, wrap(async (req, res) => {
    const c = await loadGroup(req, res, { admin: true }); if (!c) return;
    const b = req.body || {};
    const next = { name: c.conv.name, emoji: c.conv.emoji, topic_id: c.conv.topic_id, is_public: c.conv.is_public };
    if ('name' in b) next.name = cleanText(b.name, 60);
    if ('emoji' in b) next.emoji = cleanEmoji(b.emoji);
    if ('topicId' in b) { if (b.topicId) { const t = await validTopic(b.topicId); if (!t) return bad(res, 'That topic does not exist.'); next.topic_id = t.id; } else next.topic_id = null; }
    if ('isPublic' in b) next.is_public = !!b.isPublic;
    if (next.is_public && !next.topic_id) return bad(res, 'Pick a topic to make a group public.');
    if (next.is_public && !next.name) return bad(res, 'Public groups need a name.');
    await db.run('UPDATE conversations SET name = ?, emoji = ?, topic_id = ?, is_public = ? WHERE id = ?', [next.name, next.emoji, next.topic_id, next.is_public, c.conv.id]);
    if (next.name !== c.conv.name) await systemMessage(c.conv.id, req.user.id, next.name ? `${req.user.display_name} named the group “${next.name}”.` : `${req.user.display_name} removed the group name.`);
    if (next.is_public !== c.conv.is_public) await systemMessage(c.conv.id, req.user.id, next.is_public ? `${req.user.display_name} made the group public on its topic page.` : `${req.user.display_name} made the group private.`);
    res.json({ conversation: await convPayload(await db.get('SELECT * FROM conversations WHERE id = ?', [c.conv.id]), req.user.id) });
  }));
  app.post('/api/messages/groups/:id/photo', auth, uploadOne, wrap(async (req, res) => {
    const f = req.file;
    const c = await loadGroup(req, res, { admin: true }); if (!c) return rmTmp(f);
    if (!f || !IMAGE_TYPES[f.mimetype]) { rmTmp(f); return bad(res, 'Choose a photo (JPEG, PNG, GIF or WebP).'); }
    try { await processUpload(f); await storage.save(f.path, f.filename, f.mimetype); } catch (e) { rmTmp(f); return bad(res, e.message); }
    await db.run('UPDATE conversations SET photo_path = ? WHERE id = ?', [f.filename, c.conv.id]);
    if (c.conv.photo_path) await storage.remove(c.conv.photo_path);
    await systemMessage(c.conv.id, req.user.id, `${req.user.display_name} changed the group photo.`);
    res.json({ conversation: await convPayload(await db.get('SELECT * FROM conversations WHERE id = ?', [c.conv.id]), req.user.id) });
  }));
  app.post('/api/messages/groups/:id/members', auth, wrap(async (req, res) => {
    const c = await loadGroup(req, res); if (!c) return;
    const list = Array.isArray(req.body?.userIds) ? req.body.userIds : [];
    let uids;
    try { uids = await addableBy(req.user.id, list); } catch (e) { return bad(res, e.message, e.code || 400); }
    const already = new Set((await db.all("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND status = 'active'", [c.conv.id])).map((r) => r.user_id));
    uids = uids.filter((u) => !already.has(u));
    if (!uids.length) return bad(res, 'Everyone you picked is already here.');
    if (already.size + uids.length > MAX_GROUP) return bad(res, `Groups can have up to ${MAX_GROUP} people.`);
    await db.tx((t) => joinMembers(t, c.conv.id, uids));
    await systemMessage(c.conv.id, req.user.id, `${req.user.display_name} added ${await names(uids)}.`);
    res.json({ conversation: await convPayload(c.conv, req.user.id) });
  }));
  async function leave(conv, uid, actorName, removedBy) {
    await db.run("UPDATE conversation_members SET status = 'left', role = 'member' WHERE conversation_id = ? AND user_id = ?", [conv.id, uid]);
    rt.clearTyping(conv.id, uid);
    const admins = await db.get("SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ? AND status = 'active' AND role = 'admin'", [conv.id]);
    if (!admins.n) { // hand admin to the longest-standing member
      const next = await db.get("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND status = 'active' ORDER BY joined_at, user_id LIMIT 1", [conv.id]);
      if (next) await db.run("UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?", [conv.id, next.user_id]);
    }
    await systemMessage(conv.id, removedBy || uid, removedBy ? `${removedBy === uid ? actorName : (await names([removedBy]))} removed ${actorName}.` : `${actorName} left the group.`);
    rt.publish([uid], 'conversation', { conversationId: conv.id, left: true });
  }
  app.delete('/api/messages/groups/:id/members/:uid', auth, wrap(async (req, res) => {
    const c = await loadGroup(req, res); if (!c) return;
    const uid = intParam(req.params.uid);
    if (uid === req.user.id) { await leave(c.conv, uid, req.user.display_name); return res.json({ ok: true, left: true }); }
    if (c.mem.role !== 'admin') return bad(res, 'Only the group admin can remove people.', 403);
    const t = await db.get("SELECT cm.user_id, u.display_name FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? AND cm.user_id = ? AND cm.status = 'active'", [c.conv.id, uid]);
    if (!t) return bad(res, 'That person is not in this group.', 404);
    await leave(c.conv, uid, t.display_name, req.user.id);
    res.json({ conversation: await convPayload(c.conv, req.user.id) });
  }));
  app.post('/api/messages/groups/:id/leave', auth, wrap(async (req, res) => {
    const c = await loadGroup(req, res); if (!c) return;
    await leave(c.conv, req.user.id, req.user.display_name);
    res.json({ ok: true });
  }));
  // Public topic groups: listed on the topic page; joining is a deliberate tap.
  app.get('/api/messages/groups/public', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const cat = await db.get("SELECT id FROM interests WHERE kind='category' AND slug = ?", [String(req.query.category || '')]);
    if (!cat) return bad(res, 'No such topic.', 404);
    const rows = await db.all(`SELECT c.id, c.name, c.emoji, c.photo_path, i.name AS topic_name,
        (SELECT COUNT(*) FROM conversation_members m WHERE m.conversation_id = c.id AND m.status = 'active') AS members,
        EXISTS(SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.user_id = @me AND m.status = 'active') AS joined
      FROM conversations c JOIN interests i ON i.id = c.topic_id
      WHERE c.kind = 'group' AND c.is_public AND (i.id = @cat OR i.parent_id = @cat)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = c.created_by AND b.blocked_id = @me)
      ORDER BY members DESC, c.id DESC LIMIT 50`, { me, cat: cat.id });
    res.json({ groups: rows.filter((r) => r.members > 0).map((r) => ({ id: r.id, name: r.name, emoji: r.emoji, photo: r.photo_path ? '/uploads/' + r.photo_path : null, topic: r.topic_name, members: r.members, joined: r.joined })) });
  }));
  app.post('/api/messages/groups/:id/join', auth, wrap(async (req, res) => {
    const me = req.user.id;
    const conv = await db.get("SELECT * FROM conversations WHERE id = ? AND kind = 'group'", [intParam(req.params.id)]);
    if (!conv || !conv.is_public) return bad(res, 'Group not found.', 404);
    if (conv.created_by && await iBlock(conv.created_by, me)) return bad(res, 'Group not found.', 404);
    const mem = await db.get('SELECT status FROM conversation_members WHERE conversation_id = ? AND user_id = ?', [conv.id, me]);
    if (mem && mem.status === 'active') return res.json({ conversation: await convPayload(conv, me) });
    const n = await db.get("SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id = ? AND status = 'active'", [conv.id]);
    if (!n.n) return bad(res, 'Group not found.', 404);
    if (n.n >= MAX_GROUP) return bad(res, 'This group is full.');
    await db.tx((t) => joinMembers(t, conv.id, [me]));
    await systemMessage(conv.id, me, `${req.user.display_name} joined the group.`);
    res.json({ conversation: await convPayload(conv, me) });
  }));

  // ---------- blocks & reports ----------
  app.get('/api/blocks', auth, wrap(async (req, res) => {
    const rows = await db.all('SELECT u.id, u.username, u.display_name, u.account_type, b.created_at FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC', [req.user.id]);
    res.json({ blocked: rows.map((u) => ({ ...userShape(u), since: u.created_at })) });
  }));
  app.post('/api/blocks', auth, limit(30, 60000), wrap(async (req, res) => {
    const uid = intParam(req.body?.userId);
    if (!uid || uid === req.user.id || !(await db.get('SELECT 1 AS x FROM users WHERE id = ?', [uid]))) return bad(res, 'No such person.', 404);
    await db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?,?)', [req.user.id, uid]);
    res.json({ blocked: true });
  }));
  app.delete('/api/blocks/:uid', auth, wrap(async (req, res) => {
    await db.run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [req.user.id, intParam(req.params.uid)]);
    res.json({ blocked: false });
  }));
  app.post('/api/reports', auth, limit(10, 60000), wrap(async (req, res) => {
    const me = req.user.id;
    const b = req.body || {};
    const reason = cleanText(b.reason, 500);
    if (!reason) return bad(res, 'Tell us what is wrong.');
    let targetUser = intParam(b.userId) || null; let convId = null; let msgId = null; let snapshot = null;
    if (b.messageId) {
      const m = await db.get('SELECT m.* FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ? AND cm.status <> \'left\' WHERE m.id = ?', [me, intParam(b.messageId)]);
      if (!m) return bad(res, 'Message not found.', 404);
      msgId = m.id; convId = m.conversation_id; targetUser = m.user_id; snapshot = (m.body || '').slice(0, 2000) + (m.media_path ? ` [media ${m.media_path}]` : '');
    } else if (b.conversationId) {
      const cm = await db.get("SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND status <> 'left'", [intParam(b.conversationId), me]);
      if (!cm) return bad(res, 'Conversation not found.', 404);
      convId = intParam(b.conversationId);
    }
    if (targetUser === me) return bad(res, "You can't report yourself.");
    if (targetUser && !(await db.get('SELECT 1 AS x FROM users WHERE id = ?', [targetUser]))) return bad(res, 'No such person.', 404);
    if (!targetUser && !convId) return bad(res, 'Say who or what you are reporting.');
    await db.run('INSERT INTO reports (reporter_id, target_user_id, conversation_id, message_id, message_body, reason) VALUES (?,?,?,?,?,?)', [me, targetUser, convId, msgId, snapshot, reason]);
    if (b.block && targetUser) await db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?,?)', [me, targetUser]);
    res.json({ ok: true, blocked: !!(b.block && targetUser) });
  }));
};
module.exports.REACTIONS = REACTIONS;
