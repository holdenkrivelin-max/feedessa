#!/usr/bin/env node
// Generates every Feedessa brand image from the colourful spiral logo (assets/brand/spiral-color-1024.png).
//   node tools/make-brand-assets.js          (needs devDependencies: playwright-core + sharp, and Chrome at $CHROME or /usr/bin/google-chrome)
// The spiral is the gold-on-black original; app icons are full-bleed black squares (iOS and Android apply their own rounding),
// while the full logo, splash screens and in-app tiles sit on the Bright theme's cream paper with the spiral in a rounded black tile.
// Writes public/brand/{logo-full.png,.webp,@2x.webp, logo-mark.png/.webp, favicon-32/180.png, icon-192.png/.webp, icon-512.png, splash/*.png} and public/favicon.svg.
// After regenerating, bump BRAND_REV in public/js/components.js and the ?r= tags in src/permalink.js, src/safety/pages.js and public/manifest.webmanifest.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { chromium } = require('playwright-core');
const { PAPER } = require('../src/category-colors');
// Colourful spiral: the gold original recoloured so the stroke flows through the ten category colours (tools/make-color-spiral.py).
// The gold original is kept in assets/brand/archive-gold/.
const SRC = path.join(__dirname, '..', 'assets', 'brand', 'spiral-color-1024.png');
const OUT = path.join(__dirname, '..', 'public', 'brand');
const SPLASH = [[1290, 2796], [1179, 2556], [1284, 2778], [1170, 2532], [1125, 2436], [1242, 2688], [828, 1792], [750, 1334], [1668, 2388], [1536, 2048], [2048, 2732]];
const SERIF = "Georgia,'Times New Roman','Liberation Serif','DejaVu Serif',serif";
const dataUri = (buf) => 'data:image/png;base64,' + buf.toString('base64');

(async () => {
  fs.mkdirSync(path.join(OUT, 'splash'), { recursive: true });
  const square = (n) => sharp(SRC).resize(n, n, { kernel: 'lanczos3' }).png({ compressionLevel: 9 }).toBuffer();
  const tile1024 = await square(1024);
  // favicon.svg: the spiral as a rounded tile (embedded PNG so it renders anywhere an SVG favicon is allowed)
  const fav = await square(128);
  fs.writeFileSync(path.join(__dirname, '..', 'public', 'favicon.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 128 128"><clipPath id="r"><rect width="128" height="128" rx="28"/></clipPath><image clip-path="url(#r)" width="128" height="128" xlink:href="${dataUri(fav)}"/></svg>`);
  // app icons: full-bleed squares
  const m512 = await square(512);
  fs.writeFileSync(path.join(OUT, 'icon-512.png'), m512); fs.writeFileSync(path.join(OUT, 'logo-mark.png'), m512);
  await sharp(m512).webp({ quality: 92 }).toFile(path.join(OUT, 'logo-mark.webp'));
  for (const [name, size] of [['favicon-180.png', 180], ['icon-192.png', 192], ['favicon-32.png', 32]]) fs.writeFileSync(path.join(OUT, name), await square(size));
  await sharp(path.join(OUT, 'icon-192.png')).webp({ quality: 92 }).toFile(path.join(OUT, 'icon-192.webp'));
  // maskable icons (Android adaptive icons crop to a circle/squircle): the spiral scaled to 76% on a full-bleed black square
  for (const size of [192, 512]) {
    const inner = Math.round(size * 0.76), pad = Math.round((size - inner) / 2);
    const buf = await sharp({ create: { width: size, height: size, channels: 3, background: '#000000' } })
      .composite([{ input: await square(inner), left: pad, top: pad }]).png({ compressionLevel: 9 }).toBuffer();
    fs.writeFileSync(path.join(OUT, `icon-${size}-maskable.png`), buf);
  }

  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const shot = async (html, w, h, dsf = 1) => {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    await page.setContent(`<!doctype html><body style="margin:0;background:${PAPER.bg}">${html}</body>`);
    await page.evaluate(() => document.fonts.ready);
    const buf = await page.screenshot({ type: 'png' }); await page.close(); return buf;
  };
  const tile = (size, extra = '') => `<img src="${dataUri(tile1024)}" style="width:${size}px;height:${size}px;border-radius:${Math.round(size * .22)}px;display:block;${extra}">`;
  // full logo: spiral tile + gold wordmark + ink tagline (the tagline text is exactly "Your Interests. Your Feed.")
  const full = (w) => `<div style="width:${w}px;height:${Math.round(w * 987 / 800)}px;position:relative;font-family:${SERIF};text-align:center">
    <div style="position:absolute;left:50%;top:${w * .15}px;margin-left:${-w * .25}px;box-shadow:0 30px 50px -34px rgba(60,40,10,.7);border-radius:${w * .11}px">${tile(Math.round(w * .5))}</div>
    <div style="position:absolute;left:0;right:0;top:${w * .77}px;font-size:${w * .09}px;font-weight:700;letter-spacing:.28em;padding-left:.28em;color:${PAPER.gold}">FEEDESSA</div>
    <div style="position:absolute;left:0;right:0;top:${w * .905}px;font-size:${w * .027}px;font-weight:700;letter-spacing:.2em;padding-left:.2em;color:${PAPER.ink};text-transform:uppercase">Your Interests. Your Feed.</div>
    <div style="position:absolute;left:${w * .3}px;right:${w * .3}px;top:${w * .875}px;height:${Math.max(3, w * .006)}px;border-radius:4px;background:linear-gradient(90deg,#1d5fd6 0 10%,#0a7a47 10% 20%,#ff7b5c 20% 30%,#8b47d6 30% 40%,#f5a60b 40% 50%,#0b7f8c 50% 60%,#d11f68 60% 70%,#8c1c26 70% 80%,#2b2c93 80% 90%,#a8cf3f 90% 100%)"></div></div>`;
  const full800 = await shot(full(800), 800, 987), full1200 = await shot(full(1200), 1200, 1481);
  fs.writeFileSync(path.join(OUT, 'logo-full.png'), await sharp(full800).png({ compressionLevel: 9 }).toBuffer());
  await sharp(full800).webp({ quality: 90 }).toFile(path.join(OUT, 'logo-full.webp'));
  await sharp(full1200).webp({ quality: 90 }).toFile(path.join(OUT, 'logo-full@2x.webp'));
  // iOS launch screens: cream paper, the spiral tile centred, a spectrum rail along the bottom
  for (const [w, h] of SPLASH) {
    const m = Math.round(Math.min(w, h) * .3);
    const html = `<div style="width:${w}px;height:${h}px;position:relative;background:${PAPER.bg}">
      <div style="position:absolute;left:50%;top:44%;margin:${-m / 2}px 0 0 ${-m / 2}px;border-radius:${m * .22}px;box-shadow:0 40px 60px -40px rgba(60,40,10,.7)">${tile(m)}</div>
      <div style="position:absolute;left:0;right:0;top:calc(44% + ${m * .62}px);text-align:center;font-family:${SERIF};font-weight:700;font-size:${Math.min(w, h) * .06}px;letter-spacing:.28em;padding-left:.28em;color:${PAPER.gold}">FEEDESSA</div>
      <div style="position:absolute;left:0;right:0;bottom:0;height:${Math.max(8, h * .006)}px;background:linear-gradient(90deg,#1d5fd6 0 10%,#0a7a47 10% 20%,#ff7b5c 20% 30%,#8b47d6 30% 40%,#f5a60b 40% 50%,#0b7f8c 50% 60%,#d11f68 60% 70%,#8c1c26 70% 80%,#2b2c93 80% 90%,#a8cf3f 90% 100%)"></div></div>`;
    fs.writeFileSync(path.join(OUT, 'splash', `splash-${w}x${h}.png`), await sharp(await shot(html, w, h)).png({ compressionLevel: 9 }).toBuffer());
  }
  await browser.close();
  console.log('brand assets written to', OUT);
})().catch((e) => { console.error(e); process.exit(1); });
