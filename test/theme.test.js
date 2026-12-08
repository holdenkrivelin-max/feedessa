// Bright theme checks (static, no server): the one category colour map, WCAG AA contrast, generated files in sync,
// brand rev tags, the gold-is-brand-only rule and the kept copy.   node test/theme.test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const CATS = require('../src/categories');
const { CATEGORY_COLORS, PAPER, shades, contrast } = require('../src/category-colors');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const results = { pass: 0, fail: 0 };
function t(name, fn) { try { fn(); results.pass++; console.log('  ✓', name); } catch (e) { results.fail++; console.log('  ✗', name, '\n    ', e && e.message); } }

// CIE76 colour distance, so "ten distinct colours" is measured, not eyeballed
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
function lab(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)));
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b, Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (v) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
const dE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
const tokens = {};
for (const m of read('public/css/app.css').slice(0, read('public/css/app.css').indexOf('*{box-sizing')).matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)) tokens[m[1]] = m[2];

t('every category has exactly one colour and the map covers only real categories', () => {
  assert.deepStrictEqual(Object.keys(CATEGORY_COLORS).sort(), CATS.map((c) => c.slug).sort());
  assert.equal(CATS.length, 10);
});
t('text on each category colour passes WCAG AA (>= 4.5:1), white or dark chosen per tone', () => {
  for (const c of CATS) { const s = shades(c.slug); assert.ok(['#ffffff', '#1f1a17'].includes(s.ink)); assert.ok(contrast(s.bg, s.ink) >= 4.5, `${c.slug} ${contrast(s.bg, s.ink).toFixed(2)}`); }
});
t('category text on its pale wash passes AA, and on cream paper too', () => {
  for (const c of CATS) { const s = shades(c.slug); assert.ok(contrast(s.text, s.soft) >= 4.5, c.slug); assert.ok(contrast(s.text, PAPER.bg) >= 4.5, c.slug + ' on paper'); }
});
t('the ten colours are distinct from one another (CIE76 delta-E >= 22)', () => {
  const ks = Object.keys(CATEGORY_COLORS); let worst = 1e9, pair = '';
  for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) { const d = dE(CATEGORY_COLORS[ks[i]].bg, CATEGORY_COLORS[ks[j]].bg); if (d < worst) { worst = d; pair = ks[i] + '/' + ks[j]; } }
  assert.ok(worst >= 22, `closest pair ${pair} = ${worst.toFixed(1)}`);
});
t('page palette: text, muted, ink buttons, links, controls and the focus ring meet contrast', () => {
  for (const bg of ['bg', 'surface', 'raised', 'plum-tint']) { assert.ok(contrast(tokens.text, tokens[bg]) >= 7, 'text on ' + bg); assert.ok(contrast(tokens.muted, tokens[bg]) >= 4.5, 'muted on ' + bg); }
  assert.ok(contrast(tokens['on-accent'], tokens.primary) >= 7, 'on-accent / primary');
  assert.ok(contrast(tokens.ctl, tokens.bg) >= 3, 'control borders are 3:1 on paper');
  assert.ok(contrast(tokens.ring, tokens.bg) >= 3 && contrast(tokens.ring, tokens.surface) >= 3, 'focus ring visible on paper');
  assert.ok(contrast(tokens.danger, tokens['danger-bg']) >= 4.5, 'error text');
  assert.ok(contrast(tokens.gold, tokens.bg) >= 4.5 && contrast(tokens.gold, tokens.surface) >= 4.5, 'gold wordmark on paper');
});
t('focus ring: dark outline plus cream halo, 3:1 against paper and every category wash', () => {
  for (const c of CATS) assert.ok(contrast(tokens.ring, shades(c.slug).soft) >= 3, c.slug);
  assert.ok(/:focus-visible[^}]*outline:3px solid var\(--ring\)[^}]*box-shadow:0 0 0 2px var\(--bg\)/.test(read('public/css/theme.css')));
});
t('the ten-colour spectrum rail and capture ring use exactly the map colours, in category order', () => {
  const order = CATS.map((c) => CATEGORY_COLORS[c.slug].bg);
  const spectrum = /--spectrum:linear-gradient\(90deg,([^)]*)\)/.exec(read('public/css/app.css'))[1].match(/#[0-9a-f]{6}/g);
  assert.deepStrictEqual(spectrum, order);
  assert.deepStrictEqual(read('public/css/theme.css').match(/conic-gradient\(([^)]*)\)/)[1].match(/#[0-9a-f]{6}/g), order);
});
t('the page is light: cream background, no dark colour scheme, light theme-color everywhere', () => {
  assert.equal(tokens.bg, '#fbf6ea');
  assert.ok(/color-scheme:light/.test(read('public/css/app.css')) && !/color-scheme:dark/.test(read('public/css/app.css')));
  for (const f of ['public/index.html', 'src/permalink.js', 'src/safety/pages.js']) { assert.ok(/name="theme-color" content="#fbf6ea"/.test(read(f)), f); assert.ok(!/0f0f11/.test(read(f)), f + ' still has the old dark colour'); }
  const man = JSON.parse(read('public/manifest.webmanifest')); assert.equal(man.theme_color, '#fbf6ea'); assert.equal(man.background_color, '#fbf6ea');
});
t('generated category CSS and name map are in sync with src/category-colors.js', () => {
  execFileSync('node', [path.join(ROOT, 'tools', 'make-category-css.js'), '--check']);
  const css = read('public/css/categories.css');
  for (const c of CATS) { const s = shades(c.slug); assert.ok(css.includes(`--cat:${s.bg};--cat-ink:${s.ink}`), c.slug); }
});
t('brand images carry the color1 revision everywhere, and the old graphite tag is gone', () => {
  for (const f of ['public/js/components.js', 'src/permalink.js', 'src/safety/pages.js', 'public/manifest.webmanifest']) { assert.ok(/color1/.test(read(f)), f); assert.ok(!/bright1|graphite1/.test(read(f)), f); }
});
t('the brand mark is the colourful spiral (many hues on a black tile, not the flat monogram), and the maskable icons exist', () => {
  const sharp = require('sharp');
  const man = JSON.parse(read('public/manifest.webmanifest'));
  for (const size of ['192x192', '512x512']) assert.ok(man.icons.some((i) => i.purpose === 'maskable' && i.sizes === size && fs.existsSync(path.join(ROOT, 'public', i.src.split('?')[0]))), 'maskable ' + size);
  return sharp(path.join(ROOT, 'public/brand/icon-512.png')).resize(128, 128).raw().toBuffer().then((buf) => {
    const hues = new Set();
    for (let i = 0; i < buf.length; i += 3) {
      const r = buf[i] / 255, g = buf[i + 1] / 255, b = buf[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      if (mx < 0.2 || d / mx < 0.35) continue;
      let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      hues.add(Math.floor(((h * 60 + 360) % 360) / 30));
    }
    assert.ok(hues.size >= 6, `expected a multicolour mark, found ${hues.size} hue buckets`);
  });
});
t('gold is the brand mark only: --gold is used for the logo and wordmark, never as a theme colour', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'public/css'))) {
    for (const m of read('public/css/' + f).matchAll(/([^{}]+)\{[^{}]*var\(--gold(?:-bright)?\)[^{}]*\}/g)) assert.ok(/brand-name|wordmark|\.mark-fallback|founder-badge/.test(m[1]), `${f}: ${m[1].trim()} uses gold`);
  }
});
t('kept copy: the tagline, the Eona OS footer and the Viresa Labs line', () => {
  assert.ok(read('public/index.html').includes('Your Interests. Your Feed.'));
  assert.ok(read('src/permalink.js').includes('Powered by Eona OS') && read('src/permalink.js').includes('Viresa Labs. All rights reserved.'));
  assert.ok(/Powered by Eona OS/.test(read('public/js/components.js')) && /Viresa Labs\. All rights reserved/.test(read('public/js/components.js')));
});
console.log(`\n${results.pass} passed, ${results.fail} failed`);
process.exit(results.fail ? 1 : 0);
