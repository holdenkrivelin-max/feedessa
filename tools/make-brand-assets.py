#!/usr/bin/env python3
"""Generate Feedessa brand assets from the official full logo (spiral + wordmark on black).

The supplied artwork is a metallic spiral. The "Dark Circus" brand recolours it to crimson silk with
magenta highlights, and the pale parts to ivory-pink, with a gradient map (luminance -> colour ramp), so all the
original shading, highlights and glow are kept. The source artwork lives in tools/brand-source/ (never served).

Usage: python3 tools/make-brand-assets.py tools/brand-source/official-logo.png [--original]
  --original   skip the recolour and write the artwork as supplied (not used by the app)
Writes into public/brand/:
  logo-full.png, logo-full.webp (800 wide), logo-full@2x.webp (1200 wide)
  logo-mark.png/.webp   square, spiral-only mark (auto-cropped from the top of the logo)
  favicon-32.png, favicon-180.png (apple-touch), icon-192.png/.webp, icon-512.png
  splash/*.png          iOS launch screens (apple-touch-startup-image): velvet black, crimson spotlight, centred mark
The spiral is found automatically: the first contiguous band of non-black rows (the swirl)
before the gap above the wordmark. Override with --mark-box=left,top,right,bottom if needed.
"""
import sys, os, colorsys
from PIL import Image

BG = (11, 6, 9)  # --bg #0b0609: the logo's black background becomes the app background
# luminance stops -> colour. Crimson-silk ramp (magenta highlights) for the saturated parts of the artwork, ivory-pink ramp for the pale parts.
AMETHYST = [(0.0, BG), (0.12, (30, 6, 16)), (0.28, (74, 13, 31)), (0.46, (150, 20, 60)), (0.62, (205, 30, 88)), (0.78, (255, 92, 138)), (0.90, (255, 140, 190)), (1.0, (255, 226, 238))]
ROSE = [(0.0, BG), (0.20, (52, 16, 34)), (0.40, (128, 40, 84)), (0.60, (206, 92, 148)), (0.80, (246, 168, 202)), (1.0, (255, 238, 244))]

def ramp(stops, t):
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        if t <= b:
            u = (t - a) / (b - a) if b > a else 0
            return tuple(ca[i] + (cb[i] - ca[i]) * u for i in range(3))
    return stops[-1][1]

def recolor(im):
    lut_a = [ramp(AMETHYST, i / 255) for i in range(256)]
    lut_r = [ramp(ROSE, i / 255) for i in range(256)]
    src = im.convert('RGB')
    out = Image.new('RGB', src.size)
    sp, op = src.load(), out.load()
    W, H = src.size
    for y in range(H):
        for x in range(W):
            r, g, b = sp[x, y]
            L = int(round(0.2126 * r + 0.7152 * g + 0.0722 * b))
            _, s, _ = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            # pale/cream pixels (low saturation, bright) lean rose; saturated gold pixels stay amethyst
            w = max(0.0, min(1.0, (0.55 - s) / 0.35)) * min(1.0, L / 170)
            a, c = lut_a[L], lut_r[L]
            op[x, y] = tuple(int(round(a[i] * (1 - w) + c[i] * w)) for i in range(3))
    return out

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'brand')
os.makedirs(out, exist_ok=True)
args = [a for a in sys.argv[1:] if not a.startswith('--')]
box_arg = next((a.split('=', 1)[1] for a in sys.argv[1:] if a.startswith('--mark-box=')), None)
if not args:
    sys.exit(__doc__)
orig = Image.open(args[0]).convert('RGB')
im = orig if '--original' in sys.argv else recolor(orig)
bg = (0, 0, 0) if '--original' in sys.argv else BG
W, H = im.size

def save_full(img, name, width):
    h = round(img.height * width / img.width)
    r = img.resize((width, h), Image.LANCZOS)
    if name.endswith('.webp'): r.save(os.path.join(out, name), quality=88, method=6)
    else: r.save(os.path.join(out, name), optimize=True)
save_full(im, 'logo-full.png', 800)
save_full(im, 'logo-full.webp', 800)
save_full(im, 'logo-full@2x.webp', 1200)

lum = orig.convert('L')  # find the spiral on the original: black background there
px = lum.load()
THR = 40
def row_has(y): return any(px[x, y] > THR for x in range(0, W, 2))
if box_arg:
    l, t, r, b = [int(v) for v in box_arg.split(',')]
else:
    y = 0
    while y < H and not row_has(y): y += 1
    top = y
    gap = 0
    bottom = top
    while y < H:
        if row_has(y): bottom = y; gap = 0
        else:
            gap += 1
            if gap > H * 0.02 and bottom - top > H * 0.15: break
        y += 1
    cols = [x for x in range(W) if any(px[x, yy] > THR for yy in range(top, bottom + 1, 2))]
    l, r, t, b = min(cols), max(cols), top, bottom
print('mark box', (l, t, r, b), 'of', (W, H))
mark = im.crop((l, t, r + 1, b + 1))
side = int(max(mark.size) * 1.18)
sq = Image.new('RGB', (side, side), bg)
sq.paste(mark, ((side - mark.width) // 2, (side - mark.height) // 2))
sq512 = sq.resize((512, 512), Image.LANCZOS)
sq512.save(os.path.join(out, 'logo-mark.png'), optimize=True)
sq512.save(os.path.join(out, 'logo-mark.webp'), quality=90, method=6)
for name, s in [('favicon-32.png', 32), ('favicon-180.png', 180), ('icon-192.png', 192), ('icon-512.png', 512)]:
    sq.resize((s, s), Image.LANCZOS).save(os.path.join(out, name), optimize=True)
sq.resize((192, 192), Image.LANCZOS).save(os.path.join(out, 'icon-192.webp'), quality=90, method=6)
print('wrote brand assets to', os.path.abspath(out))

# iOS launch screens: velvet black with a crimson spotlight glow and vignette, the mark centred.
from PIL import ImageDraw, ImageFilter, ImageChops
SPLASH = [(1290, 2796), (1179, 2556), (1284, 2778), (1170, 2532), (1125, 2436), (1242, 2688), (828, 1792), (750, 1334), (1668, 2388), (1536, 2048), (2048, 2732)]
sp_dir = os.path.join(out, 'splash'); os.makedirs(sp_dir, exist_ok=True)
for w, h in SPLASH:
    base = Image.new('RGB', (w, h), BG)
    glow = Image.new('L', (w, h), 0)
    r = int(min(w, h) * 0.55)
    ImageDraw.Draw(glow).ellipse((w // 2 - r, int(h * 0.42) - r, w // 2 + r, int(h * 0.42) + r), fill=150)
    glow = glow.filter(ImageFilter.GaussianBlur(r * 0.55))
    base = Image.composite(Image.new('RGB', (w, h), (92, 16, 48)), base, glow)
    vig = Image.new('L', (w, h), 0)
    ImageDraw.Draw(vig).ellipse((-w * 0.25, -h * 0.1, w * 1.25, h * 1.1), fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(min(w, h) * 0.2))
    base = Image.composite(base, Image.new('RGB', (w, h), (4, 1, 3)), vig)
    m = sq.resize((int(min(w, h) * 0.42),) * 2, Image.LANCZOS)
    # the mark's own background is near-black: key it out by luminance so the glow shows through
    mask = m.convert('L').point(lambda v: max(0, min(255, int((v - 14) * 9))))
    mask = mask.filter(ImageFilter.GaussianBlur(1.2))
    base.paste(m, ((w - m.width) // 2, int(h * 0.42) - m.height // 2), mask)
    base.save(os.path.join(sp_dir, f'splash-{w}x{h}.png'), optimize=True)
print('wrote', len(SPLASH), 'splash screens')
