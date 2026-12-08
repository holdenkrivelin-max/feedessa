// End-to-end (phone 390px) for sharing: the one Share component on every surface (post, topic, category, community,
// place, source, source item, profile, invite, Becka / Beck cards, Becka / Beck picks, week review), the native share
// sheet and Feedessa's own fallback sheet, the public preview page a recipient sees (Feedessa card + Join Feedessa),
// ?ref= carried through sign-up so the sharer is credited, and "Your reach" on Profile.
// Own server + throwaway Postgres: every person below exists only in that temp DB.   node test/e2e-share.js
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright-core');
const { Client: PgClient } = require('pg');
const devpg = require('../tools/dev-postgres');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots/share';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-share-'));
let BASE;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);
// Record every call to navigator.share (and keep it available), like a phone's share sheet.
const NATIVE = "(() => { window.__shared = []; Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { window.__shared.push(d); } }); })();";

(async () => {
  const pgs = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pgs.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup');
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ NODE_ENV: 'test', PORT, DATABASE_URL: pgs.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', SESSION_SECRET: 'e2e-share-secret-xyz', SUPABASE_URL: '', SOURCES_FETCH_DISABLED: '1', RATE_LIMIT_DISABLED: '1', GEOCODER_DISABLED: '1', PUBLIC_URL: BASE, LOG_LEVEL: 'error' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  let up = false;
  for (let i = 0; i < 300 && !up; i++) { try { up = (await fetch(BASE + '/healthz')).ok; } catch { /* wait */ } if (!up) await new Promise((r) => setTimeout(r, 150)); }
  if (!up) { console.error('server did not start:\n' + slog.slice(-2000)); process.exit(1); }
  const db = new PgClient({ connectionString: pgs.url }); await db.connect();
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const newPage = async ({ native = true } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, baseURL: BASE, userAgent: UA, permissions: ['clipboard-read', 'clipboard-write'] });
    if (native) await ctx.addInitScript(NATIVE);
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|409|422)/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('response', (r) => { if (r.status() >= 500) problems.push('http ' + r.status() + ' ' + r.url()); });
    return page;
  };
  const shot = async (page, name, full) => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: !!full }); log('shot ' + name); };
  const call = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const j = await r.json().catch(() => null); if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + JSON.stringify(j)); return j;
  }, [method, url, body]);
  const person = async (username, displayName, opts) => {
    const page = await newPage(opts); await page.goto('/#/about');
    const r = await call(page, 'POST', '/api/auth/signup', { acceptConduct: true, username, displayName, email: username + '@example.test', password: 'password123' });
    await call(page, 'PUT', '/api/me', { onboarded: true }); page.user = r.user; return page;
  };
  const shared = (page) => page.evaluate(() => window.__shared.slice());
  const lastShared = async (page) => { const s = await shared(page); assert.ok(s.length, 'navigator.share was called'); return s[s.length - 1]; };
  const clear = (page) => page.evaluate(() => { window.__shared = []; });
  const tapShare = async (page, locator, expectPath) => {
    await clear(page); await locator.click(); await page.waitForFunction(() => window.__shared.length > 0, null, { timeout: 5000 });
    const d = await lastShared(page); const u = new URL(d.url);
    assert.equal(u.origin, BASE); assert.ok(u.pathname.startsWith(expectPath) || (u.pathname + u.search).startsWith(expectPath), `expected ${expectPath} got ${u.pathname}${u.search}`);
    assert.equal(u.searchParams.get('ref'), page.user.username, 'link carries my ?ref=');
    return d;
  };
  try {
    const maya = await person('shmaya', 'Maya Chen');
    const jo = await person('shjo', 'Jo Park');
    await call(maya, 'PUT', '/api/me', { interests: (await call(maya, 'GET', '/api/categories')).categories.filter((c) => ['food', 'technology'].includes(c.slug)).map((c) => c.id) });
    await jo.evaluate(async () => { const fd = new FormData(); fd.set('body', 'Cortado and a croissant before work'); fd.set('category', 'food'); const r = await fetch('/api/posts', { method: 'POST', body: fd }); if (!r.ok) throw new Error('post failed'); });
    await call(maya, 'POST', '/api/follows', { type: 'user', id: jo.user.id });
    const catId = (await db.query("SELECT id FROM interests WHERE slug = 'food' AND kind = 'category'")).rows[0].id;
    const comm = (await db.query("INSERT INTO communities (category_id, slug, name, description, created_by) VALUES ($1,'espresso-club','Espresso Club','People who care about a good shot',$2) RETURNING id", [catId, jo.user.id])).rows[0].id;
    const center = (await db.query("INSERT INTO centers (name, slug) VALUES ('Blue Door Café', 'blue-door') RETURNING id")).rows[0].id;
    const src = (await db.query("SELECT id, name FROM sources WHERE active AND NOT user_added AND 'food/coffee' = ANY(topics) ORDER BY id LIMIT 1")).rows[0] || (await db.query('SELECT id, name FROM sources WHERE active AND NOT user_added ORDER BY id LIMIT 1')).rows[0];
    await db.query("INSERT INTO source_items (source_id, guid, url, title, excerpt, published_at) VALUES ($1, 'g1', 'https://example.com/a', 'How to dial in espresso', 'A short excerpt', now())", [src.id]);

    // ---------- native share sheet from every surface ----------
    await maya.goto('/#/'); await maya.waitForSelector('.post');
    await shot(maya, 'feed-invite');
    let d = await tapShare(maya, maya.getByRole('button', { name: /Invite friends to Feedessa/ }), '/s/join'); assert.match(d.title, /Join me on Feedessa/);
    d = await tapShare(maya, maya.locator('.post').first().getByRole('button', { name: 'Share' }), '/p/'); log('feed: Invite chip + post Share → native sheet with ?ref=');
    await maya.goto('/#/topic/food/coffee'); await maya.waitForSelector('h1');
    await tapShare(maya, maya.locator('.fe-share[data-share-kind="topic"]').first(), '/s/topic/food/coffee'); log('topic page');
    await maya.goto('/#/cat/food'); await maya.waitForSelector('h1');
    await tapShare(maya, maya.locator('.fe-share[data-share-kind="category"]').first(), '/s/cat/food'); log('category page');
    await maya.goto('/#/c/' + comm); await maya.waitForSelector('h1');
    await tapShare(maya, maya.locator('.fe-share[data-share-kind="community"]').first(), '/s/c/' + comm); log('community page');
    await maya.goto('/#/center/' + center); await maya.waitForSelector('h1');
    await tapShare(maya, maya.locator('.fe-share[data-share-kind="place"]').first(), '/s/place/' + center); log('place page');
    await maya.goto('/#/source/' + src.id); await maya.waitForSelector('.src-hero');
    await tapShare(maya, maya.locator('.src-hero .fe-share[data-share-kind="source"]'), '/s/source/' + src.id); log('source page');
    await maya.waitForSelector('.src-item');
    await tapShare(maya, maya.locator('.src-item').first().getByRole('button', { name: 'Share' }), '/s/source/' + src.id); log('source item');
    await maya.goto('/#/u/shjo'); await maya.waitForSelector('h1');
    await tapShare(maya, maya.locator('.fe-share[data-share-kind="user"]').first(), '/u/shjo'); log("someone's profile");
    await maya.goto('/#/profile'); await maya.waitForSelector('.share-reach .reach-stats');
    await tapShare(maya, maya.getByRole('button', { name: 'Share my profile' }), '/u/shmaya'); log('my profile');
    await shot(maya, 'profile-reach', true);

    // ---------- Becka and Beck: chips on cards + picks snapshots ----------
    await maya.goto('/#/'); await maya.waitForSelector('.post');
    await maya.getByRole('button', { name: /Becka/ }).first().click().catch(() => {});
    if (!(await maya.locator('.hx-card').count())) { await maya.evaluate(() => openBecka()); }
    await maya.waitForSelector('.hx-card');
    assert.ok(await maya.locator('.hx-card .fe-share').count() > 0, 'Becka cards have a Share chip');
    await shot(maya, 'becka-cards');
    const beckaCard = maya.locator('.hx-card', { has: maya.locator('.fe-share') }).first();
    await clear(maya); await beckaCard.locator('.fe-share').click(); await maya.waitForFunction(() => window.__shared.length > 0);
    d = await lastShared(maya); assert.equal(new URL(d.url).searchParams.get('ref'), 'shmaya'); log('Becka card share chip → ' + new URL(d.url).pathname);
    // picks snapshot
    await maya.getByRole('button', { name: 'Share my picks' }).click(); await maya.waitForSelector('.share-pick');
    await shot(maya, 'becka-picks-choose');
    await maya.locator('.share-pick input').first().uncheck();
    const kept = await maya.locator('.share-pick input:checked').count();
    await maya.getByRole('button', { name: 'Create share link' }).click(); await maya.waitForSelector('[data-share="native"]');
    await shot(maya, 'becka-picks-ready');
    await clear(maya); await maya.locator('[data-share="native"]').click(); await maya.waitForFunction(() => window.__shared.length > 0);
    const beckaShare = await lastShared(maya); assert.match(new URL(beckaShare.url).pathname, /^\/s\/becka\/[A-Za-z0-9_-]{16}$/); log(`Becka picks page created with ${kept} of the picks`);
    await maya.keyboard.press('Escape');
    // Beck
    await maya.evaluate(() => openBeck()); await maya.waitForSelector('.hx-card');
    assert.ok(await maya.locator('.hx-card .fe-share').count() > 0, 'Beck topic cards have a Share chip');
    await maya.getByRole('button', { name: 'Share my picks' }).click(); await maya.waitForSelector('.share-pick');
    await maya.getByRole('button', { name: 'Create share link' }).click(); await maya.waitForSelector('[data-share="native"]');
    await clear(maya); await maya.locator('[data-share="native"]').click(); await maya.waitForFunction(() => window.__shared.length > 0);
    const beckShare = await lastShared(maya); assert.match(new URL(beckShare.url).pathname, /^\/s\/beck\/[A-Za-z0-9_-]{16}$/); log('Beck picks page created');
    await maya.keyboard.press('Escape');

    // ---------- Feedessa's own sheet when the device has no share sheet ----------
    const plain = await person('shplain', 'Plain Pat', { native: false });
    await plain.goto('/#/topic/food/coffee'); await plain.waitForSelector('h1');
    await plain.locator('.fe-share[data-share-kind="topic"]').first().click(); await plain.waitForSelector('.share-sheet [data-share="copy"]');
    for (const ch of ['copy', 'sms', 'email', 'x', 'whatsapp']) assert.equal(await plain.locator(`.share-sheet [data-share="${ch}"]`).count(), 1, ch);
    assert.ok(/shplain/.test(await plain.locator('.share-url').innerText()), 'preview shows the link with my ref');
    await shot(plain, 'share-sheet');
    await plain.locator('[data-share="copy"]').click(); await plain.waitForFunction(() => /Link copied/.test(document.body.innerText), null, { timeout: 4000 });
    const clip = await plain.evaluate(() => navigator.clipboard.readText()); assert.match(clip, /\/s\/topic\/food\/coffee\?ref=shplain$/); log('fallback sheet: Copy link puts the ?ref= link on the clipboard');
    await plain.waitForTimeout(300);
    const ev = (await db.query("SELECT kind, channel FROM share_events e JOIN users u ON u.id = e.user_id WHERE u.username = 'shplain'")).rows; assert.deepEqual(ev, [{ kind: 'topic', channel: 'copy' }]);

    // ---------- the recipient: a Feedessa preview card, Join Feedessa, ?ref= carried through sign-up ----------
    const guest = await newPage({ native: false });
    await guest.goto(new URL(beckaShare.url).pathname + '?ref=shmaya');
    assert.ok(/Becka’s picks for Maya Chen/.test(await guest.title()), await guest.title());
    const og = await guest.evaluate(() => Object.fromEntries([...document.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"]')].map((m) => [m.getAttribute('property') || m.getAttribute('name'), m.content])));
    assert.ok(og['og:image'].includes('/og/card.png') && og['twitter:card'] === 'summary_large_image' && og['og:title'].includes('Becka'), JSON.stringify(og));
    const card = await fetch(og['og:image']); assert.equal(card.headers.get('content-type'), 'image/png'); fs.writeFileSync(path.join(SHOTS, 'og-card-becka.png'), Buffer.from(await card.arrayBuffer())); log('OG card for the picks page: ' + og['og:image'].slice(0, 60) + '…');
    await shot(guest, 'preview-becka', true);
    await guest.getByRole('link', { name: /Join Feedessa/ }).first().click();
    await guest.waitForSelector('[data-ref-banner="shmaya"]'); assert.ok(/Invited by/.test(await guest.locator('.ref-banner').innerText()));
    await shot(guest, 'join-invited');
    await guest.fill('#username', 'shnewbie'); await guest.fill('#displayName', 'Newbie'); await guest.fill('#email', 'shnewbie@example.test'); await guest.fill('#password', 'password123'); await guest.check('#agree-conduct');
    await guest.waitForTimeout(1300); await guest.locator('button[type=submit]').click();
    await guest.waitForFunction(() => /#\/onboarding/.test(location.hash) || document.querySelector('.ob'), null, { timeout: 15000 });
    const ref = (await db.query("SELECT r.kind FROM referrals r JOIN users a ON a.id = r.referrer_id JOIN users b ON b.id = r.referred_id WHERE a.username = 'shmaya' AND b.username = 'shnewbie'")).rows;
    assert.equal(ref.length, 1); assert.equal(ref[0].kind, 'becka'); log('recipient joined from the picks link → credited to the sharer (kind becka)');
    // an open of a topic link by someone else (counted once), a bot (not counted)
    const g2 = await newPage({ native: false }); await g2.goto('/s/topic/food/coffee?ref=shmaya'); await shot(g2, 'preview-topic', true);
    const bot = await (await browser.newContext({ userAgent: 'Twitterbot/1.0' })).newPage(); await bot.goto(`${BASE}/s/topic/food/coffee?ref=shmaya`);

    // ---------- Your reach ----------
    await maya.goto('/#/profile'); await maya.waitForSelector('[data-reach="joined"]');
    await maya.waitForFunction(() => document.querySelector('[data-reach="joined"]').textContent === '1', null, { timeout: 8000 });
    const reach = await maya.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-reach]')].map((e) => [e.dataset.reach, Number(e.textContent)])));
    assert.ok(reach.shared >= 10, 'shared ' + reach.shared); assert.ok(reach.opened >= 2, 'opened ' + reach.opened); assert.equal(reach.joined, 1);
    assert.ok(await maya.locator('.share-reach a', { hasText: /Becka’s picks/ }).count() === 1 && await maya.locator('.share-reach a', { hasText: /Beck’s picks/ }).count() === 1, 'picks pages are listed');
    await shot(maya, 'reach', true); log(`Your reach: ${JSON.stringify(reach)}`);
    await maya.locator('.share-reach').getByRole('button', { name: 'Stop sharing' }).first().click(); await maya.waitForTimeout(600);
    assert.equal((await fetch(BASE + new URL(beckaShare.url).pathname)).status === 404 || (await fetch(BASE + new URL(beckShare.url).pathname)).status === 404, true, 'a stopped page 404s'); log('Stop sharing kills the link');

    const errs = slog.split('\n').filter((l) => /"level":"error"/.test(l)); assert.equal(errs.length, 0, errs.join('\n'));
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log('\ne2e-share passed');
  } catch (e) {
    console.error('FAILED:', e.message, (e.stack || '').split('\n').slice(1, 3).join(' '), e.cause ? String(e.cause) : '');
    try { for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: path.join(SHOTS, `fail-${i}.png`) }); } catch { /* ignore */ }
    console.error('server log tail:', slog.slice(-800));
    process.exitCode = 1;
  } finally { await browser.close(); await db.end(); srv.kill(); try { devpg.stop(TMP + '/pg'); } catch { /* ignore */ } fs.rmSync(TMP, { recursive: true, force: true }); }
})();
