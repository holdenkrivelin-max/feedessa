// Click-through of topics -> sources -> follow -> feed -> Becka/Beck, at 390x844 and 1440x900.
// BASE=https://feedessa.onrender.com runs it against production (throwaway swp users; delete them after),
// otherwise it starts a local server + Postgres with REAL feed fetching.
//   node tools/sources/clickthrough.js [outDir]
const { spawn } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const { chromium } = require('playwright-core');
const OUT = process.argv[2] || '/workspace/feedessa-sources-shots';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uname = (v) => `swp${v}${crypto.randomBytes(3).toString('hex')}`;
const TOPICS = [['Technology', '/sources/category/technology'], ['News', '/sources/category/news'], ['Food', '/sources/category/food'], ['Sports', '/sources/category/sports'],
  ['Music', '/sources/topic/entertainment/music'], ['Science', '/sources/topic/news/science-news'], ['Finance', '/sources/topic/business/investing'], ['Gaming', '/sources/topic/entertainment/gaming']];
const ASKS = ['AI', 'baking', 'Formula 1', 'climate'];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  let BASE = process.env.BASE; let srv = null; let pgDir = null;
  if (!BASE) {
    const devpg = require('../dev-postgres');
    const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-click-'));
    pgDir = TMP + '/pg';
    const pg = devpg.start(pgDir, await devpg.freePort(54500, 55900)); await pg.ensureDb();
    const PORT = 5600 + Math.floor(Math.random() * 300); BASE = `http://127.0.0.1:${PORT}`;
    fs.mkdirSync(TMP + '/tmpup', { recursive: true });
    srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..', '..'), env: { ...process.env, PORT: String(PORT), DATABASE_URL: pg.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', GEOCODER_DISABLED: '1', SESSION_SECRET: 'click-secret-click-secret', SUPABASE_URL: '', LOG_LEVEL: 'error', RATE_LIMIT_DISABLED: '1', BECKA_AI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    srv.log = ''; srv.stdout.on('data', (d) => (srv.log += d)); srv.stderr.on('data', (d) => (srv.log += d));
    for (let i = 0; i < 300; i++) { try { if ((await fetch(BASE + '/readyz')).ok) break; } catch { /* */ } await sleep(100); }
  }
  const pages = []; const problems = []; const report = { base: BASE, users: [], topics: {}, becka: {}, beck: {}, feed: null, shots: [] };
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const mk = async (vp) => {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: vp.width < 500 ? 2 : 1, isMobile: vp.width < 500, hasTouch: vp.width < 500, baseURL: BASE });
    const page = await ctx.newPage(); pages.push(page);
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push(`[${vp.width}] console: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`[${vp.width}] pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 500) problems.push(`[${vp.width}] http ${r.status()} ${r.url()}`); });
    return page;
  };
  const scrollTo = async (loc) => { for (let i = 0; i < 5; i++) { try { await loc.scrollIntoViewIfNeeded({ timeout: 3000 }); return; } catch { await sleep(500); } } };
  const shot = async (page, name) => { await page.waitForTimeout(700); const p = path.join(OUT, name + '.png'); await page.screenshot({ path: p }); report.shots.push(p); };
  const api = async (page, p, body) => page.evaluate(async ([p, body]) => { const r = await fetch('/api' + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); return r.json(); }, [p, body]);
  const signUp = async (page, u, cats) => {
    await page.goto('/'); await page.waitForSelector('.landing');
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.fill('#username', u); await page.fill('#displayName', 'Sweep ' + u.slice(3, 4).toUpperCase()); await page.fill('#email', u + '@example.invalid'); await page.fill('#password', 'pw-' + crypto.randomBytes(8).toString('hex'));
    await page.getByRole('button', { name: 'Create my account' }).click();
    await page.waitForSelector('text=Welcome,');
    for (const c of cats) { const t = page.getByRole('button', { name: c }).first(); if ((await t.getAttribute('aria-pressed')) !== 'true') await t.click(); }
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForSelector('text=Your creator profile'); await page.waitForTimeout(150);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForSelector('text=Follow what you want to see');
    report.users.push(u);
  };
  try {
    // ---------- phone ----------
    const P = await mk({ width: 390, height: 844 });
    await signUp(P, uname('a'), ['Technology and innovation', 'Food and hospitality', 'Sports and fitness']);
    await P.waitForSelector('.src-section .src-tile', { timeout: 30000 }); await shot(P, '01-phone-onboarding-sources');
    report.followsAfterOnboarding = (await api(P, '/following')).sources.length;
    await P.getByRole('button', { name: 'Go to my feed' }).click(); await P.waitForSelector('.hx-strip', { timeout: 20000 }); await P.waitForSelector('.ob-done', { state: 'detached', timeout: 15000 }).catch(() => {});
    // topic pages (browse)
    for (const [name, p] of TOPICS) {
      const r = await api(P, p);
      report.topics[name] = { sources: r.sources.length, items: r.items.length, sample: r.items.slice(0, 2).map((x) => ({ source: x.source.name, title: x.title, publishedAt: x.publishedAt, url: x.url })), refreshing: r.refreshing };
    }
    await P.goto('/#/topic/technology/artificial-intelligence'); await P.waitForSelector('.src-section .src-tile', { timeout: 30000 }); await P.waitForSelector('.src-item', { timeout: 30000 });
    await scrollTo(P.locator('.src-section h2', { hasText: 'Sources to follow' }).first()); await shot(P, '02-phone-topic-ai-sources');
    await scrollTo(P.locator('.src-item').first()); await shot(P, '03-phone-topic-ai-latest');
    // follow two sources from the topic page with real taps
    const tiles = P.locator('.src-tile'); const followed = [];
    for (let i = 0; i < 2; i++) { const tile = tiles.nth(i); followed.push(await tile.locator('.t').innerText()); await tile.getByRole('button', { name: 'Follow' }).click(); await P.waitForTimeout(400); }
    await P.goto('/#/cat/food'); await P.waitForSelector('.src-tile', { timeout: 30000 }); await P.waitForSelector('.src-item', { timeout: 30000 }); await shot(P, '04-phone-category-food');
    { const tile = P.locator('.src-tile').first(); followed.push(await tile.locator('.t').innerText()); await tile.getByRole('button', { name: 'Follow' }).click(); await P.waitForTimeout(400); }
    report.followedSources = followed;
    await P.goto('/#/'); await P.waitForSelector('.src-item', { timeout: 30000 }); await shot(P, '05-phone-feed-with-source-items');
    const feed = await api(P, '/feed');
    report.feed = { entries: feed.entries.length, items: feed.entries.filter((e) => e.type === 'item').length, first: feed.entries.slice(0, 4).map((e) => (e.type === 'item' ? { source: e.source.name, title: e.title, why: e.why, publishedAt: e.publishedAt } : { post: e.id })) };
    // Becka / Beck in the UI
    await P.locator('button[aria-label="Becka, people to follow"]').click(); await P.waitForSelector('text=Hi, I’m Becka.');
    await P.fill('#becka-ask', 'who should I follow for AI'); await P.locator('form', { has: P.locator('#becka-ask') }).getByRole('button', { name: 'Ask' }).click();
    await P.waitForSelector('.hx-thread .hx-card .src-latest', { timeout: 20000 }); await scrollTo(P.locator('.hx-thread .hx-msg.them').last()); await shot(P, '06-phone-becka-ai');
    await P.getByRole('tab', { name: /^Beck topics/ }).click(); await P.waitForSelector('text=I’m Beck.');
    await P.fill('#beck-ask', 'Formula 1'); await P.locator('form', { has: P.locator('#beck-ask') }).getByRole('button', { name: 'Ask' }).click();
    await P.waitForSelector('.hx-thread .hx-card .src-latest', { timeout: 20000 }); await scrollTo(P.locator('.hx-thread .hx-msg.them').last()); await shot(P, '07-phone-beck-f1');
    await P.locator('.sheet .x').click();
    for (const q of ASKS) {
      const a = await api(P, '/becka/ask', { text: q }); report.becka[q] = { answer: a.answer, sources: a.sources.map((s) => s.source.name + ' — ' + s.reason.replace(/^Why: /, '')).slice(0, 4) };
      const b = await api(P, '/beck/ask', { text: q }); report.beck[q] = { reply: b.reply, sources: b.sources.map((s) => s.source.name).slice(0, 4) };
    }
    report.nothingFound = { becka: (await api(P, '/becka/ask', { text: 'zxqvbn wobblefrump' })).answer, beck: (await api(P, '/beck/ask', { text: 'zxqvbn wobblefrump' })).reply };
    await P.goto('/#/following'); await P.waitForSelector('text=Public sources'); await shot(P, '08-phone-following-sources');
    await P.goto('/#/control'); await P.waitForSelector('text=Public sources I follow'); await scrollTo(P.locator('text=Public sources I follow')); await shot(P, '09-phone-feed-control');
    // ---------- desktop ----------
    const D = await mk({ width: 1440, height: 900 });
    await signUp(D, uname('b'), ['News and current events', 'Entertainment and culture']);
    await D.getByRole('button', { name: 'Go to my feed' }).click(); await D.waitForSelector('.hx-strip', { timeout: 20000 }); await D.waitForSelector('.ob-done', { state: 'detached', timeout: 15000 }).catch(() => {});
    await D.goto('/#/topic/entertainment/gaming'); await D.waitForSelector('.src-tile', { timeout: 30000 }); await D.waitForSelector('.src-item', { timeout: 30000 }); await shot(D, '10-desktop-topic-gaming');
    { const tile = D.locator('.src-tile').first(); await tile.getByRole('button', { name: 'Follow' }).click(); await D.waitForTimeout(400); }
    await D.goto('/#/cat/news'); await D.waitForSelector('.src-tile', { timeout: 30000 }); { const tile = D.locator('.src-tile').nth(1); await tile.getByRole('button', { name: 'Follow' }).click(); await D.waitForTimeout(400); }
    await D.goto('/#/'); await D.waitForSelector('.src-item', { timeout: 30000 }); await shot(D, '11-desktop-feed');
    await D.goto('/#/search?q=espresso'); await D.waitForSelector('.src-tile', { timeout: 20000 }); await shot(D, '12-desktop-search-sources');
  } catch (e) { problems.push('FAIL: ' + e.message.split('\n')[0] + ' @ ' + (e.stack || '').split('\n').find((l) => l.includes('clickthrough.js'))); for (const [i, pg] of pages.entries()) await pg.screenshot({ path: path.join(OUT, `fail-${i}.png`) }).catch(() => {}); }
  finally {
    await browser.close();
    report.problems = problems;
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (srv) { if (/Error/.test(srv.log)) console.log('SERVER LOG:\n' + srv.log.slice(0, 2000)); srv.kill('SIGTERM'); await sleep(500); require('../dev-postgres').stop(pgDir); }
    process.exit(problems.length ? 1 : 0);
  }
})();
