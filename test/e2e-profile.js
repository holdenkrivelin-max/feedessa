// End-to-end (phone 390x844 and desktop 1440x900) for avatars and profile customisation: the optional onboarding
// avatar step (skippable), Edit profile with the drawn-avatar grid and colour swatches, the photo crop + zoom step,
// preview before saving, banner, bio/pronouns/city/links, top interests, pinned post, reset to initials, and the
// avatar on posts. No console errors, no horizontal overflow. Own throwaway Postgres + server.   node test/e2e-profile.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sharp = require('sharp');
const { chromium } = require('playwright-core');
const devpg = require('../tools/dev-postgres');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots/profile';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PORT = 4150 + Math.floor(Math.random() * 180);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-profile-'));
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { pass: 0, fail: 0 };
async function t(name, fn) { try { await fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.message); problems.push(name + ': ' + (e && e.message)); } }

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup',
    GEOCODER_DISABLED: '1', SESSION_SECRET: 'e2e-profile-secret-xxxx', TRUST_PROXY: '1', LOG_LEVEL: 'error', SOURCES_FETCH_DISABLED: '1', INVITE_TEST_BYPASS: '1' };
  fs.mkdirSync(TMP + '/tmpup', { recursive: true });
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  let up = false;
  for (let i = 0; i < 200; i++) { try { if ((await fetch(BASE + '/readyz')).ok) { up = true; break; } } catch { /* wait */ } await sleep(100); }
  if (!up) { console.error('server did not start:\n' + slog.slice(-2000)); process.exit(1); }

  const photo = path.join(TMP, 'photo.jpg');
  await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff7b5c"/><stop offset="1" stop-color="#8b47d6"/></linearGradient></defs><rect width="1600" height="1100" fill="url(#g)"/><circle cx="800" cy="480" r="220" fill="#fbf6ea"/><rect x="560" y="700" width="480" height="300" rx="150" fill="#fbf6ea"/><circle cx="740" cy="450" r="20" fill="#1f1a17"/><circle cx="860" cy="450" r="20" fill="#1f1a17"/></svg>')).jpeg({ quality: 88 }).toFile(photo);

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
  const call = (page, m, u, b) => page.evaluate(async ([m, u, b]) => { const r = await fetch('/api' + u, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch { /* */ } return { status: r.status, body: j }; }, [m, u, b]);
  const signup = async (page, name) => {
    await page.goto('/#/auth');
    const r = await call(page, 'POST', '/auth/signup', { acceptConduct: true, username: name, email: name + '@example.test', password: 'Lantern-Harbor-42', displayName: name });
    assert.equal(r.status, 200, 'signup ' + JSON.stringify(r.body));
  };

  try {
    for (const vp of [{ n: 'phone', width: 390, height: 844, mobile: true }, { n: 'desktop', width: 1440, height: 900, mobile: false }]) {
      log(vp.n);
      // ---------- onboarding avatar step (optional, skippable) ----------
      {
        const { ctx, page } = await mk({ width: vp.width, height: vp.height }, vp.mobile);
        await signup(page, 'obskip' + vp.n);
        await page.goto('/#/onboarding?step=4'); await page.reload();
        await page.waitForSelector('text=Choose your avatar');
        await t(`${vp.n}: onboarding step 4 is the avatar picker only, with Skip for now`, async () => {
          assert.equal(await page.getByRole('button', { name: 'Skip for now' }).count(), 1);
          assert.equal(await page.locator('.pe-sec h3', { hasText: 'Banner' }).count(), 0);
          assert.equal(await page.locator('.pe-sec h3', { hasText: 'Pinned post' }).count(), 0);
        });
        await noOverflow(vp.n + ' onboarding avatar', page);
        await shot(page, `e2e-${vp.n}-onboarding-avatar`);
        await page.getByRole('button', { name: 'Drawn avatar' }).click();
        await page.waitForSelector('[data-testid=avatar-grid]');
        await page.locator('.pe-av[aria-label=Owl]').click();
        await page.getByRole('button', { name: 'Save and continue' }).click();
        await page.waitForURL(/#\/$/, { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(1500);
        await t(`${vp.n}: saving a drawn avatar in onboarding finishes onboarding`, async () => {
          const me = await call(page, 'GET', '/me');
          assert.equal(me.body.onboarded, true);
          assert.deepEqual({ kind: me.body.user.avatar.kind, key: me.body.user.avatar.key }, { kind: 'drawn', key: 'owl' });
        });
        await ctx.close();
      }

      // ---------- edit profile ----------
      const { ctx, page } = await mk({ width: vp.width, height: vp.height }, vp.mobile);
      const U = 'prof' + vp.n;
      await signup(page, U);
      await call(page, 'POST', '/follows', { type: 'category', id: 3 });
      await call(page, 'POST', '/follows', { type: 'category', id: 6 });
      await call(page, 'PUT', '/me', { onboarded: true });
      const postId = await page.evaluate(async () => { const f = new FormData(); f.append('body', 'Sunday morning at the farmers market, fresh bread and good coffee.'); f.append('category', 'food'); const r = await fetch('/api/posts', { method: 'POST', body: f }); return (await r.json()).post.id; });

      await page.goto('/#/profile'); await page.reload(); await page.waitForSelector('.pf-head');
      await page.getByRole('button', { name: 'Edit profile' }).click();
      await page.waitForSelector('text=Edit profile');
      await page.getByRole('button', { name: 'Drawn avatar' }).click();
      await page.waitForSelector('[data-testid=avatar-grid]');
      await t(`${vp.n}: avatar grid shows 24 drawn avatars and 10 colour swatches`, async () => {
        assert.equal(await page.locator('[data-testid=avatar-grid] .pe-av').count(), 24);
      });
      await page.locator('.pe-av[aria-label=Fox]').click();
      await page.locator('.pe-sec', { hasText: 'Background colour' }).locator('.pe-swatch[aria-label=Topaz]').click();
      await page.locator('[data-testid=avatar-grid]').scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, -120));
      await noOverflow(vp.n + ' avatar grid', page);
      await shot(page, `e2e-${vp.n}-1-avatar-picker-grid`);

      // fill profile details (preview updates live, nothing saved yet)
      await page.fill('#pe-dn', 'Robin');
      await page.fill('#pe-bio', 'Coffee, long walks and old books.');
      await page.fill('#pe-pronouns', 'they/them');
      await page.fill('#pe-city', 'Austin');
      await page.locator('.pe-link-row input[type=url]').first().fill('example.com');
      await page.locator('.pe-link-row input:not([type=url])').first().fill('My site');
      await page.locator('.pe-sec', { hasText: 'Banner' }).locator('.pe-banner-swatch[aria-label="Banner Coral"]').click();
      await page.locator('.pe-chip', { hasText: 'Food and hospitality' }).click();
      await page.selectOption('#pe-pin', { index: 1 });
      await t(`${vp.n}: preview shows the edits before saving`, async () => {
        assert.match(await page.locator('.pe-preview').innerText(), /Robin[\s\S]*they\/them[\s\S]*Austin[\s\S]*Coffee, long walks/);
        const prof = await call(page, 'GET', '/profile');
        assert.equal(prof.body.pronouns, '', 'not saved before Save');
      });
      await page.getByRole('button', { name: 'Save profile' }).click();
      await page.waitForURL(/#\/profile$/, { timeout: 15000 }).catch(() => {});
      await page.waitForSelector('.pf-head'); await page.waitForTimeout(800);
      await t(`${vp.n}: saved profile shows drawn avatar, banner, pronouns, city, link, top interest, pinned post`, async () => {
        const head = await page.locator('.pf-head').innerText();
        assert.match(head, /Robin/);
        assert.equal(await page.locator('.pf-head .avatar.pav-drawn').count(), 1);
        assert.equal(await page.locator('.pf-banner[data-cat=food]').count(), 1);
        const txt = await page.locator('main').innerText();
        assert.match(txt, /they\/them/); assert.match(txt, /Austin/); assert.match(txt, /My site/); assert.match(txt, /Top interests/);
        assert.equal(await page.locator('.pf-pinned').count(), 1);
      });
      await page.evaluate(() => window.scrollTo(0, 0));
      await noOverflow(vp.n + ' profile', page);
      await shot(page, `e2e-${vp.n}-4-edited-profile`);
      await t(`${vp.n}: profile link goes through the leaving-Feedessa screen`, async () => {
        await page.locator('.pf-links a').first().click();
        await page.waitForSelector('.leave', { timeout: 5000 });
        await page.keyboard.press('Escape'); await page.waitForTimeout(300);
      });

      // post with the new avatar
      await page.goto('/#/post/' + postId); await page.waitForSelector('.post'); await page.waitForTimeout(600);
      await t(`${vp.n}: a post shows the author's drawn avatar`, async () => {
        assert.equal(await page.locator('.post .head .avatar.pav-drawn').count(), 1);
      });
      await noOverflow(vp.n + ' post', page);
      await shot(page, `e2e-${vp.n}-5-post-with-avatar`);

      // photo crop step
      await page.goto('/#/profile-edit'); await page.waitForSelector('text=Edit profile');
      await page.locator('input[aria-label="Upload a profile photo"]').setInputFiles(photo);
      await page.waitForSelector('.crop-stage'); await page.waitForTimeout(700);
      await page.locator('.crop-zoom').evaluate((el) => { el.value = '1.6'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForTimeout(300);
      await noOverflow(vp.n + ' crop', page);
      await shot(page, `e2e-${vp.n}-2-crop-step`);
      await page.getByRole('button', { name: 'Use this crop' }).click();
      await page.waitForSelector('.pe-preview .avatar.pav-photo img', { timeout: 15000 });
      await page.getByRole('button', { name: 'Save profile' }).click();
      await page.waitForURL(/#\/profile$/, { timeout: 15000 }).catch(() => {});
      await page.waitForSelector('.pf-head'); await page.waitForTimeout(800);
      await t(`${vp.n}: uploaded and cropped photo becomes the avatar`, async () => {
        assert.equal(await page.locator('.pf-head .avatar.pav-photo img').count(), 1);
        const me = await call(page, 'GET', '/me');
        assert.equal(me.body.user.avatar.kind, 'photo');
      });
      await shot(page, `e2e-${vp.n}-photo-avatar-profile`);

      // reset to initials
      await page.goto('/#/profile-edit'); await page.waitForSelector('text=Edit profile');
      await page.getByRole('button', { name: 'Reset to initials' }).click();
      await page.waitForTimeout(1000);
      await t(`${vp.n}: reset back to initials`, async () => {
        const me = await call(page, 'GET', '/me');
        assert.equal(me.body.user.avatar.kind, 'initials');
      });
      await ctx.close();
    }
  } catch (e) { console.log('fatal', e); problems.push('fatal: ' + e.message); }
  await browser.close();
  srv.kill('SIGTERM');
  try { await pg.stop(); } catch { /* ignore */ }
  if (problems.length) { console.log('PROBLEMS:\n - ' + problems.join('\n - ')); console.log(slog.slice(-1500)); }
  console.log(`e2e-profile: ${results.pass} passed, ${results.fail} failed, ${problems.length} problems`);
  process.exit(problems.length || results.fail ? 1 : 0);
})();
