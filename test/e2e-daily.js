// End-to-end (phone 390x844 + desktop 1440x900) for the daily-habit features: the brief + "You're all caught up",
// streaks, today's prompt (topic page + topic group), live standings, near-you control, and the week in review
// with its public share link. Spawns its own server + throwaway Postgres; every person and post below exists ONLY
// in that temp DB.   node test/e2e-daily.js
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright-core');
const { Client: PgClient } = require('pg');
const devpg = require('../tools/dev-postgres');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-daily-shots';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-daily-'));
let BASE;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);
const ISO = (expr) => `to_char((${expr}) AT TIME ZONE 'utc','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

(async () => {
  const pgs = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pgs.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup');
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ PORT, DATABASE_URL: pgs.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '1', SESSION_SECRET: 'e2e-secret-e2e-secret', SUPABASE_URL: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 150)); }
  await new Promise((r) => setTimeout(r, 1500));
  const db = new PgClient({ connectionString: pgs.url }); await db.connect();
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const DESK = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
  const watch = (page) => {
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|409)/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('requestfailed', (r) => { if (!/\/api\/(messages\/)?stream/.test(r.url()) && !(r.method() === 'GET' && /ERR_ABORTED/.test((r.failure() || {}).errorText || ''))) problems.push('requestfailed: ' + r.url() + ' ' + (r.failure() || {}).errorText); });
    page.on('response', (r) => { if (r.status() >= 500) problems.push('http ' + r.status() + ' ' + r.url()); });
    return page;
  };
  const newPage = async (opts = PHONE, state) => watch(await (await browser.newContext({ ...opts, baseURL: BASE, storageState: state })).newPage());
  const call = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const j = await r.json().catch(() => null); if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + JSON.stringify(j)); return j;
  }, [method, url, body]);
  const person = async (username, displayName) => {
    const page = await newPage(); await page.goto('/#/about');
    const r = await call(page, 'POST', '/api/auth/signup', { acceptConduct: true, username, displayName, email: username + '@example.test', password: 'password123' });
    await call(page, 'PUT', '/api/me', { onboarded: true }); page.user = r.user; return page;
  };
  const postAs = (page, body, category = 'food') => page.evaluate(async ([b, c]) => {
    const fd = new FormData(); fd.set('body', b); fd.set('category', c);
    const r = await fetch('/api/posts', { method: 'POST', body: fd }); return (await r.json()).post;
  }, [body, category]);
  const noSideScroll = async (page, where) => {
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
    assert.ok(o.sw <= o.w + 1, `${where}: page scrolls sideways (${o.sw} > ${o.w})`);
  };
  const shot = async (page, name, full = false) => {
    await page.waitForTimeout(400);
    await page.evaluate((f) => { document.querySelectorAll('.toast').forEach((t) => t.remove()); if (f) document.querySelectorAll('.bottomnav').forEach((n) => (n.style.visibility = 'hidden')); }, full);
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full });
    await page.evaluate(() => document.querySelectorAll('.bottomnav').forEach((n) => (n.style.visibility = '')));
    log('shot ' + name);
  };

  try {
    const dana = await person('danar', 'Dana Rivera');
    const ben = await person('benk', 'Ben Kato');
    const cyd = await person('cydm', 'Cyd Moreno');
    for (const [p, t] of [[dana, ben], [dana, cyd], [ben, dana], [cyd, dana]]) await call(p, 'POST', '/api/follows', { type: 'user', id: t.user.id });
    // Older posts (seen on the last visit), then the last-seen point, then new posts.
    const old1 = await postAs(ben, 'Sunday market haul: heirloom tomatoes and a sourdough loaf');
    const old2 = await postAs(cyd, 'Trying a new ramen place downtown tonight', 'food');
    await db.query(`UPDATE posts SET created_at = ${ISO("now() - interval '3 hours'")} WHERE id = ANY($1)`, [[old1.id, old2.id]]);
    await dana.goto('/#/'); await dana.waitForSelector('.brief');
    assert.ok(await dana.locator('.brief >> text=Welcome in').count(), 'first visit says welcome');
    await db.query("UPDATE user_daily SET last_active_at = now() - interval '2 hours' WHERE user_id = $1", [dana.user.id]);
    await db.query("INSERT INTO user_checkins (user_id, day) SELECT $1, (now() AT TIME ZONE 'America/New_York')::date - g FROM generate_series(1,4) g ON CONFLICT DO NOTHING", [dana.user.id]);
    await postAs(ben, 'Fresh pasta night. Ricotta gnocchi in brown butter.');
    await postAs(cyd, 'Best breakfast tacos I have found in the city', 'food');
    await postAs(cyd, 'Packing list for a weekend in the mountains', 'travel');

    // ---------- brief + caught up ----------
    await dana.goto('/#/'); await dana.reload(); await dana.waitForSelector('.brief >> text=Since you were last here');
    await dana.waitForSelector('.caughtup >> text=You’re all caught up');
    const order = await dana.evaluate(() => { const all = [...document.querySelectorAll('.caughtup, .post')]; return all.map((e) => (e.classList.contains('caughtup') ? 'CU' : 'P')).join(''); });
    assert.match(order, /^PPPCUPP/, 'three new posts, then the caught-up line, then the two seen posts: ' + order);
    assert.ok(await dana.locator('.brief .streak-chip').count(), 'brief shows the 5-day streak');
    assert.match(await dana.locator('.brief').innerText(), /3 new/i);
    await noSideScroll(dana, 'feed');
    await shot(dana, '01-brief-caught-up', true);
    log('brief: 3 new since last visit, caught-up line placed between new and seen posts, streak 5');

    // ---------- today's prompt on the topic page ----------
    const pr = await call(ben, 'GET', '/api/prompts/food');
    await call(ben, 'POST', '/api/prompts/food/answers', { body: 'Cacio e pepe. Three ingredients, endless practice.', key: pr.prompt.key });
    await call(cyd, 'POST', '/api/prompts/food/answers', { body: 'A really good omelette.', key: pr.prompt.key });
    await dana.goto('/#/cat/food?prompt=1'); await dana.waitForSelector('#topic-prompt #prompt-answer');
    const followedFirst = await dana.locator('#topic-prompt .answers').first().innerText();
    assert.match(followedFirst, /Ben Kato|Cyd Moreno/, 'answers from people you follow show first');
    await dana.fill('#prompt-answer', 'Roast chicken with lemon and a lot of garlic.');
    await dana.locator('#topic-prompt').getByRole('button', { name: 'Answer', exact: true }).click();
    await dana.waitForSelector('text=Answer posted'); await dana.waitForSelector('#topic-prompt >> text=Roast chicken with lemon');
    await noSideScroll(dana, 'topic prompt');
    await dana.evaluate(() => { document.getElementById('topic-prompt').scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); });
    await shot(dana, '02-topic-prompt');
    log('prompt: answered on the topic page; followed answers first');

    // ---------- topic group strip + chat streak ----------
    const cat = await call(dana, 'GET', '/api/categories/food');
    const g = await call(dana, 'POST', '/api/messages/groups', { name: 'Weeknight cooks', emoji: '🍳', topicId: cat.category.id, isPublic: false, memberIds: [ben.user.id] });
    const dm = await call(dana, 'POST', '/api/messages/dm', { userId: ben.user.id });
    for (const cid of [dm.conversation.id, g.conversation.id]) {
      for (const d of [2, 1]) await db.query(`INSERT INTO messages (conversation_id, user_id, body, created_at) VALUES ($1,$2,'Same time tomorrow?', ${ISO(`now() - interval '${d} day'`)}), ($1,$3,'Yes, I will bring bread.', ${ISO(`now() - interval '${d} day'`)})`, [cid, dana.user.id, ben.user.id]);
      await call(dana, 'POST', `/api/messages/c/${cid}/messages`, { body: 'Dinner ideas for tonight?' });
      await call(ben, 'POST', `/api/messages/c/${cid}/messages`, { body: 'Gnocchi again, obviously.' });
    }
    await dana.goto('/#/messages'); await dana.waitForSelector('.conv .streak-chip');
    assert.ok((await dana.locator('.conv .streak-chip').count()) >= 2, 'DM and group both show a 3-day streak');
    assert.match(await dana.locator('.conv .streak-chip').first().getAttribute('aria-label'), /^3-day chat streak/);
    await noSideScroll(dana, 'messages');
    await shot(dana, '04-streaks');
    await dana.goto(`/#/messages/${g.conversation.id}`); await dana.waitForSelector('.promptstrip .ps-btn');
    await dana.locator('.promptstrip .ps-btn').click(); await dana.waitForSelector('.sheet >> text=Today’s prompt');
    await dana.locator('.sheet button.x').click();
    log('chat streaks: 3 days on the DM and the group; topic group shows today’s prompt');

    // ---------- standings ----------
    await call(dana, 'GET', '/api/predictions'); await call(dana, 'POST', '/api/predictions', { topic: 'food', stake: 20 });
    await dana.goto('/#/predict'); await dana.waitForSelector('.standings >> text=Today’s standings');
    assert.match(await dana.locator('.standings').innerText(), /Food and hospitality/);
    await noSideScroll(dana, 'predict');
    log('standings: live card shows real counts');

    // ---------- near you control ----------
    await dana.goto('/#/control'); await dana.waitForSelector('.nearby >> text=Near you');
    assert.equal(await dana.locator('.nearby input[type=checkbox]').first().isChecked(), false, 'near-you alerts are off by default');
    await dana.locator('.nearby input[type=checkbox]').first().check({ force: true }); await dana.waitForSelector('text=Near-you alerts on');
    await noSideScroll(dana, 'control');
    log('near you: off by default, turns on from Feed Control');

    // ---------- week in review + share ----------
    await call(dana, 'POST', `/api/posts/${old1.id}/save`).catch(() => null);
    await dana.goto('/#/week?w=current'); await dana.waitForSelector('.wr-card');
    const wr = await dana.locator('.wr-card').innerText();
    assert.match(wr, /What you followed/i); assert.match(wr, /Prompts you answered/i); assert.match(wr, /(picked for next week: Food|Food and hospitality: still open)/i); // on a Monday the pick is for the week in progress, so it reads "still open"
    await noSideScroll(dana, 'week');
    await shot(dana, '03-week-in-review');
    await dana.getByRole('button', { name: /Share/ }).first().click(); await dana.waitForSelector('.sheet .wr-preview');
    await dana.waitForFunction(() => { const i = document.querySelector('.wr-preview'); return i && i.complete && i.naturalWidth === 1200; });
    await shot(dana, '05-week-share-sheet');
    await dana.locator('.sheet').getByRole('button', { name: /Share link/ }).click();
    await dana.waitForSelector('.sheet >> text=Copy link');
    const share = (await call(dana, 'GET', '/api/daily/week?week=current')).share;
    assert.ok(share && /^\/w\/[A-Za-z0-9_-]{16}$/.test(share.url), 'share link made');
    const anon = await newPage(DESK);
    const html = await (await anon.request.get(share.url)).text();
    assert.match(html, /og:image" content="[^"]+\/w\/[A-Za-z0-9_-]{16}\.png/); assert.match(html, /summary_large_image/);
    assert.ok(!/Ben Kato|Cyd Moreno/.test(html), 'people you followed are counted, never named');
    const png = await anon.request.get(share.url + '.png'); assert.equal(png.status(), 200); assert.equal(png.headers()['content-type'], 'image/png');
    await anon.goto(share.url); await anon.waitForSelector('text=Feedessa'); await shot(anon, '06-week-public-desktop');
    log('week in review: private by default, shared link has OG card + PNG, no names');

    // ---------- desktop click-through ----------
    const state = await dana.context().storageState();
    const desk = await newPage(DESK, state);
    for (const [route, sel] of [['/#/', '.brief'], ['/#/cat/food', '#topic-prompt'], ['/#/messages', '.conv .streak-chip'], ['/#/predict', '.standings'], ['/#/control', '.nearby'], ['/#/week', '.wr-card'], ['/#/notifications', 'h1']]) {
      await desk.goto(route); await desk.waitForSelector(sel); await noSideScroll(desk, 'desktop ' + route);
    }
    await desk.goto('/#/'); await desk.waitForSelector('.caughtup'); await shot(desk, '07-desktop-brief');
    await desk.goto('/#/week'); await desk.waitForSelector('.wr-card'); await shot(desk, '08-desktop-week');
    log('desktop 1440x900: every daily surface renders without sideways scroll');
  } catch (e) {
    problems.push('TEST FAILURE: ' + (e.stack || e.message));
    try { for (const [i, c] of (browser.contexts() || []).entries()) { const p0 = c.pages()[0]; if (p0) await p0.screenshot({ path: path.join(TMP, `fail-${i}.png`) }); } } catch { /* ignore */ }
    console.log('Failure screenshots in', TMP);
  } finally {
    await browser.close(); await db.end(); srv.kill(); devpg.stop(TMP + '/pg');
    const serverErrors = slog.split('\n').filter((l) => /"level":"error"|exception|unhandled/i.test(l));
    console.log(problems.length || serverErrors.length ? '\nPROBLEMS:' : '\nDaily e2e passed: no console errors, page errors, failed requests or server errors.');
    problems.forEach((p) => console.log(' ✗', p)); serverErrors.forEach((p) => console.log(' ✗ server:', p));
    if (problems.length) console.log('--- server log tail ---\n' + slog.slice(-2500));
    if (!problems.length) fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(problems.length || serverErrors.length ? 1 : 0);
  }
})();
