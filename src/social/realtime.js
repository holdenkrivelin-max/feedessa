// In-process realtime for messages: Server-Sent Events + ephemeral typing state.
// Single-instance by design (Render free runs one instance). Clients fall back to polling if the
// stream drops. To run several instances, swap publish() for Postgres LISTEN/NOTIFY or Redis pub/sub.
const streams = new Map(); // userId -> Set<res>
const typing = new Map(); // conversationId -> Map<userId, { name, until }>
const MAX_STREAMS_PER_USER = 5;

function subscribe(userId, req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 4000\n\n');
  let set = streams.get(userId);
  if (!set) streams.set(userId, (set = new Set()));
  if (set.size >= MAX_STREAMS_PER_USER) { const oldest = set.values().next().value; set.delete(oldest); try { oldest.end(); } catch { /* gone */ } }
  set.add(res);
  send(res, 'hello', { ok: true });
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25000);
  req.on('close', () => { clearInterval(ping); set.delete(res); if (!set.size) streams.delete(userId); });
}
function send(res, event, data) { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ } }
function publish(userIds, event, data) {
  for (const uid of new Set(userIds)) for (const res of streams.get(uid) || []) send(res, event, data);
}
function setTyping(convId, userId, name) {
  let m = typing.get(convId);
  if (!m) typing.set(convId, (m = new Map()));
  m.set(userId, { name, until: Date.now() + 6000 });
}
function clearTyping(convId, userId) { const m = typing.get(convId); if (m) { m.delete(userId); if (!m.size) typing.delete(convId); } }
function typingIn(convId, exceptUserId) {
  const m = typing.get(convId); if (!m) return [];
  const now = Date.now(); const out = [];
  for (const [uid, v] of m) { if (v.until < now) m.delete(uid); else if (uid !== exceptUserId) out.push({ id: uid, name: v.name }); }
  return out;
}
setInterval(() => { const now = Date.now(); for (const [c, m] of typing) { for (const [u, v] of m) if (v.until < now) m.delete(u); if (!m.size) typing.delete(c); } }, 30000).unref();
const online = (userId) => streams.has(userId);
// Graceful shutdown: end every open stream so server.close() can finish.
function closeAll() { for (const set of streams.values()) for (const res of set) { try { res.end(); } catch { /* gone */ } } streams.clear(); }

module.exports = { closeAll, subscribe, publish, setTyping, clearTyping, typingIn, online };
