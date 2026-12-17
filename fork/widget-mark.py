"""Draw the widget and Live Activity mark (apps/mobile/assets/widget/T3Mark.svg) as "CX".

Run from the repo root: uv run -q --with fonttools python3 -I fork/widget-mark.py
T3's mark is Montserrat Bold (its T matches to 0.02 units). This draws CX in the same font, with
tracking tightened by 3 units, 104 wide, centred in the same 111 x 74 box: the widget stretches
the image to a 3:2 frame, so the box must keep that shape.
"""

import io
import urllib.request

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

URL = "https://github.com/google/fonts/raw/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf"
font = instantiateVariableFont(TTFont(io.BytesIO(urllib.request.urlopen(URL).read())), {"wght": 700})
glyphs, cmap, hmtx = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]
cap = font["OS/2"].sCapHeight
T3_SCALE = 56 / cap  # T3's cap height in the original box
TRACK, WIDTH = -3, 104

layout, x = [], 0
for ch in "CX":
    name = cmap[ord(ch)]
    layout.append((name, x))
    x += hmtx[name][0] + TRACK / T3_SCALE
bounds = BoundsPen(None)
for name, gx in layout:
    glyphs[name].draw(TransformPen(bounds, (1, 0, 0, 1, gx, 0)))
x0, _, x1, _ = bounds.bounds
k = WIDTH / (x1 - x0)
left = 7 + (111 - WIDTH) / 2 - x0 * k
baseline = 65 + cap * k / 2
pen = SVGPathPen(None, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
for name, gx in layout:
    glyphs[name].draw(TransformPen(pen, (k, 0, 0, -k, left + gx * k, baseline)))
with open("apps/mobile/assets/widget/T3Mark.svg", "w") as out:
    out.write('<svg width="111" height="74" viewBox="7 29 111 74" fill="none" xmlns="http://www.w3.org/2000/svg">\n')
    out.write(f'<path d="{pen.getCommands()}" fill="black"/>\n</svg>\n')
print("wrote apps/mobile/assets/widget/T3Mark.svg")
