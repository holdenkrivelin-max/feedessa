// End-to-end (phone 390x844 and desktop 1440x900) for invites: the landing "Invite only" row, the invite-code field on
// sign-up (prefilled from /join/<code>), the waitlist and its position, the profile Invites card, the share sheet's
// "I have N invites", the Founding member badge and the admin waitlist. No console errors, no horizontal overflow.
// Own throwaway Postgres + server.   node test/e2e-invites.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright-core');
const devpg = require('../tools/dev-postgres');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots/invites';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PORT = 4700 + Math.floor(Math.random() * 300);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-invites-'));
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', SESSION_SECRET: 'e2e-invites-secret-xxxx', TRUST_PROXY: '1', LOG_LEVEL: 'error', SOURCES_FETCH_DISABLED: '1', INVITE_ONLY: '1', INVITE_TEST_BYPASS: '' };
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  let up = false;
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) { up = true; break; } } catch { /* wait */ } await sleep(100); }
  if (!up) { console.error('server did not start:\n' + slog.slice(-2000)); process.exit(1); }
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: pg.url, max: 2 });
  await pool.query("INSERT INTO invite_codes (code, source) VALUES ('FEEDAAAA22', 'admin'), ('FEEDBBBB33', 'admin')");

  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const mk = async (vp, mobile) => {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, baseURL: BASE });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|409|422)/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    return { ctx, page };
  };
  const noOverflow = async (what, page) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth })); if (o.sw > o.iw + 1) problems.push(`overflow ${what}: ${o.sw} > ${o.iw}`); };
  const shot = async (page, name) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
  const call = (page, m, u, b) => page.evaluate(async ([m, u, b]) => { const r = await fetch('/api' + u, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; }, [m, u, b]);

  try {
    for (const vp of [{ n: 'phone', width: 390, height: 844, mobile: true }, { n: 'desktop', width: 1440, height: 900, mobile: false }]) {
      log(vp.n);
      const { ctx, page } = await mk({ width: vp.width, height: vp.height }, vp.mobile);
      await page.goto('/'); await page.waitForSelector('.inv-landing:not([hidden])');
      assert.ok(await page.getByText('Invite only').first().isVisible());
      assert.ok(await page.getByRole('link', { name: 'Have a code?' }).isVisible());
      assert.ok(await page.getByRole('link', { name: 'Join the waitlist' }).first().isVisible());
      await noOverflow(vp.n + ' landing', page); await shot(page, `${vp.n}-landing`);

      // invite link previews to the sign-up form with the code filled in
      await page.goto(vp.n === 'phone' ? '/join/FEED-AAAA-22' : '/join/FEED-BBBB-33'); await page.waitForSelector('text=invited you to Feedessa');
      await page.getByRole('link', { name: 'Join Feedessa with this code' }).click();
      await page.waitForSelector('#inviteCode');
      assert.equal(await page.inputValue('#inviteCode'), vp.n === 'phone' ? 'FEED-AAAA-22' : 'FEED-BBBB-33');
      await page.locator('#inviteCode').scrollIntoViewIfNeeded();
      await noOverflow(vp.n + ' code entry', page); await shot(page, `${vp.n}-code-entry`);
      await page.fill('#username', vp.n === 'phone' ? 'hkrivelin_19' : 'deskowner');
      await page.fill('#email', (vp.n === 'phone' ? 'hkrivelin_19' : 'deskowner') + '@example.test');
      await page.fill('#password', 'Lantern-Harbor-42');
      await page.check('#agree-conduct');
      await page.getByRole('button', { name: 'Create my account' }).click();
      await page.waitForTimeout(2500);
      const me = await call(page, 'GET', '/me');
      assert.equal(me.status, 200, 'signed up with code');
      await call(page, 'PUT', '/me', { onboarded: true });
      const uname = me.body.user.username;
      if (vp.n === 'phone') await pool.query("UPDATE users SET role = 'admin' WHERE username = 'hkrivelin_19'");

      // waitlist
      const anon = await mk({ width: vp.width, height: vp.height }, vp.mobile);
      await anon.page.goto('/#/waitlist'); await anon.page.waitForSelector('#wl-email');
      await anon.page.fill('#wl-username', 'wl_' + vp.n); await anon.page.fill('#wl-email', 'wl_' + vp.n + '@example.test');
      await anon.page.getByRole('button', { name: 'Join the waitlist' }).click();
      await anon.page.waitForSelector('.wl-pos');
      assert.match(await anon.page.textContent('.wl-pos'), /You’re #\d+/);
      await noOverflow(vp.n + ' waitlist', anon.page); await shot(anon.page, `${vp.n}-waitlist-position`);
      await anon.ctx.close();

      // profile: invites card, founder badge, share option
      await page.goto('/#/profile'); await page.waitForSelector('.inv-card .inv-row');
      assert.equal(await page.locator('.inv-card .inv-row').count(), 3);
      await noOverflow(vp.n + ' profile', page);
      await page.locator('.inv-card').scrollIntoViewIfNeeded(); await shot(page, `${vp.n}-profile-invites-card`);
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300);
      const badge = await page.locator('.founder-badge').first().textContent();
      assert.match(badge, /Founding member #\d+/);
      await shot(page, `${vp.n}-founder-badge`);
      const chip = page.locator('[data-share-kind=invite]');
      await chip.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => /I have \d+ invite/.test(document.querySelector('[data-share-kind=invite]').textContent));
      assert.match(await chip.textContent(), /I have 3 invites/);
      await chip.click();
      await page.waitForSelector('.share-sheet');
      await shot(page, `${vp.n}-share-invites`);
      await page.keyboard.press('Escape');

      if (vp.n === 'phone') {
        await page.goto('/#/admin/waitlist'); await page.waitForSelector('.wl-table');
        await noOverflow('admin waitlist', page); await shot(page, 'phone-admin-waitlist');
      }
      await ctx.close();
    }
  } catch (e) { problems.push('exception: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); }
  await browser.close(); srv.kill(); await pool.end(); pg.stop && pg.stop();
  if (problems.length) { console.log('PROBLEMS:\n' + problems.join('\n')); process.exit(1); }
  console.log('Invites e2e passed: no console errors, page errors or overflow.');
})().catch((e) => { console.error(e); process.exit(1); });
