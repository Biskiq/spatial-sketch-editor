"""Offline Lantern glass merge for the D8c requalification (Pillow; not a repo dependency).

    python3 -I merge-glass.py <work-dir>

Reads `lantern_glass_diff.jpg` and `lantern_glass_alpha.jpg` (written by
`derive-variants.mjs extract`) and writes the three base-colour RGBA textures
that `derive-variants.mjs build` embeds:

- `lantern_glass_rgba.png`        alpha = glass_alpha bytes (Stage C finalist `alpha`)
- `lantern_glass_rgba_inv.png`    alpha = 255 − glass_alpha (sensitivity `alphainv`)
- `lantern_glass_rgba_graph.png`  alpha = 1 − T, the source Blender graph's coverage:
  T = Invert(fac 0.5417) of glass_alpha decoded sRGB→linear = 0.5417 + (1 − 2·0.5417)·a_lin
"""
import sys
from pathlib import Path
from PIL import Image, ImageOps

work = Path(sys.argv[1])
diff = Image.open(work / 'lantern_glass_diff.jpg').convert('RGB')
alpha = Image.open(work / 'lantern_glass_alpha.jpg').convert('L')
FAC = 0.5416666269302368


def linear(v):
    c = v / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


for name, mask in (
    ('lantern_glass_rgba.png', alpha),
    ('lantern_glass_rgba_inv.png', ImageOps.invert(alpha)),
    ('lantern_glass_rgba_graph.png', alpha.point([round(255 * (1 - (FAC + linear(v) * (1 - 2 * FAC)))) for v in range(256)])),
):
    out = diff.copy()
    out.putalpha(mask)
    out.save(work / name)
    print(name)
