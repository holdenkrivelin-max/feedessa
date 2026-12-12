// Express app factory. Stateless by design: sessions live in Postgres, rate-limit counters for auth live in
// Postgres (production), jobs live in Postgres, realtime fans out via Postgres NOTIFY - so any number of
// identical instances can sit behind a load balancer.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const compression = require('compression');
const { db, ROOT, DATA_DIR, IS_PROD, features } = require('./db');
const { bad } = require('./lib');
const storage = require('./storage');
const log = require('./log');
const realtime = require('./realtime');
const jobs = require('./jobs');
const assets = require('./assets');
const { limiter } = require('./ratelimit');
const { IMAGE_HOSTS: PRODUCT_IMAGE_HOSTS } = require('./ftf/products');

// Session secret: SESSION_SECRET env (required in production - the filesystem is ephemeral there).
function loadSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) return process.env.SESSION_SECRET;
  if (IS_PROD) throw new Error('SESSION_SECRET (16+ characters) is required in production.');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const f = path.join(DATA_DIR, '.session-secret');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { /* create */ }
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}

const REQ_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const state = { shuttingDown: false };

function buildApp() {
  const SECRET = loadSecret();
  const app = express();
  app.disable('x-powered-by');
  app.locals.state = state;
  const tp = process.env.TRUST_PROXY || (IS_PROD ? '1' : '');
  if (tp) app.set('trust proxy', tp === '1' ? 1 : tp === 'true' ? true : /^\d+$/.test(tp) ? Number(tp) : tp);

  // ---------- request id + structured access log ----------
  app.use((req, res, next) => {
    const incoming = req.get('x-request-id');
    const reqId = incoming && REQ_ID_RE.test(incoming) ? incoming : crypto.randomUUID();
    req.id = reqId;
    res.set('X-Request-Id', reqId);
    const t0 = process.hrtime.bigint();
    const urlPath = req.path; // capture now: mounted routers rewrite req.path
    res.on('finish', () => {
      if (urlPath === '/healthz' || urlPath === '/readyz') return;
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      const lvl = res.statusCode >= 500 ? 'error' : ms > 1500 ? 'warn' : process.env.LOG_REQUESTS === '0' ? null : 'info';
      if (lvl) log[lvl]('http', { reqId, method: req.method, path: urlPath, status: res.statusCode, ms: Math.round(ms * 10) / 10, uid: req.user ? req.user.id : undefined });
    });
    log.als.run({ reqId }, next);
  });

  // ---------- security headers (helmet) ----------
  const so = storage.origin();
  const media = so ? [so] : [];
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'blob:', ...media, ...PRODUCT_IMAGE_HOSTS, 'https:'], // https: = thumbnails from followed sources' feeds; product hosts listed explicitly too
        'media-src': ["'self'", 'blob:', ...media],
        'style-src': ["'self'", "'unsafe-inline'"],
        'script-src': ["'self'"],
        'connect-src': ["'self'", 'https://photon.komoot.io', 'https://geocoding-api.open-meteo.com', ...media],
        'worker-src': ["'self'"],
        'manifest-src': ["'self'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'none'"],
        'form-action': ["'self'"],
        'object-src': ["'none'"],
        ...(IS_PROD ? { 'upgrade-insecure-requests': [] } : {}),
      },
    },
    crossOriginEmbedderPolicy: false, // media comes from the storage origin via signed URLs
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'same-origin' },
    frameguard: { action: 'deny' },
    strictTransportSecurity: IS_PROD && process.env.COOKIE_SECURE !== '0' ? { maxAge: 15552000, includeSubDomains: false } : false,
  }));
  app.use((req, res, next) => { res.set('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=(), payment=(), usb=(), interest-cohort=(), browsing-topics=(), publickey-credentials-get=(self), publickey-credentials-create=(self)'); next(); });

  // ---------- health ----------
  // /healthz: liveness + DB reachability (Render's health check). /readyz: also false while draining.
  const dbPing = () => Promise.race([db.get('SELECT 1 AS ok'), new Promise((_, rej) => setTimeout(() => rej(new Error('db timeout')), 3000))]);
  app.get('/healthz', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await dbPing(); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });
  app.get('/readyz', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (state.shuttingDown) return res.status(503).json({ ok: false, reason: 'shutting down' });
    try {
      await dbPing();
      res.json({ ok: true, realtime: realtime.status(), jobs: jobs.stats(), search: { trigram: features.trgm } });
    } catch { res.status(503).json({ ok: false, reason: 'database' }); }
  });

  // ---------- compression (brotli/gzip), never for the SSE stream ----------
  app.use(compression({
    threshold: 1024,
    filter: (req, res) => (/^\/api\/(messages\/)?stream$/.test(req.path) || String(res.getHeader('Content-Type') || '').includes('text/event-stream') ? false : compression.filter(req, res)),
  }));

  app.use(express.json({ limit: '50kb', strict: true }));
  app.use(express.urlencoded({ extended: false, limit: '10kb', parameterLimit: 50 }));
  // Express 5 leaves req.body undefined when no parser ran (no body, text/plain, ...): routes always get an object.
  // Postgres text cannot hold NUL bytes, so reject them up front instead of failing deep inside a query.
  const hasNul = (v, d = 0) => (typeof v === 'string' ? v.includes('\u0000')
    : v && typeof v === 'object' && d < 8 ? Object.keys(v).some((k) => k.includes('\u0000') || hasNul(v[k], d + 1)) : false);
  app.use((req, res, next) => {
    if (req.body === undefined || req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) req.body = {};
    if (hasNul(req.body) || hasNul(req.query)) return bad(res, 'Text cannot contain null characters.', 400);
    next();
  });
  app.use(cookieParser(SECRET));

  // CSRF defense in depth on top of SameSite=Lax session cookies: a state-changing request must come from
  // this origin. Browsers always send Origin (or at least Sec-Fetch-Site) on fetch/XHR/form POSTs, so a
  // cross-site page can't forge one; non-browser clients that send neither carry no browser cookies anyway.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    const host = req.get('host');
    if (origin) {
      let ok = false;
      try { ok = new URL(origin).host === host; } catch { /* bad origin */ }
      if (!ok) return bad(res, 'Cross-site request blocked.', 403);
    } else {
      const site = req.get('sec-fetch-site');
      if (site && site !== 'same-origin' && site !== 'none') return bad(res, 'Cross-site request blocked.', 403);
      const ref = req.get('referer');
      if (ref) { let ok = false; try { ok = new URL(ref).host === host; } catch { /* bad referer */ } if (!ok) return bad(res, 'Cross-site request blocked.', 403); }
    }
    next();
  });

  // ---------- sessions (stored in Postgres: any instance can serve any request) ----------
  const COOKIE = 'fsid';
  const SESSION_DAYS = 30;
  const secure = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === '1' : IS_PROD;
  const uaOf = (req) => String((req && req.get('user-agent')) || '').slice(0, 300);
  // Coarse network hint for the sessions list (first 3 octets / 3 hextets), never the full address.
  const ipHint = (req) => { const ip = String((req && req.ip) || '').replace(/^::ffff:/, ''); return ip.includes(':') ? ip.split(':').slice(0, 3).join(':') + '::' : ip.split('.').slice(0, 3).join('.') + '.x'; };
  app.locals.startSession = async (res, userId, req, method = 'password') => {
    const id = crypto.randomBytes(32).toString('hex');
    await db.run('INSERT INTO sessions (id, user_id, expires_at, user_agent, ip_hint, last_seen_at, method) VALUES (?,?,?,?,?,?,?)', [id, userId, Date.now() + SESSION_DAYS * 864e5, uaOf(req), req ? ipHint(req) : '', new Date().toISOString(), method]);
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: 'lax', signed: true, maxAge: SESSION_DAYS * 864e5, secure, path: '/' });
    return id;
  };
  app.locals.endSession = async (req, res) => {
    const sid = req.signedCookies[COOKIE];
    if (sid) await db.run('DELETE FROM sessions WHERE id = ?', [sid]);
    res.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure });
  };
  app.locals.cookieSecure = secure;
  app.use(async (req, res, next) => {
    try {
      const sid = req.signedCookies[COOKIE];
      if (typeof sid === 'string' && /^[a-f0-9]{64}$/.test(sid)) {
        const row = await db.get('SELECT u.*, s.last_seen_at AS s_last_seen FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?', [sid, Date.now()]);
        if (row) {
          req.sessionId = sid;
          // "Last active" for the sessions list, written at most every 5 minutes per session.
          if (!row.s_last_seen || Date.now() - Date.parse(row.s_last_seen) > 300000) db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', [new Date().toISOString(), sid]).catch(() => {});
          delete row.s_last_seen;
          req.user = row;
        }
      }
      next();
    } catch (e) { next(e); }
  });

  // Public links may carry the sharer's ?ref=<username>: remember it (signed cookie) and count the open.
  app.use(require('./share').refMiddleware(app));

  // ---------- API-wide rate limits (per user when signed in, else per IP; per instance, in memory) ----------
  const RPM = Number(process.env.API_RATE_PER_MIN) || 600;
  const WPM = Number(process.env.API_WRITE_RATE_PER_MIN) || 120;
  const apiAll = limiter({ name: 'api', max: RPM, windowMs: 60000, store: 'memory', message: 'Slow down a little - too many requests. Try again in a minute.' });
  const apiWrite = limiter({ name: 'apiw', max: WPM, windowMs: 60000, store: 'memory', message: 'Slow down a little - too many changes at once. Try again in a minute.' });
  app.use('/api', (req, res, next) => (req.path === '/stream' || req.path === '/messages/stream' ? next() : apiAll(req, res, next)));
  app.use('/api', (req, res, next) => (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : apiWrite(req, res, next)));
  app.use('/api', (req, res, next) => { if (!res.get('Cache-Control')) res.set('Cache-Control', 'private, no-store'); next(); });

  require('./safety/crypto').setMasterSecret(SECRET);
  app.use('/api', require('./safety').standingGate);
  app.use('/api', require('./follow').openMiddleware()); // private "you keep opening X" counts for Becka (never a follow)
  require('./routes/account')(app);
  require('./safety')(app);
  require('./routes/discover')(app);
  require('./routes/posts')(app);
  require('./routes/captures')(app);
  require('./routes/becka')(app);
  require('./routes/beck')(app);
  require('./routes/sources')(app);
  require('./permalink')(app);
  require('./share')(app);
  require('./daily')(app);
  require('./ftf/routes')(app);
  require('./follow/routes')(app);
  require('./feedtab')(app);
  require('./profilekit')(app);
  require('./invites')(app);
  require('./invites').beckaInviteExtra(app);
  require('./social')(app);
  require('./media-jobs');

  // Live updates (SSE). Clients fall back to polling /api/feed/updates when this answers 503.
  app.get('/api/stream', app.locals.auth, realtime.stream);
  app.get('/api/live', app.locals.auth, (req, res) => res.json(realtime.status()));

  // Uploaded media: signed-in users only. Local disk in dev, signed Supabase URL redirect in production.
  app.get('/uploads/:name', (req, res, next) => (req.user ? next() : res.status(401).end()), storage.serve);

  // ---------- static: fingerprinted assets, ETags, long cache for hashed URLs ----------
  const pub = path.join(ROOT, 'public');
  const st = assets.middleware(pub);
  app.locals.assets = st.assets;
  app.get(['/', '/index.html'], st.sendHtml);
  app.get('/sw.js', st.serveSw);
  app.use(st.cacheHeaders, express.static(pub, { extensions: ['html'], index: false, cacheControl: false, etag: true, lastModified: true }));
  app.use('/api', (req, res) => bad(res, 'Not found.', 404));
  // SPA fallback for app routes; missing files (anything with an extension) are real 404s
  app.use((req, res, next) => (req.method === 'GET' && !path.extname(req.path) ? st.sendHtml(req, res) : next()));

  // ---------- centralized errors ----------
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    // body-parser & friends: client errors, not crashes
    if (err.type === 'entity.parse.failed') return bad(res, 'Malformed JSON body.', 400);
    if (err.type === 'entity.too.large' || err.status === 413) return bad(res, 'Request body is too large.', 413);
    if (err.type === 'charset.unsupported' || err.type === 'encoding.unsupported') return bad(res, 'Unsupported request encoding.', 415);
    if (err.status && err.status >= 400 && err.status < 500) return bad(res, err.expose ? err.message : 'Bad request.', err.status);
    // invalid_text_representation / out of range / NUL or untranslatable character in text
    if (['22P02', '22003', '22021', '22P05'].includes(err.code)) return bad(res, 'Invalid value in request.', 400);
    // foreign_key_violation: the thing referenced was deleted mid-request (e.g. liking a post as it is deleted)
    if (err.code === '23503') { log.warn('fk_race', { reqId: req.id, path: req.path }); return bad(res, 'That item no longer exists.', 404); }
    log.error('unhandled_error', { reqId: req.id, method: req.method, path: req.path, err: err && err.message, code: err && err.code, stack: err && err.stack });
    res.status(500).json({ error: 'Something went wrong.', requestId: req.id });
  });
  return app;
}
module.exports = { buildApp, state };
