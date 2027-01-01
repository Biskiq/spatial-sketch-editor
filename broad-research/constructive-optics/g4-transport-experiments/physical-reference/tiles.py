"""Tiles where production stands apart from the reference in every capture: tiles.py <light> <reference prefix> <captures>..."""
import sys, json
from collections import defaultdict
import numpy as np
from outliers import field, W
light, prefix, folders = sys.argv[1], sys.argv[2], sys.argv[3:]
got = [field(f, light) for f in folders]
F, head = got[0][0], got[0][2]
P = np.array([g[1] for g in got]); R = np.fromfile(f'{prefix}.{light}.cells', 'f4').reshape(-1, 12).astype(float)
r, rs = R[:, 4:7] @ W, R[:, 7]
m, se = P.mean(0), P.std(0, ddof=1) / len(P) ** .5
gap = m - r; joint = np.hypot(np.maximum(se, .003 * m), rs)
edge = np.sort(F[:, 7:10] - F[:, 4:7], 1)[:, 1:]
whole = F[:, 3] > .97 * edge.prod(1)              # cut cells overlap as boxes, and forward books light by box
ok = whole & (r > 0) & (joint < .03 * np.maximum(m, r))   # tiles that both sides resolve to 3%
far = ok & (np.abs(gap) > 5 * joint) & (np.abs(gap) > .03 * r)
print(f'{light}: {len(F)} cells, {ok.sum()} whole and resolved to 3% with {r[ok].sum()/r.sum():.1%} of the light; {far.sum()} stand more than 3% and 5 errors apart, holding {r[far].sum()/r.sum():.2%} of the light; their gaps sum to {gap[far].sum():+.4g} and to {np.abs(gap[far]).sum():.4g} without sign, of {r.sum():.6g}')
groups = defaultdict(list)
for i in np.where(far)[0]:
    a = int(np.abs(F[i, :3]).argmax()); groups[(json.loads(head['paths'][int(F[i, 10])])[1], 'xyz'[a] + '-+'[int(F[i, a] > 0)], round(F[i, 4 + a], 3))].append(i)
for k, v in sorted(groups.items(), key=lambda t: -np.abs(gap[t[1]]).sum())[:14]:
    v = np.array(v); print(f'  {k[0][:44]:44s} {k[1]} {k[2]:7.3f} {len(v):4d} tiles {F[v,3].sum():7.3f} m2  production {m[v].sum():9.5g}  reference {r[v].sum():9.5g}  {100*gap[v].sum()/r[v].sum():+6.1f}%  size {F[v,3].mean()**.5:.3f}')
