"""Is the light of a longer run other than that of shorter ones, and by which stream? shift.py <folder> <short runs, comma> <long runs, comma>

Rare light makes a short run read low at most goals and high at few: medians shift, sums do not. A bias shifts sums."""
import sys
import numpy as np
from read import load
folder = sys.argv[1]; S, L = ([load(folder, t) for t in a.split(',')] for a in sys.argv[2:4])
sets = [{g[0]: (o, g[1]) for g, o in zip(r['goals'], np.cumsum([0] + [g[2] for g in r['goals']])) if g[2] == 1} for r in S + L]
ids = [k for k in sets[0] if all(k in s for s in sets)]
group = np.array([sets[0][k][1] for k in ids])
at = [np.array([s[k][0] for k in ids]) for s in sets]
M = np.array([r['mean'][:, a] for r, a in zip(S + L, at)]); V = np.array([r['var'][:, a] for r, a in zip(S + L, at)])
n = len(S); s, l = M[:n].mean(0), M[n:].mean(0); vs, vl = V[:n].mean(0) / n, V[n:].mean(0) / len(L)
for k, name in enumerate([*S[0]['names'], 'all']):
    pick = (lambda x: x.sum(0)) if name == 'all' else (lambda x: x[k])
    a, b, e = pick(s), pick(l), np.sqrt(pick(vs) + pick(vl)); on = e > 1e-12
    if on.sum() < 1000 or b.sum() <= 0: continue
    z = (a - b)[on] / e[on]; foot = group == 'flux:display-footprint'
    run = np.array([pick(m)[foot].sum() for m in M])
    print(f'{name:28s} z mean {z.mean():+.3f} median {np.median(z):+.3f} low at {100 * (z < 0).mean():.0f}% | footprints: short/long {run[:n].mean() / run[n:].mean():.5f}, runs {np.round(run / run[n:].mean(), 4)}')
