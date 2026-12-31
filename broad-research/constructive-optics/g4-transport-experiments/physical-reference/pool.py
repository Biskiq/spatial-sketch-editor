"""Do the two references agree on returned light alone? pool.py <forward prefix> <reverse prefix>
Every sensor and light with returned light, each pair weighted by its precision: the mean of (reverse - forward) /
forward over the returned classes. Reverse cannot find glass-first light of a sun or moon, so class 6 is left out there."""
import sys, glob, os
import numpy as np
from pair import load
a, b = sys.argv[1:3]
rows = []
for f in sorted(glob.glob(f'{a}.*.batches')):
    light = f[len(a) + 1:-8]
    x, y, sun = load(f), load(f'{b}.{light}.batches'), os.path.exists(f'{b}-glass.{light}.batches')
    for n in y:
        p, q = (v[n][:, 4] if sun else v[n][:, 4] + v[n][:, 6] for v in (x, y))
        if not p.mean() or not q.mean(): continue
        se = np.hypot(p.std(ddof=1), q.std(ddof=1)) / len(p) ** .5 / p.mean()
        rows.append(((q.mean() / p.mean() - 1), se, light, n))
d, e = np.array([r[0] for r in rows]), np.array([r[1] for r in rows])
near = e < .05 # pairs that resolve something; the weights of the rest follow their own noise
w = np.maximum(e[near], .002) ** -2.
mean, se = (w * d[near]).sum() / w.sum(), (w ** 2 * e[near] ** 2).sum() ** .5 / w.sum()
print(f'{near.sum()} of {len(d)} pairs with an error under 5%: returned light, reverse over forward {100 * mean:+.2f}% ±{100 * se:.2f}% (standard error), plain mean {100 * d[near].mean():+.2f}% ±{100 * d[near].std(ddof=1) / near.sum() ** .5:.2f}%')
