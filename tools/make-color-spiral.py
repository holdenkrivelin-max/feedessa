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
col_lin = srgb2lin(C[np.floor(t * 10).astype(int)])
# Seamless wrap: across the seam, blend the last colour (lime) back into the first (sapphire) along a
# hue path in OKLCh (through teal), so there is no hard diagonal where the colour run starts over.
BLEND = 0.08  # half-width of the blend zone, as a fraction of the colour run

def _oklab(rgb):
    l = srgb2lin(np.asarray(rgb, np.float32))
    m1 = np.array([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]])
    m2 = np.array([[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]])
    return m2 @ np.cbrt(m1 @ l)

def _oklab_inv(lab):
    m1i = np.array([[1, 0.3963377774, 0.2158037573], [1, -0.1055613458, -0.0638541728], [1, -0.0894841775, -1.2914855480]])
    m2i = np.array([[4.0767416621, -3.3077115913, 0.2309699292], [-1.2684380046, 2.6097574011, -0.3413193965], [-0.0041960863, -0.7034186147, 1.7076147010]])
    return lin2srgb(m2i @ (m1i @ lab) ** 3)

_a, _b = _oklab(C[9]), _oklab(C[0])  # lime -> sapphire
_la, _ca, _ha = _a[0], np.hypot(_a[1], _a[2]), np.arctan2(_a[2], _a[1])
_lb, _cb, _hb = _b[0], np.hypot(_b[1], _b[2]), np.arctan2(_b[2], _b[1])
_dh = (_hb - _ha + np.pi) % (2 * np.pi) - np.pi
_n = 256
_s = np.linspace(0, 1, _n)
_L, _c, _h = _la + (_lb - _la) * _s, _ca + (_cb - _ca) * _s, _ha + _dh * _s
_lut = np.stack([_oklab_inv(np.array([_L[i], _c[i] * np.cos(_h[i]), _c[i] * np.sin(_h[i])])) for i in range(_n)])
# position along the blend: 0 = lime side edge, 0.5 = seam, 1 = sapphire side edge
_ds = np.where(t >= 0.5, 0.5 - (1 - t) / (2 * BLEND), 0.5 + t / (2 * BLEND))
_idx = np.clip((np.clip(_ds, 0, 1) * (_n - 1)).astype(int), 0, _n - 1)
_in = (np.minimum(t, 1 - t) < BLEND)[..., None]
col_lin = np.where(_in, srgb2lin(_lut[_idx]), col_lin)
lin = col_lin * (Lum / ref)[..., None]
hlr = smoothstep(ref * 1.15, 255, Lum)[..., None] * HL
lin = lin * (1 - hlr) + hlr
out = (lin2srgb(lin) * alpha[..., None]).clip(0, 255).astype(np.uint8)
Image.fromarray(out).save(DST, optimize=True)
print('wrote', DST)
