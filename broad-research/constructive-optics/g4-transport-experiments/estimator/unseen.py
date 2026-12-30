"""Goals counted as met only because a run saw none of their light.

A cell that no path reached reports no light and no noise, so its goal passes. More roots then find its light, a few
paths at a time, and the goal is missed: the count of misses does not fall as it should. Pooling runs shows how many
goals each budget truly misses.   python3 unseen.py <folder> <run at 4x roots> <runs at 1x...>
"""
import sys
import numpy as np
from read import load

folder, more, *runs = sys.argv[1], *sys.argv[2:]
names, tables = None, []
for run in [more, *runs]:
    x = load(folder, run)
    start = np.cumsum([0] + [g[2] for g in x['goals']])
    tables.append((x, {g[0]: (start[i], g) for i, g in enumerate(x['goals']) if g[2] == 1}))
    names = x['names']
ids = [k for k in tables[0][1] if all(k in t[1] for t in tables)]
at = [np.array([t[1][k][0] for k in ids]) for t in tables]
target = np.array([tables[1][1][k][1][3] for k in ids])
group = np.array([tables[0][1][k][1][1] for k in ids])
var = [t[0]['var'][:, a] for t, a in zip(tables, at)]
mean = [t[0]['mean'][:, a] for t, a in zip(tables, at)]
forward = np.array([n.endswith('forward') for n in names])
# Noise of one shipped budget, from everything traced: a run at 4x carries four times the roots.
one = np.where(forward[:, None], 4 * var[0], var[0])
weight = np.where(forward, 4.0, 1.0)[:, None]
pooled = (one * weight + sum(var[1:])) / (weight + len(runs))
light = (mean[0] * weight + sum(mean[1:])) / (weight + len(runs))
total_light = light.sum(0)
miss = lambda v: v > target**2
print('goals', len(ids))
for k, run in enumerate(runs, 1):
    v = var[k].sum(0)
    said = miss(v)
    dark = (var[k][forward].sum(0) == 0) & (light[forward].sum(0) > 0)
    truly = miss(pooled.sum(0))
    print(f'{run}: says {said.sum()} missed; pooled noise says {truly.sum()}; passes but truly missed {(truly & ~said).sum()},'
          f' of them no photon seen {(truly & ~said & dark).sum()}; light off by over 3 targets though passed'
          f' {(~said & (abs(mean[k].sum(0) - total_light) > 3 * target)).sum()}')
quarter = pooled / np.where(forward, 4.0, 1.0)[:, None]
print(f'at 4x photons: says {miss(var[0].sum(0)).sum()}; pooled noise says {miss(quarter.sum(0)).sum()}')
for g in sorted(set(group)):
    print(f'  {g:26s} shipped {miss(pooled.sum(0))[group == g].sum():6d}   4x photons {miss(quarter.sum(0))[group == g].sum():6d}')
