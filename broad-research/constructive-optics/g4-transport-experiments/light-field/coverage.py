"""Do the error estimates hold? Fixed regions, light read through chosen cells, 32-bit arithmetic, an uncovered lens."""
import sys
from multiprocessing import Pool
import numpy as np
from scipy import stats
import lightfield as lf
import rivals as rv
import scene as s
import work

PER = work.TOTAL // 8
N = 8 * PER
T7, T6 = stats.t.ppf(0.975, 7), stats.t.ppf(0.975, 6)
REST = [tuple(q for q in range(8) if q != r) for r in range(8)]
LEVELS = ((0, '1 m'), (3, '12.5 cm'), (5, '3.1 cm'))


def points():
    """Fixed places: 600 in smooth light, 1200 in the caustic, 400 where the rare paths land."""
    rng = np.random.default_rng(7)
    fine = work.T[s.DEPTH] * 4.0 ** s.DEPTH
    region = np.repeat(work.REGION, 4 ** s.DEPTH)
    pick = lambda ok, n: rng.choice(np.flatnonzero(ok), n, replace=False)
    ix, iy = rv.unmorton(np.arange(len(fine)))
    b, h = s.TAIL_BOX, 2.0 ** -s.DEPTH
    box = (ix * h > b[0]) & (ix * h < b[2]) & (iy * h > b[1]) & (iy * h < b[3])
    return np.concatenate([pick((region == 0) & (fine > 0), 600), pick((region == 1) & (fine > 0.05), 1200), pick(box, 400)])


def seed_fixed(seed):
    """Fixed regions, chosen before any path is traced. Per level and kind: how often four intervals hold the truth."""
    t = work.paths(seed, 0, PER)
    each = np.diff(t.sum.sum(0))
    out, told = {}, []
    for level, _ in LEVELS:
        code = np.arange(64 << (2 * level))
        kind = work.REGION[code >> (2 * level)]
        e, sq = t.block(level, code)
        lo = np.searchsorted(t.key, code << (2 * (s.DEPTH - level)))
        most, full = np.zeros(len(code)), e.sum(0) > 0
        most[full] = np.maximum.reduceat(each, lo[full])
        mean, true = e.sum(0) / s.UNIT / N, work.T[level]
        se = lf.standard_error(lf.ONE * e) / (lf.ONE * s.UNIT * PER)
        by_path = np.sqrt(np.maximum(sq.sum(0) * 65536.0 / s.UNIT ** 2 / N - mean ** 2, 0) / (N - 1))
        off = np.abs(mean - true)
        for k in range(3):
            m = (true > 0) & (kind == k)
            out[level, k] = np.array([m.sum(), (true[m] * N).sum(), (most > 0.01 * e.sum(0))[m].sum(), (~full)[m].sum(),
                                      (off <= 1.96 * se)[m].sum(), (off <= T7 * se)[m].sum(), (off <= 1.96 * by_path)[m].sum()])
        if level == 3:
            # In smooth light every path weighs the same, so the true standard error is known.
            m = (kind == 0) & (true > 0)
            w = s.FLUX[0] / (1 - s.P_CAUSTIC - s.P_TAIL)
            sigma = np.sqrt((w * true[m] - true[m] ** 2) / N)
            told = se[m] / sigma, by_path[m] / sigma
    return out, told


def through(seed, where):
    """Light read at fixed places through cells chosen from data: error against the truth seen through the same cells, and its s.e."""
    out = []
    pages = np.arange(64)
    full = work.paths(seed, 0, PER)
    pilots, eight = work.pilot_halves(seed, 8192), work.paths(seed, 0, 16384)
    for table, chosen, of, n in (
            (eight, lf.choose(pilots, pages, [(0, 1)], 8192, 8 * 16384), np.zeros(8, int), 16384),
            (full, lf.choose(full, pages, lf.SWAP, PER, N), lf.SWAP_OF, PER),
            (full, lf.choose(full, pages, REST, PER, N), np.arange(8), PER),
            (full, lf.choose(full, pages, [tuple(range(8))], PER, N), np.zeros(8, int), PER)):
        level, code, value, goal = lf.light(chosen, table, of, work.T)
        at = np.searchsorted(code << (2 * (s.DEPTH - level)), where, side='right') - 1
        x = lf.density(value[:, at], n)
        if table is full and len(chosen[0]['share']) == 2:                   # each half about its own mean
            se = np.sqrt((x[:4].var(0, ddof=1) + x[4:].var(0, ddof=1)) / 4) / 2
        else:
            se = x.std(0, ddof=1) / 8 ** 0.5
        out.append((x.mean(0) - goal[at], se, goal[at]))
    return np.array(out)


def seed_through(seed):
    return through(seed, WHERE)


def seed_arithmetic(seed):
    """32-bit evaluation from exact integers against 64-bit; sums, errors, light, and the choice of cells."""
    f = np.float32
    t = work.paths(seed, 0, PER)
    level, code, value, _ = lf.light(lf.choose(t, np.arange(64), lf.SWAP, PER, N), t, lf.SWAP_OF)
    some = value.sum(0) > 0
    value = value[:, some]
    total = value.sum(0)
    # Two 32-bit words to a float, as a shader does it.
    word = lambda v: f(v >> 32) * f(2.0 ** 32) + f(v & 0xFFFFFFFF)
    light = word(total) * f(1 / (lf.ONE * s.UNIT * N))
    d = 8 * value - total
    d32 = np.where(d < 0, -word(np.abs(d)), word(np.abs(d))).astype(f) * f(2.0 ** -40)
    acc = np.zeros(d.shape[1], f)
    for r in range(8):
        acc = acc + d32[r] * d32[r]
    se = np.sqrt(acc * f(1 / (8 ** 3 * 7))) * f(2.0 ** 40)
    exact = lf.standard_error(value)
    naive = np.zeros(d.shape[1], f), np.zeros(d.shape[1], f)      # sum x^2 - (sum x)^2 / n, all in 32-bit floats
    for r in range(8):
        v = value[r].astype(f) * f(2.0 ** -40)
        naive = naive[0] + v, naive[1] + v * v
    bad = np.sqrt(np.maximum((naive[1] - naive[0] * naive[0] / f(8)) / f(56), 0)) * f(2.0 ** 40)
    m = exact > 0
    a = lf.choose(t, np.arange(64), lf.SWAP, PER, N)
    b = lf.choose(t, np.arange(64), lf.SWAP, PER, N, real=f)
    flips = sum(int((p['share'] != q['share']).sum()) if p['share'].shape == q['share'].shape else 1 for p, q in zip(a, b))
    # One long sum of all paths, in the order in which they come and in reverse.
    _, key, w, _ = s.trace(seed, 0, np.arange(N), s.START)
    v = w[key >= 0].astype(f)
    one, two = np.cumsum(v)[-1], np.cumsum(v[::-1])[-1]
    return [np.abs(light.astype(float) / (total / (lf.ONE * s.UNIT * N)) - 1).max(), np.abs(se[m] / exact[m] - 1).max(),
            np.abs(bad[m] / exact[m] - 1).max(), flips, abs(float(one) / float(w[key >= 0].sum()) - 1), float(one != two)]


COVERED = (*s.START[:3], (s.START[3][0], (2.75, 4.35, 0.3, 1.2)))
def seed_uncovered(seed):
    """A plate over the lens goes away. The cells of before (kept), against cells chosen anew."""
    n = 16384
    pilots = []
    for scene in (COVERED, OPEN):
        _, key, w, _ = s.trace(seed, 1, np.arange(2 * 8192), scene)
        half, ok = np.repeat((0, 1), 8192), key >= 0
        p = lf.Table(key, w, half, 2)
        p.half = half[ok][np.argsort(key[ok], kind='stable')]
        pilots.append(p)
    now = work.paths(seed, 0, n, scene=OPEN)
    out = []
    for p in pilots:
        level, code = rv.balance(*rv.today_split(p, 8192, 8 * n))
        out.append(work.by_region(level, code, rv.implicit(level, code, work.read(now, level, code, n)).mean(0))[1])
    full = work.paths(seed, 0, PER, scene=OPEN)
    level, code, value, _ = lf.light(lf.choose(full, np.arange(64), lf.SWAP, PER, N), full, lf.SWAP_OF)
    out.append(work.by_region(level, code, lf.density(value, PER).mean(0))[1])
    return out


OPEN = (*s.START[:3], s.START[3][:1])
WHERE = None


def start(scene=s.START):
    global WHERE
    work.prepare(scene)
    WHERE = points()


def one_block():
    """The simplest case, exactly the rule of the program: a block with four children, one of them brighter."""
    rng = np.random.default_rng(3)
    n, trials, rows = 1_000_000, 400_000, []
    for mean in (3, 10, 100):
        worst = np.zeros(4)
        for bright in np.linspace(0, 6, 25):
            expect = mean * np.array([1 + bright / mean ** 0.5, 1, 1, 1])
            half = rng.poisson(expect / 2, (2, trials, 4)).astype(np.int64)
            w = 1 << 12                                                       # square / 65536 is exact
            def split(e, paths):
                c, v, spread, hits = lf.structure(e * float(w), e * float(w * w >> 16), e.sum(1) * float(w * w >> 16), paths, n, 0)
                return (hits >= lf.LEAST_HITS) & (c - spread - v > 0)
            off = lambda e, scale: (e[:, 0] - e.mean(1)) * scale - (expect[0] - expect.mean())
            both = half.sum(0)
            all_, a, b = split(both, n), split(half[0], n / 2), split(half[1], n / 2)
            sd = off(both, 1).std()
            same = (off(both, 1) * all_).mean() / sd
            u, v = off(half[1], 2) * a, off(half[0], 2) * b                   # each half read through the other's choice
            swap = (u + v).mean() / 2 / sd
            told = (u.var() + v.var()) / 4
            worst = np.maximum(worst, [abs(same), abs(swap), ((u + v) / 2).var() / told if told > 0 else 0, 0])
        rows.append((mean, *worst[:3]))
    return rows


def fixed(pool, seeds):
    got = pool.map(seed_fixed, range(1, seeds + 1), chunksize=4)
    print(f'1. Fixed regions, {seeds} seeds, {N} paths. How often a 95 % interval holds the truth')
    print(f'{"":18}{"paths a region":>15}{"one > 1 %":>11}{"no path":>9}{"8 repl. x 1.96":>16}{"8 repl. x 2.365":>17}{"single paths":>14}')
    for level, name in LEVELS:
        for k in range(3):
            v = sum(o[0][level, k] for o in got)
            print(f'{name:9}{work.REGIONS[k]:9}{v[1] / v[0]:15.0f}' + ''.join(f'{100 * q / v[0]:{w}.1f}%' for q, w in zip(v[2:], (10, 8, 15, 16, 13))))
    repl, path = (np.concatenate([o[1][i] for o in got]) for i in (0, 1))
    low, high = (np.sqrt(stats.chi2.ppf(q, 7) / 7) for q in (0.05, 0.95))
    print(f'\n   Thousands of checks: a goal for every 12.5 cm block of smooth light, {len(repl)} checks. Share called ...\n'
          f'{"true error / goal":>22}{"missed (plain)":>16}{"surely missed":>15}{"surely met":>12}{"missed, by single paths":>25}')
    for ratio in (0.5, 0.7, 0.9, 1.0, 1.1, 1.41, 2.0):
        print(f'{ratio:22}{100 * (repl * ratio > 1).mean():15.1f}%{100 * (repl * ratio > high).mean():14.1f}%'
              f'{100 * (repl * ratio < low).mean():11.1f}%{100 * (path * ratio > 1).mean():24.1f}%')
    print(f'   surely missed: told error > {high:.3f} goal; surely met: < {low:.3f} goal; else open. '
          f'All 65,736 at once at 95 % would need +- {stats.t.ppf(1 - 0.025 / 65736, 7):.1f} standard errors instead of {T7:.2f}')


def chosen(pool, seeds):
    thru = np.array(pool.map(seed_through, range(1, seeds + 1), chunksize=4))      # seed, arm, (off, se, goal), place
    kinds = np.repeat((0, 1, 2), (600, 1200, 400))
    print(f'2. Light read through chosen cells at 2,200 fixed places, {seeds} seeds, against the true light seen through the same cells')
    print(f'{"":30}{"":9}{"bias / s.d.":>12}{"true / told s.e.":>18}{"covered, t":>12}{"told x 1.41":>13}')
    for a, name in enumerate(('separate pilots 1/9', 'swapped halves', 'each by other seven', 'same paths')):
        for k in range(3):
            off, se, goal = (thru[:, a, i][:, kinds == k] for i in range(3))
            sd2 = off.var(0, ddof=1)
            bias2 = (off.mean(0) ** 2 - sd2 / seeds).mean() / sd2.mean()
            q = T6 if a == 1 else T7
            print(f'{name:30}{work.REGIONS[k]:9}{max(bias2, 0) ** 0.5:12.3f}{(sd2.mean() / (se ** 2).mean()) ** 0.5:18.2f}'
                  f'{100 * (np.abs(off) <= q * se + 1e-15).mean():11.1f}%{100 * (np.abs(off) <= 2 ** 0.5 * q * se + 1e-15).mean():12.1f}%')


def rest(pool, seeds):
    print('3. One block, one brighter child, any brightness: the worst case\n'
          '   paths a child   bias, same paths (s.d.)   bias, swapped (s.d.)   true / told variance, swapped')
    for mean, same, swap, ratio in one_block():
        print(f'{mean:16}{same:26.2f}{swap:23.3f}{ratio:32.2f}')
    arith = np.array(pool.map(seed_arithmetic, range(1, 41), chunksize=2))
    print('\n4. 32-bit evaluation, 40 seeds, worst relative error (2^-24 = 6.0e-08)')
    print(f'   light {arith[:, 0].max():.1e}   standard error from integers {arith[:, 1].max():.1e}   the same from floats {arith[:, 2].max():.1e}\n'
          f'   blocks that 32-bit arithmetic splits otherwise: {arith[:, 3].sum():.0f} in 40 Worlds\n'
          f'   one float sum over all paths: off by up to {arith[:, 4].max():.1e}; the reverse order gives another sum in {arith[:, 5].sum():.0f} of 40')
    with Pool(PROCESSES, start, (OPEN,)) as other:
        un = np.array(other.map(seed_uncovered, range(1, seeds + 1), chunksize=2)).mean(0)
    print(f'\n5. A plate over the lens goes away, {seeds} seeds. Squared error in the caustic: cells kept {un[0] / un[1]:.2f}, chosen anew 1, proposal {un[2] / un[1]:.2f}')


PROCESSES = 3
if __name__ == '__main__':
    part, seeds = sys.argv[1], int(sys.argv[2])
    start()
    with Pool(PROCESSES, start) as pool:
        dict(fixed=fixed, chosen=chosen, rest=rest)[part](pool, seeds)
