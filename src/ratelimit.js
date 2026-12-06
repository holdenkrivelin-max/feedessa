// Rate limiting with a pluggable store behind one tiny interface:
//   store.hit(key, windowMs) -> Promise<{ count, resetAt }>
// MemoryStore: per-instance, zero I/O (default for general API traffic).
// PgStore: shared by every instance through an UNLOGGED Postgres table (default for auth/write-sensitive
//   limits in production, so scaling out doesn't multiply an attacker's budget). Swap in a Redis store later
//   by implementing the same hit() method.
const { db } = require('./db');
const log = require('./log');

class MemoryStore {
  constructor() { this.m = new Map(); this.timer = setInterval(() => this.sweep(), 60000); this.timer.unref(); }
  async hit(key, windowMs) {
    const now = Date.now();
    const start = now - (now % windowMs);
    let e = this.m.get(key);
    if (!e || e.start !== start) { e = { start, count: 0, exp: start + windowMs }; this.m.set(key, e); }
    e.count++;
    return { count: e.count, resetAt: e.exp };
  }
  sweep() { const now = Date.now(); for (const [k, e] of this.m) if (e.exp < now) this.m.delete(k); }
  reset() { this.m.clear(); }
}

class PgStore {
  constructor() { this.timer = setInterval(() => db.run('DELETE FROM rate_limits WHERE window_start < ?', [Date.now() - 3600e3]).catch(() => {}), 600000); this.timer.unref(); }
  async hit(key, windowMs) {
    const now = Date.now();
    const start = now - (now % windowMs);
    const r = await db.get(`INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN rate_limits.window_start = EXCLUDED.window_start THEN rate_limits.count + 1 ELSE 1 END,
        window_start = EXCLUDED.window_start
      RETURNING count`, [key, start]);
    return { count: r.count, resetAt: start + windowMs };
  }
}

const memory = new MemoryStore();
let pgStore = null;
function storeFor(kind) {
  const want = kind || process.env.RATE_LIMIT_STORE || (process.env.NODE_ENV === 'production' ? 'postgres' : 'memory');
  if (want === 'postgres') return (pgStore = pgStore || new PgStore());
  return memory;
}

/**
 * limiter({ name, max, windowMs, by, store, message })
 *   by: 'ip' | 'user' | 'user-or-ip' (default) | (req) => string
 * Sets RateLimit-* headers (IETF draft) and Retry-After on 429. Fails OPEN if the store errors
 * (a database hiccup should not lock everyone out), and logs it.
 */
function limiter({ name, max, windowMs, by = 'user-or-ip', store, message = 'Too many attempts. Please wait a minute and try again.' }) {
  const s = typeof store === 'object' && store ? store : storeFor(store);
  const keyOf = typeof by === 'function' ? by
    : by === 'ip' ? (req) => 'ip:' + req.ip
      : by === 'user' ? (req) => (req.user ? 'u:' + req.user.id : 'ip:' + req.ip)
        : (req) => (req.user ? 'u:' + req.user.id : 'ip:' + req.ip);
  return async (req, res, next) => {
    if (process.env.RATE_LIMIT_DISABLED === '1') return next();
    let r;
    try { r = await s.hit(`${name}:${windowMs}:${keyOf(req)}`, windowMs); } catch (e) { log.warn('ratelimit.store_error', { name, err: e.message }); return next(); }
    const remaining = Math.max(0, max - r.count);
    const reset = Math.max(0, Math.ceil((r.resetAt - Date.now()) / 1000));
    res.set({ 'RateLimit-Limit': String(max), 'RateLimit-Remaining': String(remaining), 'RateLimit-Reset': String(reset) });
    if (r.count > max) {
      res.set('Retry-After', String(reset || 1));
      return res.status(429).json({ error: message });
    }
    next();
  };
}
module.exports = { limiter, MemoryStore, PgStore, memory };
