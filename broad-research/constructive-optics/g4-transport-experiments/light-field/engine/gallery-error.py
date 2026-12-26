"""The rules on the real gallery: paths of the engine, scored against six other sets of 131,072 paths a source.

For light x and an independent, unbiased reference R the squared error is  int x^2 - 2 int x R + int f^2  on average, whatever the
noise of R; the last term comes from two halves of R. Only pages of 1 m that a surface fills are scored: 65 % of the area.
  python3 gallery-error.py <folder with mesh.json and g0..g7.json>
"""
import collections
import json
import os
import sys
from multiprocessing import Pool
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import lightfield as lf
import rivals as rv
import scene as s

RAW, D, RUNS, N = sys.argv[1], s.DEPTH, 8, 131072
rv.SIDE, rv.SEAM = 128, 1e6                                  # pages of all surfaces on one map, a gap between surfaces
SOURCES = ('west', 'centre', 'east', 'sky', 'sky-ground')    # hardly any path of the headless sun lands


def whole_pages():
    b, area = 0.125, collections.defaultdict(float)
    for _, chart, u0, v0, u1, v1, covered, _ in json.load(open(f'{RAW}/mesh.json')):
        share = covered / ((u1 - u0) * (v1 - v0))
        for i in range(int(np.floor(u0 / b + 1e-9)), int(np.ceil(u1 / b - 1e-9))):
            for j in range(int(np.floor(v0 / b + 1e-9)), int(np.ceil(v1 / b - 1e-9))):
                w, h = min(u1, (i + 1) * b) - max(u0, i * b), min(v1, (j + 1) * b) - max(v0, j * b)
                area[chart, i, j] += max(w, 0) * max(h, 0) * share
    full = collections.Counter((c, i // 8, j // 8) for (c, i, j), a in area.items() if a > 0.999 * b * b)
    pages = [p for p, n in full.items() if n == 64]
    spot, x, y, high = {}, 0, 0, 0
    for chart in sorted({p[0] for p in pages}):
        mine = np.array([p[1:] for p in pages if p[0] == chart])
        low, size = mine.min(0), np.ptp(mine, axis=0) + 2
        if x + size[0] > rv.SIDE:
            x, y, high = 0, y + high, 0
        assert y + size[1] <= rv.SIDE
        for i, j in mine:
            spot[chart, int(i), int(j)] = (x + int(i - low[0]), y + int(j - low[1]))
        x, high = x + size[0], max(high, size[1])
    return spot


def load(run):
    out = {}
    for source, rows in json.load(open(f'{RAW}/g{run}.json')).items():
        if source not in SOURCES:
            continue
        keys, w, rep, odd, path = [], [], [], [], []
        for root, chart, _, u, v, weight in rows:
            at = SPOT.get((chart, int(np.floor(u)), int(np.floor(v))))
            if at is None:
                continue
            _, r, ordinal = root.split(':')
            keys.append((at[0] + u - np.floor(u), at[1] + v - np.floor(v)))
            w.append(weight), rep.append(int(r)), odd.append(int(ordinal) & 1), path.append(int(r) * N + int(ordinal))
        xy = np.floor(np.array(keys) * 2 ** D).astype(np.int64)
        out[source] = s.morton(xy[:, 0], xy[:, 1]), np.array(w), np.array(rep), np.array(odd), np.array(path)
    return out


SPOT = whole_pages()
PAGES = np.sort(s.morton(*np.array(list(SPOT.values())).T))
CELLS = (PAGES[:, None] * 64 + np.arange(64)).ravel()


def score(level, code, x, ref):
    """x: light of the leaves. ref: deposits of the six sets that neither chose nor made x."""
    total = np.zeros(len(code))
    for l in range(D + 1):
        m = level == l
        total[m] = ref.block(l, code[m])[0][0]
    return (x * x * 4.0 ** -level).sum() - 2 * (x * total).sum() / (6 * N)


def power(data, source, unit, level):
    """Integral of the squared light averaged over blocks of one level, from all pairs of different sets. Unbiased."""
    at = [d[source][0] >> (2 * (D - level)) for d in data]
    codes = np.unique(np.concatenate(at))
    m = np.array([np.bincount(np.searchsorted(codes, a), d[source][1] * unit, len(codes)) for a, d in zip(at, data)]) / N
    pairs = lambda k: ((k.sum(0) ** 2).sum() - (k ** 2).sum()) * 4.0 ** level / (len(k) * (len(k) - 1))
    part = np.array([pairs(np.delete(m, r, 0)) for r in range(len(m))])
    return pairs(m), np.sqrt((len(m) - 1) / len(m) * ((part - part.mean()) ** 2).sum())


def one(run):
    data = [load(r) for r in range(RUNS)]
    rows, scales = {}, {}
    for source in SOURCES:
        unit = 2.0 ** 31 / max(np.bincount(np.unique(d[source][4], return_inverse=True)[1], d[source][1]).max() for d in data)
        whole = lambda w: np.floor(w * unit + 0.5).astype(np.int64)
        key, w, rep, _, path = data[run][source]
        full = lf.Table(key, whole(w), rep, path=path)
        pk, pw, pr, odd, pp = data[(run + 1) % RUNS][source]
        m = pr == 0                                              # 16,384 paths of another set, in two halves
        pilot = lf.Table(pk[m], whole(pw[m]), odd[m], 2, path=pp[m])
        pilot.half = odd[m][np.argsort(pk[m], kind='stable')]
        others = [data[r][source] for r in range(RUNS) if r not in (run, (run + 1) % RUNS)]
        k, v = (np.concatenate([o[i] for o in others]) for i in (0, 1))
        ref = lf.Table(k, whole(v), np.zeros(len(k), int), 1)
        if run == 0:
            scales[source] = [power(data, source, unit, l) for l in range(D + 1)]
        per, out = N // 8, {}
        level, code = rv.balance(*rv.today_split(pilot, 8192, N, CELLS))
        x = np.zeros((8, len(code)))
        for l in range(D + 1):
            x[:, level == l] = full.block(l, code[level == l])[0] * 4.0 ** l / per
        out['today'] = level, code, rv.implicit(level, code, x)
        out['today, not smoothed'] = level, code, x
        out['today, one explicit step'] = level, code, rv.explicit(level, code, x)
        apart = lf.Table(key, whole(w), rep)                     # as if each deposit were a path of its own
        for name, table, groups, of, n, base in (('split from 1 m, swapped', full, lf.SWAP, lf.SWAP_OF, per, 0),
                                                 ('split from 0.5 m, swapped', full, lf.SWAP, lf.SWAP_OF, per, 1),
                                                 ('split from 12.5 cm, swapped', full, lf.SWAP, lf.SWAP_OF, per, 3),
                                                 ('split from 0.5 m, pilots 1/9', pilot, [(0, 1)], np.zeros(8, int), 8192, 1),
                                                 ('from 0.5 m, squares by deposit', apart, lf.SWAP, lf.SWAP_OF, per, 1)):
            level, code, value, _ = lf.light(lf.choose(table, PAGES, groups, n, N, base=base), full, of)
            out[name] = level, code, value / (lf.ONE * per)
        rows[source] = {k: (score(l, c, x.mean(0), ref), len(c)) for k, (l, c, x) in out.items()}
    return rows, scales


if __name__ == '__main__':
    with Pool(4) as pool:
        got = pool.map(one, range(RUNS), chunksize=1)
    scales, got = got[0][1], [g[0] for g in got]
    print(f'{len(PAGES)} whole pages of 1 m, 8 independent sets of {N} paths a source.\n\n'
          '1. Where is the light\'s structure? Mean square of the light averaged over blocks, 1 = blocks of 1 m (+- 1 s.e.)')
    print(f'{"":12}' + ''.join(f'{q:>16}' for q in ('50 cm', '25 cm', '12.5 cm', '6.3 cm', '3.1 cm')))
    for q in SOURCES:
        print(f'{q:12}' + ''.join(f'{v / scales[q][0][0]:9.2f} +- {e / scales[q][0][0]:4.2f}' for v, e in scales[q][1:6]))
    print('\n2. Squared error of the light, in units of its mean square; structure under 3 cm is left out for all alike. Mean of 8 sets +- 1 s.e.')
    print(f'{"":32}' + ''.join(f'{q:>16}' for q in SOURCES) + f'{"cells":>9}')
    for name in got[0]['west']:
        line = ''
        for q in SOURCES:
            v = np.array([(g[q][name][0] + scales[q][5][0]) / scales[q][0][0] for g in got])
            line += f'{v.mean():9.2f} +- {v.std(ddof=1) / RUNS ** 0.5:4.2f}'
        print(f'{name:32}{line}{np.mean([sum(g[q][name][1] for q in SOURCES) for g in got]):9.0f}')
