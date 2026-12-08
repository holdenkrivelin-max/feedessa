// End-to-end browser test (phone viewport). Spawns its own server + throwaway Postgres; never touches real data.
//   node test/e2e.js            (CHROME=/path/to/chrome, SHOTS=/dir for screenshots)
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sharp = require('sharp');
const { chromium } = require('playwright-core');
const devpg = require('../tools/dev-postgres');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
let PORT = 0; // chosen free at startup (other servers may share this box)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-'));
let BASE = "";
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
let step = 0;
const log = (m) => console.log('  •', m);

async function photo(name, c1, c2, label, withGps = false) {
  const svg = `<svg width="900" height="700" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="900" height="700" fill="url(#g)"/><circle cx="450" cy="330" r="170" fill="none" stroke="#ececee" stroke-width="18"/><text x="450" y="600" font-size="64" font-family="Georgia,serif" fill="#ececee" text-anchor="middle">${label}</text></svg>`;
  let s = sharp(Buffer.from(svg)).jpeg({ quality: 85 });
  if (withGps) s = s.withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 46/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '73/1 58/1 0/1' } });
  const f = path.join(TMP, name); await s.toFile(f); return f;
}

(async () => {
  const pg = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pg.ensureDb();
  PORT = await harness.freePorts(1);
  // Offline stand-in for OpenStreetMap (Nominatim + Overpass) so Beck's place flow is tested without the network.
  const osm = require('http').createServer((req, res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => {
    const j = (x) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
    if (req.url.startsWith('/interpreter')) return j({ elements: [{ type: 'node', id: 7001, lat: 40.7671, lon: -73.9671, tags: { name: 'Test Kitchen Cafe', amenity: 'cafe' } }, { type: 'node', id: 7002, lat: 40.7682, lon: -73.9655, tags: { name: 'Test Noodle Bar', amenity: 'restaurant', cuisine: 'ramen' } }] });
    if (req.url.startsWith('/search')) return j([{ lat: '40.7667', lon: '-73.9667', name: 'Testville', display_name: 'Testville' }]);
    if (req.url.startsWith('/reverse')) return j({ error: 'none' });
    res.writeHead(404); res.end(); }); });
  await new Promise((r) => osm.listen(0, '127.0.0.1', r));
  fs.mkdirSync(TMP + '/tmpup');
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ PORT, DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '', NOMINATIM_URL: `http://127.0.0.1:${osm.address().port}`, OVERPASS_URL: `http://127.0.0.1:${osm.address().port}/interpreter`, PHOTON_URL: '', GEOCODER_CONTACT: 'e2e@example.test', BECKA_AI_API_KEY: '', SOURCES_FETCH_DISABLED: '1', SESSION_SECRET: 'e2e-secret-e2e-secret', SUPABASE_URL: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* wait */ } await new Promise((r) => setTimeout(r, 150)); }
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctxOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, baseURL: BASE };
  const newPage = async () => {
    const ctx = await browser.newContext(ctxOpts); const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('requestfailed', (r) => { if (!/\/api\/(stream|messages\/stream)/.test(r.url())) problems.push('requestfailed: ' + r.url() + ' ' + (r.failure() || {}).errorText); }); // realtime streams are aborted on navigation by design
    page.on('response', (r) => { if (r.status() >= 500) problems.push('http ' + r.status() + ' ' + r.url()); });
    return page;
  };
  const shot = async (page, name) => { await page.waitForTimeout(900); await page.screenshot({ path: path.join(SHOTS, `${String(++step).padStart(2, '0')}-${name}.png`), fullPage: false }); };
  const signUp = async (page, u) => {
    await page.goto('/'); await page.waitForSelector('.landing');
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.fill('#username', u); await page.fill('#displayName', u[0].toUpperCase() + u.slice(1)); await page.fill('#email', u + '@example.test'); await page.fill('#password', 'password123'); await page.check('#agree-conduct');
    await page.getByRole('button', { name: 'Create my account' }).click();
    await page.waitForSelector('text=Welcome,');
  };
  const onboard = async (page, cats, { tweak } = {}) => {
    for (const c of cats) { const t = page.getByRole('button', { name: c }).first(); if ((await t.getAttribute('aria-pressed')) !== 'true') await t.click(); }
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForSelector('text=Your creator profile'); await page.waitForTimeout(150);
    for (const c of cats) await page.locator('.chip', { hasText: c }).first().click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForSelector('text=Follow what you want to see');
    if (tweak) await tweak(page);
  };
  const FOOD = 'Food and hospitality', ENT = 'Entertainment and culture';
  const jpgA = await photo('a.jpg', '#2a2a31', '#8a8da8', 'Sourdough');
  const jpgCap1 = await photo('cap1.jpg', '#1c1c20', '#6a6d86', 'Duck Confit', true);
  const jpgCap2 = await photo('cap2.jpg', '#222228', '#7a7d96', 'Tarte Tatin');

  try {
    // ---------- landing ----------
    const pB = await newPage();
    await pB.goto('/'); await pB.waitForSelector('.landing'); await shot(pB, 'landing-signin');
    await pB.getByRole('tab', { name: 'Create account' }).click(); await shot(pB, 'landing-signup');
    // bad sign-in shows an error
    await pB.getByRole('tab', { name: 'Sign in', exact: true }).click(); await pB.fill('#identifier', 'nobody'); await pB.fill('#password', 'wrongpass1'); await pB.getByRole('button', { name: 'Sign in', exact: true }).click();
    await pB.waitForSelector('.err'); log('bad credentials show an error');

    // ---------- showcase: landing story, interactive preview, guided tour (signed out) ----------
    const noOverflow = async (page, what) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth })); assert.ok(o.sw <= o.iw + 1, `${what}: horizontal overflow ${o.sw} > ${o.iw}`); };
    const pL = await newPage();
    await pL.goto('/'); await pL.waitForSelector('.lp-hero'); await shot(pL, 'showcase-landing-hero');
    assert.ok(await pL.locator('h1', { hasText: 'shows what' }).count() === 1); assert.ok(await pL.locator('text=Your Interests. Your Feed.').count() >= 1);
    await noOverflow(pL, 'landing (phone)');
    await pL.locator('#why').scrollIntoViewIfNeeded(); await pL.waitForTimeout(900); await shot(pL, 'showcase-landing-problem');
    await pL.locator('#try').scrollIntoViewIfNeeded(); await pL.waitForTimeout(900);
    assert.equal(await pL.locator('.pv .pv-tag').first().textContent().then((t) => /Preview/.test(t)), true, 'preview is labelled');
    assert.equal(await pL.locator('#try .mpost').count(), 0, 'preview feed starts empty, nothing pretends to follow');
    await pL.getByRole('button', { name: /home baker/ }).click(); await pL.getByRole('button', { name: /chef/ }).click();
    assert.equal(await pL.locator('#try .mpost').count(), 2, 'only the 2 followed sample sources appear'); await shot(pL, 'showcase-landing-try-it');
    await pL.getByRole('tab', { name: 'A typical feed' }).click();
    assert.equal(await pL.locator('#try .mpost.filler').count(), 3, 'typical feed shows injected filler'); assert.ok(await pL.getByRole('button', { name: /jazz club/ }).isDisabled());
    await pL.getByRole('tab', { name: 'Feedessa' }).click();
    await pL.locator('#features').scrollIntoViewIfNeeded(); await pL.waitForTimeout(900); await shot(pL, 'showcase-landing-features');
    // Log in / Start my feed buttons drive the real form
    await pL.getByRole('button', { name: 'Log in', exact: true }).click(); await pL.waitForSelector('#identifier');
    await pL.getByRole('button', { name: 'Start my feed', exact: true }).first().click(); await pL.waitForSelector('#username'); log('landing story, interactive preview and CTA buttons work');
    // tour
    await pL.goto('/#/tour'); await pL.waitForSelector('.tour-step'); await shot(pL, 'showcase-tour-1');
    for (let i = 1; i <= 10; i++) {
      assert.ok(await pL.locator('.pv-tag').count() >= 1, 'tour step ' + i + ' is labelled Preview');
      assert.equal(await pL.locator('.post').count(), 0, 'tour never renders real posts');
      await noOverflow(pL, 'tour step ' + i);
      if (i === 3) { await pL.getByRole('button', { name: /street photographer/ }).click(); assert.equal(await pL.locator('.mpost').count(), 1); await shot(pL, 'showcase-tour-3-follow'); }
      if (i === 8) { await pL.locator('.sugg').first().getByRole('button', { name: 'Follow' }).click(); await pL.waitForSelector('text=Done — only because you tapped'); assert.ok(await pL.locator('text=Things Becka changed on her own: 0').count() === 1); await shot(pL, 'showcase-tour-8-becka'); }
      if (i === 2) await shot(pL, 'showcase-tour-2-interests');
      if (i === 9) await shot(pL, 'showcase-tour-9-capture');
      if (i === 10) { await pL.getByRole('button', { name: 'Add a capture' }).click(); assert.equal(await pL.locator('.thread li').count(), 3); await shot(pL, 'showcase-tour-10-expansion'); }
      await pL.getByRole('button', { name: i === 10 ? 'Finish' : 'Next', exact: true }).click(); await pL.waitForTimeout(120);
    }
    await pL.waitForSelector('text=Your interests. Your feed.'); assert.ok(await pL.getByRole('link', { name: 'Start my feed' }).count() === 1); await shot(pL, 'showcase-tour-end');
    await pL.keyboard.press('Escape'); await pL.waitForSelector('.lp-hero'); log('guided tour: 11 steps all labelled Preview, interactive, keyboard + skip work');
    // public pages work signed out (no bounce to sign-in)
    await pL.goto('/#/about'); await pL.waitForSelector('text=Our promises'); assert.ok(pL.url().endsWith('#/about'), 'signed-out About stays on About');
    // reduced motion: nothing hidden, nothing animating
    const rctx = await browser.newContext({ ...ctxOpts, reducedMotion: 'reduce' }); const pR = await rctx.newPage(); await pR.goto('/'); await pR.waitForSelector('.lp-hero');
    assert.equal(await pR.locator('.rv:not(.in)').count(), 0, 'reduced motion: scroll-reveals are all visible'); assert.equal(await pR.evaluate(() => getComputedStyle(document.querySelector('.gt-flow')).strokeDasharray), 'none'); await rctx.close();

    // ---------- Bob: creator ----------
    await signUp(pB, 'bob'); log('bob signed up');
    await shot(pB, 'interest-picker');
    // onboarding polish: 10 rich tiles, live counter, 3-step progress
    assert.equal(await pB.locator('.cat-tile').count(), 10); assert.equal(await pB.locator('.cat-tile svg.cat-ic').count(), 10); assert.equal(await pB.locator('.ob-st').count(), 4); // Interests, You, Follow, Avatar
    assert.ok(await pB.locator('.ob-count', { hasText: '0 of 10' }).count() === 1);
    await pB.getByRole('button', { name: 'Technology and innovation' }).click(); assert.equal(await pB.locator('.cat-tile[aria-pressed=true]').count(), 1); assert.ok(await pB.locator('.ob-count', { hasText: '1 of 10' }).count() === 1);
    await pB.getByRole('button', { name: 'Technology and innovation' }).click(); assert.equal(await pB.locator('.cat-tile[aria-pressed=true]').count(), 0);
    await pB.getByRole('button', { name: 'Continue' }).click(); await pB.waitForSelector('.err'); log('onboarding: tiles toggle, counter updates, needs at least one interest');
    await pB.getByRole('button', { name: 'Food and hospitality' }).click(); await pB.getByRole('button', { name: 'Entertainment and culture' }).click(); await shot(pB, 'onboarding-1-interests-selected');
    await pB.evaluate(() => window.scrollTo(0, 0)); await shot(pB, 'onboarding-1-welcome');
    await onboard(pB, [FOOD, ENT], { tweak: async (p) => {
      await p.getByText('+ New subject').click(); await p.fill('#nm', 'Sourdough Baking'); await p.getByRole('button', { name: 'Create', exact: true }).click(); await p.waitForSelector('text=Sourdough Baking');
      await p.getByText('+ New community').click(); await p.fill('#nm', 'Home Bakers'); await p.fill('#ds', 'Bread talk'); await p.getByRole('button', { name: 'Create', exact: true }).click(); await p.waitForSelector('text=Home Bakers');
    } });
    await shot(pB, 'follow-step-creator-tools');
    await pB.getByRole('button', { name: 'Continue', exact: true }).click(); await pB.waitForSelector('text=Choose your avatar'); await pB.getByRole('button', { name: 'Skip for now' }).click(); await pB.waitForSelector('text=Your feed is empty');

    // ---------- Carol: a non-follower (honest empty feed, never follows anything) ----------
    const pC = await newPage(); await signUp(pC, 'carol');
    await onboard(pC, [FOOD]); await pC.getByRole('button', { name: 'Continue', exact: true }).click(); await pC.waitForSelector('text=Choose your avatar'); await pC.getByRole('button', { name: 'Skip for now' }).click(); await pC.waitForSelector('text=Your feed is empty');
    await shot(pC, 'empty-feed-category-picker'); log('carol: honest empty feed with category picker');

    // ---------- Alice: follows bob ----------
    const pA = await newPage(); await signUp(pA, 'alice');
    await onboard(pA, [FOOD, ENT], { tweak: async (p) => {
      await p.waitForSelector('text=Sourdough Baking'); await shot(p, 'follow-step-find-creators');
      await p.locator('.item', { hasText: '@bob' }).getByRole('button', { name: 'Follow' }).click(); await p.waitForSelector('.item:has-text("@bob") >> text=Following');
    } });
    await pA.getByRole('button', { name: 'Continue', exact: true }).click(); await pA.waitForSelector('text=Choose your avatar'); await pA.getByRole('button', { name: 'Skip for now' }).click(); await pA.waitForSelector('text=Nothing here yet'); await shot(pA, 'feed-following-no-posts-yet'); log('alice follows bob; feed honestly empty until bob posts');

    // ---------- Bob posts text+image, then two captures with the same center ----------
    await pB.goto('/#/compose'); await pB.waitForSelector('text=New post'); await shot(pB, 'compose');
    await pB.getByRole('button', { name: 'Photo' }).click(); await pB.setInputFiles('#pf', jpgA);
    await pB.fill('#pb', 'hello feed — my first sourdough of the week');
    await pB.selectOption('#pc', 'food'); await pB.waitForFunction(() => document.querySelectorAll('#ps option').length > 1); await pB.selectOption('#ps', { label: 'Sourdough Baking' });
    await pB.getByRole('button', { name: 'Post', exact: true }).click(); await pB.waitForSelector('text=hello feed'); log('bob posted text+image');

    const capture = async (page, file, note, att, whole) => {
      await page.locator('.capture-btn').click(); await page.waitForSelector('text=Take a photo or video');
      if (page === pB && !capture.shownChooser) { capture.shownChooser = true; await shot(page, 'capture-sheet-chooser'); }
      await page.setInputFiles('input[aria-label="Upload a photo or video"]', file);
      await page.waitForSelector('#cap-note'); await page.fill('#cap-note', note);
      await page.waitForFunction(() => document.querySelector('#cap-cat') && document.querySelector('#cap-cat').value === 'food', null, { timeout: 8000 });
      await page.locator('summary', { hasText: 'Main attraction' }).click();
      await page.getByLabel('Main attraction', { exact: true }).fill(att); await page.getByLabel('Part of (the whole)').fill(whole);
      if (!capture.shownReview) { capture.shownReview = true; await page.locator('.sheet').evaluate((e) => e.scrollTo(0, 0)); await shot(page, 'capture-auto-tags'); }
      await page.locator('.sheet').getByRole('button', { name: 'Post', exact: true }).click();
      await page.waitForSelector('text=Captured ✓'); assert.equal(await page.locator('.hx-result .hx-strip-b').count(), 2, 'capture result offers Beck and Becka');
      if (!capture.shownResult) { capture.shownResult = true; await shot(page, 'capture-result-helpers'); }
      await page.locator('.sheet').getByRole('button', { name: 'Done', exact: true }).click();
      await page.waitForSelector('.overlay', { state: 'detached' });
    };
    await capture(pB, jpgCap1, 'Great dinner at the new restaurant', 'Duck Confit', 'Chez Test'); log('bob captured #1 (category auto-suggested from the note)');
    await capture(pB, jpgCap2, 'Dessert at the new restaurant too', 'Tarte Tatin', 'Chez Test'); log('bob captured #2 (same center)');

    // ---------- Alice sees them; Carol does not ----------
    await pA.reload(); await pA.waitForSelector('text=hello feed'); await pA.waitForSelector('text=Dessert at the new restaurant');
    const order = await pA.locator('.post .body').allTextContents(); assert.ok(order[0].startsWith('Dessert') && order[2].startsWith('hello feed'), 'newest first: ' + order.join('|'));
    assert.ok(await pA.locator('text=Why you see this: You follow @bob').count() >= 1); log("alice's feed: bob's 3 posts, newest first, each with a 'why you see this'");
    await shot(pA, 'feed-with-posts');
    await pC.reload(); await pC.waitForSelector('text=Your feed is empty'); assert.equal(await pC.locator('.post').count(), 0); assert.equal(await pC.locator('text=hello feed').count(), 0); log("carol's feed has none of bob's posts (non-follower)");

    // like / comment / save on the first (newest) post (a capture with a related one)
    const first = pA.locator('.post').first();
    await first.getByRole('button', { name: 'Like' }).first().click(); await pA.waitForTimeout(300);
    await first.locator('.actions button').nth(1).click(); await pA.fill('input[aria-label="Add a comment"]', 'Looks delicious! <b>x</b>'); await pA.getByRole('button', { name: 'Post', exact: true }).click();
    await pA.waitForSelector('.comment');
    assert.equal(await pA.locator('.comment b', { hasText: 'x' }).count(), 0, 'comment HTML is escaped, not rendered');
    await first.getByRole('button', { name: 'Save' }).click(); await pA.waitForSelector('text=Saved to your profile');
    await shot(pA, 'feed-like-comment-save'); log('alice liked, commented (XSS-safe), saved');
    await first.getByRole('button', { name: /related capture/ }).click(); await pA.waitForSelector('.related .post'); await first.scrollIntoViewIfNeeded(); await shot(pA, 'expansion-related-captures');
    await pA.getByRole('link', { name: /Open the full thread/ }).first().click(); await pA.waitForSelector('text=Expanding thread'); await shot(pA, 'center-thread');
    assert.ok(await pA.locator('.post').count() >= 2); log('expansion thread shows both captures at Chez Test');

    // ---------- other screens ----------
    await pA.goto('/#/discover'); await pA.waitForSelector('text=Nothing here enters your home feed'); await shot(pA, 'discover');
    await pA.goto('/#/search?q=sourdough'); await pA.waitForSelector('text=Content'); await shot(pA, 'search');
    await pA.goto('/#/following'); await pA.waitForSelector('text=Creators ('); await shot(pA, 'following-manager');
    await pA.goto('/#/profile/saved'); await pA.waitForSelector('.post'); await shot(pA, 'profile-saved');
    await pA.goto('/#/control'); await pA.waitForSelector('text=Feed Control'); await pA.waitForSelector('text=Your searches (private)'); await pA.locator('.item', { hasText: 'sourdough' }).waitFor(); await shot(pA, 'feed-control');
    // feed control really filters: turn photos off -> photo posts vanish from the feed, with transparency note
    await pA.locator('.switch', { hasText: 'Photos' }).locator('.tg').click(); await pA.waitForSelector('text=Saved'); await pA.goto('/#/'); await pA.waitForSelector('text=hidden by your Feed Control');
    assert.equal(await pA.locator('.post img.media').count(), 0); await shot(pA, 'feed-filtered-by-control'); log('feed control hides photos and says how many are hidden');
    await pA.goto('/#/control'); await pA.locator('.switch', { hasText: 'Photos' }).locator('.tg').click(); await pA.waitForSelector('text=Saved');
    // Becka (people) and Beck (topics & places): proposal-only helpers with a handoff between them
    const following = (pg0) => pg0.evaluate(() => fetch('/api/following').then((r) => r.json()));
    await pA.goto('/#/'); await pA.waitForSelector('.post:not(.skel)'); await pA.waitForSelector('.hx-strip-b'); { const n = await pA.locator('.hx-strip-b').count(); assert.equal(n, 2, 'feed has both helper entry points: ' + n + ' ' + await pA.evaluate(() => [...document.querySelectorAll('.hx-strip-b')].map((e) => e.closest('[class]').parentElement.className).join('|'))); }
    const fol0 = await following(pA);
    await pA.locator('button[aria-label="Becka, people to follow"]').click(); await pA.waitForSelector('text=Hi, I’m Becka.'); await pA.waitForTimeout(500); await shot(pA, 'becka');
    await pA.waitForSelector('text=What I know you like');
    const beckaCards = await pA.locator('.hx-pane .hx-card').count(); log('becka shows ' + beckaCards + ' proposals + who-to-look-for + a transparent profile; nothing applied until tapped');
    await pA.fill('#becka-ask', 'sourdough'); await pA.locator('form', { has: pA.locator('#becka-ask') }).getByRole('button', { name: 'Ask' }).click();
    await pA.waitForSelector('.hx-thread .hx-card >> text=Sourdough Baking', { timeout: 8000 }); await shot(pA, 'becka-ask');
    log('Ask Becka returned real subject matches for sourdough');
    await pA.locator('.hx-thread .hx-card').first().getByRole('button', { name: 'Why?' }).click(); await pA.waitForSelector('.hx-thread .hx-why:not(.hidden)');
    if (beckaCards) { await pA.locator('.hx-pane > div > .hx-card .hxb', { hasText: 'Not now' }).first().click().catch(() => {}); }
    assert.deepEqual(await following(pA), fol0, 'opening, asking, Why and Not now change no follows');
    // handoff Becka -> Beck
    await pA.locator('.hx-thread .hxb.handoff').last().click(); await pA.waitForSelector('text=I’m Beck.'); await pA.waitForSelector('.hx-thread .hx-msg.me >> text=sourdough');
    await pA.waitForSelector('.hx-thread .hx-card >> text=Baking and sourdough', { timeout: 8000 }); await shot(pA, 'beck-handoff-from-becka'); log('handoff: Becka → Beck carried the question');
    assert.deepEqual(await following(pA), fol0, 'still nothing followed');
    // Ask Beck about places in a city (mock OpenStreetMap)
    await pA.fill('#beck-ask', 'ramen in Testville'); await pA.locator('form', { has: pA.locator('#beck-ask') }).getByRole('button', { name: 'Ask' }).click();
    await pA.waitForSelector('.hx-thread .hx-card >> text=Follow Test Noodle Bar?', { timeout: 10000 }); await shot(pA, 'beck-ask-places');
    const placeCard = pA.locator('.hx-thread .hx-card', { hasText: 'Follow Test Noodle Bar?' }).first();
    await placeCard.getByRole('button', { name: 'Why?' }).click(); await placeCard.locator('.hx-why >> text=OpenStreetMap').waitFor();
    assert.deepEqual(await following(pA), fol0, 'Beck showed places; nothing followed');
    await placeCard.getByRole('button', { name: 'Follow place' }).click(); await pA.waitForSelector('text=Done — only because you tapped');
    const fol1 = await following(pA); assert.ok(fol1.centers.some((c) => c.name === 'Test Noodle Bar'), 'place followed only after the tap');
    // a topic follow from Beck's card
    const topicCard = pA.locator('.hx-thread .hx-card', { hasText: 'Follow “Ramen and noodles”?' }).first();
    await topicCard.getByRole('button', { name: 'Follow', exact: true }).click(); await pA.waitForSelector('text=Done — only because you tapped');
    assert.ok((await following(pA)).subjects.some((x) => x.name === 'Ramen and noodles'));
    // handoff Beck -> Becka
    await pA.locator('.hx-thread .hxb.handoff', { hasText: 'Ask Becka' }).last().click(); await pA.waitForSelector('text=Hi, I’m Becka.'); await pA.waitForSelector('.hx-thread .hx-msg.me >> text=Ramen');
    await pA.waitForTimeout(400); log('handoff: Beck → Becka carried the topic');
    await pA.locator('.sheet .x').click();
    // topic page + category page + Discover entry points
    await pA.goto('/#/topic/food/coffee'); await pA.waitForSelector('.hx-topic-hero >> text=Coffee'); await pA.waitForTimeout(400); await noOverflow(pA, 'topic page'); await shot(pA, 'beck-topic-page');
    await pA.getByRole('button', { name: 'Follow topic' }).click(); await pA.waitForSelector('.hx-topic-hero >> text=Following ✓');
    await pA.goto('/#/cat/food'); await pA.waitForSelector('.hx-catblock >> text=Beck’s guide to Food'); await pA.waitForSelector('.hx-catblock .hx-topic.on >> text=Coffee'); await noOverflow(pA, 'category page');
    await pA.goto('/#/discover'); await pA.waitForSelector('.hx-strip'); log('helper entry points: feed, Discover, category, topic page, capture result');
    // Bob: notifications, gallery, profile, about
    await pB.goto('/#/notifications'); await pB.waitForSelector('text=started following you'); await pB.waitForSelector('text=commented on your post'); await shot(pB, 'notifications'); log('bob got follow / like / comment notifications');
    await pB.goto('/#/profile/gallery'); await pB.waitForSelector('.gallery a'); await shot(pB, 'profile-gallery');
    await pB.goto('/#/profile'); await pB.waitForSelector('text=Edit profile'); await shot(pB, 'profile');
    await pB.goto('/#/about'); await pB.waitForSelector('text=Our promises'); await shot(pB, 'about-eona-footer');
    // ---------- showcase: a brand-new user sees rich, honest empty states everywhere ----------
    const pD = await newPage(); await signUp(pD, 'dave'); await onboard(pD, ['Travel and experiences']); await pD.getByRole('button', { name: 'Continue', exact: true }).click(); await pD.waitForSelector('text=Choose your avatar'); await pD.getByRole('button', { name: 'Skip for now' }).click(); await pD.waitForSelector('.ob-done'); await pD.waitForSelector('.ob-done', { state: 'detached' }); await pD.waitForSelector('.rempty'); await pD.waitForTimeout(600);
    await shot(pD, 'showcase-empty-feed');
    const emptyAt = async (hash, text, name) => { await pD.goto('/#' + hash); await pD.waitForSelector('.rempty >> text=' + text); await noOverflow(pD, 'empty ' + hash); assert.equal(await pD.locator('.mpost.filler, .post:not(.skel)').count(), 0); if (name) await shot(pD, name); };
    await emptyAt('/following', 'You aren’t following anything', 'showcase-empty-following');
    await emptyAt('/profile/saved', 'Nothing saved yet', 'showcase-empty-saved');
    await emptyAt('/profile/gallery', 'No captures yet', 'showcase-empty-gallery');
    await emptyAt('/profile/posts', 'You haven’t posted yet');
    await emptyAt('/notifications', 'Nothing yet');
    await emptyAt('/search', 'Search for anything you care about', 'showcase-empty-search');
    await emptyAt('/search?q=zzzqqq', 'No results');
    await emptyAt('/cat/travel', 'No posts here yet');
    await pD.locator('button[aria-label="Becka, people to follow"]').click(); await pD.waitForSelector('.sheet .hx-empty, .sheet .hx-card .src-latest'); await pD.waitForSelector('.hx-kb >> text=Travel and experiences'); assert.equal(await pD.locator('.sheet .hx-pane > div > .hx-card').filter({ hasNot: pD.locator('.src-latest') }).count(), 0, 'cold start: no invented people — only real public sources'); await shot(pD, 'showcase-empty-becka');
    await pD.getByRole('tab', { name: /^Beck topics/ }).click(); await pD.waitForSelector('text=I’m Beck.'); await pD.waitForSelector('.hx-pane > div > .hx-card'); assert.ok(await pD.locator('.hx-pane > div > .hx-card').count() >= 3, 'cold start: Beck teaches topics with zero other users'); await pD.waitForTimeout(300); await shot(pD, 'beck-cold-start');
    await pD.locator('.sheet .x').click();
    await pD.locator('.capture-btn').click(); await pD.waitForSelector('text=Take a photo or video'); assert.ok(await pD.locator('.sheet .art').count() === 1); await shot(pD, 'showcase-capture-sheet'); await pD.locator('.sheet .x').click();
    // the center (expansion) empty state: create one via a capture, then view it as someone who follows nothing there
    await pD.goto('/#/profile'); await pD.getByRole('link', { name: 'Take the tour' }).click(); await pD.waitForSelector('.tour-step'); await pD.getByRole('button', { name: 'Close' }).click(); await pD.waitForSelector('text=Edit profile'); log('signed-in: Take the tour from Profile, Close returns to Profile');
    await pD.goto('/#/about'); await pD.getByRole('link', { name: 'Take the guided tour' }).click(); await pD.waitForSelector('.tour-step'); await pD.goto('/#/'); await pD.waitForSelector('.footer a[href="#/tour"]'); log('rich empty states render for new user: feed, following, saved, gallery, posts, notifications, search, category, Becka, capture');
    await pD.goto('/#/discover'); await pD.waitForSelector('text=Nothing here enters your home feed'); await noOverflow(pD, 'discover');
    // desktop sweep: every main screen has no horizontal overflow and no console errors
    const dctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: BASE }); const pDD = await dctx2.newPage();
    pDD.on('console', (m) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push('desktop console: ' + m.text()); }); pDD.on('pageerror', (e) => problems.push('desktop pageerror: ' + e.message));
    await pDD.goto('/'); await pDD.waitForSelector('.lp-hero'); await noOverflow(pDD, 'desktop landing'); await pDD.screenshot({ path: path.join(SHOTS, `${String(++step).padStart(2, '0')}-showcase-desktop-landing.png`) });
    await pDD.goto('/#/tour?step=3'); await pDD.waitForSelector('.tour-step'); await noOverflow(pDD, 'desktop tour'); await pDD.screenshot({ path: path.join(SHOTS, `${String(++step).padStart(2, '0')}-showcase-desktop-tour.png`) }); await dctx2.close();
    // sign out
    await pB.goto('/#/profile'); await pB.getByRole('button', { name: 'Sign out' }).click(); await pB.waitForSelector('.landing'); log('sign-out works');
    // desktop width sanity
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: BASE }); const dp = await dctx.newPage(); await dp.goto('/'); await dp.waitForSelector('.landing');
    await dp.screenshot({ path: path.join(SHOTS, `${String(++step).padStart(2, '0')}-desktop-landing.png`) });
  } catch (e) {
    problems.push('TEST FAILURE: ' + (e.stack || e.message));
    try { for (const [i, p] of (browser.contexts() || []).entries()) { const pg0 = p.pages()[0]; if (pg0) await pg0.screenshot({ path: path.join(TMP, `fail-${i}.png`) }); } } catch { /* ignore */ }
    console.log('Failure screenshots in', TMP);
  } finally {
    await browser.close(); srv.kill(); osm.close(); devpg.stop(TMP + '/pg');
    const serverErrors = slog.split('\n').filter((l) => /error|exception|unhandled/i.test(l));
    console.log(problems.length || serverErrors.length ? '\nPROBLEMS:' : '\nNo console errors, page errors, failed requests or server errors.');
    problems.forEach((p) => console.log(' ✗', p)); serverErrors.forEach((p) => console.log(' ✗ server:', p));
    if (!problems.length) fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(problems.length || serverErrors.length ? 1 : 0);
  }
})();
