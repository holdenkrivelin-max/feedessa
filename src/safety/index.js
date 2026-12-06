// Trust & safety wiring. See conduct.js (rules), guard.js (anti-abuse), security.js (2FA, passkeys,
// sessions), moderation.js (reports, queue, appeals) and pages.js (/conduct, /safety).
const path = require('path');
const { db, bad, wrap } = require('../lib');
const conduct = require('./conduct');
const C = require('./crypto');
const links = require('./links');
const guard = require('./guard');

// Writes a suspended/banned account may still make: sign out, security, appeals, notices, blocking.
const STANDING_ALLOW = /^\/(auth\/|security|safety\/|conduct\/accept|blocks|mutes|reports|notifications\/read)/;

function standingGate(req, res, next) {
  if (!req.user || ['GET', 'HEAD', 'OPTIONS'].includes(req.method) || STANDING_ALLOW.test(req.path)) return next();
  const e = guard.standingError(req.user);
  if (e) return guard.answer(res, e);
  next();
}

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;

  // Signup form token: proves a real form was shown (and not filled in by a bot instantly).
  app.get('/api/auth/form', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ token: C.signToken({ t: Date.now() }, 'signup', 2 * 3600e3), conductVersion: conduct.VERSION }); });

  app.post('/api/conduct/accept', auth, wrap(async (req, res) => {
    if (req.body.version !== conduct.VERSION) return bad(res, 'Please review the latest Code of Conduct first.', 409);
    await db.run('UPDATE users SET conduct_version = ?, conduct_accepted_at = ? WHERE id = ?', [conduct.VERSION, new Date().toISOString(), req.user.id]);
    res.json({ ok: true, version: conduct.VERSION });
  }));

  // Outbound link check for the "you're leaving Feedessa" interstitial.
  app.get('/api/safety/link', auth, limit(120, 60000), (req, res) => {
    let u;
    try { u = new URL(String(req.query.url || '')); } catch { return bad(res, 'Not a valid link.'); }
    if (!['http:', 'https:'].includes(u.protocol)) return res.json({ level: 'block', findings: ['Only web (http/https) links can be opened.'], host: '' });
    const r = links.scanUrl(u);
    res.json({ level: r.level, findings: r.findings, host: r.display || r.host, https: u.protocol === 'https:' });
  });

  // The WebAuthn browser helper, served from our own origin (CSP: script-src 'self').
  // (package.json isn't in the package's "exports", so resolve the main entry and walk up.)
  const WEBAUTHN_JS = path.join(path.resolve(path.dirname(require.resolve('@simplewebauthn/browser')), '..'), 'dist/bundle/index.umd.min.js');
  app.get('/vendor/simplewebauthn-browser.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.type('application/javascript').sendFile(WEBAUTHN_JS);
  });

  require('./security')(app);
  require('./moderation')(app);
  require('./pages')(app);
};
module.exports.standingGate = standingGate;
module.exports.conduct = conduct;
