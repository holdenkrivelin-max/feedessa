const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const { db, init, close, ROOT, DATA_DIR, IS_PROD } = require('./db');
const { bad } = require('./lib');
const storage = require('./storage');

const PORT = process.env.PORT || 3000;

// Session secret: SESSION_SECRET env (required in production — the filesystem is ephemeral there).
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

function buildApp() {
  const SECRET = loadSecret();
  const app = express();
  app.disable('x-powered-by');
  const tp = process.env.TRUST_PROXY || (IS_PROD ? '1' : '');
  if (tp) app.set('trust proxy', tp === '1' ? 1 : tp === 'true' ? true : tp);
  const so = storage.origin();
  const media = so ? ` ${so}` : '';
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=()',
      'Content-Security-Policy': `default-src 'self'; img-src 'self' data: blob:${media}; media-src 'self' blob:${media}; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    });
    if (IS_PROD && process.env.COOKIE_SECURE !== '0') res.set('Strict-Transport-Security', 'max-age=15552000');
    next();
  });
  app.get('/healthz', async (req, res) => {
    try { await db.get('SELECT 1 AS ok'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });
  app.use(express.json({ limit: '50kb' }));
  app.use(cookieParser(SECRET));

  // Basic CSRF defense on top of SameSite=Lax: state-changing requests must be same-origin.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin) {
      let ok = false;
      try { ok = new URL(origin).host === req.get('host'); } catch { /* bad origin */ }
      if (!ok) return bad(res, 'Cross-site request blocked.', 403);
    }
    next();
  });

  // ---------- sessions (stored in Postgres) ----------
  const COOKIE = 'fsid';
  const SESSION_DAYS = 30;
  const secure = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === '1' : IS_PROD;
  app.locals.startSession = async (res, userId) => {
    const id = crypto.randomBytes(32).toString('hex');
    await db.run('INSERT INTO sessions (id, user_id, expires_at) VALUES (?,?,?)', [id, userId, Date.now() + SESSION_DAYS * 864e5]);
    res.cookie(COOKIE, id, { httpOnly: true, sameSite: 'lax', signed: true, maxAge: SESSION_DAYS * 864e5, secure, path: '/' });
  };
  app.locals.endSession = async (req, res) => {
    const sid = req.signedCookies[COOKIE];
    if (sid) await db.run('DELETE FROM sessions WHERE id = ?', [sid]);
    res.clearCookie(COOKIE, { path: '/' });
  };
  app.use(async (req, res, next) => {
    try {
      const sid = req.signedCookies[COOKIE];
      if (sid) {
        const row = await db.get('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?', [sid, Date.now()]);
        if (row) req.user = row;
      }
      next();
    } catch (e) { next(e); }
  });
  setInterval(() => db.run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()]).catch(() => {}), 60 * 60 * 1000).unref();

  require('./routes/account')(app);
  require('./routes/discover')(app);
  require('./routes/posts')(app);
  require('./routes/captures')(app);
  require('./routes/becka')(app);
  require('./permalink')(app);
  require('./social')(app);

  // Uploaded media: signed-in users only. Local disk in dev, signed Supabase URL redirect in production.
  app.get('/uploads/:name', (req, res, next) => (req.user ? next() : res.status(401).end()), storage.serve);
  app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'], maxAge: 0 }));
  app.use('/api', (req, res) => bad(res, 'Not found.', 404));
  // SPA fallback for app routes; missing files (anything with an extension) are real 404s
  app.use((req, res, next) => (req.method === 'GET' && !path.extname(req.path) ? res.sendFile(path.join(ROOT, 'public', 'index.html')) : next()));
  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    bad(res, 'Something went wrong.', 500);
  });
  return app;
}

async function main() {
  await init();
  const app = buildApp();
  const server = app.listen(PORT, () => console.log(`Feedessa listening on port ${PORT} (${IS_PROD ? 'production' : 'development'}; media: ${storage.enabled() ? 'Supabase Storage' : 'local disk'})`));
  const stop = () => { server.close(() => close().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
main().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
