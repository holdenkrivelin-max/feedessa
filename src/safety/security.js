// Account security: two-step verification (TOTP + one-time recovery codes), passkeys (WebAuthn via
// @simplewebauthn/server), the second step of sign-in, active sessions with sign-out-everywhere,
// password change with strength + breach checks, new-sign-in alerts, and re-authentication (current
// password) for every sensitive change.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const wa = require('@simplewebauthn/server');
const { db, bad, wrap, intParam } = require('../lib');
const C = require('./crypto');
const passwords = require('./passwords');
const log = require('../log');

const MFA_COOKIE = 'fmfa';
const WA_COOKIE = 'fwa';
const now = () => new Date().toISOString();
const sidHash = (sid) => crypto.createHash('sha256').update(String(sid)).digest('hex').slice(0, 16);

function rpFor(req) {
  const env = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  let origin;
  if (env) { try { origin = new URL(env).origin; } catch { /* ignore */ } }
  if (!origin) origin = `${(req.protocol || 'http').split(',')[0]}://${req.get('host')}`;
  const rpID = process.env.WEBAUTHN_RP_ID || new URL(origin).hostname;
  return { rpID, origin };
}

// Human description of a user agent for the sessions list and sign-in alerts.
function describeUA(ua) {
  const s = String(ua || '');
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /CriOS|Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : /curl|node|undici|python|Go-http/i.test(s) ? 'a script or app' : 'a browser';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /CrOS/.test(s) ? 'ChromeOS' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

async function notice(userId, kind, title, body = '', actionId = null) {
  await db.run('INSERT INTO safety_notices (user_id, kind, title, body, action_id) VALUES (?,?,?,?,?)', [userId, kind, title, body, actionId]);
}
async function audit(actorId, event, subjectUserId, detail = '') {
  await db.run('INSERT INTO audit_log (actor_id, event, subject_user_id, detail) VALUES (?,?,?,?)', [actorId, event, subjectUserId, String(detail).slice(0, 2000)]);
}

module.exports = (app) => {
  const auth = app.locals.auth;
  const limit = app.locals.limit;
  const byIp = (req) => 'ip:' + req.ip;
  const secure = app.locals.cookieSecure;
  const setTmp = (res, name, val, ms) => res.cookie(name, val, { httpOnly: true, sameSite: 'strict', secure, maxAge: ms, path: '/api' });
  const clearTmp = (res, name) => res.clearCookie(name, { httpOnly: true, sameSite: 'strict', secure, path: '/api' });

  // Called after every successful sign-in: alert in-app when the device (user agent) is new.
  async function finishSignIn(req, res, user, method) {
    await app.locals.startSession(res, user.id, req, method);
    clearTmp(res, MFA_COOKIE);
    const ua = String(req.get('user-agent') || '');
    const dh = C.hmac('device', ua);
    const r = await db.run('INSERT OR IGNORE INTO known_devices (user_id, device_hash) VALUES (?,?)', [user.id, dh]);
    const priorDevices = (await db.get('SELECT COUNT(*) AS n FROM known_devices WHERE user_id = ?', [user.id])).n;
    if (r.changes && priorDevices > 1) {
      await notice(user.id, 'signin', `New sign-in from ${describeUA(ua)}`, `Someone signed in to your account with ${method === 'passkey' ? 'a passkey' : method.includes('totp') || method.includes('recovery') ? 'your password and two-step verification' : 'your password'} at ${new Date().toUTCString()}. If this wasn’t you, open Security & privacy, sign out everywhere and change your password.`);
    }
    await audit(user.id, 'signin', user.id, `${method}; ${describeUA(ua)}`);
  }
  app.locals.finishSignIn = finishSignIn;
  const needsSecondStep = async (u) => !!u.totp_enabled_at;

  // Re-authentication: sensitive changes must include the current password.
  async function reauth(req, res) {
    const pw = req.body && req.body.password;
    if (typeof pw !== 'string' || !pw) { bad(res, 'Enter your current password to confirm this change.', 401); return false; }
    const u = await db.get('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    if (!(await bcrypt.compare(pw.slice(0, 200), u.password_hash))) { bad(res, 'That password is not correct.', 401); return false; }
    return true;
  }
  const reauthLimit = limit(20, 600000); // password re-checks: brute-force guard

  // ---------- second step of sign-in ----------
  app.locals.beginSecondStep = (res, user) => {
    setTmp(res, MFA_COOKIE, C.signToken({ u: user.id }, 'mfa', 10 * 60000), 10 * 60000);
  };
  app.locals.needsSecondStep = needsSecondStep;
  app.post('/api/auth/mfa', limit(10, 60000, { by: byIp }), limit(20, 600000, { by: byIp }), wrap(async (req, res) => {
    const tok = C.readToken(req.signedCookies[MFA_COOKIE] || req.cookies[MFA_COOKIE], 'mfa');
    if (!tok) return bad(res, 'Your sign-in step expired. Please sign in again.', 401);
    const u = await db.get('SELECT * FROM users WHERE id = ?', [tok.u]);
    if (!u || !u.totp_enabled_at) return bad(res, 'Please sign in again.', 401);
    const code = String((req.body && req.body.code) || '').trim();
    let method = null;
    if (/^\d{3}\s?\d{3}$/.test(code)) {
      const secret = C.unseal(u.totp_secret);
      const step = secret && C.verifyTotp(secret, code, { lastStep: Number(u.totp_last_step) || 0 });
      if (step) {
        const r = await db.run('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?', [step, u.id, step]);
        if (r.changes) method = 'password+totp';
      }
    } else if (code) {
      const r = await db.get('UPDATE mfa_recovery_codes SET used_at = ? WHERE id = (SELECT id FROM mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL LIMIT 1) RETURNING id', [now(), u.id, C.hashRecovery(code)]);
      if (r) {
        method = 'password+recovery';
        const left = (await db.get('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', [u.id])).n;
        await notice(u.id, 'security', 'A recovery code was used to sign in', `You have ${left} recovery code${left === 1 ? '' : 's'} left. Create new ones in Security & privacy if you’re running low.`);
      }
    }
    if (!method) { await audit(u.id, 'mfa_failed', u.id, describeUA(req.get('user-agent'))); return bad(res, 'That code didn’t work. Check your authenticator app and try again, or use a recovery code.', 401); }
    await finishSignIn(req, res, u, method);
    res.json({ user: { id: u.id, username: u.username }, onboarded: !!u.onboarded });
  }));

  // ---------- passkey sign-in (also satisfies the second step) ----------
  app.post('/api/auth/passkey/options', limit(20, 60000, { by: byIp }), wrap(async (req, res) => {
    const { rpID } = rpFor(req);
    const opts = await wa.generateAuthenticationOptions({ rpID, userVerification: 'preferred', allowCredentials: [] });
    setTmp(res, WA_COOKIE, C.signToken({ c: opts.challenge, k: 'auth' }, 'wa', 5 * 60000), 5 * 60000);
    res.json(opts);
  }));
  app.post('/api/auth/passkey/verify', limit(20, 60000, { by: byIp }), wrap(async (req, res) => {
    const st = C.readToken(req.cookies[WA_COOKIE], 'wa');
    clearTmp(res, WA_COOKIE);
    if (!st || st.k !== 'auth') return bad(res, 'The passkey request expired. Try again.', 400);
    const resp = req.body && req.body.response;
    if (!resp || typeof resp.id !== 'string') return bad(res, 'No passkey response.', 400);
    const pk = await db.get('SELECT * FROM passkeys WHERE credential_id = ?', [resp.id]);
    if (!pk) return bad(res, 'That passkey isn’t registered with Feedessa.', 401);
    const { rpID, origin } = rpFor(req);
    let v;
    try {
      v = await wa.verifyAuthenticationResponse({ response: resp, expectedChallenge: st.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false,
        credential: { id: pk.credential_id, publicKey: Buffer.from(pk.public_key, 'base64url'), counter: Number(pk.counter), transports: pk.transports ? pk.transports.split(',') : undefined } });
    } catch (e) { log.warn('safety.passkey_verify_failed', { err: e.message }); return bad(res, 'That passkey couldn’t be verified.', 401); }
    if (!v.verified) return bad(res, 'That passkey couldn’t be verified.', 401);
    await db.run('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?', [v.authenticationInfo.newCounter, now(), pk.id]);
    const u = await db.get('SELECT * FROM users WHERE id = ?', [pk.user_id]);
    await finishSignIn(req, res, u, 'passkey');
    res.json({ user: { id: u.id, username: u.username }, onboarded: !!u.onboarded });
  }));

  // ---------- overview ----------
  async function overview(req) {
    const uid = req.user.id;
    const u = await db.get('SELECT totp_enabled_at, password_changed_at, conduct_version, conduct_accepted_at, created_at, standing, suspended_until, role FROM users WHERE id = ?', [uid]);
    const sessions = await db.all('SELECT id, user_agent, ip_hint, created_at, last_seen_at, method FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY COALESCE(last_seen_at, created_at) DESC', [uid, Date.now()]);
    return {
      twoStep: { enabled: !!u.totp_enabled_at, since: u.totp_enabled_at, recoveryCodesLeft: (await db.get('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', [uid])).n },
      passkeys: (await db.all('SELECT id, name, device_type, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY id', [uid])).map((p) => ({ id: p.id, name: p.name, synced: p.backed_up, createdAt: p.created_at, lastUsedAt: p.last_used_at })),
      sessions: sessions.map((s) => ({ id: sidHash(s.id), device: describeUA(s.user_agent), network: s.ip_hint, createdAt: s.created_at, lastSeenAt: s.last_seen_at || s.created_at, method: s.method, current: s.id === req.sessionId })),
      passwordChangedAt: u.password_changed_at,
      conduct: { version: u.conduct_version, acceptedAt: u.conduct_accepted_at },
      role: u.role,
    };
  }
  app.get('/api/security', auth, wrap(async (req, res) => res.json(await overview(req))));

  // ---------- TOTP ----------
  app.post('/api/security/totp/setup', auth, reauthLimit, wrap(async (req, res) => {
    if (!(await reauth(req, res))) return;
    if (req.user.totp_enabled_at) return bad(res, 'Two-step verification is already on.', 409);
    const secret = C.newTotpSecret();
    await db.run('UPDATE users SET totp_secret = ? WHERE id = ?', [C.seal(secret), req.user.id]);
    const url = C.otpauthUrl(secret, req.user.username);
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 220, color: { dark: '#111114', light: '#ffffff' } });
    res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), otpauthUrl: url, qr });
  }));
  app.post('/api/security/totp/enable', auth, limit(10, 60000), wrap(async (req, res) => {
    const u = await db.get('SELECT totp_secret, totp_enabled_at FROM users WHERE id = ?', [req.user.id]);
    if (u.totp_enabled_at) return bad(res, 'Two-step verification is already on.', 409);
    const secret = C.unseal(u.totp_secret);
    if (!secret) return bad(res, 'Start the setup again.', 400);
    const step = C.verifyTotp(secret, req.body && req.body.code);
    if (!step) return bad(res, 'That code didn’t match. Make sure your phone’s clock is set automatically, then enter the current 6-digit code.', 400);
    const codes = C.newRecoveryCodes();
    await db.tx(async (t) => {
      await t.run('UPDATE users SET totp_enabled_at = ?, totp_last_step = ? WHERE id = ?', [now(), step, req.user.id]);
      await t.run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', [req.user.id]);
      for (const c of codes) await t.run('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (?,?)', [req.user.id, C.hashRecovery(c)]);
    });
    await notice(req.user.id, 'security', 'Two-step verification is on', 'From now on, signing in needs your password plus a code from your authenticator app (or a passkey).');
    await audit(req.user.id, 'totp_enabled', req.user.id);
    res.json({ enabled: true, recoveryCodes: codes });
  }));
  app.post('/api/security/totp/disable', auth, reauthLimit, wrap(async (req, res) => {
    if (!(await reauth(req, res))) return;
    await db.tx(async (t) => {
      await t.run('UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = 0 WHERE id = ?', [req.user.id]);
      await t.run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', [req.user.id]);
    });
    await notice(req.user.id, 'security', 'Two-step verification was turned off', 'If you didn’t do this, change your password and turn it back on.');
    await audit(req.user.id, 'totp_disabled', req.user.id);
    res.json(await overview(req));
  }));
  app.post('/api/security/recovery-codes', auth, reauthLimit, wrap(async (req, res) => {
    if (!(await reauth(req, res))) return;
    if (!req.user.totp_enabled_at) return bad(res, 'Turn on two-step verification first.', 409);
    const codes = C.newRecoveryCodes();
    await db.tx(async (t) => {
      await t.run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', [req.user.id]);
      for (const c of codes) await t.run('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (?,?)', [req.user.id, C.hashRecovery(c)]);
    });
    await audit(req.user.id, 'recovery_codes_regenerated', req.user.id);
    res.json({ recoveryCodes: codes });
  }));

  // ---------- passkeys ----------
  app.post('/api/security/passkeys/options', auth, reauthLimit, wrap(async (req, res) => {
    if (!(await reauth(req, res))) return;
    const { rpID } = rpFor(req);
    let wuid = req.user.webauthn_user_id;
    if (!wuid) { wuid = crypto.randomBytes(32).toString('base64url'); await db.run('UPDATE users SET webauthn_user_id = ? WHERE id = ? AND webauthn_user_id IS NULL', [wuid, req.user.id]); wuid = (await db.get('SELECT webauthn_user_id AS w FROM users WHERE id = ?', [req.user.id])).w; }
    const existing = await db.all('SELECT credential_id, transports FROM passkeys WHERE user_id = ?', [req.user.id]);
    const opts = await wa.generateRegistrationOptions({
      rpName: 'Feedessa', rpID, userName: req.user.username, userDisplayName: req.user.display_name, userID: Buffer.from(wuid, 'base64url'),
      attestationType: 'none', excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports ? p.transports.split(',') : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    });
    setTmp(res, WA_COOKIE, C.signToken({ c: opts.challenge, k: 'reg', u: req.user.id }, 'wa', 5 * 60000), 5 * 60000);
    res.json(opts);
  }));
  app.post('/api/security/passkeys', auth, limit(10, 60000), wrap(async (req, res) => {
    const st = C.readToken(req.cookies[WA_COOKIE], 'wa');
    clearTmp(res, WA_COOKIE);
    if (!st || st.k !== 'reg' || st.u !== req.user.id) return bad(res, 'The passkey setup expired. Try again.', 400);
    const { rpID, origin } = rpFor(req);
    let v;
    try { v = await wa.verifyRegistrationResponse({ response: req.body && req.body.response, expectedChallenge: st.c, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false }); }
    catch (e) { log.warn('safety.passkey_register_failed', { err: e.message }); return bad(res, 'That passkey couldn’t be verified. Try again.', 400); }
    if (!v.verified) return bad(res, 'That passkey couldn’t be verified.', 400);
    const ri = v.registrationInfo;
    const name = (typeof req.body.name === 'string' && req.body.name.trim().slice(0, 40)) || describeUA(req.get('user-agent'));
    try {
      await db.run('INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, device_type, backed_up, name) VALUES (?,?,?,?,?,?,?,?)',
        [req.user.id, ri.credential.id, Buffer.from(ri.credential.publicKey).toString('base64url'), ri.credential.counter || 0, (ri.credential.transports || []).join(','), ri.credentialDeviceType || '', !!ri.credentialBackedUp, name]);
    } catch (e) { if (e.code === '23505') return bad(res, 'That passkey is already registered.', 409); throw e; }
    await notice(req.user.id, 'security', 'A passkey was added', `“${name}” can now sign you in without a password.`);
    await audit(req.user.id, 'passkey_added', req.user.id, name);
    res.json(await overview(req));
  }));
  app.delete('/api/security/passkeys/:id', auth, reauthLimit, wrap(async (req, res) => {
    if (!(await reauth(req, res))) return;
    const r = await db.run('DELETE FROM passkeys WHERE id = ? AND user_id = ?', [intParam(req.params.id), req.user.id]);
    if (!r.changes) return bad(res, 'Passkey not found.', 404);
    await notice(req.user.id, 'security', 'A passkey was removed', 'If you didn’t do this, change your password.');
    await audit(req.user.id, 'passkey_removed', req.user.id);
    res.json(await overview(req));
  }));

  // ---------- sessions ----------
  app.delete('/api/security/sessions/:id', auth, wrap(async (req, res) => {
    const rows = await db.all('SELECT id FROM sessions WHERE user_id = ?', [req.user.id]);
    const hit = rows.find((s) => sidHash(s.id) === String(req.params.id));
    if (!hit) return bad(res, 'Session not found.', 404);
    if (hit.id === req.sessionId) return bad(res, 'Use Sign out to end this session.', 400);
    await db.run('DELETE FROM sessions WHERE id = ? AND user_id = ?', [hit.id, req.user.id]);
    await audit(req.user.id, 'session_revoked', req.user.id);
    res.json(await overview(req));
  }));
  app.post('/api/security/sessions/signout-others', auth, wrap(async (req, res) => {
    const r = await db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', [req.user.id, req.sessionId || '']);
    await audit(req.user.id, 'signout_everywhere', req.user.id, `${r.changes} sessions`);
    res.json({ ...(await overview(req)), signedOut: r.changes });
  }));

  // ---------- password ----------
  app.post('/api/auth/password-check', limit(30, 60000, { by: byIp }), wrap(async (req, res) => {
    const pw = req.body && req.body.password;
    if (typeof pw !== 'string' || pw.length > 200) return bad(res, 'Invalid password.');
    const st = passwords.strength(pw, [req.body.username, String(req.body.email || '').split('@')[0]]);
    const n = pw.length >= 8 ? await passwords.breachCount(pw) : null;
    res.json({ ...st, breached: n === null ? null : n > 0, breachCount: n || 0 });
  }));
  app.post('/api/security/password', auth, reauthLimit, wrap(async (req, res) => {
    if (!(await reauth(req, res))) return;
    const next = req.body.newPassword;
    try { await passwords.checkNewPassword(next, [req.user.username, String(req.user.email).split('@')[0]]); } catch (e) { return bad(res, e.message); }
    await db.run('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?', [await bcrypt.hash(next, 11), now(), req.user.id]);
    const r = await db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', [req.user.id, req.sessionId || '']);
    await notice(req.user.id, 'security', 'Your password was changed', `Every other device (${r.changes}) was signed out. If you didn’t do this, contact us from the Safety page right away.`);
    await audit(req.user.id, 'password_changed', req.user.id);
    res.json({ ok: true, signedOut: r.changes });
  }));
};
module.exports.notice = notice;
module.exports.audit = audit;
module.exports.describeUA = describeUA;
module.exports.MFA_COOKIE = MFA_COOKIE;
