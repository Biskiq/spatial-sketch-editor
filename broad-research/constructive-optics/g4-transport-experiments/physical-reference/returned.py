"""Production's diffuse exchange beside the reference, surface by surface, all lights together.
returned.py <capture> <reference prefix>  (reference run with cells= for every light)

A patch sends out rho x (direct + caustic) + send x returned, where `send` is rho plus its mean gloss: production
lets gloss on returned light leave as diffuse. The reference's incident light goes through the same rule here, so
what is compared is the light that arrives. Exitance is in lumens."""
import sys, json, glob
from collections import defaultdict
import numpy as np
W = np.array([.2126, .7152, .0722])
folder, prefix = sys.argv[1:3]
head = json.load(open(f'{folder}/field.json'))
F = np.fromfile(f'{folder}/field.bin', 'f4').reshape(-1, head['width']).astype(float)
R = {l: np.fromfile(f'{prefix}.{l}.cells', 'f4').reshape(-1, 12).astype(float) for l in head['sources']}
d = json.load(open(f'{folder}/patches.json'))
n = len(d['patches'])
rho, send, exitance, caustic, h0 = (np.array(d[k], float).reshape(n, 3) for k in ('rho', 'send', 'exitance', 'caustic', 'h0'))
name = lambda path, normal, at: (json.loads(path)[1] if isinstance(path, str) else path[1], int(np.abs(normal).argmax()), int(np.sign(normal[int(np.abs(normal).argmax())])), round(at[int(np.abs(normal).argmax())], 2))
mine = defaultdict(lambda: np.zeros((4, 3))); theirs = defaultdict(lambda: np.zeros((4, 3))); area = defaultdict(lambda: np.zeros(2))
tint = defaultdict(set); laws = {}
for i, p in enumerate(d['patches']): tint[name(p['path'], p['normal'], p['mid'])].add((*np.round(rho[i], 4), *np.round(send[i], 4))); 
for i, r in enumerate(F):
    k = name(head['paths'][int(r[10])], r[:3], r[4:7]); area[k][0] += r[3]
    for v in R.values():
        mine[k][0] += v[i, :3]; mine[k][1] += v[i, 4:7]; mine[k][2] += v[i, 8:11]; mine[k][3, 0] += v[i, 3] ** 2 + v[i, 7] ** 2 + v[i, 11] ** 2
for i, p in enumerate(d['patches']):
    k = name(p['path'], p['normal'], p['mid']); area[k][1] += p['area']; laws[k] = rho[i], send[i]
    theirs[k][0] += h0[i] * p['area']; theirs[k][1] += caustic[i] * p['area']; theirs[k][2] += exitance[i] * p['area']
print(json.dumps(dict(patches=n, groups=len(theirs), status=d['status'])))
total = np.zeros(3)
for k, g in sorted(theirs.items(), key=lambda t: -(t[1][2] @ W)):
    # One material on the surface, and the same extent on both sides, or there is nothing to compare
    if k not in mine or len(tint[k]) > 1 or abs(area[k][1] / area[k][0] - 1) > .02: continue
    m, (r, s) = mine[k], laws[k]
    ref, got, err = (r * (m[0] + m[1]) + s * m[2]) @ W, g[2] @ W, m[3, 0] ** .5 * s.max()
    total += [got, ref, err ** 2]
    if area[k][1] > 2: print(f'{k[0][-34:]:34s} {"xyz"[k[1]]}{"-+"[k[2] > 0]} {k[3]:6.2f} {area[k][1]:7.2f} m2  exitance {got:10.5g}  reference {ref:10.5g} ±{err:.2g}  {100*(got/ref-1):+7.2f}%   caustic {g[1] @ W:9.5g} / {(r * m[1]) @ W:9.5g}   returned share {(s * m[2]) @ W / ref:.0%}')
print('together: production %.6g, reference %.6g ±%.2g, %+.2f%%' % (total[0], total[1], total[2] ** .5, 100 * (total[0] / total[1] - 1)))
