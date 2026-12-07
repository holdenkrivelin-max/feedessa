// Trust & safety tests: conduct at signup, bot/disposable/breach/impersonation defenses, CSRF + headers,
// TOTP 2FA with recovery codes, passkey registration + sign-in (software authenticator), sessions,
// password change, reports + admin-only moderation + appeals, standing enforcement, blocks/mutes,
// scam links, duplicate spam, new-account limits, transparency and the public pages.
// Own throwaway Postgres + server + fake HIBP; nothing here touches production.   node test/safety.test.js
const { spawn } = require('child_process');
const harness = require('./harness');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const assert = require('assert');
const devpg = require('../tools/dev-postgres');
const C = require('../src/safety/crypto');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-safety-test-'));
let PORT;
let BASE;
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipSeq = 1;
class Client {
  constructor(ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15') { this.cookies = {}; this.ua = ua; this.ip = `10.7.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`; }
  get cookie() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body, { headers } = {}) {
    const h = { 'x-forwarded-for': this.ip, 'user-agent': this.ua, ...(headers || {}) };
    if (this.cookie) h.cookie = this.cookie;
    let b; if (body !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(BASE + url, { method, headers: h, body: b, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (v === '' || /Expires=Thu, 01 Jan 1970/i.test(sc)) delete this.cookies[k]; else this.cookies[k] = v; }
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* html */ }
    return { status: r.status, body: j, text, headers: r.headers, setCookie: r.headers.getSetCookie() };
  }
  get(u, o) { return this.req('GET', u, undefined, o); } post(u, b, o) { return this.req('POST', u, b, o); } del(u, b) { return this.req('DELETE', u, b); } put(u, b) { return this.req('PUT', u, b); }
}
const PW = 'Lantern-Harbor-42';
async function formToken(c) { const r = await c.get('/api/auth/form'); return r.body.token; }
async function signup(name, extra = {}) {
  const c = new Client();
  const tok = await formToken(c); await sleep(320);
  const r = await c.post('/api/auth/signup', { username: name, email: name + '@example.test', password: PW, displayName: name[0].toUpperCase() + name.slice(1), acceptConduct: true, formToken: tok, ...extra });
  assert.equal(r.status, 200, name + ' signup ' + r.text);
  c.id = r.body.user.id; c.name = name;
  await c.put('/api/me', { onboarded: true });
  return c;
}
const code = (r, want, msg) => assert.equal(r.status, want, `${msg || ''} expected ${want}, got ${r.status} ${r.text.slice(0, 300)}`);

// ---------- minimal software authenticator (ES256, "none" attestation) ----------
function cbor(v) {
  const head = (major, n) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('cbor type');
}
function softAuthenticator(rpID) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = crypto.randomBytes(16);
  let counter = 0;
  const rpHash = crypto.createHash('sha256').update(rpID).digest();
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  const b64 = (b) => Buffer.from(b).toString('base64url');
  return {
    credId: b64(credId),
    register(opts, origin) {
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: opts.challenge, origin, crossOrigin: false }));
      const cnt = Buffer.alloc(4); cnt.writeUInt32BE(counter);
      const idLen = Buffer.alloc(2); idLen.writeUInt16BE(credId.length);
      const authData = Buffer.concat([rpHash, Buffer.from([0x45]), cnt, Buffer.alloc(16), idLen, credId, cose]);
      const att = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return { id: b64(credId), rawId: b64(credId), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(clientData), attestationObject: b64(att), transports: ['internal'] } };
    },
    authenticate(opts, origin) {
      counter++;
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: opts.challenge, origin, crossOrigin: false }));
      const cnt = Buffer.alloc(4); cnt.writeUInt32BE(counter);
      const authData = Buffer.concat([rpHash, Buffer.from([0x05]), cnt]);
      const sig = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]), privateKey);
      return { id: b64(credId), rawId: b64(credId), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(sig), userHandle: undefined } };
    },
  };
}

(async () => {
  // Fake "Pwned Passwords" range API: one known-breached password.
  const BREACHED = 'Breached-Pass-77';
  const sha = crypto.createHash('sha1').update(BREACHED).digest('hex').toUpperCase();
  let hibpHits = 0;
  const hibp = http.createServer((req, res) => { hibpHits++; const prefix = req.url.split('/').pop(); res.end(prefix === sha.slice(0, 5) ? `${sha.slice(5)}:4242\r\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:1\r\n` : 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB:3\r\n'); });
  await new Promise((r) => hibp.listen(0, '127.0.0.1', r));
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://localhost:${PORT}`;
  const env = harness.cleanEnv({ NODE_ENV: 'test', PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', VISION_API_KEY: '', BECKA_AI_API_KEY: '', SESSION_SECRET: 'safety-secret-safety-secret', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_BUCKET: '',
    TRUST_PROXY: '1', LOG_LEVEL: 'error', RATE_LIMIT_DISABLED: '', SAFETY_LIMITS_DISABLED: '', SIGNUP_GUARD: '1', SIGNUP_MIN_FORM_MS: '300', PASSWORD_BREACH_CHECK: '1',
    HIBP_RANGE_URL: `http://127.0.0.1:${hibp.address().port}/range/`, NEW_ACCOUNT_LINKS_PER_DAY: '2', NEW_ACCOUNT_FOLLOWS_PER_HOUR: '6', NEW_ACCOUNT_DM_REQUESTS_PER_DAY: '1', API_RATE_PER_MIN: '100000', API_WRITE_RATE_PER_MIN: '100000' });
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.log = ''; srv.stdout.on('data', (d) => (srv.log += d)); srv.stderr.on('data', (d) => (srv.log += d));
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* wait */ } await sleep(100); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  const q = async (sql, v) => (await pool.query(sql, v)).rows;
  C.setMasterSecret('safety-secret-safety-secret');
  try {
    console.log('Signup defenses');
    await t('a fresh database shows "None yet" on /safety (no invented numbers)', async () => {
      const sp = await new Client().get('/safety'); code(sp, 200);
      assert.equal((sp.text.match(/None yet/g) || []).length, 4, 'all four transparency counters say None yet');
    });
    let alice;
    await t('signup requires agreeing to the Code of Conduct; version + time are stored', async () => {
      const c = new Client(); const tok = await formToken(c); await sleep(320);
      code(await c.post('/api/auth/signup', { username: 'nope_a', email: 'nope_a@example.test', password: PW, formToken: tok }), 400);
      alice = await signup('alice');
      const [u] = await q('SELECT conduct_version, conduct_accepted_at, role, standing FROM users WHERE id = $1', [alice.id]);
      assert.ok(u.conduct_version && u.conduct_accepted_at); assert.equal(u.role, 'user'); assert.equal(u.standing, 'good');
      const me = (await alice.get('/api/me')).body; assert.equal(me.conduct.needsAccept, false); assert.equal(me.safety.role, 'user');
    });
    await t('bot checks: honeypot, missing/forged form token, instant submit', async () => {
      const c = new Client(); const tok = await formToken(c);
      const base = { username: 'botty', email: 'botty@example.test', password: PW, acceptConduct: true };
      const fast = await c.post('/api/auth/signup', { ...base, formToken: tok }); code(fast, 429, 'instant'); assert.match(fast.body.error, /faster than a person/);
      await sleep(320);
      const hp = await c.post('/api/auth/signup', { ...base, formToken: tok, website: 'http://spam.example' }); code(hp, 400); assert.match(hp.body.error, /automated/);
      code(await c.post('/api/auth/signup', { ...base }), 400, 'no token');
      code(await c.post('/api/auth/signup', { ...base, formToken: tok.slice(0, -2) + 'xx' }), 400, 'forged token');
    });
    await t('disposable email domains are refused with an explanation', async () => {
      for (const email of ['x1@mailinator.com', 'x2@sub.guerrillamail.com', 'x3@example-disposable.test']) {
        const c = new Client(); const tok = await formToken(c); await sleep(320);
        const r = await c.post('/api/auth/signup', { username: 'disp' + email[1], email, password: PW, acceptConduct: true, formToken: tok });
        code(r, 400, email); assert.match(r.body.error, /permanent email/);
      }
    });
    await t('breached passwords (HIBP k-anonymity) and common passwords are refused', async () => {
      const c = new Client(); const tok = await formToken(c); await sleep(320);
      const before = hibpHits;
      const r = await c.post('/api/auth/signup', { username: 'breachy', email: 'breachy@example.test', password: BREACHED, acceptConduct: true, formToken: tok });
      code(r, 400); assert.match(r.body.error, /4,242 known data breaches/); assert.ok(hibpHits > before, 'HIBP was asked');
      const r2 = await c.post('/api/auth/signup', { username: 'breachy', email: 'breachy@example.test', password: 'password123', acceptConduct: true, formToken: tok });
      code(r2, 400); assert.match(r2.body.error, /too easy/);
      const m = await c.post('/api/auth/password-check', { password: BREACHED }); assert.equal(m.body.breached, true);
    });
    await t('impersonation guard: look-alike usernames, reserved and brand names; fake check marks', async () => {
      const tries = [['a1ice', /almost identical to @alice/], ['feedessa_support', /reserved/], ['paypal', /brand/], ['PayPal_Help', /brand/]];
      for (const [u, re] of tries) {
        const c = new Client(); const tok = await formToken(c); await sleep(320);
        const r = await c.post('/api/auth/signup', { username: u, email: u + '@example.test', password: PW, acceptConduct: true, formToken: tok });
        code(r, 400, u); assert.match(r.body.error, re);
      }
      const c = new Client(); const tok = await formToken(c); await sleep(320);
      code(await c.post('/api/auth/signup', { username: 'checky', email: 'checky@example.test', password: PW, displayName: 'Checky ✓', acceptConduct: true, formToken: tok }), 400);
    });

    console.log('CSRF, headers, cookies');
    await t('cross-site writes are blocked (Origin, Sec-Fetch-Site, Referer)', async () => {
      code(await alice.post('/api/mutes', { userId: 1 }, { headers: { origin: 'https://evil.example' } }), 403);
      code(await alice.post('/api/mutes', { userId: 1 }, { headers: { 'sec-fetch-site': 'cross-site' } }), 403);
      code(await alice.post('/api/mutes', { userId: 1 }, { headers: { referer: 'https://evil.example/x' } }), 403);
      code(await alice.post('/api/safety/notices/read', {}, { headers: { origin: BASE, 'sec-fetch-site': 'same-origin' } }), 200);
    });
    await t('the WebAuthn browser helper is served from our own origin as JavaScript', async () => {
      const v = await new Client().get('/vendor/simplewebauthn-browser.js'); code(v, 200);
      assert.match(v.headers.get('content-type'), /javascript/); assert.match(v.text, /startAuthentication/);
    });
    await t('security headers and session cookie flags', async () => {
      const r = await new Client().get('/');
      const csp = r.headers.get('content-security-policy');
      assert.match(csp, /default-src 'self'/); assert.match(csp, /script-src 'self'(;|$)/); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /object-src 'none'/);
      assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.match(r.headers.get('permissions-policy'), /publickey-credentials-get=\(self\)/);
      assert.match(r.text, /<meta name="copyright" content="© \d{4} Viresa Labs\. All rights reserved\.">/);
      const c = new Client(); const tok = await formToken(c); await sleep(320);
      const s = await c.post('/api/auth/signup', { username: 'cookie_c', email: 'cookie_c@example.test', password: PW, acceptConduct: true, formToken: tok });
      const fsid = s.setCookie.find((x) => x.startsWith('fsid='));
      assert.match(fsid, /HttpOnly/); assert.match(fsid, /SameSite=Lax/);
    });

    console.log('Two-step verification');
    let secret; let recovery;
    await t('TOTP setup needs the current password; wrong code refused; recovery codes shown once, stored hashed', async () => {
      code(await alice.post('/api/security/totp/setup', { password: 'wrong-one' }), 401);
      const s = await alice.post('/api/security/totp/setup', { password: PW }); code(s, 200);
      assert.match(s.body.qr, /^data:image\/png;base64,/); assert.match(s.body.otpauthUrl, /^otpauth:\/\/totp\/Feedessa:alice\?secret=/);
      secret = s.body.secret.replace(/\s/g, '');
      const [row] = await q('SELECT totp_secret FROM users WHERE id = $1', [alice.id]); assert.ok(row.totp_secret.startsWith('v1.') && !row.totp_secret.includes(secret), 'secret sealed at rest');
      code(await alice.post('/api/security/totp/enable', { code: '000000' }), 400);
      const e = await alice.post('/api/security/totp/enable', { code: C.totpNow(secret) }); code(e, 200);
      recovery = e.body.recoveryCodes; assert.equal(recovery.length, 10);
      const hashes = await q('SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1', [alice.id]);
      assert.equal(hashes.length, 10); assert.ok(!hashes.some((h) => recovery.some((c) => h.code_hash.includes(c.replace('-', '')))));
      assert.equal((await alice.get('/api/security')).body.twoStep.recoveryCodesLeft, 10);
    });
    await t('sign-in asks for the second step; no session until it is done; codes cannot be replayed', async () => {
      await sleep(1100);
      const c = new Client('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1');
      const r = await c.post('/api/auth/signin', { identifier: 'alice', password: PW }); code(r, 200);
      assert.equal(r.body.mfaRequired, true); assert.ok(!r.setCookie.some((x) => x.startsWith('fsid=')), 'no session yet');
      code(await c.get('/api/me'), 401);
      code(await c.post('/api/auth/mfa', { code: '123456' }), 401);
      // Use the next step's code so it is not the one already consumed when enabling.
      const next = C.hotp(secret, Math.floor(Date.now() / 30000) + 1);
      code(await c.post('/api/auth/mfa', { code: next }), 200);
      code(await c.get('/api/me'), 200);
      const c2 = new Client(); await c2.post('/api/auth/signin', { identifier: 'alice', password: PW });
      code(await c2.post('/api/auth/mfa', { code: next }), 401, 'replayed code');
      code(await new Client().post('/api/auth/mfa', { code: C.totpNow(secret) }), 401, 'no pending step');
    });
    await t('recovery codes work exactly once; a new-device sign-in raises an in-app alert', async () => {
      const c = new Client('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36');
      await c.post('/api/auth/signin', { identifier: 'alice', password: PW });
      code(await c.post('/api/auth/mfa', { code: recovery[0].toUpperCase() }), 200);
      const d = new Client(); await d.post('/api/auth/signin', { identifier: 'alice', password: PW });
      code(await d.post('/api/auth/mfa', { code: recovery[0] }), 401, 'used code');
      const me = (await alice.get('/api/safety/me')).body;
      assert.ok(me.notices.some((n) => n.kind === 'signin' && /New sign-in from Chrome on Windows/.test(n.title)), JSON.stringify(me.notices.map((n) => n.title)));
      assert.ok(me.notices.some((n) => /recovery code was used/.test(n.title)));
      assert.ok((await alice.get('/api/me')).body.safety.unread > 0);
    });
    await t('active sessions: list, revoke one, sign out everywhere else', async () => {
      let s = (await alice.get('/api/security')).body.sessions;
      assert.ok(s.length >= 3); assert.equal(s.filter((x) => x.current).length, 1);
      assert.ok(s.every((x) => /^[0-9a-f]{16}$/.test(x.id)), 'raw session ids are never exposed');
      const other = s.find((x) => !x.current);
      code(await alice.del('/api/security/sessions/' + other.id), 200);
      code(await alice.del('/api/security/sessions/' + s.find((x) => x.current).id), 400);
      const r = await alice.post('/api/security/sessions/signout-others'); code(r, 200); assert.ok(r.body.signedOut >= 1);
      s = (await alice.get('/api/security')).body.sessions; assert.equal(s.length, 1);
    });
    await t('turning 2FA off requires the password', async () => {
      code(await alice.post('/api/security/totp/disable', {}), 401);
      code(await alice.post('/api/security/totp/disable', { password: PW }), 200);
      const r = await new Client().post('/api/auth/signin', { identifier: 'alice', password: PW }); assert.ok(!r.body.mfaRequired);
    });

    console.log('Passkeys');
    await t('passkey registration (re-auth first) and passwordless sign-in, verified by @simplewebauthn/server', async () => {
      code(await alice.post('/api/security/passkeys/options', {}), 401);
      const opts = (await alice.post('/api/security/passkeys/options', { password: PW })).body;
      assert.equal(opts.rp.id, 'localhost'); assert.equal(opts.authenticatorSelection.residentKey, 'required');
      const auth = softAuthenticator('localhost');
      code(await alice.post('/api/security/passkeys', { response: auth.register({ ...opts, challenge: 'tampered' }, BASE) }), 400, 'wrong challenge');
      const opts2 = (await alice.post('/api/security/passkeys/options', { password: PW })).body;
      const reg = await alice.post('/api/security/passkeys', { response: auth.register(opts2, BASE), name: 'Test key' }); code(reg, 200);
      assert.equal(reg.body.passkeys.length, 1); assert.equal(reg.body.passkeys[0].name, 'Test key');
      const c = new Client();
      const ao = (await c.post('/api/auth/passkey/options')).body;
      code(await c.post('/api/auth/passkey/verify', { response: auth.authenticate(ao, 'https://evil.example') }), 401, 'wrong origin');
      const ao2 = (await c.post('/api/auth/passkey/options')).body;
      const v = await c.post('/api/auth/passkey/verify', { response: auth.authenticate(ao2, BASE) }); code(v, 200);
      assert.equal((await c.get('/api/me')).body.user.username, 'alice');
      const sess = (await c.get('/api/security')).body.sessions.find((x) => x.current); assert.equal(sess.method, 'passkey');
      code(await alice.del('/api/security/passkeys/' + reg.body.passkeys[0].id, {}), 401);
      code(await alice.del('/api/security/passkeys/' + reg.body.passkeys[0].id, { password: PW }), 200);
    });
    await t('password change: current password required, strength + breach enforced, other sessions signed out', async () => {
      const other = new Client(); await other.post('/api/auth/signin', { identifier: 'alice', password: PW });
      code(await alice.post('/api/security/password', { password: 'nope', newPassword: 'Another-Long-Phrase-9' }), 401);
      code(await alice.post('/api/security/password', { password: PW, newPassword: BREACHED }), 400);
      const r = await alice.post('/api/security/password', { password: PW, newPassword: 'Another-Long-Phrase-9' }); code(r, 200); assert.ok(r.body.signedOut >= 1);
      code(await other.get('/api/me'), 401);
      code(await alice.get('/api/me'), 200);
      await alice.post('/api/security/password', { password: 'Another-Long-Phrase-9', newPassword: PW });
    });

    console.log('Reports & moderation');
    const bob = await signup('bob'); const cara = await signup('cara'); const mod = await signup('hkrivelin_19');
    let post;
    await t('owner account gets admin from the migration (idempotent re-run)', async () => {
      await pool.query(fs.readFileSync(path.join(__dirname, '../migrations/050_safety.sql'), 'utf8'));
      const [u] = await q("SELECT role FROM users WHERE username = 'hkrivelin_19'"); assert.equal(u.role, 'admin');
      assert.equal((await q("SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin'"))[0].n, 1);
    });
    await t('one-tap report with reason categories; block + mute in the same step; duplicates collapse', async () => {
      await alice.post('/api/follows', { type: 'user', id: bob.id });
      post = (await bob.post('/api/posts', { body: 'Totally normal post that someone reports', category: 'food' })).body.post;
      code(await alice.post('/api/reports', { targetType: 'post', targetId: post.id }), 400, 'needs a category');
      code(await alice.post('/api/reports', { targetType: 'post', targetId: 999999, category: 'spam' }), 404);
      const r = await alice.post('/api/reports', { targetType: 'post', targetId: post.id, category: 'harassment', details: 'targets me', mute: true }); code(r, 200);
      assert.equal(r.body.muted, true);
      const again = await alice.post('/api/reports', { targetType: 'post', targetId: post.id, category: 'harassment' }); assert.equal(again.body.reportId, r.body.reportId);
      code(await cara.post('/api/reports', { targetType: 'user', targetId: bob.id, category: 'impersonation' }), 200);
      const self = await bob.post('/api/reports', { targetType: 'post', targetId: post.id, category: 'spam' }); code(self, 400);
      const cs = await cara.post('/api/reports', { targetType: 'comment', targetId: 1, category: 'csam' }); assert.ok([200, 404].includes(cs.status));
    });
    await t('non-admins get 403 on every moderation endpoint; signed-out gets 401', async () => {
      code(await new Client().get('/api/admin/queue'), 401);
      for (const [m, u] of [['GET', '/api/admin/queue'], ['GET', '/api/admin/audit'], ['POST', '/api/admin/reports/1/action'], ['POST', '/api/admin/appeals/1/decide']]) code(await alice.req(m, u, m === 'POST' ? { action: 'dismiss', reason: 'nope nope' } : undefined), 403, u);
    });
    let actionId;
    await t('admin queue groups reports; actions need a rule + reason; removal notifies, is audit-logged', async () => {
      const qd = (await mod.get('/api/admin/queue')).body;
      const it = qd.items.find((i) => i.targetType === 'post' && i.targetId === post.id); assert.ok(it, 'post in queue');
      assert.equal(it.preview.text, post.body); assert.equal(it.targetUser.username, 'bob');
      code(await mod.post(`/api/admin/reports/${it.reports[0].id}/action`, { action: 'remove', reason: 'Breaks the rules' }), 400, 'rule required');
      code(await mod.post(`/api/admin/reports/${it.reports[0].id}/action`, { action: 'remove', rule: 'harassment', reason: '' }), 400, 'reason required');
      const r = await mod.post(`/api/admin/reports/${it.reports[0].id}/action`, { action: 'remove', rule: 'harassment', reason: 'Repeated personal attacks on a named person.' }); code(r, 200);
      actionId = r.body.actionId;
      code(await alice.get('/api/posts/' + post.id), 404);
      const bs = (await bob.get('/api/safety/me')).body;
      const a = bs.actions.find((x) => x.id === actionId); assert.ok(a && a.canAppeal && a.ruleTitle === 'Harassment and threats');
      assert.ok(bs.notices.some((n) => n.kind === 'moderation' && /We removed a post/.test(n.title) && /Repeated personal attacks/.test(n.body)));
      assert.ok((await alice.get('/api/safety/me')).body.notices.some((n) => n.kind === 'report'));
      const audit = (await mod.get('/api/admin/audit')).body.entries; assert.ok(audit.some((e) => e.event === 'moderation_remove' && e.actor === 'hkrivelin_19' && e.subject === 'bob'));
      code(await mod.post(`/api/admin/reports/${it.reports[0].id}/action`, { action: 'dismiss', reason: 'again again' }), 409, 'already handled');
    });
    await t('appeal once; overturning restores the post; outcome notice', async () => {
      code(await bob.post('/api/safety/appeals', { actionId, body: 'short' }), 400);
      code(await alice.post('/api/safety/appeals', { actionId, body: 'Not my decision to appeal' }), 404);
      code(await bob.post('/api/safety/appeals', { actionId, body: 'This was a joke between friends, not harassment.' }), 200);
      code(await bob.post('/api/safety/appeals', { actionId, body: 'Appealing a second time please' }), 409);
      const qd = (await mod.get('/api/admin/queue')).body; const ap = qd.appeals.find((x) => x.action.id === actionId); assert.ok(ap);
      code(await alice.post(`/api/admin/appeals/${ap.id}/decide`, { decision: 'overturned', note: 'ok' }), 403);
      const r = await mod.post(`/api/admin/appeals/${ap.id}/decide`, { decision: 'overturned', note: 'Context shows it was friendly banter.' }); code(r, 200); assert.equal(r.body.restored, true);
      await alice.del('/api/mutes/' + bob.id);
      code(await alice.get('/api/posts/' + post.id), 200);
      const bs = (await bob.get('/api/safety/me')).body; assert.equal(bs.actions.find((x) => x.id === actionId).appeal.status, 'overturned');
      assert.ok(bs.notices.some((n) => n.kind === 'appeal' && /accepted/.test(n.title)));
    });
    await t('suspension blocks posting/commenting/messaging but allows reading, security and appeals; ban hides the account', async () => {
      const r1 = await alice.post('/api/reports', { targetType: 'user', targetId: cara.id, category: 'spam' });
      const r = await mod.post(`/api/admin/reports/${r1.body.reportId}/action`, { action: 'suspend', rule: 'spam', reason: 'Mass-posting the same link.', days: 2 }); code(r, 200);
      const p = await cara.post('/api/posts', { body: 'still here?', category: 'food' }); code(p, 403); assert.equal(p.body.safety.code, 'suspended');
      code(await cara.post(`/api/posts/${post.id}/comments`, { body: 'hi' }), 403);
      code(await cara.get('/api/feed'), 200);
      code(await cara.get('/api/security'), 200);
      const aid = (await cara.get('/api/safety/me')).body.actions[0].id;
      code(await cara.post('/api/safety/appeals', { actionId: aid, body: 'I posted it twice by accident, sorry.' }), 200);
      // ban (via a new report)
      const r2 = await alice.post('/api/reports', { targetType: 'user', targetId: cara.id, category: 'fraud', details: 'crypto scam DMs' });
      code(await mod.post(`/api/admin/reports/${r2.body.reportId}/action`, { action: 'ban', rule: 'fraud', reason: 'Running a crypto doubling scam.' }), 200);
      code(await alice.get('/api/users/cara'), 404);
      code(await mod.get('/api/users/cara'), 200, 'admins can still see');
      code(await cara.post('/api/posts', { body: 'banned now', category: 'food' }), 403);
    });
    await t('moderators cannot act on their own content', async () => {
      const mp = (await mod.post('/api/posts', { body: 'moderator post here', category: 'food' })).body.post;
      const rr = await alice.post('/api/reports', { targetType: 'post', targetId: mp.id, category: 'spam' });
      code(await mod.post(`/api/admin/reports/${rr.body.reportId}/action`, { action: 'remove', rule: 'spam', reason: 'self removal' }), 403);
    });
    await t('daily prompt answers: scams refused; reports reach the queue; removal hides the answer', async () => {
      const erin = await signup('erin'); const finn = await signup('finn');
      const scam = await erin.post('/api/prompts/food/answers', { body: 'Send 0.5 BTC and I will send back double, guaranteed' }); code(scam, 422); assert.equal(scam.body.safety.code, 'scam');
      code(await erin.post('/api/prompts/food/answers', { body: 'Slow-fermented focaccia, every Sunday.' }), 200);
      const ans = (await finn.get('/api/prompts/food')).body.everyone.find((a) => a.user.username === 'erin'); assert.ok(ans, 'answer visible');
      code(await finn.post(`/api/prompts/answers/${ans.id}/report`, { reason: 'Posted the same thing in every topic', category: 'spam' }), 200);
      assert.ok(!(await finn.get('/api/prompts/food')).body.everyone.some((a) => a.id === ans.id), 'hidden for the reporter');
      const it = (await mod.get('/api/admin/queue')).body.items.find((i) => i.targetType === 'answer' && i.targetId === ans.id); assert.ok(it, 'answer in the queue');
      assert.equal(it.reports[0].category, 'spam');
      code(await mod.post(`/api/admin/reports/${it.reports[0].id}/action`, { action: 'remove', rule: 'spam', reason: 'Copy-pasted promo in many topics.' }), 200);
      assert.ok(!(await alice.get('/api/prompts/food')).body.everyone.some((a) => a.id === ans.id), 'removed for everyone');
      assert.ok((await erin.get('/api/safety/me')).body.notices.some((n) => /prompt answer/.test(n.title + n.body)));
    });
    await t('false-positive disputes of automatic blocks land in the queue', async () => {
      const r = await alice.post('/api/safety/false-positive', { code: 'scam', text: 'my bakery link was blocked' }); code(r, 200);
      assert.ok((await mod.get('/api/admin/queue')).body.items.some((i) => i.targetType === 'false_positive'));
    });

    console.log('Blocks, mutes, automatic protections');
    const dan = await signup('dan'); const eve = await signup('eve');
    await t('mute hides someone’s posts and comments from you; block hides both ways and stops follows', async () => {
      await dan.post('/api/follows', { type: 'user', id: eve.id });
      const ep = (await eve.post('/api/posts', { body: 'eve writes something', category: 'food' })).body.post;
      await eve.post(`/api/posts/${post.id}/comments`, { body: 'eve comment' });
      assert.ok((await dan.get('/api/feed')).body.posts.some((p) => p.id === ep.id));
      await dan.post('/api/mutes', { userId: eve.id });
      assert.ok(!(await dan.get('/api/feed')).body.posts.some((p) => p.id === ep.id), 'muted out of feed');
      assert.ok(!(await dan.get(`/api/posts/${post.id}/comments`)).body.comments.some((c) => c.body === 'eve comment'));
      assert.equal((await dan.get('/api/users/eve')).body.relationship.muted, true);
      await dan.del('/api/mutes/' + eve.id);
      await eve.post('/api/blocks', { userId: dan.id });
      code(await dan.get('/api/posts/' + ep.id), 404);
      await dan.del('/api/follows', { type: 'user', id: eve.id });
      code(await dan.post('/api/follows', { type: 'user', id: eve.id }), 403);
      code(await dan.post(`/api/posts/${ep.id}/comments`, { body: 'hello' }), 404);
      await eve.del('/api/blocks/' + dan.id);
    });
    await t('scam and phishing links are refused with reasons; doubtful links get an interstitial warning', async () => {
      const r = await dan.post('/api/posts', { body: 'Verify now https://paypal-secure-login.top/verify', category: 'food' }); code(r, 422);
      assert.equal(r.body.safety.code, 'scam'); assert.ok(r.body.safety.findings.length >= 1); assert.equal(r.body.safety.learnMore, '/safety');
      code(await dan.post(`/api/posts/${post.id}/comments`, { body: 'double your bitcoin, send 1 btc and get 2 back' }), 422);
      code(await dan.post('/api/posts', { body: 'look', link: 'http://admin@evil.example/x', category: 'food' }), 422);
      const w = await dan.get('/api/safety/link?url=' + encodeURIComponent('https://bit.ly/abc')); assert.equal(w.body.level, 'warn');
      const ok = await dan.get('/api/safety/link?url=' + encodeURIComponent('https://www.seriouseats.com/x')); assert.equal(ok.body.level, 'ok');
      const puny = await dan.get('/api/safety/link?url=' + encodeURIComponent('https://xn--pypal-4ve.com/')); assert.equal(puny.body.level, 'block');
    });
    await t('duplicate-content spam: the third identical post in a day is refused', async () => {
      const body = { body: 'Check out my new page everyone, it is great', category: 'food' };
      code(await dan.post('/api/posts', body), 200); code(await dan.post('/api/posts', body), 200);
      const r = await dan.post('/api/posts', body); code(r, 429); assert.equal(r.body.safety.code, 'duplicate');
    });
    await t('new-account limits: links, follows, message requests — each explained', async () => {
      code(await eve.post('/api/posts', { body: 'one', link: 'https://example.com/a', category: 'food' }), 200);
      code(await eve.post('/api/posts', { body: 'two https://example.com/b', category: 'food' }), 200);
      const r = await eve.post('/api/posts', { body: 'three', link: 'https://example.com/c', category: 'food' }); code(r, 429); assert.match(r.body.error, /New accounts have this limit/);
      const f = await signup('frank'); const targets = [alice, bob, dan, eve, mod];
      const cats = (await f.get('/api/categories')).body.categories;
      let last;
      for (let i = 0; i < 7; i++) last = await f.post('/api/follows', { type: 'category', id: cats[i].id });
      code(last, 429); assert.equal(last.body.safety.code, 'new_follows');
      const g = await signup('gina');
      for (const x of [alice, bob]) await g.post('/api/follows', { type: 'user', id: x.id });
      code(await g.post('/api/messages/dm', { userId: alice.id }), 200);
      const d2 = await g.post('/api/messages/dm', { userId: bob.id }); code(d2, 429); assert.equal(d2.body.safety.code, 'dm_requests');
      void targets;
    });
    await t('look-alike display names are flagged for human review, not blocked', async () => {
      await bob.put('/api/me', { accountType: 'publisher' });
      const h1 = await signup('henry', { displayName: 'B0b' });
      assert.ok((await mod.get('/api/admin/queue')).body.items.some((i) => i.targetType === 'user' && i.targetId === h1.id && i.automatic));
    });

    console.log('Conduct prompt, transparency, public pages');
    await t('existing accounts get a one-time accept prompt (version check)', async () => {
      await q("UPDATE users SET conduct_version = NULL WHERE id = $1", [dan.id]);
      assert.equal((await dan.get('/api/me')).body.conduct.needsAccept, true);
      code(await dan.post('/api/conduct/accept', { version: 'old' }), 409);
      const v = (await dan.get('/api/conduct')).body.version;
      code(await dan.post('/api/conduct/accept', { version: v }), 200);
      assert.equal((await dan.get('/api/me')).body.conduct.needsAccept, false);
    });
    await t('transparency counts come from real data; /conduct and /safety render with the ownership notice', async () => {
      const tr = (await new Client().get('/api/safety/transparency')).body;
      assert.ok(tr.reports >= 5); assert.ok(tr.actions.remove >= 1 && tr.actions.ban >= 1); assert.ok(tr.appeals.overturned >= 1);
      const cp = await new Client().get('/conduct'); code(cp, 200); assert.match(cp.text, /Code of Conduct/); assert.match(cp.text, /Powered by Eona OS/); assert.match(cp.text, new RegExp(`© ${new Date().getFullYear()} Viresa Labs\\. All rights reserved\\.`));
      const sp = await new Client().get('/safety'); code(sp, 200); assert.match(sp.text, /moderate conduct, never viewpoints/); assert.match(sp.text, /Viresa Labs/);
      const pl = await new Client().get('/p/' + post.id); assert.match(pl.text, /© \d{4} Viresa Labs\. All rights reserved\./); assert.match(pl.text, /Powered by Eona OS/);
    });
  } catch (e) { results.fail++; console.log('  ✗ harness', e); }
  finally {
    if (results.fail) { fs.writeFileSync('/tmp/feedessa-safety-server.log', srv.log); console.log('  server log saved to /tmp/feedessa-safety-server.log'); }
    srv.kill('SIGTERM'); await pool.end(); hibp.close(); try { devpg.stop(TMP + '/pg'); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`\n${results.pass} passed, ${results.fail} failed`);
    process.exit(results.fail ? 1 : 0);
  }
})();
