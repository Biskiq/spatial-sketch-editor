"""Checks on the fixtures and the proposed integer partition, independent of timing."""
from math import pi
import csv
import gzip
import numpy as np
from flux import ALPHA, INDEX, FINE, R, Z, rings, CASES, solve, overlap

# Integer conservation after converting a nonnegative partition to cumulative
# cuts. The last entry is a real sink (including any off-patch power).
def partition(parts, u):
    units = 1 << 24
    p = np.asarray(parts, dtype=np.float64)
    assert p.min() >= 0 and abs(p.sum()-1) < 1e-10
    c = np.cumsum(p)
    c[-1] = 1.
    cuts = np.floor(c*units+u).astype(np.int64)
    w = np.diff(cuts, prepend=0)
    assert w.min() >= 0 and w.sum() == units
    assert np.max(abs(w/units-p)) <= 1/units+1e-10
    return w


def check_closure():
    rng = np.random.default_rng(13)
    half = 2.5*FINE
    for r in np.linspace(0., 2*half, 2001):
        frac = rings(np.array([r]), np.ones(1))
        inside = 1. if r <= half else max(0., 1-4*np.arccos(half/r)/pi)
        assert abs(frac.sum()-inside) < 1e-12 and frac.min() > -1e-12
        partition([*frac.clip(min=0).ravel(), 1-inside], rng.random())
    # Deliberately include empty, partly cut, off-page and very narrow intervals.
    for dtype in (np.float64, np.float32):
        left, right, shift = rng.uniform(-1, 1, (3, 8192, 2)).astype(dtype)
        edges = np.sort(np.r_[-1., 0., 1e-9, 1., rng.uniform(-1, 1, 61)]).astype(dtype)
        widths = overlap(left, right, shift, edges)
        clipped = np.maximum(0., np.minimum(right+shift, 1.)-np.maximum(left+shift, -1.))
        total = widths.sum(axis=2).prod(axis=1)
        assert np.max(abs(total-clipped.prod(axis=1)))/4 < 1e-5
    for k in [1, 9, 79, 65537]:
        parts = rng.random(k)**8
        partition(parts/parts.sum(), rng.random())


def check_brackets():
    # Independent dense sanity check of the fixture-specific three crossings.
    b = np.linspace(0, .999999, 8193)
    for n in INDEX:
        delta = 2*(np.arcsin(b)-np.arcsin(b/n))
        for tilt in (0, ALPHA/2, ALPHA):
            for a in np.linspace(0, pi, 9):
                vz = np.cos(tilt)*np.cos(delta)+np.sin(tilt)*np.cos(a)*np.sin(delta)
                pz = R*b*(np.sin(delta)*np.cos(tilt)-np.cos(delta)*np.sin(tilt)*np.cos(a))
                radius = np.sqrt(np.maximum(0., (R*b)**2+((Z-pz)/np.maximum(1e-12, vz))**2-Z*Z))
                for t in np.linspace(.5, 2.5*np.sqrt(2), 19):
                    assert np.count_nonzero(np.diff(radius < t*FINE)) == 3


def check_runs():
    with gzip.open('runs.csv.gz', 'rt') as f:
        data = list(csv.reader(f))[1:]
    for name, g in CASES.items():
        for area, control in [(False, False), (True, True), (True, False)]:
            def draw():
                return solve(g, 2048, np.random.default_rng(42), area, 8, control)
            assert np.array_equal(draw(), draw())
        for arm, n in [('point', 131072), ('flux', 32768), ('aim', 32768)]:
            a = np.array([[float(v) for v in row[8:] if v] for row in data
                          if row[:3] == [name, arm, str(n)]])
            assert a.shape == (48, 25 if g is None else 81)
            z = abs(a.mean(0))*np.sqrt(len(a))/a.std(0, ddof=1)
            print(name, arm, 'max |mean error| / SE', round(z.max(), 2))
            assert z.max() < 5


if __name__ == '__main__':
    check_closure()
    check_brackets()
    check_runs()
