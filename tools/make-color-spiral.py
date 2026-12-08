#!/usr/bin/env python3
# Recolours the official gold spiral (assets/brand/spiral-1024.png) into the colourful Feedessa mark
# (assets/brand/spiral-color-1024.png). The spiral's own light and shade are kept; only the hue changes.
# The colour follows a logarithmic-spiral coordinate (theta - 2.0*ln r) so it winds along the stroke,
# passing once through the ten category colours in order. Needs numpy + Pillow.
import os
import numpy as np
from PIL import Image

ROOT = os.path.join(os.path.dirname(__file__), '..')
SRC = os.path.join(ROOT, 'assets', 'brand', 'spiral-1024.png')
DST = os.path.join(ROOT, 'assets', 'brand', 'spiral-color-1024.png')
COLS = ['#1d5fd6', '#0a7a47', '#ff7b5c', '#8b47d6', '#f5a60b', '#0b7f8c', '#d11f68', '#8c1c26', '#2b2c93', '#a8cf3f']
M, DIRECTION, SEAM_DEG, HL = 2.0, -1, 0, 0.5
CX, CY = 505., 672.

im = np.asarray(Image.open(SRC).convert('RGB')).astype(np.float32)
H, W = im.shape[:2]
C = np.array([[int(c[i:i + 2], 16) for i in (1, 3, 5)] for c in COLS], np.float32)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
r = np.hypot(xx - CX, yy - CY) + 1e-3
th = np.arctan2(yy - CY, xx - CX)

def lum(a): return 0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2]
def srgb2lin(a):
    a = a / 255
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
def lin2srgb(a):
    a = np.clip(a, 0, 1)
    return 255 * np.where(a <= 0.0031308, a * 12.92, 1.055 * a ** (1 / 2.4) - 0.055)
def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)

Lum = lum(im)
alpha = smoothstep(6, 34, Lum)
ref = np.median(Lum[Lum > 60])
u = np.mod(DIRECTION * (th - M * np.log(r) - np.deg2rad(SEAM_DEG)), 2 * np.pi)
fg = alpha > 0.5
lo, hi = np.percentile(u[fg], 0.2), np.percentile(u[fg], 99.8)
t = np.clip((u - lo) / (hi - lo), 0, 0.99999)
col = C[np.floor(t * 10).astype(int)]
lin = srgb2lin(col) * (Lum / ref)[..., None]
hlr = smoothstep(ref * 1.15, 255, Lum)[..., None] * HL
lin = lin * (1 - hlr) + hlr
out = (lin2srgb(lin) * alpha[..., None]).clip(0, 255).astype(np.uint8)
Image.fromarray(out).save(DST, optimize=True)
print('wrote', DST)
