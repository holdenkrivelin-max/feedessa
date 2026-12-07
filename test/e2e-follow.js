// End-to-end (phone 390x844 and desktop 1440x900) for Follow with Beck & Becka: Beck's map in Discover, the Home
// "Build your feed" strip, one-tap Follow with Becka's confirmation, the feed refreshing in place with what was
// followed, "Follow all" on a bundle, "You keep opening … — follow it?" (and Not now), the Following screen's
// tidy-up and gaps, unfollow taking items away, and the Feed Control "turn it back on" path.
// No console errors, no horizontal overflow. Own throwaway Postgres + server; publishers are a local fixture.
// node test/e2e-follow.js
const { spawn } = require('child_process');
const harness = require('./harness');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright-core');
const { Client: PgClient } = require('pg');
const devpg = require('../tools/dev-postgres');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots/follow';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-follow-'));
let BASE;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);
const H = (n) => new Date(Date.now() - n * 3600e3);
const fixture = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const s = u.searchParams.get('s'); const off = Number(u.searchParams.get('off') || 1);
  if (u.pathname !== '/rss' || !s) { res.writeHead(404); return res.end(); }
  const title = s.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const items = Array.from({ length: 3 }, (_, i) => `<item><title>${title}: story ${i + 1}</title><link>https://example.com/${s}/${i}</link><guid>${s}-${i}</guid><pubDate>${H(off + i * 4).toUTCString()}</pubDate><description>What ${title} published.</description></item>`).join('');
  res.writeHead(200, { 'content-type': 'application/rss+xml' }); res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://example.com/${s}</link>${items}</channel></rss>`);
});

(async () => {
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const FX = `http://127.0.0.1:${fixture.address().port}`;
  const pgs = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pgs.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup');
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ NODE_ENV: 'test', PORT, DATABASE_URL: pgs.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', SESSION_SECRET: 'e2e-follow-secret-xyz', SUPABASE_URL: '', SOURCES_SCHEDULER: '0', FEED_TEST_LOOPBACK: '1', RATE_LIMIT_DISABLED: '1', GEOCODER_DISABLED: '1', PUBLIC_URL: BASE, LOG_LEVEL: 'error', FOLLOW_OPEN_DEDUPE_MIN: '0', BECKA_AI_API_KEY: '', VISION_API_KEY: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  let up = false;
  for (let i = 0; i < 300 && !up; i++) { try { up = (await fetch(BASE + '/readyz')).ok; } catch { /* wait */ } if (!up) await new Promise((r) => setTimeout(r, 150)); }
  if (!up) { console.error('server did not start:\n' + slog.slice(-2000)); process.exit(1); }
  const db = new PgClient({ connectionString: pgs.url }); await db.connect();
  await db.query(`UPDATE sources SET feed_url = $1 || '/rss?s=' || slug || '&off=' || (id % 40 + 1)`, [FX]);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  let exitCode = 0;
  try {
    for (const vp of [{ width: 390, height: 844, n: 'phone', mobile: true }, { width: 1440, height: 900, n: 'desktop', mobile: false }]) {
      console.log(`${vp.n} ${vp.width}x${vp.height}`);
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.mobile ? 2 : 1, isMobile: vp.mobile, hasTouch: vp.mobile, baseURL: BASE });
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|409|422)/.test(m.text())) problems.push(`${vp.n} console: ${m.text()}`); });
      page.on('pageerror', (e) => problems.push(`${vp.n} pageerror: ${e.message}`));
      page.on('response', (r) => { if (r.status() >= 500) problems.push(`${vp.n} http ${r.status()} ${r.url()}`); });
      const shot = async (name, opts = {}) => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(SHOTS, `${vp.n}-${name}.png`), fullPage: !!opts.full }); log('shot ' + name); };
      const noOverflow = async (where) => { const ow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (ow > 1) problems.push(`${vp.n} ${where}: horizontal overflow ${ow}px`); };
      const call = (m, u, b) => page.evaluate(async ([m, u, b]) => { const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => null); if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + JSON.stringify(j)); return j; }, [m, u, b]);
      const me = 'fo' + vp.n.slice(0, 1) + Math.random().toString(16).slice(2, 7);
      await page.goto('/#/about');
      await call('POST', '/api/auth/signup', { acceptConduct: true, username: me, displayName: 'Robin ' + vp.n, email: me + '@example.test', password: 'password123' });
      const cats = (await call('GET', '/api/categories')).categories;
      await call('PUT', '/api/me', { onboarded: true, interests: cats.filter((c) => ['technology', 'entertainment', 'sports'].includes(c.slug)).map((c) => c.id) });

      // 1. Beck's map in Discover: sections with a real "because" line, nothing followed by looking.
      await page.goto('/#/discover'); await page.waitForSelector('.fm-map .fm-card', { timeout: 20000 });
      const why = await page.locator('.fm-map .fm-why').allInnerTexts();
      assert.ok(why.length >= 6 && why.every((w) => /^Because you (follow|chose) /.test(w)), 'reason lines: ' + why.slice(0, 3));
      assert.ok(await page.locator('.fm-map .fm-bundle').count() >= 1, 'a bundle with Follow all');
      assert.equal(Number((await db.query('SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.user_id WHERE u.username = $1', [me])).rows[0].n), 0);
      await noOverflow('discover');
      await page.locator('.fm-map').screenshot({ path: path.join(SHOTS, `${vp.n}-beck-map-discover.png`) }); log('shot beck-map-discover');

      // 2. One tap Follow → Becka confirms what is on the feed now.
      const card = page.locator('.fm-map .fm-sec').filter({ hasText: /News/ }).locator('.fm-card').first();
      const name = (await card.locator('.fm-name').innerText()).trim();
      await card.locator('button.accent').click();
      await page.waitForSelector('.fm-confirm', { timeout: 15000 });
      const conf = await page.locator('.fm-confirm').innerText();
      assert.ok(conf.includes(`${name} is on your feed now`), conf); assert.match(conf, /posts? (is|are) there now, newest first/);
      await shot('becka-confirmation');
      await card.locator('button', { hasText: 'On your feed ✓' }).waitFor();

      // 3. Home: the feed already has it, newest first, with an accurate why-line; the strip offers more.
      await page.goto('/#/'); await page.waitForSelector('.src-item', { timeout: 15000 });
      const whys = await page.locator('.src-item .why').allInnerTexts();
      assert.ok(whys.length >= 3 && whys.every((w) => w === `Why you see this: You follow ${name}`), whys.slice(0, 2).join(' | '));
      const times = await page.locator('#view article.post time').evaluateAll((ts) => ts.map((t) => Date.parse(t.getAttribute('datetime'))));
      for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i], 'feed is newest first');
      await page.waitForSelector('.fm-strip:not(.hidden) .fm-card', { timeout: 15000 });
      await noOverflow('home');
      // "Follow all" in the strip → the feed refreshes in place (no reload) with the bundle's posts.
      const marker = await page.evaluate(() => (window.__noReload = 1));
      const before = await page.locator('.src-item').count();
      const bundle = page.locator('.fm-strip .fm-bundle').first();
      if (await bundle.count()) {
        const bname = (await bundle.locator('.fm-bundle-h b, .fm-bundle-h').first().innerText()).split('\n')[0].trim();
        await bundle.locator('button.accent').click();
        await page.waitForFunction((t) => (document.querySelector('.fm-confirm') || {}).innerText?.includes('on your feed now'), bname, { timeout: 15000 });
      } else {
        await page.locator('.fm-strip .fm-card button.accent').first().click();
        await page.waitForSelector('.fm-confirm', { timeout: 15000 });
      }
      await page.waitForFunction((n) => document.querySelectorAll('.src-item').length > n, before, { timeout: 15000 });
      assert.equal(await page.evaluate(() => window.__noReload), marker, 'no page reload');
      const ids = await page.locator('#view [data-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-item')));
      assert.equal(new Set(ids).size, ids.length, 'no duplicate items after the in-place refresh');
      await page.waitForTimeout(800); await page.evaluate(() => window.scrollTo(0, 0));
      await shot('feed-after-following');

      // 4. Becka: "You keep opening Theatre and performance — follow it?" after 3 opens; Follow works from the card.
      for (let i = 0; i < 3; i++) { await page.goto('/#/topic/entertainment/theatre'); await page.waitForTimeout(700); await page.goto('/#/discover'); await page.waitForTimeout(300); }
      await page.goto('/#/topic/entertainment/theatre');
      await page.waitForSelector('.fm-nudge.page', { timeout: 15000 });
      const nt = await page.locator('.fm-nudge.page').innerText();
      assert.ok(nt.includes('You keep opening Theatre and performance — follow it?'), nt);
      await noOverflow('nudge');
      await shot('keeps-opening-nudge');
      await page.locator('.fm-nudge.page button.accent').click();
      await page.waitForFunction(() => (document.querySelector('.fm-confirm') || {}).innerText?.includes('Theatre and performance is on your feed now'), null, { timeout: 15000 });
      // Not now on a second nudge is remembered.
      const srcRow = (await db.query("SELECT s.id FROM sources s WHERE 'sports' = ANY(s.categories) AND NOT EXISTS (SELECT 1 FROM follows f JOIN users u ON u.id = f.user_id WHERE u.username = $1 AND f.target_type = 'source' AND f.target_id = s.id) ORDER BY s.id LIMIT 1", [me])).rows[0]; // a source nothing of mine covers
      for (let i = 0; i < 3; i++) { await page.goto('/#/source/' + srcRow.id); await page.waitForTimeout(700); await page.goto('/#/discover'); await page.waitForTimeout(300); }
      await page.goto('/#/source/' + srcRow.id); await page.waitForSelector('.fm-nudge.page', { timeout: 15000 });
      await page.locator('.fm-nudge.page button', { hasText: 'Not now' }).click(); await page.waitForTimeout(500);
      await page.goto('/#/discover'); await page.goto('/#/source/' + srcRow.id); await page.waitForTimeout(2200);
      assert.equal(await page.locator('.fm-nudge.page').count(), 0, 'dismissed nudge stays away');

      // 5. Following screen: everything followed is listed, Becka tidies, Beck names the gaps (sports).
      await call('POST', '/api/follows', { type: 'category', id: cats.find((c) => c.slug === 'entertainment').id }); // makes the theatre subject a duplicate
      await page.goto('/#/following'); await page.waitForSelector('.fm-manage .fm-head', { timeout: 15000 }); await page.waitForTimeout(600);
      const mt = await page.locator('.fm-manage').innerText();
      assert.match(mt, /Theatre and performance/); assert.match(mt, /Sports/);
      await noOverflow('following');
      await shot('following-screen', { full: true });

      // 6. Unfollow from the Following screen: those items leave the feed; the rest stay.
      const row = page.locator('#view .item').filter({ hasText: name }).first();
      await row.locator('button').filter({ hasText: /Following|Unfollow/ }).first().click();
      await page.waitForTimeout(700);
      await page.goto('/#/'); await page.waitForSelector('#view article.post', { timeout: 15000 }); await page.waitForTimeout(800);
      const names = await page.locator('.src-item .head a').allInnerTexts();
      assert.ok(!names.includes(name), 'unfollowed source left the feed');

      // 7. Feed Control off → Becka says so and offers one tap to turn it back on.
      await call('PUT', '/api/control', { sources: { feeds: false } });
      await page.goto('/#/discover'); await page.waitForSelector('.fm-map .fm-card', { timeout: 15000 });
      await page.locator('.fm-map .fm-sec').filter({ hasText: /News|Public figures/ }).locator('.fm-card button.accent').first().click();
      await page.waitForSelector('.fm-confirm .fm-confirm-a button.accent', { timeout: 15000 });
      assert.match(await page.locator('.fm-confirm').innerText(), /turned off in your Feed Control/);
      await page.locator('.fm-confirm .fm-confirm-a button.accent').click();
      await page.waitForFunction(() => (document.querySelector('.fm-confirm') || {}).innerText?.includes('back on your feed'), null, { timeout: 10000 });
      assert.equal((await call('GET', '/api/control')).sources.feeds, true);
      await noOverflow('control');
      await ctx.close();
    }
  } catch (e) { console.error(e); exitCode = 1; }
  await browser.close(); await db.end(); srv.kill('SIGTERM'); fixture.close();
  await new Promise((r) => setTimeout(r, 400)); devpg.stop(TMP + '/pg'); fs.rmSync(TMP, { recursive: true, force: true });
  if (problems.length) { console.error('problems:\n  ' + problems.join('\n  ')); exitCode = 1; }
  console.log(exitCode ? 'e2e-follow FAILED' : 'e2e-follow passed (shots in ' + SHOTS + ')');
  process.exit(exitCode);
})();
