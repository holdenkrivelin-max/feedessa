// End-to-end (phone 390px + desktop 1280px) for trust & safety: Code of Conduct at signup, report
// sheet from a post's ⋯ menu, Security & privacy (TOTP with recovery codes, passkey via Chrome's
// virtual authenticator, sessions), passkey sign-in, outbound link interstitial, one-time conduct
// prompt, admin-only moderation queue, /conduct and /safety. Own server + throwaway Postgres: every
// person and post below exists only in that temp DB.   node test/e2e-safety.js
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright-core');
const { Client: PgClient } = require('pg');
const devpg = require('../tools/dev-postgres');
const C = require('../src/safety/crypto');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots/safety';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-safety-'));
let BASE;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);
const PW = 'Quiet-Orchard-58';
const pages = [];

(async () => {
  const pgs = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pgs.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://localhost:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup');
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ NODE_ENV: 'test', PORT, DATABASE_URL: pgs.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '1', SESSION_SECRET: 'e2e-safety-secret-xyz', SUPABASE_URL: '', SIGNUP_GUARD: '1', SIGNUP_MIN_FORM_MS: '1200', PASSWORD_BREACH_CHECK: '0', LOG_LEVEL: 'error' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 150)); }
  const db = new PgClient({ connectionString: pgs.url }); await db.connect();
  C.setMasterSecret('e2e-safety-secret-xyz');
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, baseURL: BASE };
  const DESK = { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, baseURL: BASE };
  const newPage = async (opts = PHONE) => {
    const ctx = await browser.newContext(opts); const page = await ctx.newPage(); pages.push(page);
    // Expected 4xx: wrong-password checks, non-admin queue (403), etc. Everything else is a problem.
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|403|409|422|429)/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('requestfailed', (r) => { if (!/\/api\/(messages\/)?stream/.test(r.url()) && !(r.method() === 'GET' && /ERR_ABORTED/.test((r.failure() || {}).errorText || ''))) problems.push('requestfailed: ' + r.url() + ' ' + (r.failure() || {}).errorText); });
    page.on('response', (r) => { if (r.status() >= 500) problems.push('http ' + r.status() + ' ' + r.url()); });
    return page;
  };
  const shot = async (page, name, opts = {}) => { await page.waitForTimeout(350); await page.evaluate(() => { document.querySelectorAll('.toast').forEach((t) => t.remove()); const f = document.querySelector('.report-form'); let el = f; while (el && el !== document.body) { if (el.scrollTop) el.scrollTop = 0; el = el.parentElement; } }); const f = path.join(SHOTS, `${name}.png`); await page.screenshot({ path: f, ...opts }); log('shot ' + f); };
  const call = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const j = await r.json().catch(() => null); if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + JSON.stringify(j)); return j;
  }, [method, url, body]);
  const signinView = async (page) => { await page.goto('/'); await page.reload(); await page.waitForSelector('.landing'); await page.getByRole('tab', { name: 'Sign in', exact: true }).click(); await page.waitForSelector('#identifier'); };
  const person = async (username, displayName, opts = PHONE) => {
    const page = await newPage(opts); await page.goto('/#/about');
    const { token } = await call(page, 'GET', '/api/auth/form'); await page.waitForTimeout(1300);
    const r = await call(page, 'POST', '/api/auth/signup', { username, displayName, email: username + '@example.test', password: PW, acceptConduct: true, formToken: token });
    await call(page, 'PUT', '/api/me', { onboarded: true }); await page.reload();
    page.user = r.user; return page;
  };
  try {
    // ---------- signup with the Code of Conduct ----------
    const pA = await newPage();
    await pA.goto('/#/auth'); await pA.waitForSelector('#username');
    await pA.fill('#username', 'avery'); await pA.fill('#displayName', 'Avery Lane'); await pA.fill('#email', 'avery@example.test'); await pA.fill('#password', PW);
    await pA.waitForSelector('.pw-meter[data-score="3"], .pw-meter[data-score="4"]');
    await pA.getByRole('button', { name: 'Create my account' }).click();
    await pA.waitForSelector('.err:has-text("Code of Conduct")'); log('signup refuses without agreeing to the Code of Conduct');
    await pA.locator('.conduct-agree').scrollIntoViewIfNeeded();
    await shot(pA, 'phone-signup-conduct');
    await pA.check('#agree-conduct'); await pA.waitForTimeout(1300);
    await pA.getByRole('button', { name: 'Create my account' }).click();
    await pA.waitForURL(/#\/onboarding/); log('signed up with conduct accepted');
    const row = (await db.query("SELECT conduct_version, conduct_accepted_at FROM users WHERE username='avery'")).rows[0]; assert.ok(row.conduct_version && row.conduct_accepted_at);
    await call(pA, 'PUT', '/api/me', { onboarded: true }); await pA.goto('/#/'); await pA.reload();

    // ---------- report sheet from a post's ⋯ menu ----------
    const pB = await person('blake', 'Blake Rowe');
    const bpost = await call(pB, 'POST', '/api/posts', { body: 'Weekend sourdough, third attempt. Crumb is finally open!', category: 'food' });
    await call(pB, 'POST', '/api/posts', { body: 'Shortened link to my recipe notes', link: 'https://bit.ly/sourdough-notes', category: 'food' });
    await call(pA, 'POST', '/api/follows', { type: 'user', id: pB.user.id });
    await pA.goto('/#/u/blake'); await pA.waitForSelector(`[data-post="${bpost.post.id}"]`);
    await pA.locator(`[data-post="${bpost.post.id}"] .more-btn`).click();
    await pA.getByRole('button', { name: 'Report post' }).click();
    await pA.waitForSelector('.report-form');
    await pA.getByText('Spam', { exact: true }).click();
    await pA.fill('#rep-details', 'Same post shared in every topic today.');
    await shot(pA, 'phone-report-sheet');
    await pA.getByRole('button', { name: 'Send report' }).click();
    await pA.waitForSelector('.toast:has-text("person will review")'); log('report sent from the ⋯ menu');

    // ---------- outbound link interstitial ----------
    await pA.goto('/#/u/blake'); await pA.waitForSelector('a.linkcard');
    await pA.locator('a.linkcard').first().click();
    await pA.waitForSelector('.leave-warn:has-text("link shortener")'); log('outbound link interstitial warns about a shortener');
    await shot(pA, 'phone-link-interstitial');
    await pA.getByRole('button', { name: 'Go back' }).click();

    // ---------- security settings: TOTP + recovery codes ----------
    await pA.goto('/#/security'); await pA.waitForSelector('h1:has-text("Security & privacy")');
    await shot(pA, 'phone-security-settings', { fullPage: true });
    await pA.getByRole('button', { name: 'Set up two-step verification' }).click();
    await pA.fill('#reauth-pw', PW); await pA.getByRole('button', { name: 'Confirm' }).click();
    await pA.waitForSelector('.totp-setup img.qr');
    const secret = (await pA.locator('.totp-setup .secret').innerText()).replace(/\s/g, '');
    await pA.fill('#totp-code', C.totpNow(secret)); await pA.getByRole('button', { name: 'Turn on' }).click();
    await pA.waitForSelector('.codes-list li'); assert.equal(await pA.locator('.codes-list li').count(), 10);
    await shot(pA, 'phone-totp-recovery-codes');
    await pA.getByRole('button', { name: 'I saved my codes' }).click();
    await pA.waitForSelector('.chip:has-text("On")'); log('two-step verification enabled through the UI');

    // ---------- passkey (Chrome virtual authenticator) ----------
    const cdp = await pA.context().newCDPSession(pA);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await pA.getByRole('button', { name: 'Add a passkey' }).click();
    await pA.fill('#reauth-pw', PW); await pA.getByRole('button', { name: 'Confirm' }).click();
    await pA.waitForSelector('.toast:has-text("Passkey added")'); log('passkey registered with the virtual authenticator');
    await shot(pA, 'phone-security-passkey', { fullPage: true });
    // sign out, then sign back in with the passkey (no password, no code)
    await call(pA, 'POST', '/api/auth/signout'); await signinView(pA);
    await pA.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await pA.waitForURL((u) => /#\/$/.test(u.hash) || u.hash === '#/' || u.hash === ''); await pA.waitForSelector('.post, .rempty');
    assert.equal((await call(pA, 'GET', '/api/me')).user.username, 'avery'); log('signed in with a passkey');
    // and with password + TOTP through the second-step screen
    await call(pA, 'POST', '/api/auth/signout'); await signinView(pA);
    await pA.fill('#identifier', 'avery'); await pA.fill('#password', PW); await pA.getByRole('button', { name: 'Sign in', exact: true }).click();
    await pA.waitForSelector('#mfa-code');
    await shot(pA, 'phone-signin-second-step');
    await pA.fill('#mfa-code', C.hotp(secret, Math.floor(Date.now() / 30000) + 1)); await pA.getByRole('button', { name: 'Verify' }).click();
    await pA.waitForSelector('.post, .rempty'); log('signed in with password + authenticator code');

    // ---------- non-admin cannot open the queue ----------
    await pA.goto('/#/moderation'); await pA.waitForSelector('.err:has-text("Only Feedessa moderators")'); log('non-admin sees a 403 on the moderation queue');

    // ---------- admin moderation queue ----------
    const pM = await person('hkrivelin_19', 'Holden');
    await db.query("UPDATE users SET role = 'admin' WHERE username = 'hkrivelin_19'");
    await pM.goto('/#/moderation'); await pM.waitForSelector('.mod-item');
    await shot(pM, 'phone-moderation-queue', { fullPage: true });
    const item = pM.locator('.mod-item').first();
    await item.locator('select[aria-label="Action"]').selectOption('dismiss');
    await item.locator('textarea').fill('Recipe post, not spam. It stays up.');
    await item.getByRole('button', { name: 'Apply' }).click();
    await pM.waitForSelector('.toast:has-text("logged")'); log('admin dismissed a report with a reason (audit-logged)');

    // ---------- one-time conduct prompt for an existing account ----------
    const pD = await person('drew', 'Drew Park');
    await db.query("UPDATE users SET conduct_version = NULL WHERE username = 'drew'");
    await pD.goto('/#/'); await pD.reload();
    await pD.waitForSelector('.conduct-prompt'); await shot(pD, 'phone-conduct-prompt');
    await pD.getByRole('button', { name: 'I agree' }).click(); await pD.waitForSelector('.toast:has-text("all set")');
    assert.ok((await db.query("SELECT conduct_version FROM users WHERE username = 'drew'")).rows[0].conduct_version); log('existing account accepted the Code of Conduct once');

    // ---------- public pages ----------
    const pP = await newPage();
    await pP.goto('/conduct'); await pP.waitForSelector('h1'); assert.match(await pP.locator('footer').innerText(), /Viresa Labs\. All rights reserved\./); await shot(pP, 'phone-conduct-page');
    await pP.goto('/safety'); await pP.waitForSelector('#numbers'); await shot(pP, 'phone-safety-page', { fullPage: true });

    // ---------- desktop ----------
    const dA = await newPage(DESK);
    await dA.goto('/#/auth'); await dA.waitForSelector('#username'); await dA.locator('.conduct-agree').scrollIntoViewIfNeeded(); await shot(dA, 'desktop-signup-conduct');
    await signinView(dA);
    await dA.fill('#identifier', 'drew'); await dA.fill('#password', PW); await dA.getByRole('button', { name: 'Sign in', exact: true }).click();
    await dA.waitForSelector('.post, .rempty');
    await call(dA, 'POST', '/api/follows', { type: 'user', id: pB.user.id });
    await dA.goto('/#/u/blake'); await dA.waitForSelector(`[data-post="${bpost.post.id}"]`);
    await dA.locator(`[data-post="${bpost.post.id}"] .more-btn`).click(); await dA.getByRole('button', { name: 'Report post' }).click(); await dA.waitForSelector('.report-form');
    await dA.getByText('Scam or fraud', { exact: true }).click(); await shot(dA, 'desktop-report-sheet');
    await dA.getByRole('button', { name: 'Send report' }).click(); await dA.waitForSelector('.toast');
    await dA.goto('/#/security'); await dA.waitForSelector('h1:has-text("Security & privacy")'); await shot(dA, 'desktop-security-settings', { fullPage: true });
    const dM = await newPage(DESK);
    await signinView(dM);
    await dM.fill('#identifier', 'hkrivelin_19'); await dM.fill('#password', PW); await dM.getByRole('button', { name: 'Sign in', exact: true }).click();
    await dM.waitForSelector('.post, .rempty');
    await dM.goto('/#/moderation'); await dM.waitForSelector('.mod-item'); await shot(dM, 'desktop-moderation-queue', { fullPage: true });
    await dM.goto('/safety'); await dM.waitForSelector('#numbers'); await shot(dM, 'desktop-safety-page');

    // layout sanity: nothing overflows horizontally at 390px
    for (const hash of ['/#/security', '/#/']) {
      await pA.goto(hash); await pA.waitForTimeout(600);
      const overflow = await pA.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `${hash} overflows by ${overflow}px at 390px`);
    }
    log('no horizontal overflow at 390px');
  } catch (e) {
    problems.push('FAILED: ' + (e.stack || e.message));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-safety-fail-'));
    for (const [i, pg] of pages.entries()) { try { await pg.screenshot({ path: `${dir}/page${i}.png`, fullPage: true }); } catch { /* closed */ } }
    console.log('Failure screenshots in ' + dir);
  }
  finally {
    await browser.close(); await db.end(); srv.kill('SIGTERM');
    try { devpg.stop(TMP + '/pg'); fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
    if (/error/i.test(slog) && /unhandled_error/.test(slog)) problems.push('server errors:\n' + slog.split('\n').filter((l) => /unhandled_error/.test(l)).slice(0, 5).join('\n'));
    if (problems.length) { console.log('\nPROBLEMS:\n' + problems.join('\n')); process.exit(1); }
    console.log('\ne2e-safety: all flows passed, no console errors');
    process.exit(0);
  }
})();
