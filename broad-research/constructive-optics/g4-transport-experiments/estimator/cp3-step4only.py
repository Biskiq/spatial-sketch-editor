"""Step 4 only = B's photon and planar streams with the shipped gather streams, at the same salts."""
import os, sys, json, math, numpy as np
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from read import load, slots_of
folder = sys.argv[1]
for w in 'gh':
    # Is the composition what a solve without the adaptive gather gives?
    four, b, ship = load(folder, f'{w}i4'), load(folder, f'{w}s_cand_1'), load(folder, f'{w}p_ship_1')
    same_goals = [g[0] for g in four['goals']] == [g[0] for g in b['goals']] == [g[0] for g in ship['goals']]
    print(f'== {w}: same goals in the same order: {same_goals}')
    for k, name in enumerate(four['names']):
        of = ship if name.endswith('|gather') else b
        j = of['names'].index(name)
        x, y = four['mean'][k], of['mean'][j]
        rel = abs(x.sum() - y.sum()) / max(abs(y.sum()), 1e-30)
        worst = np.abs(x - y).max() / max(np.abs(y).max(), 1e-30)
        print(f"   {name:32s} from {'shipped' if name.endswith('|gather') else 'B':7s} sum off {rel:.1e}  largest slot off {worst:.1e}  identical slots {100*(x==y).mean():.2f}%")
    # Eight-salt pooled misses of the composed arm.
    def pooled(M, V, goals):
        K = len(M)
        pool = (7 * K * V.mean(0) + (K - 1) * M.var(0, ddof=1)) / (8 * K - 1)
        of, group, target = slots_of(goals)
        worst = np.zeros(len(goals)); np.maximum.at(worst, of, pool)
        return worst > target ** 2, group
    S = [load(folder, f'{w}p_ship_{i}') for i in range(1, 9)]
    B = [load(folder, f'{w}s_cand_{i}') for i in range(1, 9)]
    goals = S[0]['goals']
    order = [g[0] for g in goals]
    assert all([g[0] for g in r['goals']] == order for r in S + B)
    def arm(rows):
        return np.array([sum(r['mean'][r['names'].index(n)] for n, r in row) for row in rows]), \
               np.array([sum(r['var'][r['names'].index(n)] for n, r in row) for row in rows])
    names = S[0]['names']
    A = arm([[(n, s) for n in names] for s in S])
    Bm = arm([[(n, b) for n in names] for b in B])
    Fm = arm([[(n, s if n.endswith('|gather') else b) for n in names] for s, b in zip(S, B)])
    base, group = pooled(*A, goals)
    for label, x in (('B (Steps 1-6)', Bm), ('Step 4 only', Fm)):
        m, _ = pooled(*x, goals)
        print(f'   {label:14s} pooled misses {int(base.sum())} -> {int(m.sum())} ({100*(m.sum()/base.sum()-1):+.1f}%)  ' +
              '  '.join(f'{g.split(":")[1]} {100*(m[group==g].sum()/max(base[group==g].sum(),1)-1):+.0f}%' for g in sorted(set(group))))
