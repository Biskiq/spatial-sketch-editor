"""Error for equal work: today's rule, the proposal and its rivals, each with 147,456 paths in all."""
import sys
from multiprocessing import Pool
import numpy as np
import lightfield as lf
import rivals as rv
import scene as s

TOTAL, DEPTH = 9 * 16384, s.DEPTH
T = CUM = REGION = None
REGIONS = ('smooth', 'caustic', 'rare')


def prepare(scene=s.START):
    global T, CUM, REGION
    T = s.truth(scene)
    CUM = np.concatenate([[0], np.cumsum(T[DEPTH] ** 2 * 4.0 ** DEPTH)])
    ix, iy = rv.unmorton(np.arange(64))
    b = s.TAIL_BOX
    rare = (ix + 1 > b[0]) & (ix < b[2]) & (iy + 1 > b[1]) & (iy < b[3])
    caustic = (T[DEPTH].reshape(64, -1).max(1) * 4.0 ** DEPTH > 0.05) & ~rare
    REGION = np.where(rare, 2, np.where(caustic, 1, 0))


def squared_error(level, code, x):
    """Integral of (x - truth)^2 over every leaf, exact down to the finest cell."""
    shift = 2 * (DEPTH - level)
    f = np.empty(len(code))
    for l in range(DEPTH + 1):
        f[level == l] = T[l][code[level == l]]
    return x * x * 4.0 ** -level - 2 * x * f + CUM[(code + 1) << shift] - CUM[code << shift]


def by_region(level, code, x):
    return np.bincount(REGION[code >> (2 * level)], squared_error(level, code, x), 3)


def steps(level, code, x):
    """Error of the step between neighbouring 12.5 cm squares in smooth light, as a share of the light: inside pages, across their edges."""
    base = np.zeros(4096)
    fine = level >= 3
    np.add.at(base, code[fine] >> (2 * (level[fine] - 3)), x[fine] * 4.0 ** (3 - level[fine]))
    for l in range(3):
        c = code[level == l]
        base[(c[:, None] * 4 ** (3 - l) + np.arange(4 ** (3 - l))).ravel()] = np.repeat(x[level == l], 4 ** (3 - l))
    iy, ix = np.divmod(np.arange(4096), 64)
    m = s.morton(ix, iy)
    true, x, smooth = (T[3] * 64)[m].reshape(64, 64), base[m].reshape(64, 64), (REGION[m >> 6] == 0).reshape(64, 64)
    # Not at a shadow edge and not at the seam, where a step is due.
    even = np.abs(np.diff(true, axis=1)) < 0.05 * true[:, 1:]
    ok = smooth[:, 1:] & smooth[:, :-1] & even
    err = np.where(ok, np.diff(x - true, axis=1) / np.maximum(true[:, 1:], 1e-12), 0)
    edge = np.arange(1, 64) % 8 == 0
    return (err[:, ~edge] ** 2).sum() / ok[:, ~edge].sum(), (err[:, edge] ** 2).sum() / ok[:, edge].sum()


def paths(seed, stream, per_replicate, replicates=8, scene=s.START):
    _, key, w, _ = s.trace(seed, stream, np.arange(replicates * per_replicate), scene)
    return lf.Table(key, w, np.repeat(np.arange(replicates), per_replicate), replicates)


def read(table, level, code, per_replicate):
    x = np.zeros((table.sum.shape[0], len(code)))
    for l in range(DEPTH + 1):
        m = level == l
        x[:, m] = table.block(l, code[m])[0] * 4.0 ** l
    return x / s.UNIT / per_replicate


def pilot_halves(seed, half):
    _, key, w, _ = s.trace(seed, 1, np.arange(2 * half), s.START)
    side = np.repeat((0, 1), half)
    t = lf.Table(key, w, side, 2)
    ok = key >= 0
    t.half = side[ok][np.argsort(key[ok], kind='stable')]
    return t


def arms(seed, caution=lf.CAUTION):
    """name -> (level, code, light of each replicate)"""
    out = {}
    n, pilots = 16384, pilot_halves(seed, 8192)
    eight = paths(seed, 0, n)
    level, code = rv.balance(*rv.today_split(pilots, 8192, 8 * n))
    x = read(eight, level, code, n)
    out['today'] = level, code, rv.implicit(level, code, x)
    out['today, not smoothed'] = level, code, x
    out['today, one explicit step'] = level, code, rv.explicit(level, code, x)
    grid = np.full(4096, 3), np.arange(4096)
    out['12.5 cm, never split'] = *grid, read(eight, *grid, n)
    pages, once = np.arange(64), np.zeros(8, int)
    out['split, pilots 1/9'] = seen(lf.choose(pilots, pages, [(0, 1)], 8192, 8 * n, caution=caution), eight, once, n)
    for share, half, n2 in ((3, 24576, 12288), (2, 36864, 9216)):
        few, prod = paths(seed, 1, half, 2), paths(seed, 0, n2)
        out[f'split, pilots 1/{share}'] = seen(lf.choose(few, pages, [(0, 1)], half, 8 * n2, caution=caution), prod, once, n2)
    n = TOTAL // 8
    full = paths(seed, 0, n)
    rest = [tuple(q for q in range(8) if q != r) for r in range(8)]
    for name, groups, of, kw in (('split, swapped halves', lf.SWAP, lf.SWAP_OF, {}),
                                 ('split, each by other seven', rest, np.arange(8), {}),
                                 ('split, same paths', [tuple(range(8))], once, {}),
                                 ('split from 0.5 m, swapped', lf.SWAP, lf.SWAP_OF, dict(base=1)),
                                 ('split from 12.5 cm, swapped', lf.SWAP, lf.SWAP_OF, dict(base=3)),
                                 ('shrink, swapped halves', lf.SWAP, lf.SWAP_OF, dict(rule='shrink')),
                                 ('split and shrink, swapped', lf.SWAP, lf.SWAP_OF, dict(rule='both'))):
        out[name] = seen(lf.choose(full, pages, groups, n, 8 * n, caution=caution, **kw), full, of, n)
    level, code, x = out['split, swapped halves']
    out['split, swapped, one explicit step'] = level, code, rv.explicit(level, code, x)
    return out


def seen(chosen, table, of, n):
    level, code, value, _ = lf.light(chosen, table, of)
    return level, code, lf.density(value, n)


def one(job):
    seed, caution = job
    if T is None:
        prepare()
    return {k: (*by_region(l, c, x.mean(0)), len(c), *steps(l, c, x.mean(0))) for k, (l, c, x) in arms(seed, caution).items()}


def table(rows, title):
    norm = np.bincount(REGION, (T[DEPTH] ** 2 * 4.0 ** DEPTH).reshape(64, -1).sum(1), 3)
    print(f'\n{title}\n{"":34}{"smooth":>9}{"caustic":>9}{"rare":>9}{"cells":>9}{"steps":>8}{"at 1 m":>8}   squared error against today (paired; +- 1 s.e.)')
    ref = np.array([r['today'] for r in rows])
    for k in rows[0]:
        v = np.array([r[k] for r in rows])
        rms = np.sqrt(v[:, :3].mean(0) / norm)
        ratio = v[:, :3].mean(0) / ref[:, :3].mean(0)
        dev = (v[:, :3] - ratio * ref[:, :3]).std(0, ddof=1) / len(rows) ** 0.5 / ref[:, :3].mean(0)
        print(f'{k:34}' + ''.join(f'{100 * q:8.1f}%' for q in rms) + f'{v[:, 3].mean():9.0f}{100 * v[:, 4].mean() ** 0.5:7.1f}%{100 * v[:, 5].mean() ** 0.5:7.1f}%   '
              + '  '.join(f'{a:5.2f} +- {b:4.2f}' for a, b in zip(ratio, dev)))


if __name__ == '__main__':
    prepare()
    seeds = int(sys.argv[1]) if len(sys.argv) > 1 else 200
    first = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    for caution in ([float(c) for c in sys.argv[3].split(',')] if len(sys.argv) > 3 else [lf.CAUTION]):
        with Pool(6) as pool:
            rows = pool.map(one, [(k, caution) for k in range(first, first + seeds)], chunksize=2)
        table(rows, f'{seeds} seeds from {first}, {TOTAL} paths each, caution {caution}')
