"""Rebuild the CX welcome art from upstream's: the launch splash and the intro's mark layer.

Run from the repo root: uv run -q --with pillow --with numpy python3 -I fork/welcome-art.py
Reads upstream/main's splash, horizon and T3 mark, erases the T3 by redrawing the dimmed horizon
under it, then draws the CX mark (apps/mobile/assets/fork/welcome-cx-mark-*-source.png, Gemini 3
Pro Image on a flat background) where the T3 was. Writes the four upstream paths in place.
"""

import io
import subprocess

import numpy as np
from PIL import Image, ImageFilter

A = "apps/mobile/assets"
# The mark layer (420 x 324) sits centred at (960, 504) on the 1920 x 1140 splash: frame 0 of
# packages/client-runtime/src/welcomeMotion.ts at 3x, where the horizon is 96 px lower.
OX, OY, HORIZON_SHIFT = 750, 342, 96


def upstream(path):
    data = subprocess.run(["git", "show", f"upstream/main:{path}"], check=True, capture_output=True)
    return Image.open(io.BytesIO(data.stdout))


def key_mark(scheme):
    g = np.asarray(Image.open(f"{A}/fork/welcome-cx-mark-{scheme}-source.png").convert("RGB")).astype(float)
    if scheme == "dark":
        a = np.clip((g.max(2) - 10) / 50, 0, 1)
        rgb = np.where(a[..., None] > 0, g / np.maximum(a, 1e-3)[..., None], 0)
    else:
        a = np.clip(((255 - g.min(2)) - 10) / 50, 0, 1)
        rgb = np.where(a[..., None] > 0, 255 - (255 - g) / np.maximum(a, 1e-3)[..., None], 255)
    rgb = np.clip(rgb, 0, 255)
    ys, xs = np.nonzero(a > 0.5)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    premultiplied = np.dstack([rgb * a[..., None], a * 255])[y0:y1, x0:x1]
    h = 214
    w = round((x1 - x0) * h / (y1 - y0))
    small = np.stack(
        [
            np.asarray(Image.fromarray(premultiplied[..., i].astype(np.float32), "F").resize((w, h), Image.LANCZOS))
            for i in range(4)
        ],
        -1,
    )
    canvas = np.zeros((324, 420, 4))
    px, py = 210 - w // 2, 167 - h // 2
    canvas[py : py + h, px : px + w] = np.clip(small, 0, 255)
    alpha = canvas[..., 3] / 255
    color = np.where(alpha[..., None] > 0, canvas[..., :3] / np.maximum(alpha, 1e-3)[..., None], 0)
    return np.dstack([np.clip(color, 0, 255), canvas[..., 3]]).round().astype(np.uint8)


for scheme, sub in (("dark", ""), ("light", "light/")):
    mark = key_mark(scheme)
    Image.fromarray(mark, "RGBA").save(f"{A}/welcome-motion/{sub}mark.png")

    splash = np.asarray(upstream(f"{A}/splash/welcome-{scheme}.png").convert("RGB")).astype(float)
    horizon = np.asarray(upstream(f"{A}/welcome-motion/{sub}horizon.jpg").convert("RGB")).astype(float)
    shifted = np.zeros_like(horizon)
    shifted[HORIZON_SHIFT:] = horizon[:-HORIZON_SHIFT]
    # Fit splash = k * horizon + b per channel on a ring around the mark, then redraw under it.
    ring = np.zeros(splash.shape[:2], bool)
    ring[250:760, 650:1270] = True
    ring[330:680, 740:1180] = False
    background = np.empty_like(splash)
    for c in range(3):
        k, b = np.polyfit(shifted[..., c][ring], splash[..., c][ring], 1)
        background[..., c] = k * shifted[..., c] + b

    old = np.zeros(splash.shape[:2], np.uint8)
    old[OY : OY + 324, OX : OX + 420] = np.asarray(upstream(f"{A}/welcome-motion/{sub}mark.png").convert("RGBA"))[..., 3]
    erase = np.asarray(Image.fromarray(old).filter(ImageFilter.MaxFilter(5))).astype(float)[..., None] / 255
    clean = splash * (1 - erase) + background * erase

    layer = np.zeros(splash.shape[:2] + (4,))
    layer[OY : OY + 324, OX : OX + 420] = mark
    alpha = layer[..., 3:] / 255
    result = clean * (1 - alpha) + layer[..., :3] * alpha
    Image.fromarray(result.round().astype(np.uint8), "RGB").save(f"{A}/splash/welcome-{scheme}.png")
    print(f"{scheme}: wrote splash and mark")
