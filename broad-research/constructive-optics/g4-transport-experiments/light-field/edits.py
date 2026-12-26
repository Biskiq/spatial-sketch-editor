"""Twenty random edits with undo: is the repaired light, bit for bit, that of a fresh solve? And what must break it."""
import hashlib
import sys
import time
from multiprocessing import Pool
import numpy as np
import lightfield as lf
import rivals as rv
import scene as s

PER, N, PAGES = 18432, 8 * 18432, np.arange(64)
REPLICATE = np.repeat(np.arange(8), PER)


class Field:
    """Everything that is kept. `paths` is the only state; `sums` and `page` follow from it."""

    def __init__(self, seed, scene):
        self.seed, self.scene, self.log = seed, scene, []
        self.note, self.key, self.weight, self.kind = s.trace(seed, 0, np.arange(N), scene)
        self.sums = [np.zeros((8, 64 << (2 * l)), np.int64) for l in range(4)]      # fixed blocks, 1 m to 12.5 cm
        self.add(np.arange(N), 1)
        self.page = {}
        self.solve(PAGES)

    def add(self, who, sign):
        who = who[self.key[who] >= 0]
        for l, a in enumerate(self.sums):
            np.add.at(a, (REPLICATE[who], self.key[who] >> (2 * (s.DEPTH - l))), sign * self.weight[who])

    def solve(self, pages):
        mine = np.isin(self.key >> (2 * s.DEPTH), pages) & (self.key >= 0)
        table = lf.Table(self.key[mine], self.weight[mine], REPLICATE[mine])
        level, code, value, _ = lf.light(lf.choose(table, pages, lf.SWAP, PER, N), table, lf.SWAP_OF)
        error = lf.standard_error(value)
        of = code >> (2 * level)
        for p in pages:
            a, b = np.searchsorted(of, p), np.searchsorted(of, p + 1)
            self.page[int(p)] = level[a:b], code[a:b], value[:, a:b], error[a:b]
        return len(code)

    def touched(self, new):
        """Paths whose first leg meets a plate that came, went or moved; and all of the lens, if that moved."""
        changed = set(self.scene[3]) ^ set(new[3])
        hit = s.shaded(self.note, tuple(changed), margin=1e-9)
        return hit | ((self.kind == 1) if self.scene[:2] != new[:2] else False)

    def edit(self, new, blind=False):
        who = np.flatnonzero(self.touched(new)) if not blind else np.zeros(0, int)
        old = self.note[:, who], self.key[who], self.weight[who]
        fresh = s.trace(self.seed, 0, who, new)[:3] if len(who) else old
        self.log.append((self.scene, who, old))
        return self.put(new, who, fresh)

    def undo(self):
        return self.put(*self.log.pop())                 # no path is traced

    def put(self, scene, who, paths):
        differs = (self.key[who] != paths[1]) | (self.weight[who] != paths[2])
        moved = who[differs]
        before = self.key[moved] >> (2 * s.DEPTH)
        self.add(moved, -1)
        self.note[:, who], self.key[who], self.weight[who] = paths
        self.add(moved, 1)
        pages = np.unique(np.concatenate([before, self.key[moved] >> (2 * s.DEPTH)]))
        pages = pages[pages >= 0]
        self.scene = scene
        cells = self.solve(pages) if len(pages) else 0
        return len(who), len(moved), pages, cells

    def digest(self):
        h = {'paths': [self.note, self.key, self.weight], 'sums': self.sums}
        for i, name in enumerate(('cells', 'cells', 'light', 'error')):
            h.setdefault(name, []).extend(self.page[p][i] for p in sorted(self.page))
        return {k: hashlib.sha256(b''.join(np.ascontiguousarray(a).tobytes() for a in v)).hexdigest() for k, v in h.items()}


def random_edit(rng, scene):
    x, y, strength, plates = scene
    plates, what = list(plates), rng.choice(['move', 'move', 'move', 'lens', 'lamp', 'add', 'remove'])
    if what in ('move', 'remove') and not plates or what == 'add' and len(plates) > 3:
        what = 'lamp'
    if what == 'move':
        k, turn = rng.integers(len(plates)), rng.uniform(0, 2 * np.pi)
        px, py, half, h = plates[k]
        plates[k] = (px + 0.5 * np.cos(turn), py + 0.5 * np.sin(turn), half, h)
    elif what == 'lens':
        turn = rng.uniform(0, 2 * np.pi)
        x, y = np.clip(x + 0.5 * np.cos(turn), 1, 5), np.clip(y + 0.5 * np.sin(turn), 1, 6)
    elif what == 'lamp':
        strength *= rng.choice([0.5, 1.5])
    elif what == 'add':
        plates.append((rng.uniform(2, 6), rng.uniform(2, 6), rng.uniform(0.1, 0.4), rng.uniform(1.1, 2)))
    else:
        plates.pop(rng.integers(len(plates)))
    return what, (float(x), float(y), strength, tuple(plates))


def sequence(seed):
    rng = np.random.default_rng(seed)
    f = Field(seed, s.START)
    single = f.weight.astype(np.float32)                  # control: the same sums kept in 32-bit floats
    in_floats = lambda key: np.zeros((8, 4096), np.float32)
    drift = in_floats(None)
    ok = f.key >= 0
    np.add.at(drift, (REPLICATE[ok], f.key[ok] >> 10), single[ok])
    rows, bad = [], 0
    for step in range(20):
        old_key, old_w = f.key.copy(), f.weight.astype(np.float32)
        if f.log and rng.random() < 0.3:
            what, t = 'undo', time.perf_counter()
            retraced, moved, pages, cells = f.undo()
            retraced = 0
        else:
            what, new = random_edit(rng, f.scene)
            t = time.perf_counter()
            retraced, moved, pages, cells = f.edit(new)
        t_repair = time.perf_counter() - t
        diff = np.flatnonzero((old_key != f.key) | (old_w != f.weight.astype(np.float32)))
        for key, w, sign in ((old_key, old_w, -1), (f.key, f.weight.astype(np.float32), 1)):
            d = diff[key[diff] >= 0]
            np.add.at(drift, (REPLICATE[d], key[d] >> 10), sign * w[d])
        t = time.perf_counter()
        g = Field(seed, f.scene)
        t_fresh = time.perf_counter() - t
        a, b = f.digest(), g.digest()
        bad += a != b
        rows.append((what, retraced / N, len(pages) / 64, t_repair, t_fresh, a == b))
    again = in_floats(None)
    ok = f.key >= 0
    np.add.at(again, (REPLICATE[ok], f.key[ok] >> 10), f.weight[ok].astype(np.float32))
    exact = f.sums[3].astype(np.float64)
    controls = dict(floats=(drift != again).mean(), float_error=np.abs(drift - exact).max() / np.median(exact[exact > 0]),
                    ghost=((exact == 0) & (drift != 0)).sum())
    # Control: a path note that is not looked at; and a plan that is kept.
    f = Field(seed, s.START)
    moved = (*s.START[:3], ((5.0, 5.9, 0.3, 1.5), s.START[3][1]))
    f.edit(moved, blind=True)
    controls['blind'] = f.digest() != Field(seed, moved).digest()
    return rows, controls


def budget(seed):
    """Control: one price per cell for the whole World, so that its cells fit a limit. What does one plate less change?"""
    def trees(scene, limit):
        _, key, w, _ = s.trace(seed, 0, np.arange(N), scene)
        table = lf.Table(key, w, REPLICATE)
        def cells(price):
            level, code, _, _ = lf.light(lf.choose(table, PAGES, lf.SWAP, PER, N, price=price), table, lf.SWAP_OF)
            return level, code
        level, code = cells(0.0)
        if limit and len(code) > limit:
            lo, hi = 1e-12, 1e-2
            for _ in range(24):
                mid = (lo * hi) ** 0.5
                lo, hi = (lo, mid) if len(cells(mid)[1]) <= limit else (mid, hi)
            level, code = cells(hi)
        return key, {p: (level[code >> (2 * level) == p].tobytes(), code[code >> (2 * level) == p].tobytes()) for p in range(64)}
    moved = (*s.START[:3], s.START[3][:1])              # the plate over the lens goes away
    out = []
    for limit in (0, 1200):
        (ka, a), (kb, b) = trees(s.START, limit), trees(moved, limit)
        d = ka != kb
        touched = set((np.concatenate([ka[d], kb[d]]) >> 16).tolist())
        out.append(sum(a[p] != b[p] for p in range(64) if p not in touched))
    return out


def ripple(seed):
    """How far does the least 2:1 refinement carry one new 3.9 mm cell? In cells of 12.5 cm."""
    rng = np.random.default_rng(seed)
    level, code = np.full(4096, 3), np.arange(4096)
    for _ in range(3):                                     # a random World to start from
        some = rng.random(len(code)) < 0.03
        some &= level < 8
        level, code = rv.sort_leaves(np.concatenate([level[~some], np.repeat(level[some] + 1, 4)]),
                                     np.concatenate([code[~some], (code[some][:, None] * 4 + np.arange(4)).ravel()]))
    def deepen(level, code, point):
        while True:
            at = np.searchsorted(code << (2 * (8 - level)), point, side='right') - 1
            if level[at] == 8:
                return level, code
            keep = np.arange(len(code)) != at
            level, code = rv.sort_leaves(np.concatenate([level[keep], np.repeat(level[at] + 1, 4)]),
                                         np.concatenate([code[keep], code[at] * 4 + np.arange(4)]))
    point = rng.integers(4096 << 10)
    a = set(zip(*(v.tolist() for v in rv.balance(level, code))))
    b = set(zip(*(v.tolist() for v in rv.balance(*deepen(level, code, point)))))
    changed = np.array([c >> (2 * (l - 3)) for l, c in a ^ b])
    x, y = rv.unmorton(changed)
    px, py = rv.unmorton(np.array([point >> 10]))
    return int(max(np.abs(x - px).max(), np.abs(y - py).max())) if len(changed) else 0


if __name__ == '__main__':
    runs = int(sys.argv[1]) if len(sys.argv) > 1 else 24
    with Pool(6) as pool:
        out = pool.map(sequence, range(1, runs + 1), chunksize=1)
        far = pool.map(budget, range(1, 25))
        rip = pool.map(ripple, range(1, 401))
    rows = [r for o in out for r in o[0]]
    print(f'{runs} sequences of 20 edits. Repaired differs from fresh after {sum(not r[5] for r in rows)} of {len(rows)} edits '
          '(paths, sums, cells, light and errors compared by SHA-256).\n')
    print(f'{"edit":8}{"times":>6}{"paths traced again":>20}{"pages solved again":>20}{"repair":>9}{"fresh":>8}   (median; seconds of this program)')
    for what in ('move', 'lens', 'add', 'remove', 'lamp', 'undo'):
        r = np.array([q[1:5] for q in rows if q[0] == what])
        m = np.median(r, axis=0)
        print(f'{what:8}{len(r):6}{100 * m[0]:19.1f}%{100 * m[1]:19.1f}%{m[2]:9.3f}{m[3]:8.3f}')
    c = [o[1] for o in out]
    print(f'\nControls, which must fail:\n  sums in 32-bit floats: {100 * np.mean([q["floats"] for q in c]):.0f} % of them differ from fresh after 20 edits, '
          f'by up to {max(q["float_error"] for q in c):.1e} of the median sum; {np.mean([q["ghost"] for q in c]):.1f} dark cells a World keep light\n'
          f'  path notes ignored: {sum(q["blind"] for q in c)} of {runs} differ')
    print(f'  a cell limit with one price for the World: {np.mean([f[1] for f in far]):.1f} untouched pages change their cells when a plate goes, '
          f'without a limit {np.mean([f[0] for f in far]):.1f} (24 seeds)')
    print(f'\n2:1 rule: one new cell of 3.9 mm changes cells at most {max(rip)} base cell away (400 random Worlds)')
