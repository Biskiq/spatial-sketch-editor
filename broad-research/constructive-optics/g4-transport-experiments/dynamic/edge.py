"""Manufactured projected circular emitter. Exact pixel area, arbitrary edge orientation.
On a receiver square [0,1]^2 let s=0.8x+0.6y. Transmit iff s+wU lies
between the two projected edges. U is the x coordinate of a uniform unit disk.
A second interval (blocked in the same projection) is subtracted. Constant
throughput only. Moving edges, no special axis alignment, no fitted image.
"""

import numpy as np
from scipy.integrate import quad
from scipy.ndimage import uniform_filter

N = 128
w = 0.013
a, b = 0.8, 0.6
h = 1 / N
rng = np.random.default_rng(647)
x, y = np.indices((N, N))
s = (a * x + b * y) * h


# H(z) = E[positive_part(z-U)^2]/2. Double difference integrates the disk CDF.
def H(z):
    v = np.clip(z, -1, 1)
    t = np.sqrt(1 - v * v)
    f = 0.5 + (np.arcsin(v) + v * t) / np.pi
    m1 = -2 * t**3 / (3 * np.pi)
    m2 = (np.arcsin(v) + np.pi / 2 - v * (1 - 2 * v * v) * t) / (4 * np.pi)
    return 0.5 * (z * z * f - 2 * z * m1 + m2)


def edge(z):
    r = z / w
    u, v = a * h / w, b * h / w
    return (H(r + u + v) - H(r + u) - H(r + v) + H(r)) / (u * v)


def ref(z):
    def at(u):
        q = z - w * u
        return sum(
            sign * max(q + k, 0) ** 2
            for k, sign in [(0, 1), (a * h, -1), (b * h, -1), ((a + b) * h, 1)]
        ) / (2 * a * b * h * h)

    return quad(
        lambda u: at(u) * 2 / np.pi * np.sqrt(1 - u * u),
        -1,
        1,
        points=[(z + k) / w for k in (0, a * h, b * h, (a + b) * h)],
        epsabs=1e-12,
        epsrel=1e-12,
    )[0]


err = max(abs(ref(z) - edge(z)) for z in np.linspace(-w - (a + b) * h, w, 97))
print("single edge max vs integrated conditional area", err)
assert err < 1e-10


def field(edges):
    return sum(sign * edge(s - z) for z, sign in zip(edges, [1, -1, 1, -1]))


# Split a square only when its entire footprint cannot be classified.
def tree(edges):
    out = np.empty_like(s)
    leaves = partial = 0

    def visit(i, j, length):
        nonlocal leaves, partial
        lo = s[i, j] - w
        hi = s[i, j] + (a + b) * length * h + w
        mixed = any(lo < e < hi for e in edges)
        if mixed and length > 1:
            m = length // 2
            for dx in (0, m):
                for dy in (0, m):
                    visit(i + dx, j + dy, m)
        else:
            leaves += 1
            if mixed:
                partial += 1
                # The vectorized caller fills just these leaves below.
                out[i, j] = np.nan
            else:
                out[i : i + length, j : j + length] = sum(e <= lo for e in edges) % 2

    visit(0, 0, N)
    mask = np.isnan(out)
    out[mask] = sum(sign * edge(s[mask] - z) for z, sign in zip(edges, [1, -1, 1, -1]))
    return out, leaves, partial


def sampled(edges, mask, count):
    # Independent samples of both the footprint and the disk only where mixed.
    q = s[mask, None] + h * (
        a * rng.random((mask.sum(), count)) + b * rng.random((mask.sum(), count))
    )
    q += w * np.sqrt(rng.random(q.shape)) * np.cos(2 * np.pi * rng.random(q.shape))
    lo, l, r, hi = edges
    return (((q > lo) & (q < l)) | ((q > r) & (q < hi))).mean(axis=1)


previous = None
stats = []
for t in np.arange(48) / 48:
    p = 0.04 * np.sin(t * 2 * np.pi)
    d = 0.08 * np.cos(t * 2 * np.pi)
    edges = (0.24 + p, 0.63 + d, 0.69 + d, 1.12 + p)
    exact = field(edges)
    adaptive, stored, partial = tree(edges)
    assert np.max(abs(exact - adaptive)) < 2e-10
    mixed = (adaptive > 1e-9) & (adaptive < 1 - 1e-9)
    mc = sampled(edges, mixed, 128)
    blur = uniform_filter(adaptive, size=3)
    if previous is not None:
        stats.append(
            [
                stored,
                partial,
                (abs(adaptive - previous) > 1e-9).sum(),
                np.mean((mc - adaptive[mixed]) ** 2) ** 0.5,
                np.max(abs(blur - adaptive)),
            ]
        )
    previous = adaptive
print(
    "cells",
    N * N,
    "47 updates | tree leaves, integrated leaves, changed cells, 128 iid mixed-cell RMS, 3x3 mean max error",
)
for f in (np.mean, np.max):
    print(f.__name__, *["%.7g" % x for x in f(stats, axis=0)])
