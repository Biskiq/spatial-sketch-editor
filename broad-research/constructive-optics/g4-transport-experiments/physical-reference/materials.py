"""The frozen material and lamp numbers, worked out again without the product's code: `python3 materials.py`.

Reads the finishes that the fixtures name, the catalogue's constants (typed here by hand from
`content/materials.ts` and `exhibition.ts`), the texture files themselves, and a GGX lobe summed here. Says how far each
number of `inputs/<room>.txt` is from that. It checks the numbers; it does not say that one mean may stand
for a texture. Exits with 1 if a number is off by more than its bound.
"""
import math, os, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
TEXTURES = os.path.join(HERE, '../../../../apps/editor/static/textures')
linear = lambda v: np.where(v <= .04045, v / 12.92, ((v + .055) / 1.055) ** 2.4)
hexed = lambda h: linear(np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)]) / 255)


def image(path, colour):
    a = np.asarray(Image.open(os.path.join(TEXTURES, path)).convert('RGB')) / 255
    return (linear(a) if colour else a).mean((0, 1))


def lobe(alpha, f0, n=40):
    """Mean over a matte sky of what a GGX coat throws back: once, and with the later bounces between facets."""
    c = (np.arange(n) + .5) / n
    u, p = np.meshgrid((np.arange(400) + .5) / 400, 2 * np.pi * (np.arange(128) + .5) / 128, indexing='ij')
    h = np.sqrt((1 - u) / (1 + (alpha ** 2 - 1) * u))
    sh = np.sqrt(1 - h * h)
    tail = lambda x: np.sqrt(alpha ** 2 + (1 - alpha ** 2) * x * x)
    all_, part = np.zeros(n), np.zeros(n)
    for k, o in enumerate(c):
        oh = np.sqrt(1 - o * o) * sh * np.cos(p) + o * h
        i = 2 * oh * h - o
        ok = (oh > 0) & (i > 0)
        w = np.where(ok, 4 * i * np.abs(oh) / h * .5 / (o * tail(np.maximum(i, 1e-9)) + np.maximum(i, 1e-9) * tail(o)), 0)
        all_[k] = w.mean(); part[k] = (w * np.clip(1 - oh, 0, 1) ** 5).mean()
    out = []
    for f in np.atleast_1d(f0):
        single = f * all_ + (1 - f) * part
        mean = f + (1 - f) / 21
        lost = 1 - all_
        out.append(((single + single * mean / (1 - mean * lost) * lost) * 2 * c).mean())
    return np.array(out)


# finish: colour, albedo texture, roughness factor, roughness texture (green channel), metalness
FINISH = {
    'plaster-warm': ('#c4b4a0', 'plaster-warm/map.png', .92, 'plaster-warm/roughness.png', .02),
    'marble-light': ('#e8e4dc', None, .35, None, .08),
    'stone-travertine': ('#ffffff', 'stone-travertine/color.webp', 1, 'stone-travertine/orm.webp', 0),
    'wood-walnut-veneer': ('#7a6e63', 'wood-walnut-veneer/color.webp', 1, 'wood-walnut-veneer/orm.webp', 0),
    'wall': ('#f1e6cf', None, .92, None, .02),
    'lid': ('#111018', None, .92, None, .02),
    'ground': ('#a6a6ad', None, .9, None, 0),
    'mirror': ('#9a9894', None, .03, None, 1),
    'brass': ('#a37f3d', None, .05, None, 1),
    'timber': ('#f4f1ea',), 'mat': ('#f6f3ec',),  # matte display materials without a coat
}
GLASS = {'orb': (1.52, 0, .02), 'block': (1.49, .008, .03)}  # index, Cauchy term, roughness
USED = {
    'gallery': {'region/gallery-ground-floor/1': 'ground', 'region/gallery-ground-floor/3': 'wood-walnut-veneer', 'region/gallery-ground-floor/5': 'stone-travertine',
                'region/gallery-ground-floor/': 'marble-light', 'lid/': 'lid', 'wall/': 'wall', 'scene-entity/plinth-mirror': 'stone-travertine', 'scene-entity/plinth-brass': 'stone-travertine',
                'scene-entity/plinth-': 'plaster-warm', 'scene-entity/gallery-bench': 'wood-walnut-veneer', 'scene-entity/exhibit-mirror': 'mirror', 'scene-entity/exhibit-brass': 'brass',
                'scene-entity/exhibit-glass-orb': 'orb', 'scene-entity/exhibit-glass-block': 'block'},
    'hall': {'region/hall-ground-floor/1': 'ground', 'region/hall-ground-floor/': 'marble-light', 'region/hall-upper': 'stone-travertine', 'wall/': 'wall', 'scene-entity/hall-column': 'stone-travertine',
             'scene-entity/hall-plinth': 'stone-travertine', 'scene-entity/hall-orb': 'orb', 'scene-entity/hall-amber': 'block', 'scene-entity/hall-mirror': 'mirror', 'scene-entity/hall-brass': 'brass'},
}
# lamp: colour, candela, range, whether glass, metal and furniture throw its shadow
LAMPS = {'gallery-light-': ('#ffd9a8', 160, 10, 0), 'hall-lamp-': ('#ffd9a8', 300, 16, 0), 'hall-west-fixture': ('#ffd9a8', 160, 12, 1)}


def expect(name):
    """matte part, reflectance head-on, the roughness that is frozen (the factor), metalness, the mean roughness that is drawn"""
    if name in GLASS:
        a, b, r = GLASS[name]
        n = a + b / .5893 ** 2
        return np.zeros(3), np.full(3, ((n - 1) / (n + 1)) ** 2), r, 0, r
    colour, *rest = FINISH[name]
    base = hexed(colour)
    if not rest: return base, np.zeros(3), 1, 0, 1
    albedo, rough, rmap, metal = rest
    f0 = .04 * (1 - metal) + base * metal
    mean = rough * (image(rmap, False)[1] if rmap else 1)
    base = base * (image(albedo, True) if albedo else 1)
    return base * (1 - metal) * (1 - lobe(max(mean, .0525) ** 2, f0)), f0, rough, metal, mean


def main():
    bad = 0
    for room, used in USED.items():
        print(room)
        for line in open(f'{HERE}/inputs/{room}.txt'):
            q = line.split()
            if q[0] == 'point':
                colour, candela, far, shadow = next(v for k, v in LAMPS.items() if q[1].startswith(k))
                off = max(abs(np.array(q[5:8], float) / (hexed(colour) * candela) - 1))
                ok = off < 1e-3 and float(q[8]) == far and int(q[9]) == shadow
                bad += not ok
                print(f"  {q[1]:34} {'as authored' if ok else 'OFF'}, shadow of things {'on' if shadow else 'off'}")
            if q[0] == 'sheet':
                off = max(abs(np.array(q[1:4], float) - hexed('#a9d6ea')))
                bad += off > 1e-3
                print(f'  sheet colour within {off:.1e}')
            if q[0] != 'material': continue
            rho, f0, rough, metal = np.array(q[2:5], float), np.array(q[5:8], float), float(q[8]), float(q[9])
            name = next((v for k, v in used.items() if q[11].startswith(k)), None)
            if 'artwork' in q[11]: name = {'0b81018f': 'timber', '41e3edd2': 'mat'}.get(q[1])
            if name is None:
                print(f'  {q[11][:34]:34} not checked: ' + ('the picture, a mean of its image' if 'artwork' in q[11] else 'pane, by its sheet colour'))
                continue
            a, f, r, m, drawn = expect(name)
            one, two = max(abs(rho - a)), max(abs(f0 - f))
            ok = one < .005 and two < 5e-4 and rough == r and metal == m
            bad += not ok
            print(f"  {q[11][:34]:34} {name:18} {'as authored' if ok else 'OFF'}: matte within {one:.4f}, head-on {two:.5f}" + (f'; gloss frozen at roughness {rough:g}, the texture means {drawn:.3f}' if abs(drawn - rough) > .02 else ''))
    return int(bad > 0)


if __name__ == '__main__': sys.exit(main())
