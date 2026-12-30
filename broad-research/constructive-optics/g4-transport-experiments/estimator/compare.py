"""Two ways to spend a solve, judged alike: noise is pooled over as many runs of each, and their light has to agree.

  compare.py <folder> <runs of A, comma> <runs of B, comma>

One run undercounts what it misses where few photons land (unseen.py), so arms with unequal numbers of runs, or a
pooled arm against a single one, are no comparison. z is the difference of the light of a goal over its joint error."""
import collections, math, sys
import numpy as np
from read import load, missed

def arm(folder, tags):
    runs = [load(folder, t) for t in tags]
    sets = [{g[0]: i for i, g in enumerate(r['goals'])} for r in runs]
    alone = [int(missed(r['var'].sum(0), r['goals'])[0].sum()) for r in runs]
    return runs, sets, alone, [math.sqrt(sum(r['noise'].values())) for r in runs]

folder, a, b = sys.argv[1], sys.argv[2].split(','), sys.argv[3].split(',')
assert len(a) == len(b), 'as many runs of each'
A, B = arm(folder, a), arm(folder, b)
common = [k for k in A[1][0] if all(k in s for s in A[1] + B[1])]
def pooled(side):
    var, mean = 0, 0
    for r, at in zip(side[0], side[1]):
        start = np.cumsum([0] + [g[2] for g in r['goals']])
        rows = [at[k] for k in common]
        first, size = start[rows], np.array([r['goals'][i][2] for i in rows])
        take = np.concatenate([np.arange(f, f + n) for f, n in zip(first, size)]) if (size > 1).any() else first
        var, mean = var + r['var'].sum(0)[take] / len(side[0]), mean + r['mean'].sum(0)[take] / len(side[0])
    goals = [r['goals'][i] for i in rows]
    return var, mean, goals
va, ma, ga = pooled(A); vb, mb, gb = pooled(B)
print('common goals', len(common), 'of', len(A[0][0]['goals']), 'and', len(B[0][0]['goals']))
for name, side, tags in (('A', A, a), ('B', B, b)):
    print(name, tags, 'each run says missed', side[2], 'field', ['%.3f%%' % (100 * f) for f in side[3]])
ha, group, _, _ = missed(va, ga); hb, _, _, target = missed(vb, gb)
print('missed by pooled noise: A', int(ha.sum()), 'B', int(hb.sum()))
for g in sorted(set(group)): print(f'  {g:26s} {int(ha[group == g].sum()):6d} {int(hb[group == g].sum()):6d}   of {int((group == g).sum())}')
se = np.sqrt((va + vb) / len(a))
ok = se > 1e-12
z = (ma - mb)[ok] / se[ok]
print('z of goals: mean %.3f, rms %.3f, beyond 4: %d of %d; whole light B/A %.5f' % (z.mean(), math.sqrt((np.clip(z, -10, 10) ** 2).mean()), (abs(z) > 4).sum(), len(z), mb.sum() / ma.sum()))
