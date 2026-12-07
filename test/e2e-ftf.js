// End-to-end (phone viewport) for Feed the Feed + Digital Tag products: capture → Feed the Feed, scan a barcode
// (stubbed camera + BarcodeDetector, then the ZXing fallback reading a real EAN-13 drawn on a canvas), product
// page with "Around here", QR code, delete. Outside services are the local fixture stub. node test/e2e-ftf.js
const { spawn } = require('child_process');
const harness = require('./harness');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const sharp = require('sharp');
const { chromium } = require('playwright-core');
const devpg = require('../tools/dev-postgres');
const { startStub, stubEnv } = require('./ftf-stub');

const SHOTS = process.env.SHOTS || '/workspace/feedessa-shots/ftf';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
let PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'feedessa-e2e-ftf-'));
let BASE;
fs.mkdirSync(SHOTS, { recursive: true });
const problems = [];
const log = (m) => console.log('  •', m);

// Fake camera: a canvas stream. BarcodeDetector mode "sees" window.__code after a moment; ZXing mode draws a real EAN-13.
const CAMERA = () => {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const R = L.map((s) => s.replace(/./g, (c) => (c === '0' ? '1' : '0'))); const G = R.map((s) => s.split('').reverse().join(''));
  const PAR = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const ean = (code) => { const d = code.split('').map(Number); let bits = '101'; for (let i = 1; i <= 6; i++) bits += (PAR[d[0]][i - 1] === 'L' ? L : G)[d[i]]; bits += '01010'; for (let i = 7; i <= 12; i++) bits += R[d[i]]; return bits + '101'; };
  const cv = document.createElement('canvas'); cv.width = 640; cv.height = 480; const g = cv.getContext('2d');
  const draw = () => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, 640, 480);
    if (window.__noBD) { const bits = ean(window.__code || '5449000000996'); g.fillStyle = '#000'; bits.split('').forEach((b, i) => { if (b === '1') g.fillRect(130 + i * 4, 140, 4, 200); }); }
    else { g.fillStyle = '#333'; for (let i = 0; i < 60; i++) g.fillRect(140 + i * 6, 160, (i % 3) + 1, 160); }
  };
  setInterval(draw, 100); draw();
  navigator.mediaDevices.getUserMedia = async () => cv.captureStream(10);
  if (localStorage.getItem('e2e-noBD')) { window.__noBD = true; delete window.BarcodeDetector; }
  else window.BarcodeDetector = class { static async getSupportedFormats() { return ['ean_13']; } constructor() { this.t = Date.now(); } async detect() { return Date.now() - this.t > 900 ? [{ rawValue: window.__code || '3017620422003', format: 'ean_13' }] : []; } };
};

(async () => {
  const stub = await startStub();
  const pgs = devpg.start(TMP + '/pg', await devpg.freePort(54500, 55900)); await pgs.ensureDb();
  PORT = await harness.freePorts(1); BASE = `http://127.0.0.1:${PORT}`;
  fs.mkdirSync(TMP + '/tmpup');
  const srv = spawn('node', ['src/server.js'], { cwd: path.join(__dirname, '..'), env: harness.cleanEnv({ PORT, DATABASE_URL: pgs.url, DATA_DIR: TMP + '/data', UPLOAD_DIR: TMP + '/uploads', UPLOAD_TMP_DIR: TMP + '/tmpup', SESSION_SECRET: 'e2e-secret-e2e-secret', SUPABASE_URL: '', ...stubEnv(stub.base), SOURCES_FETCH_DISABLED: '1', RATE_LIMIT_DISABLED: '1' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = ''; srv.stdout.on('data', (d) => (slog += d)); srv.stderr.on('data', (d) => (slog += d));
  let up = false;
  for (let i = 0; i < 300 && !up; i++) { try { up = (await fetch(BASE + '/healthz')).ok; } catch { /* wait */ } if (!up) await new Promise((r) => setTimeout(r, 150)); }
  if (!up) { console.error('server did not start:\n' + slog.slice(-2000)); process.exit(1); }
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const jar = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#6b3a1e' } }).jpeg().toBuffer();
  const newPage = async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, baseURL: BASE, permissions: ['geolocation', 'camera'], geolocation: { latitude: 48.8566, longitude: 2.3522 } });
    await ctx.addInitScript(CAMERA);
    // product photos come from images.openfoodfacts.org in real life; serve a local stand-in so the test needs no network
    await ctx.route(/^https:\/\/(images|static)\.open(food|beauty|products|petfood)facts\.org\//, (r) => r.fulfill({ status: 200, contentType: 'image/jpeg', body: jar }));
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|409|422)/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('requestfailed', (r) => { if (!/\/api\/(messages\/)?stream/.test(r.url()) && !(r.method() === 'GET' && /ERR_ABORTED/.test((r.failure() || {}).errorText || ''))) problems.push('requestfailed: ' + r.method() + ' ' + r.url() + ' ' + (r.failure() || {}).errorText); });
    page.on('response', (r) => { if (r.status() >= 500) problems.push('http ' + r.status() + ' ' + r.url()); });
    return page;
  };
  const shot = async (page, name, full) => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: !!full }); log('shot ' + name); };
  const call = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    const j = await r.json().catch(() => null); if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + JSON.stringify(j)); return j;
  }, [method, url, body]);
  const person = async (username, displayName) => {
    const page = await newPage(); await page.goto('/#/about');
    const r = await call(page, 'POST', '/api/auth/signup', { acceptConduct: true, username, displayName, email: username + '@example.test', password: 'password123' });
    await call(page, 'PUT', '/api/me', { onboarded: true }); page.user = r.user; return page;
  };
  try {
    const maya = await person('ftfmaya', 'Maya Chen');
    const jo = await person('ftfjo', 'Jo Park');
    await jo.evaluate(async () => { const fd = new FormData(); fd.set('body', 'Cortado and a croissant before work'); fd.set('category', 'food'); const r = await fetch('/api/posts', { method: 'POST', body: fd }); const j = await r.json(); if (!r.ok) throw new Error('post failed ' + r.status + ' ' + JSON.stringify(j)); });

    // ---------- capture → Feed the Feed (from the capture result) ----------
    const cap = await sharp({ create: { width: 300, height: 220, channels: 3, background: '#3b2f2a' } }).jpeg().toFile(path.join(TMP, 'cup.jpg'));
    void cap;
    await maya.goto('/#/'); await maya.locator('.capture-btn').click(); await maya.waitForSelector('text=Take a photo or video');
    await maya.setInputFiles('input[aria-label="Upload a photo or video"]', path.join(TMP, 'cup.jpg'));
    await maya.waitForSelector('#cap-note'); await maya.fill('#cap-note', 'Best espresso coffee in town, tiny roaster');
    await maya.waitForFunction(() => document.querySelector('#cap-cat') && document.querySelector('#cap-cat').value === 'food', null, { timeout: 8000 }).catch(async (e) => { console.log('cap-cat=', await maya.evaluate(() => document.querySelector('#cap-cat') && [...document.querySelector('#cap-cat').options].map((o) => o.value + (o.selected ? '*' : '')).join())); throw e; });
    await maya.locator('.sheet').getByRole('button', { name: 'Post', exact: true }).click();
    await maya.waitForSelector('text=Captured ✓');
    await maya.locator('.sheet').getByRole('button', { name: /Feed the Feed/ }).click();
    await maya.waitForURL(/#\/ftf\?post=\d+/); await maya.waitForSelector('.ff-sec');
    const ftfText = await maya.locator('main').first().evaluate((e) => e.textContent); // textContent: .post uses content-visibility:auto, which hides off-screen text from innerText
    assert.ok(/Coffee/.test(ftfText), 'Coffee topic'); assert.ok(/Why this is related/.test(ftfText)); assert.ok(/Jo Park/.test(ftfText), 'a real person who posts about it');
    assert.ok(/Cortado and a croissant/.test(ftfText), 'newest related post');
    assert.equal(await maya.locator('.ff-sec').first().getByRole('button', { name: /^Follow/ }).count() > 0, true);
    assert.deepEqual((await call(maya, 'GET', '/api/following')).subjects || [], [], 'nothing auto-followed');
    await maya.locator('.ff-sec').first().getByRole('button', { name: /^Follow$/ }).first().click(); await maya.waitForTimeout(400);
    assert.ok(((await call(maya, 'GET', '/api/following')).categories || []).length + ((await call(maya, 'GET', '/api/following')).subjects || []).length === 1, 'one tap = one follow');
    // places with a city
    await maya.fill('.ff-where-form input', 'Paris'); await maya.locator('.ff-where-form button').click();
    await maya.waitForSelector('.ff-pcard', { timeout: 15000 });
    await shot(maya, 'ftf-page', true);
    log('capture → Feed the Feed: topics, a real person, newest post, Paris places');

    // ---------- post overflow → Feed the Feed ----------
    await jo.goto('/#/profile/posts'); await jo.waitForSelector('.post');
    await jo.locator('.post .ff-more').first().click(); await jo.getByRole('button', { name: /Feed the Feed — everything related/ }).click();
    await jo.waitForURL(/#\/ftf/); await jo.waitForSelector('.ff-sec'); log('post ⋯ menu → Feed the Feed');

    // ---------- tag a product: scan (BarcodeDetector) → Nutella → city → tag ----------
    await maya.goto('/#/'); await maya.locator('.capture-btn').click(); await maya.getByRole('button', { name: /Tag a product/ }).click();
    await maya.waitForSelector('.ff-tagsheet');
    await maya.getByRole('button', { name: /Scan barcode/ }).click(); await maya.waitForSelector('.ff-scan'); await shot(maya, 'scan');
    await maya.waitForSelector('.ff-found', { timeout: 15000 });
    assert.ok(/Nutella/.test(await maya.locator('.ff-found').innerText()) && /Ferrero/.test(await maya.locator('.ff-found').innerText()));
    await maya.locator('.ff-tagsheet .ff-where-form input').fill('Paris'); await maya.locator('.ff-tagsheet .ff-where-form button').click(); await maya.waitForTimeout(800);
    await shot(maya, 'tag-sheet');
    await maya.getByRole('button', { name: 'Tag it', exact: true }).click();
    await maya.waitForURL(/#\/tag\/\d+/); await maya.waitForSelector('.ff-around .ff-pcard', { timeout: 15000 });
    const prod = await maya.locator('main').first().evaluate((e) => e.textContent);
    assert.ok(/Nutella/.test(prod) && /Open Food Facts/.test(prod) && /Around here/.test(prod) && /Chapon|Chocolaterie|chocolaterie|Dayou/.test(prod), prod.slice(0, 600));
    assert.ok(/Independent/.test(prod), 'independent badge on a place without brand tags');
    await maya.locator('.ff-around').getByRole('tab', { name: 'List', exact: true }).click(); await maya.waitForSelector('.ff-plist');
    await maya.locator('.ff-around').getByRole('tab', { name: 'One at a time', exact: true }).click();
    await shot(maya, 'product-page', true);
    await maya.getByRole('button', { name: 'Follow product', exact: true }).click(); await maya.waitForTimeout(300);
    assert.ok((await call(maya, 'GET', '/api/following')).products.length === 1);
    await maya.getByRole('button', { name: 'QR code', exact: true }).click(); await maya.waitForSelector('.ff-qr-box img');
    await maya.waitForFunction(() => { const i = document.querySelector('.ff-qr-box img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 }); await shot(maya, 'qr');
    await maya.locator('.sheet .x').click();
    const tagId = Number(maya.url().match(/#\/tag\/(\d+)/)[1]);
    // the tag shows in Jo's feed once Jo follows the product, with a "why"
    const nut = (await call(maya, 'GET', '/api/tags/' + tagId)).tag.product;
    await call(jo, 'POST', '/api/follows', { type: 'product', id: nut.id });
    await call(jo, 'POST', '/api/follows', { type: 'user', id: maya.user.id });
    await jo.goto('/#/discover'); await jo.goto('/#/'); await jo.waitForSelector('.ff-ptag');
    assert.ok(/Nutella/.test(await jo.locator('.post', { has: jo.locator('.ff-ptag') }).first().evaluate((e) => e.textContent)));
    log('scan → Nutella (Open Food Facts) → Paris → product page with Around here, QR, product follow');

    // ---------- ZXing fallback: no BarcodeDetector, real EAN-13 on the camera ----------
    await jo.evaluate(() => localStorage.setItem('e2e-noBD', '1')); await jo.reload(); await jo.waitForSelector('.capture-btn');
    assert.equal(await jo.evaluate(() => 'BarcodeDetector' in window), false);
    await jo.locator('.capture-btn').click(); await jo.getByRole('button', { name: /Tag a product/ }).click(); await jo.getByRole('button', { name: /Scan barcode/ }).click();
    await jo.waitForSelector('.ff-found', { timeout: 25000 });
    assert.ok(/Coca-Cola/.test(await jo.locator('.ff-found').innerText()));
    await jo.locator('.sheet .x').first().click();
    log('ZXing fallback decoded a real EAN-13 → Coca-Cola');

    // ---------- public permalink + delete ----------
    const pub = await (await browser.newContext()).newPage(); await pub.goto(`${BASE}/t/${tagId}`);
    assert.ok(/Nutella/.test(await pub.title())); assert.ok(/Viresa Labs/.test(await pub.locator('body').innerText()));
    await maya.goto(`/#/tag/${tagId}`); await maya.waitForSelector('.ff-around');
    maya.once('dialog', (d) => d.accept());
    await maya.getByRole('button', { name: 'Delete tag', exact: true }).click();
    await maya.waitForFunction(() => !/#\/tag\//.test(location.hash), null, { timeout: 8000 });
    const gone = await fetch(`${BASE}/t/${tagId}`); assert.equal(gone.status, 404);
    log('public /t/:id page; tagger deleted the tag → 404');

    const errs = slog.split('\n').filter((l) => /"level":"error"/.test(l)); assert.equal(errs.length, 0, errs.join('\n'));
    assert.deepEqual(problems, [], problems.join('\n'));
    console.log('\ne2e-ftf passed');
  } catch (e) {
    console.error('FAILED:', e.message, (e.stack || '').split('\n').slice(1, 3).join(' '), e.cause ? String(e.cause) : ''); try { for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: path.join(SHOTS, 'fail-' + i + '.png') }); } catch { /* */ } if (problems.length) console.error(problems.join('\n')); console.error(slog.split('\n').filter((l) => /error|warn/.test(l)).slice(-15).join('\n'));
    process.exitCode = 1;
  } finally { await browser.close(); srv.kill(); stub.srv.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
})();
