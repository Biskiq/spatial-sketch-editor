"""What it would save to gather by place: every region gets the least samples that meet its own goal, in steps of two.

  allocate_cells.py <folder> <costs.json> <train tags,> <test tags,> '<exponents of the photons, JSON>'

A region is a goal of a group that covers the receivers (display footprints, or base tiles). Its count is chosen on the
train runs, and the test runs, which share no draw with them, say what it leaves. Cells are not in the tables, so work is
counted as if every region had as many of them."""
import json, sys
import numpy as np
from read import load, missed, slots_of
folder, costs, train, test = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3].split(','), sys.argv[4].split(',')
e = json.loads(sys.argv[5])
A, B = [load(folder, t) for t in train], [load(folder, t) for t in test]
names, goals = A[0]['names'], A[0]['goals']; of, group, target = slots_of(goals)
va, vb = (np.mean([r['var'] for r in x], axis=0) for x in (A, B))
gather = np.array([n.endswith('gather') for n in names]); photons = 2.0 ** np.array([e.get(n.split('|')[0], 0) if n.endswith('forward') else 0 for n in names])
starts = np.flatnonzero(np.r_[True, of[1:] != of[:-1]]); size = np.diff(np.r_[starts, len(of)])
worst = lambda v: np.maximum.reduceat(v, starts)
rest = lambda v: (v[~gather] / photons[~gather][:, None]).sum(0)
fa, fb, ga, gb = rest(va), rest(vb), va[gather].sum(0), vb[gather].sum(0)
levels = 2.0 ** np.arange(-3, 4); T = target[of[starts]]; T2 = np.where(T > 0, T * T, np.inf)
level = np.full(len(starts), len(levels) - 1)
for k in range(len(levels) - 1, -1, -1): level[worst(fa + ga / levels[k]) <= T2 * .7] = k       # 0.7: room for the error of an error
hopeless = worst(fa) > T2 * .7
lit = worst(ga) > 0
kinds = group
for kind in dict.fromkeys(kinds):
    m = (kinds == kind) & lit
    if m.sum() < 1000: continue
    own = np.where(hopeless, 1, levels[level])
    count = lambda v: int((worst(v) > T2)[m].sum())
    s = own[of] if len(own) == len(goals) else np.repeat(own, size)
    print(f'{kind:28s} goals {m.sum():6d} | same everywhere: missed {count(fb + gb)} | by place: missed {count(fb + gb / s)}, samples {own[m].mean():.2f} of now | everywhere at that work: missed {count(fb + gb / own[m].mean())} | levels', np.bincount(level[m], minlength=len(levels)), 'photons alone miss', int(hopeless[m].sum()))
