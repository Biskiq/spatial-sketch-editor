"""The synthetic World: one lamp, a floor of 8 x 8 m, and its exact light.

Light reaches the floor in three ways: a smooth background (60 % of the power), a fold caustic from a
lens (30 %), and rare paths with heavy-tailed weights (10 %). Square plates throw shadows on all three.
At x = 6 m a second surface begins, where the background is 0.35 times as bright.

A path is a pure function of (seed, stream, replicate, index) and of the scene. Nothing else.
"""
import itertools
import numpy as np

SIDE, DEPTH = 8, 8                 # pages of 1 m; the finest cell is 2^-8 m = 3.9 mm
LAMP, LENS_Z = (4.0, 4.0, 3.0), 1.0
SEAM, DIM = 6.0, 0.35
P_CAUSTIC, P_TAIL = 0.25, 2.0 ** -12
FLUX = (0.6, 0.3, 0.1)
LENGTH, SAG, WIDTH, BLUR = 1.6, 0.35, 0.8, 0.012
TAIL_BOX = (5.3, 1.2, 6.9, 2.4)
ALPHA, SPAN = 1.5, 64.0            # Pareto weights, cut off at 64 times the least
_mean = ALPHA / (ALPHA - 1) * (1 - SPAN ** (1 - ALPHA)) / (1 - SPAN ** -ALPHA)
TAIL_LEAST = FLUX[2] / P_TAIL / _mean
W_MAX = TAIL_LEAST * SPAN          # no path can weigh more: known before any path is traced
UNIT = 2.0 ** 31 / W_MAX           # integers per unit of weight

# A scene is (lens_x, lens_y, strength, plates); a plate is (x, y, half side, height).
START = (2.6, 4.7, 1.0, ((5.4, 5.6, 0.3, 1.5), (2.75, 4.35, 0.12, 1.2)))


def uniform(seed, stream, name, dim):
    """splitmix64 of the path's name: the same number wherever and whenever it is asked for."""
    with np.errstate(over='ignore'):
        z = (np.uint64(seed) * np.uint64(0x9E3779B97F4A7C15) + np.uint64(stream) * np.uint64(0xD1B54A32D192ED03)
             + name.astype(np.uint64) * np.uint64(0x2545F4914F6CDD1D) + np.uint64(dim + 1) * np.uint64(0xBF58476D1CE4E5B9))
        for shift, mul in ((30, 0xBF58476D1CE4E5B9), (27, 0x94D049BB133111EB)):
            z = (z ^ (z >> np.uint64(shift))) * np.uint64(mul)
        z = z ^ (z >> np.uint64(31))
    return (z >> np.uint64(11)).astype(np.float64) * 2.0 ** -53


def _ramp(u, slope, lo, hi):
    """Inverse CDF of 1 + slope * (v/4 - 1) on [lo, hi]."""
    a, b = 1 - slope, slope / 8
    cum = lambda v: a * v + b * v * v
    c = cum(lo) + u * (cum(hi) - cum(lo))
    return (-a + np.sqrt(a * a + 4 * b * c)) / (2 * b)


def _mass(slope, lo, hi):
    return (1 - slope) * (hi - lo) + slope / 8 * (hi * hi - lo * lo)


def spread_bits(v):
    v = v.astype(np.uint64)
    for s, m in ((16, 0x0000FFFF0000FFFF), (8, 0x00FF00FF00FF00FF), (4, 0x0F0F0F0F0F0F0F0F),
                 (2, 0x3333333333333333), (1, 0x5555555555555555)):
        v = (v | (v << np.uint64(s))) & np.uint64(m)
    return v


def morton(ix, iy):
    return (spread_bits(ix) | (spread_bits(iy) << np.uint64(1))).astype(np.int64)


def trace(seed, stream, name, scene):
    """Paths by name -> (note, key, weight). The note is where the first leg ends: x, y, height."""
    lens_x, lens_y, _, plates = scene
    u = [uniform(seed, stream, name, d) for d in range(6)]
    kind = np.where(u[0] < P_TAIL, 2, np.where(u[0] < P_TAIL + P_CAUSTIC, 1, 0))
    left = _mass(0.5, 0, SEAM)
    share = left / (left + DIM * _mass(0.5, SEAM, SIDE))
    bx = np.where(u[1] < share, _ramp(np.minimum(u[1] / share, 1), 0.5, 0, SEAM),
                  _ramp(np.clip((u[1] - share) / (1 - share), 0, 1), 0.5, SEAM, SIDE))
    by = _ramp(u[2], -0.4, 0, SIDE)
    s, t = u[1], u[2]
    cx = lens_x + LENGTH * (s - 0.5)
    cy = lens_y + SAG * (2 * s - 1) ** 2 + WIDTH * t * t + BLUR * (u[3] - 0.5)
    tx = TAIL_BOX[0] + (TAIL_BOX[2] - TAIL_BOX[0]) * u[3]
    ty = TAIL_BOX[1] + (TAIL_BOX[3] - TAIL_BOX[1]) * u[4]
    x, y = np.choose(kind, (bx, cx, tx)), np.choose(kind, (by, cy, ty))
    note = np.stack([np.choose(kind, (bx, lens_x - 0.2 + 0.4 * s, 6.2 + 0.3 * u[1])),
                     np.choose(kind, (by, lens_y - 0.5 + 0.3 * t, 2.0 + 0.3 * u[2])),
                     np.where(kind == 0, 0.0, LENS_Z)])
    heavy = TAIL_LEAST * (1 - u[5] * (1 - SPAN ** -ALPHA)) ** (-1 / ALPHA)
    w = np.choose(kind, (FLUX[0] / (1 - P_CAUSTIC - P_TAIL), FLUX[1] / P_CAUSTIC, heavy))
    # Rounded by the path's own random number: unbiased, and the same after every repair.
    weight = np.floor(w * UNIT + uniform(seed, stream, name, 9)).astype(np.int64)
    alive = ~shaded(note, plates)
    n = SIDE << DEPTH
    ix, iy = (np.clip((v * (1 << DEPTH)).astype(np.int64), 0, n - 1) for v in (x, y))
    return note, np.where(alive, morton(ix, iy), -1), np.where(alive, weight, 0), kind


def shaded(note, plates, margin=0.0):
    """Does the first leg, lamp to note, cross a plate?"""
    hit = np.zeros(note.shape[1], bool)
    for px, py, half, h in plates:
        k = (LAMP[2] - h) / (LAMP[2] - note[2])
        hit |= ((np.abs(LAMP[0] + (note[0] - LAMP[0]) * k - px) <= half + margin)
                & (np.abs(LAMP[1] + (note[1] - LAMP[1]) * k - py) <= half + margin))
    return hit


def _shadow(plate, height):
    px, py, half, h = plate
    k = (LAMP[2] - height) / (LAMP[2] - h)
    return (LAMP[0] + (px - half - LAMP[0]) * k, LAMP[1] + (py - half - LAMP[1]) * k,
            LAMP[0] + (px + half - LAMP[0]) * k, LAMP[1] + (py + half - LAMP[1]) * k)


def _meet(rects, box):
    r = np.array([box, *rects])
    return (r[:, 0].max(), r[:, 1].max(), r[:, 2].min(), r[:, 3].min())


def truth(scene):
    """Exact power of every cell, per level, in Morton order. Plates by inclusion and exclusion."""
    lens_x, lens_y, _, plates = scene
    n = SIDE << DEPTH
    edge = np.arange(n + 1) / (1 << DEPTH)
    total = np.zeros((n, n))                    # [iy, ix]
    x_mass = lambda lo, hi: _mass(0.5, lo, hi)
    x_all = x_mass(0, SEAM) + DIM * x_mass(SEAM, SIDE)
    y_all = _mass(-0.4, 0, SIDE)
    fine = 8                                    # columns are averaged over 8 places in x
    sx = ((np.arange(n * fine) + 0.5) / (fine << DEPTH) - lens_x) / LENGTH + 0.5
    inside = (sx >= 0) & (sx <= 1)

    def sqrt_integral(z, ta, tb):               # integral of clamp(sqrt(z / W), ta, tb) - ta
        lo, hi = WIDTH * ta * ta, WIDTH * tb * tb
        c = np.clip(z, lo, hi)
        return (2 / 3 * (c ** 1.5 - lo ** 1.5) / WIDTH ** 0.5 - ta * (c - lo)) + (tb - ta) * np.maximum(z - hi, 0)

    for k in range(len(plates) + 1):
        for some in itertools.combinations(plates, k):
            sign = (-1) ** k
            x0, y0, x1, y1 = _meet([_shadow(p, 0.0) for p in some], (0, 0, SIDE, SIDE))
            if x1 > x0 and y1 > y0:
                a, b = np.clip(edge[:-1], x0, x1), np.clip(edge[1:], x0, x1)
                px = x_mass(np.minimum(a, SEAM), np.minimum(b, SEAM)) + DIM * x_mass(np.maximum(a, SEAM), np.maximum(b, SEAM))
                py = _mass(-0.4, np.clip(edge[:-1], y0, y1), np.clip(edge[1:], y0, y1))
                total += sign * FLUX[0] * np.outer(py / y_all, px / x_all)
            g = [_shadow(p, LENS_Z) for p in some]
            s0, t0, s1, t1 = _meet([((r[0] - lens_x + 0.2) / 0.4, (r[1] - lens_y + 0.5) / 0.3,
                                     (r[2] - lens_x + 0.2) / 0.4, (r[3] - lens_y + 0.5) / 0.3) for r in g], (0, 0, 1, 1))
            if s1 > s0 and t1 > t0:
                cols = np.flatnonzero(inside & (sx >= s0) & (sx <= s1))
                c = lens_y + SAG * (2 * sx[cols] - 1) ** 2
                for part in np.array_split(np.arange(len(cols)), max(1, len(cols) // 256)):
                    z = edge[:, None] - c[None, part]
                    h = (sqrt_integral(z + BLUR / 2, t0, t1) - sqrt_integral(z - BLUR / 2, t0, t1)) / BLUR
                    np.add.at(total.T, cols[part] // fine,
                              sign * FLUX[1] * np.diff(h, axis=0).T / (LENGTH * (fine << DEPTH)))
            a0, b0, a1, b1 = _meet([((r[0] - 6.2) / 0.3, (r[1] - 2.0) / 0.3, (r[2] - 6.2) / 0.3, (r[3] - 2.0) / 0.3)
                                    for r in g], (0, 0, 1, 1))
            if a1 > a0 and b1 > b0:
                ox = np.maximum(0, np.minimum(edge[1:], TAIL_BOX[2]) - np.maximum(edge[:-1], TAIL_BOX[0]))
                oy = np.maximum(0, np.minimum(edge[1:], TAIL_BOX[3]) - np.maximum(edge[:-1], TAIL_BOX[1]))
                total += sign * FLUX[2] * (a1 - a0) * (b1 - b0) * np.outer(oy / oy.sum(), ox / ox.sum())
    iy, ix = np.divmod(np.arange(n * n), n)
    flat = np.empty(n * n)
    flat[morton(ix, iy)] = np.maximum(total, 0).ravel()
    levels = [flat]
    while len(levels) <= DEPTH:
        levels.append(levels[-1].reshape(-1, 4).sum(1))
    return levels[::-1]                         # levels[0] are pages, levels[DEPTH] the finest cells
