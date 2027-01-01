"""The Hall's high sky tiles, on disjoint geometry: disjoint.py <captures folder> <reference prefix>...
A receiver cell that something cuts keeps its bounding box, and forward books light by box, so neighbours at a cut share
light. Joining every cell with those whose boxes it overlaps gives regions that share nothing with the rest. A region
whose cells' areas add up to the union of their boxes is whole: there both sides hold the same light.
Tiles are picked in hall-a as in `outliers.py`; the regions are judged in 11 captures that had no part in the picking."""
import json, sys
import numpy as np
from collections import defaultdict
from scipy import stats
from outliers import W, field
base, prefixes = sys.argv[1], sys.argv[2:]
F, first, head = field(f'{base}/hall-a', 'sky'); n = len(F)
fresh = []
for name in [f'hall-s{i}' for i in (1, 2, 3)] + [f'hall-n{i}' for i in range(1, 9)]:
    other, light, _ = field(f'{base}/{name}', 'sky')
    if not (other[:, :10] == F[:, :10]).all(): sys.exit(f'{name}: other cells')
    fresh.append(light)
fresh = np.array(fresh)
R = np.array([np.fromfile(f'{p}.sky.cells', 'f4').reshape(-1, 12) for p in prefixes], float)
ref, ref_se = (R[:, :, 4:7] @ W).mean(0), np.sqrt((R[:, :, 7] ** 2).sum(0)) / len(R)
# Regions
axis = np.abs(F[:, :3]).argmax(1); i = np.arange(n); area = F[:, 3]
plane = np.stack([axis, np.sign(F[i, axis]), np.round(F[i, 4 + axis], 3)], 1)
sides = np.array([[1, 2], [0, 2], [0, 1]])[axis]
lo, hi = np.take_along_axis(F[:, 4:7], sides, 1), np.take_along_axis(F[:, 7:10], sides, 1)
cut = np.where(area < (hi - lo).prod(1) * .999)[0]; parent = np.arange(n)
def root(a):
    while parent[a] != a: a = parent[a]
    return a
for c in cut:
    near = np.where((plane == plane[c]).all(1))[0]
    for j in near[(np.minimum(hi[near], hi[c]) - np.maximum(lo[near], lo[c]) > 1e-5).all(1)]: parent[root(j)] = root(c)
heads = {root(c) for c in cut}; region = defaultdict(list)
for k in i:
    if root(k) in heads: region[root(k)].append(k)
def union(v):
    x, y = (np.unique(np.r_[lo[v, k], hi[v, k]].round(6)) for k in (0, 1)); mx, my = (x[1:] + x[:-1]) / 2, (y[1:] + y[:-1]) / 2
    full = np.any([np.outer((mx > lo[k, 0]) & (mx < hi[k, 0]), (my > lo[k, 1]) & (my < hi[k, 1])) for k in v], 0)
    return (np.outer(np.diff(x), np.diff(y)) * full).sum()
whole = {k: np.array(v) for k, v in region.items() if abs(union(v) / area[v].sum() - 1) < 1e-3}
print(f'{n} cells, {len(cut)} cut; {len(region)} regions, {len(whole)} whole with {sum(map(len, whole.values()))} cells')
# The tiles of hall-a, as in outliers.py
key = lambda a, b, c: tuple(np.round([*a, *b, *c], 4) + 0.)
row = {key(r[:3], r[4:7], r[7:10]): k for k, r in enumerate(F)}
data = json.load(open(f'{base}/hall-a/tiles.json'))
at = np.array([row.get(key(t['normal'], t['lo'], t['hi']), -1) for t in data['tiles']]); b = np.zeros((len(at), 8))
for q in data['techniques']:
    if q['sourceId'] == 'sky': b += np.einsum('tcb,c->tb', np.array([s[1] for s in q['slots']], float).reshape(-1, 3, 8), W)
at, b = at[at >= 0], b[at >= 0]; b *= first[at].sum() / b.mean(1).sum()
with np.errstate(all='ignore'): z = (b.mean(1) - ref[at]) / np.hypot(b.std(1, ddof=1) / 8 ** .5, ref_se[at])
high = at[(ref[at] > 0) & np.isfinite(z) & (z > 5)]
def told(cells):
    p = fresh[:, cells].sum(1); r = ref[cells].sum(); s = np.sqrt((ref_se[cells] ** 2).sum()); e = p.std(ddof=1) / len(p) ** .5
    return p.mean(), r, np.hypot(e, s)
m, r, e = told(high); print(f'{len(high)} tiles more than 5 errors high in hall-a. As boxes: reference {r:.4g}, fresh captures {100*(m/r-1):+.2f}% ±{100*e/r:.2f}%')
home = {int(k): root(k) for k in high}
inside = [k for k in high if home[int(k)] in whole]; out = [k for k in high if home[int(k)] not in whole]
print(f'{len(inside)} of them lie in {len({home[int(k)] for k in inside})} whole regions, {len(out)} do not')
picked = sorted({home[int(k)] for k in inside}); T = np.array([told(whole[k]) for k in picked]); z = (T[:, 0] - T[:, 1]) / T[:, 2]
p = 2 * stats.t.sf(np.abs(z), 7) * len(z) # forward has 8 batches
m, r, e = told(np.concatenate([whole[k] for k in picked]))
print(f'Those regions: reference {r:.5g}, fresh captures {100*(m/r-1):+.2f}% ±{100*e/r:.2f}%; largest |z| {np.abs(z).max():.1f}, smallest p after Bonferroni {min(1, p.min()):.2g}')
m, r, e = told(np.concatenate(list(whole.values()))); print(f'All whole regions: reference {r:.5g}, fresh captures {100*(m/r-1):+.2f}% ±{100*e/r:.2f}%')
for k in out:
    m, r, e = told([k]); print(f'  outside: cell {k} {json.loads(head["paths"][int(F[k, 10])])[1]} at {F[k, 4:7].round(3)}, cut {k in cut}: reference {r:.3g}, fresh {100*(m/r-1):+.1f}% ±{100*e/r:.1f}%')
