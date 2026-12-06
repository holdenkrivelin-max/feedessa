#!/usr/bin/env node
// Generates every Feedessa brand image from the geometric mark in tools/brand-marks.js (the chosen mark is MARK below).
//   node tools/make-brand-assets.js          (needs devDependencies: playwright-core + sharp, and Chrome at $CHROME or /usr/bin/google-chrome)
// Writes public/brand/{logo-full.png,.webp,@2x.webp, logo-mark.png/.webp, favicon-32/180.png, icon-192.png/.webp, icon-512.png, splash/*.png} and public/favicon.svg.
// After regenerating, bump BRAND_REV in public/js/components.js and the ?r= tags in src/permalink.js and public/manifest.webmanifest.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { chromium } = require('playwright-core');
const { C, iconSvg, glyph, tile } = require('./brand-marks');
const MARK = 'a';
const OUT = path.join(__dirname, '..', 'public', 'brand');
const SPLASH = [[1290, 2796], [1179, 2556], [1284, 2778], [1170, 2532], [1125, 2436], [1242, 2688], [828, 1792], [750, 1334], [1668, 2388], [1536, 2048], [2048, 2732]];
const FONT = "system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

(async () => {
  fs.mkdirSync(path.join(OUT, 'splash'), { recursive: true });
  // favicon.svg: rounded tile
  fs.writeFileSync(path.join(__dirname, '..', 'public', 'favicon.svg'), iconSvg(MARK, 64, 1.12, 112).replace(/ width="64" height="64"/, ''));
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const shot = async (html, w, h, dsf = 1) => {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    await page.setContent(`<!doctype html><body style="margin:0;background:${C.bg}">${html}</body>`);
    await page.evaluate(() => document.fonts.ready);
    const buf = await page.screenshot({ type: 'png' }); await page.close(); return buf;
  };
  const square = async (size, s, rx = 0) => shot(`<div style="width:${size}px;height:${size}px;${rx ? `border-radius:${rx}px;overflow:hidden` : ''}">${iconSvg(MARK, size, s)}</div>`, size, size);
  // app icons are full-bleed squares: iOS and Android apply their own rounding
  const mark512 = await square(512, 1.12);
  fs.writeFileSync(path.join(OUT, 'icon-512.png'), await sharp(mark512).png({ compressionLevel: 9 }).toBuffer());
  fs.writeFileSync(path.join(OUT, 'logo-mark.png'), await sharp(mark512).png({ compressionLevel: 9 }).toBuffer());
  await sharp(mark512).webp({ quality: 92 }).toFile(path.join(OUT, 'logo-mark.webp'));
  for (const [name, size, s] of [['favicon-180.png', 180, 1.12], ['icon-192.png', 192, 1.12], ['favicon-32.png', 32, 1.24]]) fs.writeFileSync(path.join(OUT, name), await square(size, s));
  await sharp(path.join(OUT, 'icon-192.png')).webp({ quality: 92 }).toFile(path.join(OUT, 'icon-192.webp'));
  // full logo: tile + wordmark + tagline (the tagline text is exactly "Your Interests. Your Feed.")
  const full = (w) => `<div style="width:${w}px;height:${Math.round(w * 987 / 800)}px;position:relative;font-family:${FONT};color:${C.ink};text-align:center">
    <div style="position:absolute;left:50%;top:${w * .11}px;width:${w * .5}px;height:${w * .5}px;margin-left:${-w * .25}px;border-radius:${w * .5 * .22}px;overflow:hidden;box-shadow:0 0 0 1px rgba(255,255,255,.06),0 30px 60px -30px #000">${iconSvg(MARK, Math.round(w * .5), 1.12)}</div>
    <div style="position:absolute;left:0;right:0;top:${w * .735}px;font-size:${w * .078}px;font-weight:700;letter-spacing:.28em;padding-left:.28em">FEEDESSA</div>
    <div style="position:absolute;left:0;right:0;top:${w * .855}px;font-size:${w * .026}px;font-weight:500;letter-spacing:.22em;padding-left:.22em;color:${C.muted};text-transform:uppercase">Your Interests. Your Feed.</div></div>`;
  const full800 = await shot(full(800), 800, 987), full1200 = await shot(full(1200), 1200, 1481);
  fs.writeFileSync(path.join(OUT, 'logo-full.png'), await sharp(full800).png({ compressionLevel: 9 }).toBuffer());
  await sharp(full800).webp({ quality: 90 }).toFile(path.join(OUT, 'logo-full.webp'));
  await sharp(full1200).webp({ quality: 90 }).toFile(path.join(OUT, 'logo-full@2x.webp'));
  // iOS launch screens: charcoal, a faint lift behind the mark, the rounded tile centred
  for (const [w, h] of SPLASH) {
    const m = Math.round(Math.min(w, h) * .26);
    const html = `<div style="width:${w}px;height:${h}px;position:relative;background:radial-gradient(${Math.min(w, h) * .7}px ${Math.min(w, h) * .7}px at 50% 42%,#1c1c20,${C.bg})">
      <div style="position:absolute;left:50%;top:42%;width:${m}px;height:${m}px;margin:${-m / 2}px 0 0 ${-m / 2}px;border-radius:${m * .22}px;overflow:hidden;box-shadow:0 0 0 1px rgba(255,255,255,.06),0 40px 80px -40px #000">${iconSvg(MARK, m, 1.12)}</div></div>`;
    fs.writeFileSync(path.join(OUT, 'splash', `splash-${w}x${h}.png`), await sharp(await shot(html, w, h)).png({ compressionLevel: 9 }).toBuffer());
  }
  await browser.close();
  console.log('brand assets written to', OUT);
})().catch((e) => { console.error(e); process.exit(1); });
