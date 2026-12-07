// Live updates over Server-Sent Events, fed by Postgres LISTEN/NOTIFY (triggers in migration 009).
// Works on free hosting: one extra DB connection per app instance, plain HTTP streaming to browsers.
// Every instance listens, so it scales horizontally with no broker. Turn off with REALTIME=off; clients then
// fall back to polling /api/feed/updates. Note: LISTEN needs a session-mode connection (Supabase *Session*
// pooler on :5432 or a direct connection) - the transaction pooler (:6543) can't LISTEN; we detect that and
// report realtime as unavailable instead of failing.
//
// Events sent to a viewer only concern sources they follow (or their own posts):
//   post   {id}                      a new post from a followed source -> client shows "N new posts"
//   counts {id, likes, comments}     live like/comment counters for posts they can see
//   post   {item:true, src}          new items from a public source that reaches their feed
//   notif  {}                        a new notification for them (bell badge)
const { Client } = require('pg');
const { db, getUrl, sslForUrl, stripSslParams } = require('./db');
const log = require('./log');

const CHANNEL = 'feedessa_events';
const MAX_PER_USER = Number(process.env.SSE_MAX_PER_USER) || 5;
const MAX_TOTAL = Number(process.env.SSE_MAX_CONNECTIONS) || 2000;
const HEARTBEAT_MS = 25000;

const viewers = new Map(); // userId -> { conns: Set<res>, follows: {user,subject,community,category,center: Set} }
let total = 0;
let client = null;
let available = false;
let stopping = false;
let retryMs = 1000;
let hbTimer = null;
const probes = new Map();

const enabled = () => (process.env.REALTIME || 'on').toLowerCase() !== 'off';

async function loadFollows(uid) {
  const f = { user: new Set(), subject: new Set(), community: new Set(), category: new Set(), center: new Set(), product: new Set() };
  for (const r of await db.all('SELECT target_type AS t, target_id AS id FROM follows WHERE user_id = ?', [uid])) if (f[r.t]) f[r.t].add(r.id);
  // public sources whose items reach this feed (followed directly, or through a followed topic / whole category)
  try { const { prefParams } = require('./lib'); f.source = new Set((await require('./follow').feedSources(uid, await prefParams(uid))).keys()); } catch { f.source = new Set(); }
  return f;
}
function sees(uid, f, ev) {
  if (ev.u === uid) return true;
  if (ev.au === 'place') return Array.isArray(ev.ce) && ev.ce.some((x) => f.center.has(x)); // place updates: place followers only
  if (ev.pr && f.product.has(ev.pr)) return true;
  if (f.user.has(ev.u) || (ev.s && f.subject.has(ev.s)) || (ev.co && f.community.has(ev.co)) || f.category.has(ev.c)) return true;
  return Array.isArray(ev.ce) && ev.ce.some((x) => f.center.has(x));
}
function send(res, event, data) { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ } }

async function dispatch(ev) {
  if (ev.t === 'follows' || ev.t === 'notif') {
    const v = viewers.get(ev.to);
    if (!v) return;
    if (ev.t === 'follows') { try { v.follows = await loadFollows(ev.to); } catch { /* keep old */ } }
    else for (const res of v.conns) send(res, 'notif', {});
    return;
  }
  if (ev.t === 'items') { // new items from a public source: everyone whose feed includes it gets the "new posts" pill
    for (const [, v] of viewers) if (v.follows.source && v.follows.source.has(ev.src)) for (const res of v.conns) send(res, 'post', { item: true, src: ev.src });
    return;
  }
  if (ev.t !== 'post' && ev.t !== 'counts') return;
  for (const [uid, v] of viewers) {
    if (!sees(uid, v.follows, ev)) continue;
    if (ev.t === 'post') { if (ev.u !== uid) for (const res of v.conns) send(res, 'post', { id: ev.id }); }
    else for (const res of v.conns) send(res, 'counts', { id: ev.id, likes: ev.likes, comments: ev.comments });
  }
}

async function connect() {
  if (!enabled() || stopping) return;
  const url = process.env.REALTIME_DATABASE_URL || getUrl();
  let port = '';
  try { port = new URL(url).port; } catch { /* ignore */ }
  if (port === '6543' && !process.env.REALTIME_DATABASE_URL) {
    log.warn('realtime.transaction_pooler', { hint: 'LISTEN needs a session connection; set REALTIME_DATABASE_URL to the Session pooler (:5432) URL. Clients will poll.' });
    return;
  }
  const c = new Client({ connectionString: stripSslParams(url), ssl: sslForUrl(url), keepAlive: true });
  c.on('notification', (m) => { if (m.channel !== CHANNEL) return; let ev; try { ev = JSON.parse(m.payload); } catch { return; } if (ev.t === 'probe') { if (probes.has(ev.k)) probes.get(ev.k)(); return; } dispatch(ev).catch((e) => log.warn('realtime.dispatch_failed', { err: e.message })); });
  const onDown = (e) => {
    if (client !== c) return;
    client = null; available = false;
    if (stopping) return;
    log.warn('realtime.listener_down', { err: e && e.message, retryMs });
    setTimeout(connect, retryMs).unref();
    retryMs = Math.min(retryMs * 2, 60000);
  };
  c.on('error', onDown);
  c.on('end', () => onDown(new Error('connection ended')));
  try {
    await c.connect();
    await c.query(`LISTEN ${CHANNEL}`);
    client = c;
    // Prove delivery end-to-end (a pooler may accept LISTEN yet never deliver): NOTIFY through the pool.
    const k = Math.random().toString(36).slice(2);
    const ok = await new Promise((resolve) => {
      const t = setTimeout(() => { probes.delete(k); resolve(false); }, 5000);
      probes.set(k, () => { clearTimeout(t); probes.delete(k); resolve(true); });
      db.run('SELECT pg_notify(?, ?)', [CHANNEL, JSON.stringify({ t: 'probe', k })]).catch(() => resolve(false));
    });
    if (!ok) throw new Error('LISTEN accepted but notifications are not delivered');
    available = true; retryMs = 1000;
    log.info('realtime.listening', { channel: CHANNEL });
  } catch (e) {
    if (client === c) client = null;
    try { await c.end(); } catch { /* ignore */ }
    log.warn('realtime.unavailable', { err: e.message, retryMs });
    if (!stopping) { setTimeout(connect, retryMs).unref(); retryMs = Math.min(retryMs * 2, 300000); }
  }
}

function start() {
  if (!enabled()) { log.info('realtime.disabled'); return; }
  connect();
  hbTimer = setInterval(() => { for (const v of viewers.values()) for (const res of v.conns) { try { res.write(': hb\n\n'); } catch { /* closed */ } } }, HEARTBEAT_MS);
  hbTimer.unref();
}

// GET /api/stream (auth required by caller)
async function stream(req, res) {
  if (!enabled() || !available) return res.status(503).json({ error: 'Live updates are unavailable right now.', fallback: 'poll' });
  const uid = req.user.id;
  let v = viewers.get(uid);
  if (total >= MAX_TOTAL || (v && v.conns.size >= MAX_PER_USER)) return res.status(429).json({ error: 'Too many live connections.', fallback: 'poll' });
  if (!v) { v = { conns: new Set(), follows: await loadFollows(uid) }; viewers.set(uid, v); }
  res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 15000\n\n');
  send(res, 'hello', { ok: true });
  v.conns.add(res); total++;
  req.on('close', () => {
    if (v.conns.delete(res)) total--;
    if (!v.conns.size && viewers.get(uid) === v) viewers.delete(uid);
  });
}

async function stop() {
  stopping = true;
  clearInterval(hbTimer);
  for (const v of viewers.values()) for (const res of v.conns) { try { res.end(); } catch { /* ignore */ } }
  viewers.clear(); total = 0;
  if (client) { const c = client; client = null; available = false; try { await c.end(); } catch { /* ignore */ } }
}
module.exports = { start, stop, stream, status: () => ({ enabled: enabled(), available, connections: total }) };
