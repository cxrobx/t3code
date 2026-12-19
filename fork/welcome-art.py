"""Draw the CX welcome art: the nebula launch splash and every layer of the welcome intro.

Run from the repo root: uv run -q --with pillow --with numpy python3 -I fork/welcome-art.py
fork/build-ios.sh runs it before each build and restores the committed images afterwards: the photo's
licence is unchecked, so it stays out of git (.git/info/exclude) and so must everything drawn from it.
Never commit this script's output. Sources:
  apps/mobile/assets/fork/welcome-nebula-source.jpg  the nebula photo (local only; a copy is in
                                                     ~/Pictures/CX/cx-nebula/nebula.jpg)
  apps/mobile/assets/fork/SpaceGrotesk-700.ttf       CX Ventures' display face (SIL OFL 1.1)
The motion is apps/mobile/src/fork/welcomeMotion.ts and the full-screen nebula behind Welcome is
apps/mobile/src/fork/WelcomeBackdrop.tsx. The splash is Welcome's frame 0, so FRAME0_RISE here and
there must agree. Writes the fourteen upstream images in place plus the fork's backdrops and scrims.
"""

import numpy as np
from PIL import Image, ImageFilter, ImageFont, ImageDraw

A = "apps/mobile/assets"
W, H = 1920, 1140  # the 640 x 380 art at 3x
# Frame 0 of welcomeMotion.ts at 3x sits 96 px low (FRAME0_RISE there).
FRAME0_RISE = 96
MARK_W, MARK_H = 420, 324
# The launch splash and Welcome's backdrop: a tall 1 x 3 image the screen covers. Cover fits its width
# to the window on any phone, so the art's 1920 x 1140 band sits at its centre, as Welcome expects.
TW, TH = 1920, 5760
BAND_TOP = (TH - H) // 2
MARK_SPLASH = (750, BAND_TOP + 246 + FRAME0_RISE)  # the mark's top-left on the splash
OUT_W, OUT_H = 1440, 4320  # written at this size: enough for the Duo's inner screen
BACKGROUND = {"dark": 0.0, "light": 1.0}


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def saturate(rgb, s):
    gray = (rgb * [0.299, 0.587, 0.114]).sum(-1, keepdims=True)
    return gray + (rgb - gray) * s


def rgba(color, alpha):
    """Straight-alpha RGBA image from float colour (0..1) and alpha (0..1)."""
    color = np.broadcast_to(np.asarray(color, float), alpha.shape + (3,))
    out = np.dstack([color, alpha[..., None]]) * 255
    return Image.fromarray(np.clip(out, 0, 255).round().astype(np.uint8), "RGBA")


def over(top_c, top_a, bottom_c, bottom_a):
    a = top_a + bottom_a * (1 - top_a)
    c = (top_c * top_a[..., None] + bottom_c * (bottom_a * (1 - top_a))[..., None]) / np.maximum(a, 1e-6)[..., None]
    return c, a


def gaussian(shape, cx, cy, sx, sy=None):
    sy = sx if sy is None else sy
    y, x = np.mgrid[: shape[0], : shape[1]] + 0.5
    return np.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2) / 2)


# The nebula fills the tall image: a 784 px wide slice of the photo around its bright core, about 2.4x,
# clear of the ragged mosaic edges. Above and below the photo it continues mirrored and fades out.
photo = Image.open(f"{A}/fork/welcome-nebula-source.jpg").convert("RGB")
CORE_X, CORE_Y, CORE_ROW, SLICE = 930, 640, 2900, 784
x0, top, bottom = CORE_X - SLICE // 2, 16, 1230  # the photo's own black border ends at 12 and starts at 1234
scale = TW / SLICE
strip = np.asarray(photo.crop((x0, top, x0 + SLICE, bottom))).astype(float) / 255
first = round(CORE_ROW - (CORE_Y - top) * scale)  # the photo's first row in the tall image
rows = strip.shape[0]
above, below = int(np.ceil(first / scale)), int(np.ceil((TH - first) / scale)) - rows
column = np.concatenate([strip[:above][::-1], strip, strip[rows - below :][::-1]])
column = Image.fromarray((column * 255).round().astype(np.uint8), "RGB")
column = np.asarray(column.resize((TW, round(column.height * scale)), Image.LANCZOS)).astype(float) / 255
start_row = round(above * scale) - first
nebula = column[start_row : start_row + TH]
shown = np.clip(saturate(nebula, 0.95) * 0.86, 0, 1)
row = np.arange(TH)[:, None, None] + 0.5
photo_end = first + rows * scale
# Full strength over the photo; the mirrored part fades out over 520 px.
fade = smoothstep(first - 520, first + 40, row) * (1 - smoothstep(photo_end - 40, photo_end + 520, row))
xs = (np.arange(TW)[None, :, None] + 0.5) / TW
sides = 1 - 0.35 * smoothstep(0.32, 0.5, np.abs(xs - 0.5))  # darkens the sides; dark only

# CX: Space Grotesk Bold, chrome tinted with the nebula's colours, the nebula faintly through it.
font = ImageFont.truetype(f"{A}/fork/SpaceGrotesk-700.ttf", 1200)
big = Image.new("L", (MARK_W * 4, MARK_H * 4), 0)
draw = ImageDraw.Draw(big)
c_box, x_box = draw.textbbox((0, 0), "C", font=font), draw.textbbox((0, 0), "X", font=font)
advance = draw.textlength("C", font=font) - 0.03 * 1200
ink_top, ink_bottom = min(c_box[1], x_box[1]), max(c_box[3], x_box[3])
scale = 214 * 4 / (ink_bottom - ink_top)
font = ImageFont.truetype(f"{A}/fork/SpaceGrotesk-700.ttf", round(1200 * scale))
c_box, x_box = draw.textbbox((0, 0), "C", font=font), draw.textbbox((0, 0), "X", font=font)
advance = draw.textlength("C", font=font) - 0.03 * font.size
left, right = c_box[0], advance + x_box[2]
top, bottom = min(c_box[1], x_box[1]), max(c_box[3], x_box[3])
ox, oy = MARK_W * 2 - (left + right) / 2, 167 * 4 - (top + bottom) / 2
draw.text((ox, oy), "C", font=font, fill=255)
draw.text((ox + advance, oy), "X", font=font, fill=255)
letters = np.asarray(big.resize((MARK_W, MARK_H), Image.LANCZOS)).astype(float) / 255

my, mx = np.mgrid[:MARK_H, :MARK_W] + 0.5
# The chrome gradient of the approved render (165deg across a 2000 x 1250 frame, letters 280 px tall).
s = 280 / 214
vx, vy = 1000 + (mx - 210) * s, 645 + (my - 167) * s
angle = np.radians(165)
dx, dy = np.sin(angle), -np.cos(angle)
length = abs(2000 * dx) + abs(1250 * dy)
p = np.clip(((vx - 1000) * dx + (vy - 625) * dy) / length + 0.5, 0, 1)
stops = [(0, "ffffff"), (0.18, "cfdcf2"), (0.34, "ffffff"), (0.52, "8f9bb0"), (0.66, "dfe6f2"), (0.84, "e6d3bd"), (1, "fff3e4")]
positions = [q for q, _ in stops]
chrome = np.dstack(
    [np.interp(p, positions, [int(h[i : i + 2], 16) / 255 for _, h in stops]) for i in (0, 2, 4)]
)
rx, ry = MARK_SPLASH
under = (shown * sides * fade)[ry : ry + MARK_H, rx : rx + MARK_W]
texture = np.clip(saturate(nebula[ry : ry + MARK_H, rx : rx + MARK_W] * 1.4, 1.2), 0, 1)
base = 0.93 * chrome + 0.07 * under
overlay = np.where(base <= 0.5, 2 * base * texture, 1 - 2 * (1 - base) * (1 - texture))
metal = 0.58 * base + 0.42 * overlay
eroded = np.asarray(Image.fromarray((letters * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(3))) / 255
rim = np.clip(letters - eroded, 0, 1)[..., None]
metal = metal * (1 - 0.35 * rim) + 0.35 * rim
shadow_src = np.zeros_like(letters)
shadow_src[2:] = letters[:-2]
shadow = np.asarray(Image.fromarray((shadow_src * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(4))) / 255 * 0.45
mark_c, mark_a = over(metal, letters, np.zeros_like(metal), shadow)
mark = rgba(mark_c, mark_a)
# On light, the shadow only greys the pale first frame, so that mark goes without it.
marks = {"dark": mark, "light": rgba(metal, letters)}

# Glow behind the mark (the orbits slot, 1920 x 810, centred 3 px above the mark's centre).
GW, GH = 1920, 810
glow_letters = np.zeros((GH, GW))
gx, gy = GW // 2 - MARK_W // 2, 408 - MARK_H // 2  # the mark's top-left in this layer
glow_letters[gy : gy + MARK_H, gx : gx + MARK_W] = letters
def blurred(sigma):
    image = Image.fromarray((glow_letters * 255).round().astype(np.uint8), "L")
    return np.asarray(image.filter(ImageFilter.GaussianBlur(sigma))).astype(float) / 255
warm_c, warm_a = np.array([1.0, 0.78, 0.59]), np.clip(blurred(84) * 0.9, 0, 1) * 0.18 / 0.9
cool_c, cool_a = np.array([0.67, 0.78, 1.0]), np.clip(blurred(29) * 1.6, 0, 1) * 0.35
wide_a = gaussian((GH, GW), GW / 2, 405, 330, 170) * 0.22
glow_c, glow_a = over(np.broadcast_to(cool_c, (GH, GW, 3)), cool_a, np.broadcast_to(warm_c, (GH, GW, 3)), warm_a)
glow_c, glow_a = over(glow_c, glow_a, np.broadcast_to([0.62, 0.74, 1.0], (GH, GW, 3)), wide_a)
glow = rgba(glow_c, glow_a)

# A star glint (192 x 192), its spike (240 x 12) and a shooting star (384 x 132).
core = gaussian((192, 192), 96, 96, 5)
halo = gaussian((192, 192), 96, 96, 24) * 0.55
glint_c, glint_a = over(np.ones((192, 192, 3)), core, np.broadcast_to([0.75, 0.84, 1.0], (192, 192, 3)), halo)
glint = rgba(glint_c, glint_a)
ty, tx = np.mgrid[:12, :240] + 0.5
spike = rgba([0.88, 0.92, 1.0], np.exp(-(((ty - 6) / 1.6) ** 2) / 2) * (1 - np.abs(tx - 120) / 120) ** 2.2)
sy_, sx_ = np.mgrid[:132, :384] + 0.5
along = np.clip((sx_ - 20) / 310, 0, 1)
tail = np.where(sx_ <= 330, along**1.8 * np.exp(-(((sy_ - 66) / (1 + 2.5 * along)) ** 2) / 2), 0)
head = gaussian((132, 384), 330, 66, 5)
head_glow = gaussian((132, 384), 330, 66, 15) * 0.5
meteor_c, meteor_a = over(np.ones((132, 384, 3)), head, np.broadcast_to([0.82, 0.88, 1.0], (132, 384, 3)), np.maximum(tail, head_glow))
meteor = rgba(meteor_c, meteor_a)

# The fade that rises under Welcome's buttons, stretched over the screen (8 x 512, fill).
t = (np.arange(512)[:, None] + 0.5) / 512 * np.ones((1, 8))
scrim_alpha = 0.86 * smoothstep(0.40, 0.54, t) + 0.1 * smoothstep(0.54, 0.75, t)

for scheme, sub in (("dark", ""), ("light", "light/")):
    bg = BACKGROUND[scheme]
    art = shown * sides if scheme == "dark" else shown
    backdrop = art * fade + bg * (1 - fade)
    mark = marks[scheme]
    tall = Image.fromarray((backdrop * 255).round().astype(np.uint8), "RGB")
    tall.resize((OUT_W, OUT_H), Image.LANCZOS).save(f"{A}/fork/welcome-backdrop-{scheme}.jpg", quality=88)
    rgba([bg] * 3, scrim_alpha).save(f"{A}/fork/welcome-scrim-{scheme}.png")
    # The band's own nebula slot is unused (welcomeMotion.ts hides it): a tiny plain image.
    Image.new("RGB", (64, 38), (round(bg * 255),) * 3).save(f"{A}/welcome-motion/{sub}horizon.jpg")
    mark.save(f"{A}/welcome-motion/{sub}mark.png")
    glow.save(f"{A}/welcome-motion/{sub}orbits.png")
    glint.save(f"{A}/welcome-motion/{sub}light.png")
    spike.save(f"{A}/welcome-motion/{sub}trail.png")
    meteor.save(f"{A}/welcome-motion/{sub}spark.png")

    # The launch splash: the backdrop at full strength with CX where Welcome's frame 0 draws it.
    tall.paste(mark, MARK_SPLASH, mark)
    tall.resize((OUT_W, OUT_H), Image.LANCZOS).save(f"{A}/splash/welcome-{scheme}.png", optimize=True)
    print(f"{scheme}: wrote the splash, the backdrop and the intro layers")
