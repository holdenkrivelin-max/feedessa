// End-to-end (phone viewport) for the social layer: two-user DM, group chat, a prediction and a poll.
// Spawns its own server + throwaway Postgres. All people/messages below exist ONLY in that temp DB
// (synthetic screenshot data is never written anywhere else).   node test/e2e-social.js
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sharp = require('sharp');
const { chromium } = require('playwright-core');
const { Client: PgClient } = require('pg');
const devpg = require('../tools/dev-postgres');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots/social';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-social-'));
let BASE;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);

async function photo(name, c1, c2, label) {
  const svg = `<svg width="900" height="700" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="900" height="700" fill="url(#g)"/><circle cx="450" cy="330" r="170" fill="none" stroke="#ececee" stroke-width="18"/><text x="450" y="600" font-size="64" font-family="Georgia,serif" fill="#ececee" text-anchor="middle">${label}</text></svg>`;
  const f = path.join(TMP, name); await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toFile(f); return f;
}

(async () => {
  const pgs = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pgs.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup');
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ PORT, DATABASE_URL: pgs.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '1', SOURCES_FETCH_DISABLED: '1', SESSION_SECRET: 'e2e-secret-e2e-secret', SUPABASE_URL: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 150)); }
  await new Promise((r) => setTimeout(r, 1800));
  const db = new PgClient({ connectionString: pgs.url }); await db.connect();
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctxOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, baseURL: BASE };
  const newPage = async () => {
    const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|409)/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    // ERR_ABORTED = the browser cancelled an in-flight GET because the test navigated on (not a server or app error).
    page.on('requestfailed', (r) => { if (!/\/api\/(messages\/)?stream/.test(r.url()) && !(r.method() === 'GET' && /ERR_ABORTED/.test((r.failure() || {}).errorText || ''))) problems.push('requestfailed: ' + r.url() + ' ' + (r.failure() || {}).errorText); });
    page.on('response', (r) => { if (r.status() >= 500) problems.push('http ' + r.status() + ' ' + r.url()); });
    return page;
  };
  const shot = async (page, name) => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); log('shot ' + name); };
  const call = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const j = await r.json().catch(() => null); if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + JSON.stringify(j)); return j;
  }, [method, url, body]);
  const person = async (username, displayName, opts = {}) => {
    const page = await newPage(); await page.goto('/#/about');
    const r = await call(page, 'POST', '/api/auth/signup', { acceptConduct: true, username, displayName, email: username + '@example.test', password: 'password123' });
    await call(page, 'PUT', '/api/me', { onboarded: true, ...(opts.me || {}) });
    page.user = r.user; return page;
  };
  const postAs = async (page, body, file) => page.evaluate(async ([b, f]) => {
    const fd = new FormData(); fd.set('body', b); fd.set('category', 'food');
    if (f) fd.set('media', new Blob([new Uint8Array(f)], { type: 'image/jpeg' }), 'p.jpg');
    const r = await fetch('/api/posts', { method: 'POST', body: fd }); return (await r.json()).post;
  }, [body, file ? [...fs.readFileSync(file)] : null]);

  try {
    // ---------- people (local test DB only) ----------
    const maya = await person('mayacooks', 'Maya Chen');
    const jordan = await person('jordan', 'Jordan Ellis');
    const priya = await person('priya', 'Priya Shah');
    const bake = await person('bkbakehouse', 'Brooklyn Bakehouse');
    await db.query("UPDATE users SET account_type='publisher', bio='Neighborhood bakery. Fresh loaves daily.' WHERE username='bkbakehouse'");
    await db.query("UPDATE users SET bio='Chef. Weeknight dinners & sourdough.' WHERE username='mayacooks'");
    const jpg1 = await photo('ramen.jpg', '#2a2a31', '#6a6d86', 'Miso Ramen');
    const jpg2 = await photo('loaf.jpg', '#17171a', '#585a70', 'Country Loaf');
    const mPost = await postAs(maya, 'Tonight: miso ramen with charred corn. Recipe in comments!', jpg1);
    const bPost = await postAs(bake, 'Fresh country loaves out of the oven at 7am', jpg2);
    await postAs(priya, 'Best dumplings I’ve had all year at a tiny spot in Queens');
    // follows: jordan follows maya (maya doesn't follow jordan -> request flow); maya follows priya & bakehouse; priya follows maya
    for (const [p, target] of [[jordan, maya], [maya, priya], [maya, bake], [priya, maya], [bake, maya], [priya, jordan], [jordan, priya]]) await call(p, 'POST', '/api/follows', { type: 'user', id: target.user.id });
    log('4 local test accounts with real-shaped posts and follows');

    // ---------- empty Messages state ----------
    await maya.goto('/#/messages'); await maya.waitForSelector('text=Talk with the people you follow'); await shot(maya, '10-messages-empty-state');
    assert.equal(await maya.locator('#msg-badge').isHidden(), true);

    // ---------- two-user DM (Jordan -> Maya: lands in Maya's Requests) ----------
    await jordan.goto('/#/u/mayacooks'); await jordan.getByRole('button', { name: 'Message' }).click();
    await jordan.waitForSelector('.chathead'); await jordan.waitForSelector('text=goes to their Requests');
    await jordan.fill('#composer', 'Hi Maya! That miso ramen looked incredible 🍜');
    await jordan.getByRole('button', { name: 'Send', exact: true }).click();
    await jordan.waitForSelector('.mrow.own >> text=That miso ramen');
    await jordan.waitForSelector('text=waiting in their Requests'); log('jordan sent a DM; receipt says it waits in requests');
    await jordan.fill('#composer', 'Do you use fresh or dried noodles?'); await jordan.keyboard.press('Enter').catch(() => {});
    if (await jordan.locator('#composer').inputValue()) await jordan.getByRole('button', { name: 'Send', exact: true }).click();
    await jordan.waitForSelector('text=fresh or dried');

    await maya.goto('/#/messages'); await maya.waitForSelector('text=Talk with the people you follow');
    await maya.waitForFunction(() => !document.querySelector('#msg-badge').classList.contains('hidden'));
    await maya.getByRole('tab', { name: /Requests/ }).click(); await maya.waitForSelector('.conv >> text=Jordan Ellis'); await shot(maya, '11-message-requests');
    await maya.locator('.conv', { hasText: 'Jordan Ellis' }).click(); await maya.waitForSelector('text=wants to message you');
    assert.equal(await jordan.locator('text=Read').count(), 0, 'no read receipt for an unaccepted request');
    await maya.getByRole('button', { name: 'Accept' }).click(); await maya.waitForSelector('text=Accepted');
    // typing indicator (live via SSE)
    await maya.locator('#composer').click(); await maya.keyboard.type('Fresh, always');
    await jordan.waitForSelector('.typing', { timeout: 8000 }); log('typing dots show up live');
    await maya.getByRole('button', { name: 'Send', exact: true }).click();
    await jordan.waitForSelector('.mrow:not(.own) >> text=Fresh, always', { timeout: 8000 }); log('reply arrived live without a reload');
    // receipts: maya read jordan's messages -> jordan's last message shows Read
    await maya.waitForTimeout(300);
    await jordan.fill('#composer', 'Amazing, thank you! Trying it this weekend.'); await jordan.getByRole('button', { name: 'Send', exact: true }).click();
    await maya.waitForSelector('text=Trying it this weekend', { timeout: 8000 });
    await jordan.waitForSelector('[data-testid=receipt] >> text=/Read/', { timeout: 8000 }); log('read receipt shows on the sender’s last message');
    // tapbacks both ways + reply-to + photo
    await maya.locator('.bubble', { hasText: 'That miso ramen' }).click(); await maya.waitForSelector('.tapbar');
    await maya.getByRole('button', { name: 'Heart', exact: true }).click(); await maya.waitForSelector('.mrow:not(.own) .tb >> text=❤️');
    await jordan.waitForSelector('.mrow.own .tb >> text=❤️', { timeout: 8000 }); log('heart tapback shows for both people');
    await jordan.locator('.bubble', { hasText: 'Fresh, always' }).click(); await jordan.getByRole('button', { name: 'Haha' }).click();
    await maya.waitForSelector('.mrow.own .tb >> text=😂', { timeout: 8000 });
    await maya.locator('.bubble', { hasText: 'Trying it this weekend' }).click(); await maya.getByRole('button', { name: 'Reply', exact: true }).click();
    await maya.waitForSelector('text=Replying to Jordan Ellis');
    await maya.fill('#composer', 'Send me a pic when it’s done!'); await maya.getByRole('button', { name: 'Send', exact: true }).click();
    await maya.waitForSelector('.quote >> text=Trying it this weekend');
    await maya.locator('input[aria-label="Attach a photo or video"]').setInputFiles(jpg1);
    await maya.waitForSelector('.replybar .thumb'); await maya.fill('#composer', 'Here’s how mine came out'); await maya.getByRole('button', { name: 'Send', exact: true }).click();
    await maya.waitForSelector('.mrow.own img.bmedia');
    await jordan.waitForSelector('.mrow:not(.own) img.bmedia', { timeout: 8000 });
    await jordan.locator('.bubble', { hasText: 'how mine came out' }).click(); await jordan.getByRole('button', { name: 'Emphasize' }).click();
    await jordan.waitForTimeout(400);
    await maya.waitForSelector('[data-testid=receipt]', { timeout: 8000 });
    await jordan.waitForTimeout(300);
    // spread the earlier messages to "yesterday" so the thread shows iMessage-style time headers
    await db.query("UPDATE messages SET created_at = to_char((now() - interval '1 day 2 hours') AT TIME ZONE 'utc','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE id IN (SELECT id FROM messages ORDER BY id LIMIT 2)");
    await maya.reload(); await maya.waitForFunction(() => document.querySelectorAll('.tsep').length >= 2); await maya.waitForSelector('.tb');
    await maya.waitForSelector('[data-testid=receipt]');
    await shot(maya, '02-dm-thread-reactions-receipts');
    await jordan.reload(); await jordan.waitForSelector('[data-testid=receipt] >> text=/Read|Delivered/'); await shot(jordan, '12-dm-thread-other-side');
    // action sheet screenshot
    await maya.locator('.mrow:not(.own) .bubble', { hasText: 'Trying it this weekend' }).click(); await maya.waitForSelector('.tapbar'); await shot(maya, '13-tapback-actions'); await maya.locator('.sheet .x').click();

    // ---------- group chat ----------
    await maya.goto('/#/messages/new-group?topic=food'); await maya.waitForSelector('text=New group');
    await maya.fill('#g-name', 'Sunday Supper Club'); await maya.getByRole('radio', { name: '🍜' }).click();
    await maya.getByLabel('Add Priya Shah').check(); await maya.getByLabel('Add Brooklyn Bakehouse').check(); await maya.getByLabel('Add Jordan Ellis').check();
    assert.ok(await maya.locator('#g-public').isChecked(), 'public by default when started from a topic');
    await shot(maya, '14-new-group');
    await maya.getByRole('button', { name: 'Create group' }).click(); await maya.waitForSelector('.chathead >> text=Sunday Supper Club');
    const gid = Number(maya.url().split('/').pop());
    await maya.fill('#composer', 'Welcome! Theme this week: noodles 🍜'); await maya.getByRole('button', { name: 'Send', exact: true }).click();
    await priya.goto('/#/messages/' + gid); await priya.waitForSelector('text=Theme this week');
    await priya.fill('#composer', 'I’m in! Bringing dan dan noodles'); await priya.getByRole('button', { name: 'Send', exact: true }).click();
    await call(bake, 'POST', `/api/messages/c/${gid}/messages`, { body: 'We’ll bring a couple of fresh loaves 🍞' });
    await call(jordan, 'POST', `/api/messages/c/${gid}/messages`, { body: 'Count me in. First time making ramen from scratch!' });
    await maya.waitForSelector('text=fresh loaves', { timeout: 8000 }); await maya.waitForSelector('text=ramen from scratch', { timeout: 8000 });
    await maya.locator('.bubble', { hasText: 'dan dan' }).click(); await maya.getByRole('button', { name: 'Thumbs up' }).click();
    await call(priya, 'POST', `/api/messages/c/${gid}/read`, {}); await call(bake, 'POST', `/api/messages/c/${gid}/read`, {});
    await priya.locator('.bubble', { hasText: 'Theme this week' }).click(); await priya.getByRole('button', { name: 'Heart', exact: true }).click();
    await maya.waitForSelector('.mrow.own .tb', { timeout: 8000 });
    await maya.fill('#composer', 'Perfect. 6pm at mine!'); await maya.getByRole('button', { name: 'Send', exact: true }).click();
    await call(jordan, 'POST', `/api/messages/c/${gid}/typing`, { on: true });
    await maya.waitForSelector('.typing', { timeout: 8000 });
    await shot(maya, '03-group-chat');
    // only members see it
    const outsider = await person('outsider', 'Sam Rivera');
    const denied = (await outsider.request.get(`/api/messages/c/${gid}/messages`)).status();
    assert.equal(denied, 404, 'non-members cannot read group messages');
    await maya.getByRole('button', { name: 'Details', exact: true }).click(); await maya.waitForSelector('text=Group details'); await shot(maya, '15-group-details'); await maya.locator('.sheet .x').click();
    log('group chat with 4 people, reactions, typing and members-only access');

    // ---------- topic page entry points ----------
    await outsider.goto('/#/cat/food'); await outsider.waitForSelector('text=This week’s poll'); await outsider.waitForSelector('.item >> text=Sunday Supper Club');
    await shot(outsider, '16-topic-page-groups-poll-predict');
    await outsider.locator('.item', { hasText: 'Sunday Supper Club' }).getByRole('button', { name: 'Join' }).click();
    await outsider.waitForSelector('.chathead >> text=Sunday Supper Club'); await outsider.waitForSelector('text=Sam Rivera joined the group');
    assert.equal(await outsider.locator('text=Theme this week').count(), 0, 'joiners do not see earlier history');
    log('public topic group: opt-in join from the topic page; no earlier history');

    // ---------- conversation list (with unread) ----------
    await call(priya, 'POST', '/api/messages/dm', { userId: maya.user.id }).then((r) => call(priya, 'POST', `/api/messages/c/${r.conversation.id}/messages`, { body: 'Are you doing the farmers market Saturday?' }));
    const bk = await call(bake, 'POST', '/api/messages/dm', { userId: maya.user.id });
    await call(bake, 'POST', `/api/messages/c/${bk.conversation.id}/messages`, { body: 'Your rye order is ready for pickup!' });
    await maya.goto('/#/messages'); await maya.waitForSelector('.conv >> text=Brooklyn Bakehouse'); await maya.waitForSelector('.ucount');
    await maya.waitForFunction(() => !document.querySelector('#msg-badge').classList.contains('hidden'));
    await shot(maya, '01-conversation-list');

    // ---------- prediction ----------
    await maya.goto('/#/predict?topic=food'); await maya.waitForSelector('text=How “hottest” is measured');
    assert.equal(await maya.locator('[data-testid=balance]').textContent(), '100');
    await maya.locator('#pt-food').getByRole('button', { name: 'Stake points' }).click(); await maya.fill('#stake-amt', '25');
    await maya.locator('.sheet').getByRole('button', { name: 'Stake', exact: true }).click(); await maya.waitForSelector('text=Staked 25 on Food');
    await maya.waitForSelector('#pt-food >> text=Your stake: 25'); assert.equal(await maya.locator('[data-testid=balance]').textContent(), '75');
    await call(priya, 'GET', '/api/predictions'); await call(priya, 'POST', '/api/predictions', { topic: 'food', stake: 40 });
    await call(jordan, 'GET', '/api/predictions'); await call(jordan, 'POST', '/api/predictions', { topic: 'travel', stake: 30 });
    await maya.reload(); await maya.waitForSelector('#pt-food >> text=Your stake: 25'); await maya.evaluate(() => window.scrollTo(0, 0));
    await shot(maya, '04-prediction');
    await maya.locator('#pt-food').getByRole('button', { name: 'Stake points' }).click(); await maya.fill('#stake-amt', '500');
    assert.ok(await maya.$eval('#stake-amt', (e) => e.validity.rangeOverflow), 'cannot stake more than you have'); await maya.locator('.sheet').getByRole('button', { name: 'Stake', exact: true }).click(); await maya.waitForTimeout(300); assert.equal(await maya.locator('[data-testid=balance]').textContent(), '75');
    await maya.locator('.sheet .x').click(); log('maya staked 25 free points on Food; over-staking is refused');

    // ---------- poll ----------
    await jordan.goto('/#/poll/food'); await jordan.waitForSelector('text=Nothing nominated yet'); await shot(jordan, '17-poll-empty-state');
    await jordan.getByRole('button', { name: /Nominate/ }).click(); await jordan.waitForSelector('.sheet >> text=miso ramen');
    await jordan.locator('.sheet .item', { hasText: 'miso ramen' }).getByRole('button', { name: 'Nominate' }).click(); await jordan.waitForSelector('.toast >> text=Nominated'); await jordan.waitForSelector('.sheet', { state: 'detached' }); // wait for the real result, not any text containing "nominated"
    await call(priya, 'POST', '/api/polls/food/nominate', { type: 'user', id: bake.user.id });
    await call(maya, 'POST', '/api/polls/food/nominate', { type: 'post', id: (await db.query("SELECT id FROM posts WHERE body LIKE 'Best dumplings%'")).rows[0].id });
    await jordan.reload(); await jordan.waitForSelector('text=Results appear after you vote');
    assert.equal(await jordan.locator('.res').count(), 0, 'no results before voting');
    const noms = (await db.query('SELECT id, target_type FROM poll_nominations ORDER BY id')).rows;
    await call(priya, 'POST', '/api/polls/food/vote', { nominationId: noms[0].id });
    await call(bake, 'POST', '/api/polls/food/vote', { nominationId: noms[0].id });
    await call(outsider, 'POST', '/api/polls/food/vote', { nominationId: noms[1].id });
    await jordan.locator('.nom', { hasText: 'miso ramen' }).getByRole('button', { name: 'Vote' }).click(); await jordan.waitForSelector('text=Vote counted');
    await jordan.waitForSelector('.res'); assert.equal(await jordan.getByRole('button', { name: 'Vote' }).count(), 0, 'one vote per poll');
    await jordan.waitForSelector('.nom.voted >> text=75%'); await jordan.waitForSelector('.toast', { state: 'detached', timeout: 6000 });
    await shot(jordan, '05-poll');
    log('poll: real nominations, one vote, results after voting');
    await jordan.goto('/#/weekly'); await jordan.waitForSelector('text=What’s In'); await jordan.waitForSelector('.toast', { state: 'detached', timeout: 6000 }).catch(() => {}); await shot(jordan, '18-weekly-hub');

    // ---------- polling fallback (no EventSource) + XSS-safe rendering ----------
    const pz = await newPage(); await pz.addInitScript(() => { delete window.EventSource; });
    await pz.context().addCookies(await priya.context().cookies());
    const pmc = await call(priya, 'POST', '/api/messages/dm', { userId: maya.user.id });
    await pz.goto('/#/messages/' + pmc.conversation.id); await pz.waitForSelector('text=farmers market');
    assert.equal(await pz.evaluate(() => typeof window.EventSource), 'undefined');
    const mm = await call(maya, 'POST', '/api/messages/dm', { userId: priya.user.id });
    await call(maya, 'POST', `/api/messages/c/${mm.conversation.id}/messages`, { body: '<img src=x onerror="window.__xss=1">Yes! See you there' });
    await pz.waitForSelector('text=See you there', { timeout: 12000 }); log('polling fallback delivers messages without SSE');
    assert.equal(await pz.evaluate(() => window.__xss), undefined, 'message HTML is shown as text, never run');
    assert.equal(await pz.locator('.bubble img[src="x"]').count(), 0);
    await pz.close();

    // ---------- block from a thread ----------
    await outsider.goto('/#/messages'); await outsider.waitForSelector('.conv');
    await call(outsider, 'POST', '/api/follows', { type: 'user', id: maya.user.id });
    const od = await call(outsider, 'POST', '/api/messages/dm', { userId: maya.user.id });
    await call(maya, 'POST', '/api/blocks', { userId: outsider.user.id });
    const st = (await outsider.request.post(`/api/messages/c/${od.conversation.id}/messages`, { data: { body: 'hi' } })).status();
    assert.equal(st, 403, 'blocked users cannot message'); log('blocked user cannot message');

    // nav: Messages tab + search moved to the top bar
    await maya.goto('/#/'); await maya.waitForSelector('.bottomnav >> text=Messages'); await maya.locator('a[aria-label="Search"]').click(); await maya.waitForURL(/#\/search/);
  } catch (e) {
    problems.push('TEST FAILURE: ' + (e.stack || e.message));
    try { for (const [i, c] of (browser.contexts() || []).entries()) { const p0 = c.pages()[0]; if (p0) await p0.screenshot({ path: path.join(TMP, `fail-${i}.png`) }); } } catch { /* ignore */ }
    console.log('Failure screenshots in', TMP);
  } finally {
    await browser.close(); await db.end(); srv.kill(); devpg.stop(TMP + '/pg');
    const serverErrors = slog.split('\n').filter((l) => /error|exception|unhandled/i.test(l));
    console.log(problems.length || serverErrors.length ? '\nPROBLEMS:' : '\nSocial e2e passed: no console errors, page errors, failed requests or server errors.');
    problems.forEach((p) => console.log(' ✗', p)); serverErrors.forEach((p) => console.log(' ✗ server:', p));
    if (problems.length) console.log('--- server log tail ---\n' + slog.slice(-3000));
    if (!problems.length) fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(problems.length || serverErrors.length ? 1 : 0);
  }
})();
