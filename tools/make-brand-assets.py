#!/usr/bin/env python3
"""Generate Feedessa brand assets from the official full logo (gold/cream spiral + wordmark on black).

Usage: python3 tools/make-brand-assets.py /path/to/official-logo.png
Writes into public/brand/:
  logo-full.png      the logo as supplied (re-saved as optimised PNG)
  logo-mark.png      square, spiral-only mark (auto-cropped from the top of the logo, black bg)
  favicon-32.png, favicon-180.png (apple-touch), icon-192.png, icon-512.png
The spiral is found automatically: the first contiguous band of non-black rows (the swirl)
before the gap above the wordmark. Override with --mark-box left,top,right,bottom if needed.
"""
import sys, os
from PIL import Image

out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'brand')
os.makedirs(out, exist_ok=True)
args = [a for a in sys.argv[1:] if not a.startswith('--')]
box_arg = next((a.split('=', 1)[1] for a in sys.argv[1:] if a.startswith('--mark-box=')), None)
if not args:
    sys.exit(__doc__)
im = Image.open(args[0]).convert('RGB')
W, H = im.size
im.save(os.path.join(out, 'logo-full.png'), optimize=True)

lum = im.convert('L')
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
sq = Image.new('RGB', (side, side), (0, 0, 0))
sq.paste(mark, ((side - mark.width) // 2, (side - mark.height) // 2))
sq512 = sq.resize((512, 512), Image.LANCZOS)
sq512.save(os.path.join(out, 'logo-mark.png'), optimize=True)
for name, s in [('favicon-32.png', 32), ('favicon-180.png', 180), ('icon-192.png', 192), ('icon-512.png', 512)]:
    sq.resize((s, s), Image.LANCZOS).save(os.path.join(out, name), optimize=True)
print('wrote brand assets to', os.path.abspath(out))
